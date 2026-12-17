import { currentGroup, isUserGroup } from '../../shared/groups'
import { headerActions, headerStatus } from '../headerGroups'
import { GroupPicker, HeaderToggle } from '../components/HeaderControls'
import { TrafficControls } from '../components/TrafficControls'
import { WindowLabel } from '../components/WindowLabel'
import { ArrowUpRight, Bot, RefreshCw, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExtensionSnapshot, Preset } from '../../shared/types'
import { HeaderEditor, type HeaderEditorHandle } from '../components/HeaderEditor'
import { StatusPill, ToastBanner } from '../components/Primitives'
import { SiteDataPanel } from '../components/SiteDataPanel'
import { sendRuntimeMessage, useEgoHeader } from '../hooks/useEgoHeader'
import { SavePresetForm } from '../components/SavePresetForm'

export function PopupApp() {
  const [hostContext, setHostContext] = useState<{ windowId?: number; tabId?: number }>({})
  const [contextReady, setContextReady] = useState(false)

  useEffect(() => {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(([tab]) => {
        setHostContext({ windowId: tab?.windowId, tabId: tab?.id })
      })
      .finally(() => setContextReady(true))
  }, [])

  const { snapshot, setSnapshot, loading, error } = useEgoHeader(contextReady ? hostContext : null)
  const [tab, setTab] = useState<'headers' | 'site'>('headers')
  const [selectedWindowId, setSelectedWindowId] = useState<number | null>(null)
  const [needsReloadHint, setNeedsReloadHint] = useState(false)
  const [togglingAgent, setTogglingAgent] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' | 'warn' } | null>(null)

  const space = useMemo(() => {
    if (!snapshot) return null
    return (
      snapshot.spaces.find((s) => s.windowId === selectedWindowId) ||
      snapshot.spaces.find((s) => s.windowId === (hostContext.windowId ?? snapshot.currentWindowId)) ||
      snapshot.spaces[0] ||
      null
    )
  }, [snapshot, selectedWindowId, hostContext.windowId])

  const binding = space?.binding || null
  const lastUndo = space && snapshot ? snapshot.lastUndoByWindow[space.windowId] : null

  const editor = useRef<HeaderEditorHandle>(null)
  const [savingPreset, setSavingPreset] = useState(false)

  const openDashboard = async (action?: 'import') => {
    if ((await editor.current?.flush()) === false) return
    const params = new URLSearchParams()
    if (space) params.set('windowId', String(space.windowId))
    if (space?.activeTabId) params.set('tabId', String(space.activeTabId))
    if (tab === 'site') params.set('view', 'site')
    else if (!action) params.set('view', 'overview')
    if (action) params.set('action', action)
    await chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html?${params.toString()}`) })
  }

  const { enabled, toggle, patchBinding, switchGroup, createGroup } = headerActions(
    space,
    editor,
    (next) => {
      setSnapshot(next)
      setNeedsReloadHint(true)
    },
    (msg) => setToast({ msg, tone: 'error' })
  )

  const handleUndo = async () => {
    setSavingPreset(false)
    editor.current?.cancel()
    if (!space) return
    try {
      const next = await sendRuntimeMessage<ExtensionSnapshot>({
        type: 'UNDO_SPACE',
        windowId: space.windowId,
      })
      setSnapshot(next)
      setNeedsReloadHint(true)
      setToast({ msg: '已撤销上一步修改', tone: 'info' })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '撤销失败', tone: 'error' })
    }
  }

  const handleDeleteGroup = async (preset: Preset) => {
    try {
      const next = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'DELETE_PRESET', presetId: preset.id })
      setSnapshot(next)
      setSavingPreset(false)
      setToast({ msg: `已删除组「${preset.name}」`, tone: 'info' })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '删除失败', tone: 'error' })
    }
  }

  const handleReloadActive = async () => {
    if (!space) return
    if ((await editor.current?.flush()) === false) return
    await sendRuntimeMessage({ type: 'RELOAD_ACTIVE_TAB', windowId: space.windowId })
    setNeedsReloadHint(false)
  }

  const handleToggleAgent = async () => {
    if (!space || togglingAgent) return
    const nextAllowed = !space.agentAllowed
    setTogglingAgent(true)
    try {
      const next = await sendRuntimeMessage<ExtensionSnapshot>({
        type: 'SET_SPACE_ACCESS',
        windowId: space.windowId,
        allowed: nextAllowed,
      })
      setSnapshot(next)
      const label = next.windowTerm ?? snapshot?.windowTerm ?? 'Space'
      if (nextAllowed && !next.bridgeStatus?.connected && next.bridgeStatus?.failed) {
        setToast({
          msg: `已允许 Agent 操作此${label}，但未检测到本机助手，请在终端运行 pnpm run setup 或 egoh doctor`,
          tone: 'warn',
        })
      } else {
        setToast({
          msg: nextAllowed ? `已允许 Agent 操作此${label}` : `已锁定此${label}，禁止 Agent 操作`,
          tone: 'info',
        })
      }
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '保存失败', tone: 'error' })
    } finally {
      setTogglingAgent(false)
    }
  }

  if (!contextReady || loading || !snapshot) {
    return (
      <div className="flex h-[460px] items-center justify-center text-label text-slate-500">
        {error || '加载 EgoHeader...'}
      </div>
    )
  }

  const term = snapshot.windowTerm ?? 'Space'
  const groups = snapshot.presets.filter(isUserGroup)
  const group = currentGroup(binding, groups)
  const status = headerStatus(space)
  const canRestore = !binding && !!lastUndo?.prevBinding

  return (
    <div className="flex min-h-[360px] max-h-[568px] w-full flex-col gap-3 p-3.5">
      {/* Top bar */}
      <div className="glass-card flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: binding && enabled ? binding.color : '#94a3b8' }}
          />
          {space && (
            <WindowLabel
              key={space.windowId}
              space={space}
              spaces={snapshot.spaces}
              currentId={hostContext.windowId}
              term={term}
              recentNames={snapshot.recentWindowNames}
              onSaved={setSnapshot}
              onError={(msg) => setToast({ msg, tone: 'error' })}
              onSelect={async (id) => {
                if ((await editor.current?.flush()) === false) return
                setSavingPreset(false)
                setSelectedWindowId(id)
                setNeedsReloadHint(false)
                setToast(null)
              }}
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <HeaderToggle key={space?.windowId} checked={enabled} onChange={toggle} />
          {space && (
            <button
              type="button"
              aria-pressed={Boolean(space.agentAllowed)}
              aria-label={space.agentAllowed ? `取消 Agent 操作此${term}` : `允许 Agent 操作此${term}`}
              disabled={togglingAgent}
              onClick={() => void handleToggleAgent()}
              className={`ego-btn !px-2 !py-1 ${
                space.agentAllowed ? '!border-sky-300 !bg-sky-50 !text-sky-700' : 'text-slate-500'
              }`}
              title={
                space.agentAllowed
                  ? `已允许 Agent 操作此${term}（点击锁定，禁止 Agent 修改）`
                  : `已锁定此${term}，禁止 Agent 操作（点击恢复允许）`
              }
            >
              <Bot className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void openDashboard()}
            className="ego-btn !px-2 !py-1"
            title={`打开 ${term} 总览和管理页`}
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Mode segmented switch + live status */}
      <div className="flex items-center justify-between gap-2">
        <div className="glass-segment shrink-0">
          <button
            type="button"
            className="glass-segment-btn"
            data-active={tab === 'headers'}
            onClick={() => setTab('headers')}
          >
            Headers
          </button>
          <button
            type="button"
            className="glass-segment-btn"
            data-active={tab === 'site'}
            onClick={async () => {
              if ((await editor.current?.flush()) === false) return
              setSavingPreset(false)
              setTab('site')
            }}
          >
            站点数据
          </button>
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
          {tab === 'headers' && space && (
            <GroupPicker
              key={space.windowId}
              groups={groups}
              onCreate={async (name, color) => {
                setSavingPreset(false)
                await createGroup(name, color)
              }}
              onDelete={handleDeleteGroup}
              binding={binding}
              onChange={(id) => {
                setSavingPreset(false)
                void switchGroup(id)
              }}
            />
          )}
          {tab === 'headers' && !canRestore && <StatusPill {...status} />}
          {lastUndo && (
            <button
              type="button"
              onClick={() => void handleUndo()}
              className={`ego-btn !px-1.5 !py-0.5 !text-label ${
                lastUndo.actor === 'agent' ? '!border-sky-300 !bg-sky-50 !text-sky-800' : ''
              }`}
              title={`${lastUndo.actor === 'agent' ? '由 Agent 修改 · ' : ''}撤销：${lastUndo.summary}`}
            >
              <RotateCcw className="h-3 w-3" />
              {canRestore ? '恢复上次的 Header' : lastUndo.actor === 'agent' ? '撤销 Agent 修改' : null}
            </button>
          )}
        </div>
      </div>

      <ToastBanner
        message={toast?.msg ?? snapshot.syncError}
        tone={toast?.tone ?? 'error'}
        onClose={() => setToast(null)}
      />

      {tab === 'headers' ? (
        <>
          {binding?.filter.mode === 'domains' && !binding.filter.domains.length && (
            <div className="text-caption text-amber-800">
              {binding.responseHeaders?.some((h) => h.enabled)
                ? '响应头和 CSP 需要先在 Filter 指定域名。'
                : `勾选后用于整个 ${term}。如需限制网站，请先设置 Filter。`}
            </div>
          )}
          <div className="ego-scroll popup-rules flex min-h-0 flex-1 flex-col gap-2.5 pr-0.5">
            <HeaderEditor
              key={`${space?.windowId}:${binding?.presetId}`}
              ref={editor}
              compact
              headers={binding?.headers || []}
              isAllDomains={!binding || binding.filter.mode === 'all' || !binding.filter.domains.length}
              onChange={(headers) => patchBinding({ headers })}
              onImport={() => void openDashboard('import')}
              saveLabel={group ? '保存修改' : '保存为组'}
              onSavePreset={binding ? () => setSavingPreset((v) => !v) : undefined}
              valueHistory={snapshot.headerValueHistory}
              term={term}
            />
            {savingPreset && binding && (
              <SavePresetForm
                key={binding.windowId + ':' + binding.presetId}
                binding={binding}
                editor={editor}
                preset={group}
                groups={groups}
                term={term}
                onReuse={async (existing) => {
                  setSavingPreset(false)
                  await switchGroup(existing.id)
                  setToast({ msg: `已复用「${existing.name}」`, tone: 'info' })
                }}
                onSaved={(next, msg) => {
                  setSnapshot(next)
                  setSavingPreset(false)
                  setToast({ msg, tone: 'info' })
                }}
                onCancel={() => setSavingPreset(false)}
              />
            )}
            {space && (
              <TrafficControls
                key={'traffic:' + space.windowId + ':' + binding?.presetId}
                space={space}
                onChange={patchBinding}
              />
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleReloadActive()}
            className={`ego-btn shrink-0 ${needsReloadHint ? 'ego-btn-primary' : ''}`}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新当前页
          </button>
        </>
      ) : (
        <div className="ego-scroll min-h-0 flex-1">
          <SiteDataPanel compact space={space} allSpaces={snapshot.spaces} initialTabId={space?.activeTabId ?? null} term={term} />
        </div>
      )}
    </div>
  )
}
