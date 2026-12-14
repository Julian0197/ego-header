import type { RefObject } from 'react'
import { LANE_COLORS } from '../shared/constants'
import type {
  DomainFilter,
  ExtensionSnapshot,
  HeaderDraft,
  Preset,
  RuntimeRequest,
  SpaceBinding,
  SpaceSummary,
} from '../shared/types'
import type { HeaderEditorHandle } from './components/HeaderEditor'
import { sendRuntimeMessage } from './hooks/useEgoHeader'
import { isUserGroup } from './labels'

type Patch = Extract<RuntimeRequest, { type: 'UPDATE_BINDING' }>['patch']

const allSites: DomainFilter = { mode: 'all', domains: [] }

export function currentGroup(binding: SpaceBinding | null, groups: Preset[]) {
  return groups.find((p) => p.id === binding?.presetId)
}

// Copy only the selected rows and filters. Avoid nesting the undo stack or older drafts.
function draft(source: Preset | SpaceBinding, presetId: string | null): HeaderDraft {
  const { headers, responseHeaders = [], filter, shortName, color } = source
  return { presetId, headers, responseHeaders, filter, shortName, color }
}

export function switchGroupPatch(binding: SpaceBinding | null, groups: Preset[], id: string | null): Patch | null {
  const previous = currentGroup(binding, groups)?.id ?? null
  if (id === previous) return null
  const preset = groups.find((p) => p.id === id)
  if (id && !preset) throw new Error('这组 Header 已删除')
  const drafts = (binding?.drafts ?? []).filter((d) => !d.presetId || groups.some((p) => p.id === d.presetId))
  const target = drafts.find((d) => d.presetId === id)
  const remaining = drafts.filter((d) => d.presetId !== id && d.presetId !== previous)
  if (binding) remaining.push(draft(binding, previous))
  const empty: HeaderDraft = {
    presetId: null,
    shortName: 'CUST',
    color: LANE_COLORS[0].hex,
    headers: [],
    responseHeaders: [],
    filter: allSites,
  }
  return { ...(target ?? (preset ? draft(preset, id) : empty)), drafts: remaining }
}

export function headerActions(
  space: SpaceSummary | null,
  editor: RefObject<HeaderEditorHandle | null>,
  onSaved: (next: ExtensionSnapshot) => void,
  onError: (msg: string) => void
) {
  const binding = space?.binding
  const missingDomains = binding?.filter.mode === 'domains' && binding.filter.domains.length === 0
  const enabled = !binding?.paused && !missingDomains
  const patchBinding = async (patch: Patch) => {
    if (!space) return false
    try {
      // Changing a filter must never turn a previously unchecked Space on.
      if (missingDomains && patch.filter && patch.paused === undefined) patch = { ...patch, paused: true }
      // Only a brand new manual configuration defaults to every site in this window.
      const res = await sendRuntimeMessage<{ snapshot: ExtensionSnapshot }>({
        type: 'UPDATE_BINDING',
        windowId: space.windowId,
        patch: binding ? patch : { filter: allSites, ...patch },
      })
      onSaved(res.snapshot)
      return true
    } catch (e) {
      onError(e instanceof Error ? e.message : '保存失败')
      return false
    }
  }

  const toggle = async (checked: boolean) => {
    if ((await editor.current?.flush()) === false) return
    // Old configurations without a domain stay inactive until the user checks the box.
    if (checked && missingDomains) {
      if (binding.responseHeaders?.some((h) => h.enabled)) return onError('请在 Filter 中为响应头或 CSP 添加域名')
      return patchBinding({ paused: false, filter: { ...binding.filter, mode: 'all' } })
    }
    return patchBinding({ paused: !checked })
  }

  const switchGroup = async (id: string | null) => {
    if (!space || (await editor.current?.flush()) === false) return
    try {
      const latest = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'GET_SNAPSHOT', windowId: space.windowId })
      const current = latest.spaces.find((s) => s.windowId === space.windowId)
      if (!current) throw new Error('窗口已关闭')
      const patch = switchGroupPatch(current.binding, latest.presets.filter(isUserGroup), id)
      if (patch) await patchBinding(patch)
    } catch (e) {
      onError(e instanceof Error ? e.message : '切换失败')
    }
  }
  return { enabled, patchBinding, toggle, switchGroup }
}

export function headerStatus(space: SpaceSummary | null) {
  const b = space?.binding
  if (b?.paused || (b?.filter.mode === 'domains' && !b.filter.domains.length))
    return { tone: 'idle', text: '未启用' } as const
  const filtered = b?.filter.mode === 'domains' || b?.filter.rules?.length
  if (space?.ruleInstalled) return { tone: 'ok', text: filtered ? '已生效 · 已过滤' : '已生效 · 整个 Space' } as const
  if (!b || ![...b.headers, ...(b.responseHeaders ?? [])].some((h) => h.enabled && h.name.trim()))
    return { tone: 'idle', text: filtered ? '已设置 Filter' : '整个 Space' } as const
  return { tone: 'warn', text: '未匹配请求' } as const
}
