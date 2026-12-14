import { ArrowUpRight, ExternalLink, Pencil, RefreshCw, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DomainFilter, ExtensionSnapshot, HeaderRow } from '../../shared/types'
import { DomainBar } from '../components/DomainBar'
import { HeaderEditor, type HeaderEditorHandle } from '../components/HeaderEditor'
import { GlassSwitch, StatusPill, ToastBanner } from '../components/Primitives'
import { SiteDataPanel } from '../components/SiteDataPanel'
import { sendRuntimeMessage, useEgoHeader } from '../hooks/useEgoHeader'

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

  const { snapshot, setSnapshot, loading, error } = useEgoHeader(contextReady ? hostContext : undefined)
  const [tab, setTab] = useState<'headers' | 'site'>('headers')
  const [selectedWindowId, setSelectedWindowId] = useState<number | null>(null)
  const [editingAlias, setEditingAlias] = useState(false)
  const [aliasDraft, setAliasDraft] = useState('')
  const [needsReloadHint, setNeedsReloadHint] = useState(false)
  const [showOpenInput, setShowOpenInput] = useState(false)
  const [openUrl, setOpenUrl] = useState('')
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' } | null>(null)

  useEffect(() => {
    if (selectedWindowId === null && snapshot?.currentWindowId) {
      setSelectedWindowId(snapshot.currentWindowId)
    }
  }, [snapshot?.currentWindowId, selectedWindowId])

  const space = useMemo(() => {
    if (!snapshot) return null
    return (
      snapshot.spaces.find((s) => s.windowId === selectedWindowId) ||
      snapshot.spaces.find((s) => s.windowId === snapshot.currentWindowId) ||
      snapshot.spaces[0] ||
      null
    )
  }, [snapshot, selectedWindowId])

  const binding = space?.binding || null
  const displayAlias = binding?.alias || (space ? `Space ${space.windowId.toString().slice(-2)}` : '当前 Space')
  const lastUndo = space && snapshot ? snapshot.lastUndoByWindow[space.windowId] : null

  const openDashboard = () => {
    const params = new URLSearchParams()
    if (space) params.set('windowId', String(space.windowId))
    if (space?.activeTabId) params.set('tabId', String(space.activeTabId))
    if (tab === 'site') params.set('view', 'site')
    chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html?${params.toString()}`) })
  }

  const editor = useRef<HeaderEditorHandle>(null)
  const applyPreset = async (presetId: string | null) => {
    if (!space) return
    editor.current?.cancel()
    try {
      const next = await sendRuntimeMessage<ExtensionSnapshot>({
        type: 'APPLY_PRESET',
        windowId: space.windowId,
        presetId,
      })
      setSnapshot(next)
      setNeedsReloadHint(true)
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '切换失败', tone: 'error' })
    }
  }

  const patchBinding = async (
    patch: Partial<{ alias: string; paused: boolean; headers: HeaderRow[]; filter: DomainFilter }>
  ) => {
    if (!space) return false
    try {
      const res = await sendRuntimeMessage<{ snapshot: ExtensionSnapshot }>({
        type: 'UPDATE_BINDING',
        windowId: space.windowId,
        patch,
      })
      setSnapshot(res.snapshot)
      if (!('alias' in patch)) setNeedsReloadHint(true)
      return true
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '保存失败', tone: 'error' })
      return false
    }
  }

  const handleUndo = async () => {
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

  const handleReloadActive = async () => {
    if (!space) return
    if ((await editor.current?.flush()) === false) return
    await sendRuntimeMessage({ type: 'RELOAD_ACTIVE_TAB', windowId: space.windowId })
    setNeedsReloadHint(false)
  }

  const handleControlledOpen = async () => {
    if (!space || !openUrl.trim() || (await editor.current?.flush()) === false) return
    try {
      await sendRuntimeMessage({
        type: 'CONTROLLED_OPEN',
        windowId: space.windowId,
        url: openUrl.trim(),
        active: true,
      })
      setOpenUrl('')
      setShowOpenInput(false)
      window.close()
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '打开失败', tone: 'error' })
    }
  }

  const saveAlias = () => {
    setEditingAlias(false)
    const trimmed = aliasDraft.trim()
    if (trimmed && trimmed !== displayAlias) {
      void patchBinding({ alias: trimmed })
    }
  }

  if (loading || !snapshot) {
    return (
      <div className="flex h-[460px] items-center justify-center text-[12px] text-slate-500">
        {error || '加载 EgoHeader...'}
      </div>
    )
  }

  const statusTone = !binding ? 'idle' : binding.paused ? 'paused' : space?.ruleInstalled ? 'ok' : 'warn'
  const statusText = !binding
    ? '未绑定'
    : binding.paused
      ? '已暂停'
      : space?.ruleInstalled
        ? `已生效 · ${space.coveredTabCount} 标签`
        : '待配域名'

  return (
    <div className="flex h-[560px] w-[392px] flex-col gap-2.5 p-3">
      {/* Top bar */}
      <div className="glass-card flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: binding && !binding.paused ? binding.color : '#94a3b8' }}
          />
          {editingAlias ? (
            <input
              autoFocus
              value={aliasDraft}
              onChange={(e) => setAliasDraft(e.target.value)}
              onBlur={saveAlias}
              onKeyDown={(e) => e.key === 'Enter' && saveAlias()}
              className="ego-input !py-0.5 text-[12px] font-semibold"
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setAliasDraft(displayAlias)
                setEditingAlias(true)
              }}
              className="group flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left"
              title="点击给当前 Space 起个顺手的名字"
            >
              <span className="truncate text-[13px] font-semibold text-slate-900">{displayAlias}</span>
              <Pencil className="h-3 w-3 shrink-0 text-slate-400 opacity-0 group-hover:opacity-100" />
            </button>
          )}
          {snapshot.spaces.length > 1 && !editingAlias && (
            <select
              value={space?.windowId ?? ''}
              onChange={(e) => setSelectedWindowId(Number(e.target.value))}
              className="cursor-pointer rounded-md border border-slate-200 bg-white/80 px-1 py-0.5 text-[10px] text-slate-500 outline-none"
              title="切换查看其他 Space"
            >
              {snapshot.spaces.map((s) => (
                <option key={s.windowId} value={s.windowId}>
                  {s.binding?.alias || `Space ${s.windowId.toString().slice(-2)}`} ({s.tabCount})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {binding && (
            <GlassSwitch
              checked={!binding.paused}
              onChange={(enabled) => void patchBinding({ paused: !enabled })}
              label="启用当前 Space 规则"
            />
          )}
          <button
            type="button"
            onClick={openDashboard}
            className="ego-btn !px-2 !py-1"
            title="打开完整管理页（预设 / 站点数据 / Agent）"
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Mode segmented switch + live status */}
      <div className="flex items-center justify-between gap-2">
        <div className="glass-segment">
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
            onClick={() => setTab('site')}
          >
            站点数据
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <StatusPill tone={statusTone} text={statusText} />
          {lastUndo && (
            <button
              type="button"
              onClick={() => void handleUndo()}
              className="ego-btn !px-1.5 !py-0.5 !text-[11px]"
              title={`撤销：${lastUndo.summary}`}
            >
              <RotateCcw className="h-3 w-3" />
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
          {/* Single-row horizontal preset lane switcher */}
          <div className="ego-scroll-x flex shrink-0 items-center gap-1.5 pb-0.5">
            <button
              type="button"
              onClick={() => void applyPreset(null)}
              className={`shrink-0 cursor-pointer px-2.5 py-1 text-[11px] ${
                !binding ? 'glass-pill-active' : 'glass-pill text-slate-600'
              }`}
            >
              关闭
            </button>
            {snapshot.presets.map((preset) => {
              const active = binding?.presetId === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => void applyPreset(preset.id)}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 px-2.5 py-1 text-[11px] ${
                    active ? 'glass-pill-active' : 'glass-pill text-slate-700'
                  }`}
                >
                  <span className="h-2 w-2 rounded-full" style={{ background: active ? '#ffffff' : preset.color }} />
                  {preset.name}
                </button>
              )
            })}
          </div>

          {/* Scrollable compact header list + domain bar */}
          <div className="ego-scroll flex min-h-0 flex-1 flex-col gap-2.5 pr-0.5">
            <HeaderEditor
              key={`${space?.windowId}:${binding?.presetId}`}
              ref={editor}
              compact
              headers={binding?.headers || []}
              isAllDomains={binding?.filter.mode === 'all'}
              onChange={(headers) => patchBinding({ headers })}
            />
            <div className="glass-card p-2.5">
              <DomainBar
                compact
                filter={binding?.filter || { mode: 'domains', domains: [] }}
                tabId={space?.activeTabId ?? null}
                onChange={(filter) => void patchBinding({ filter })}
              />
            </div>
          </div>

          {/* Controlled open URL drawer */}
          {showOpenInput && (
            <div className="glass-card flex items-center gap-1.5 p-2">
              <input
                autoFocus
                type="text"
                value={openUrl}
                onChange={(e) => setOpenUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleControlledOpen()}
                placeholder="输入 URL，先装规则再打开（防首请求漏头）"
                className="ego-input flex-1"
              />
              <button type="button" className="ego-btn ego-btn-primary" onClick={() => void handleControlledOpen()}>
                打开
              </button>
            </div>
          )}

          {/* Bottom action bar: real actions instead of redundant nav */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200/70 pt-2">
            <button
              type="button"
              className="ego-btn"
              onClick={() => {
                setShowOpenInput((v) => !v)
                if (!openUrl && space?.activeTabUrl?.startsWith('http')) {
                  setOpenUrl(space.activeTabUrl)
                }
              }}
              title="校验目标 URL 和主文档规则后打开，未命中会停止导航"
            >
              <ExternalLink className="h-3.5 w-3.5 text-sky-600" />
              按此环境开链接
            </button>

            <button
              type="button"
              onClick={() => void handleReloadActive()}
              className={`ego-btn ${needsReloadHint ? 'ego-btn-primary' : ''}`}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {needsReloadHint ? '刷新当前页生效' : '刷新当前页'}
            </button>
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <SiteDataPanel compact space={space} allSpaces={snapshot.spaces} initialTabId={space?.activeTabId ?? null} />
        </div>
      )}
    </div>
  )
}
