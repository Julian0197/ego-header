import type { RefObject } from 'react'
import { deriveShortName, makeId } from '../shared/constants'
import type { ExtensionSnapshot, RuntimeRequest, SpaceSummary } from '../shared/types'
import type { HeaderEditorHandle } from './components/HeaderEditor'
import { sendRuntimeMessage } from './hooks/useEgoHeader'
import { allSites, isUserGroup, switchGroupPatch } from '../shared/groups'

type Patch = Extract<RuntimeRequest, { type: 'UPDATE_BINDING' }>['patch']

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

  const selectGroup = async (snapshot: ExtensionSnapshot, id: string | null) => {
    const current = snapshot.spaces.find((s) => s.windowId === space?.windowId)
    if (!current) throw new Error('窗口已关闭')
    const patch = switchGroupPatch(current.binding, snapshot.presets.filter(isUserGroup), id)
    if (patch) await patchBinding(patch)
  }

  const switchGroup = async (id: string | null) => {
    if (!space || (await editor.current?.flush()) === false) return
    try {
      const latest = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'GET_SNAPSHOT', windowId: space.windowId })
      await selectGroup(latest, id)
    } catch (e) {
      onError(e instanceof Error ? e.message : '切换失败')
    }
  }

  const createGroup = async (name: string, color: string) => {
    if (!space) throw new Error('窗口已关闭')
    const title = name.trim()
    if (!title) throw new Error('请输入组名称')
    if ((await editor.current?.flush()) === false) throw new Error('原组的修改未能保存，请重试')
    const latest = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'GET_SNAPSHOT', windowId: space.windowId })
    if (!latest.spaces.some((s) => s.windowId === space.windowId)) throw new Error('窗口已关闭')
    if (title === '默认组' || latest.presets.some((p) => p.name.toLowerCase() === title.toLowerCase()))
      throw new Error('组名已存在，请换一个名称')
    // Never persist the previous group's drafts, filters or credentials in a new group.
    const id = makeId('preset')
    const saved = await sendRuntimeMessage<ExtensionSnapshot>({
      type: 'SAVE_PRESET',
      preset: {
        id,
        name: title,
        shortName: deriveShortName(title),
        color,
        headers: [],
        responseHeaders: [],
        filter: allSites,
      },
    })
    await selectGroup(saved, id)
  }
  return { enabled, patchBinding, toggle, switchGroup, createGroup }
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
