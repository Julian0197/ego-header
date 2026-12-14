import { TrafficControls } from '../components/TrafficControls'
import { WindowLabel } from '../components/WindowLabel'
import { currentGroup, isUserGroup, spaceLabel } from '../../shared/groups'
import { headerActions, headerStatus } from '../headerGroups'
import { HeaderToggle, GroupPicker } from '../components/HeaderControls'
import { Dropdown } from '../components/Dropdown'
import { Bot, Download, ExternalLink, Layers, Plug, RefreshCw, RotateCcw, Save, Trash2, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { exportPresetsPayload, type ExportFormat } from '../../shared/import-export'
import type { ExtensionSnapshot, Preset } from '../../shared/types'
import { AgentPanel } from '../components/AgentPanel'
import { HeaderEditor, type HeaderEditorHandle } from '../components/HeaderEditor'
import { StatusPill, ToastBanner } from '../components/Primitives'
import { SiteDataPanel } from '../components/SiteDataPanel'
import { sendRuntimeMessage, useEgoHeader } from '../hooks/useEgoHeader'
import { SavePresetForm } from '../components/SavePresetForm'
import { ImportDialog } from './ImportDialog'

type MainTab = 'headers' | 'site' | 'agent'

export function DashboardApp() {
  const initialParams = useMemo(() => new URLSearchParams(window.location.search), [])
  const initialWindowId = initialParams.get('windowId') ? Number(initialParams.get('windowId')) : undefined
  const initialTabId = initialParams.get('tabId') ? Number(initialParams.get('tabId')) : null
  const initialView = (initialParams.get('view') as MainTab) || 'headers'

  const { snapshot, setSnapshot, loading, error } = useEgoHeader({ windowId: initialWindowId })
  const [selectedWindowId, setSelectedWindowId] = useState<number | null>(initialWindowId ?? null)
  const [mainTab, setMainTab] = useState<MainTab>(initialView)
  const [openUrl, setOpenUrl] = useState('')
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' | 'warn' } | null>(null)

  // Save-as-preset inline form
  const [savingPreset, setSavingPreset] = useState(false)
  const [importing, setImporting] = useState(initialParams.get('action') === 'import')
  const [exporting, setExporting] = useState(false)
  const [exportFormat, setExportFormat] = useState<ExportFormat>('egoheader')
  const [exportId, setExportId] = useState('')

  const closeImport = () => {
    setImporting(false)
    const url = new URL(window.location.href)
    url.searchParams.delete('action')
    window.history.replaceState(null, '', url)
  }

  useEffect(() => {
    if (selectedWindowId === null && snapshot?.currentWindowId) {
      setSelectedWindowId(snapshot.currentWindowId)
    }
  }, [snapshot?.currentWindowId, selectedWindowId])

  const selectedSpace = useMemo(() => {
    if (!snapshot) return null
    return (
      snapshot.spaces.find((s) => s.windowId === selectedWindowId) ||
      snapshot.spaces.find((s) => s.windowId === snapshot.currentWindowId) ||
      snapshot.spaces[0] ||
      null
    )
  }, [snapshot, selectedWindowId])

  const binding = selectedSpace?.binding || null
  const lastUndo = selectedSpace && snapshot ? snapshot.lastUndoByWindow[selectedSpace.windowId] : null

  const editor = useRef<HeaderEditorHandle>(null)
  const switchTab = async (tab: MainTab) => {
    if ((await editor.current?.flush()) === false) return
    setSavingPreset(false)
    setMainTab(tab)
  }
  const groups = snapshot?.presets.filter(isUserGroup) ?? []
  const { enabled, toggle, patchBinding, switchGroup, createGroup } = headerActions(
    selectedSpace,
    editor,
    setSnapshot,
    (msg) => setToast({ msg, tone: 'error' })
  )
  const selectGroup = (id: string | null) => {
    setSavingPreset(false)
    void switchGroup(id)
  }

  const handleDeletePreset = async (preset: Preset) => {
    if (snapshot?.spaces.some((s) => s.binding?.presetId === preset.id)) {
      setToast({ msg: '这个组正在使用，请先切换到其他组', tone: 'warn' })
      return
    }
    const next = await sendRuntimeMessage<ExtensionSnapshot>({
      type: 'DELETE_PRESET',
      presetId: preset.id,
    })
    setSnapshot(next)
    setToast({ msg: `已删除组「${preset.name}」`, tone: 'info' })
  }

  const handleExport = () => {
    if (!snapshot) return
    const selected = groups.filter((p) => !exportId || p.id === exportId)
    if (!selected.length) return
    let payload
    try {
      payload = exportPresetsPayload(selected, exportFormat)
    } catch (error) {
      setToast({ msg: error instanceof Error ? error.message : '导出失败', tone: 'error' })
      return
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${exportFormat}-presets-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    setExporting(false)
  }

  const handleControlledOpen = async () => {
    if (!selectedSpace || !openUrl.trim() || (await editor.current?.flush()) === false) return
    try {
      await sendRuntimeMessage({
        type: 'CONTROLLED_OPEN',
        windowId: selectedSpace.windowId,
        url: openUrl.trim(),
        active: true,
      })
      setOpenUrl('')
      setToast({ msg: '已按当前 Space 规则受控打开页面', tone: 'info' })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '打开失败', tone: 'error' })
    }
  }

  if (loading || !snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center text-body text-slate-500">
        {error || '加载 EgoHeader 工作台...'}
      </div>
    )
  }

  const group = currentGroup(binding, groups)
  const status = headerStatus(selectedSpace)

  return (
    <div className="mx-auto flex min-h-screen max-w-[1220px] gap-4 p-5">
      {/* Left Glass Sidebar: Spaces & Presets */}
      <aside className="glass-panel flex w-[276px] shrink-0 flex-col justify-between p-3.5">
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between px-1">
            <div>
              <div className="text-title font-bold tracking-tight text-slate-900">EgoHeader</div>
              <div className="text-caption text-slate-500">ModHeader for Ego Lite</div>
            </div>
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-micro text-sky-700">
              v{chrome.runtime.getManifest().version}
            </span>
          </div>

          {/* Open Spaces */}
          <div className="flex flex-col gap-1.5">
            <div className="px-1 text-caption font-medium text-slate-500">当前 Spaces ({snapshot.spaces.length})</div>
            {snapshot.spaces.map((s) => {
              const active = s.windowId === selectedSpace?.windowId
              const name = spaceLabel(s)
              const preset = currentGroup(s.binding, groups)
              return (
                <button
                  key={s.windowId}
                  type="button"
                  title={spaceLabel(s, true)}
                  onClick={async () => {
                    if ((await editor.current?.flush()) === false) return
                    setSelectedWindowId(s.windowId)
                    setOpenUrl('')
                    setSavingPreset(false)
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-all ${
                    active ? 'border-sky-300 bg-white shadow-sm' : 'border-transparent bg-white/45 hover:bg-white/80'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: s.binding && !s.binding.paused ? s.binding.color : '#94a3b8' }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1 text-label font-semibold text-slate-900">
                        <span className="truncate">{name}</span>
                        {s.agentAllowed && (
                          <span title="已授权 Agent 操作">
                            <Bot className="h-3 w-3 shrink-0 text-sky-600" />
                          </span>
                        )}
                      </div>
                      {s.binding && (
                        <div className="mt-0.5 truncate text-caption text-slate-600">
                          {s.binding.paused ? '未启用' : (preset?.name ?? '默认组')}
                        </div>
                      )}
                    </div>
                  </div>
                </button>
              )
            })}
          </div>

          {/* Presets */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="inline-flex items-center gap-1 text-caption font-medium text-slate-500">
                <Layers className="h-3 w-3" /> 已保存的组 ({groups.length})
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setImporting(true)}
                  className="inline-flex cursor-pointer items-center gap-1 p-1 text-label text-sky-700 hover:text-sky-900"
                  title="导入 ModHeader / OpenModHeader / EgoHeader JSON"
                >
                  <Upload className="h-3.5 w-3.5" /> 导入
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportId('')
                    setExporting((v) => !v)
                  }}
                  className="cursor-pointer border-0 bg-transparent p-1 text-slate-500 hover:text-sky-700"
                  title="导出已保存的组"
                  disabled={!groups.length}
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="ego-scroll max-h-[240px] flex flex-col gap-1">
              {groups.map((preset) => {
                const isApplied = binding?.presetId === preset.id
                return (
                  <div
                    key={preset.id}
                    className={`group flex items-center justify-between gap-1 rounded-xl border px-2.5 py-1.5 ${
                      isApplied ? 'border-sky-300 bg-sky-50/90' : 'border-transparent bg-white/50 hover:bg-white/90'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void selectGroup(preset.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left"
                      title="在当前 Space 使用这组 Header"
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: preset.color }} />
                      <span className="truncate text-label text-slate-800">{preset.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeletePreset(preset)}
                      className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 opacity-0 hover:text-rose-600 group-hover:opacity-100"
                      title="删除组"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        {/* Bottom Agent Bridge Indicator */}
        <button
          type="button"
          onClick={() => void switchTab('agent')}
          className="mt-4 flex w-full cursor-pointer items-center justify-between rounded-xl border border-slate-200/80 bg-white/75 px-2.5 py-2 text-left text-caption hover:bg-white"
        >
          <span className="inline-flex items-center gap-1.5 text-slate-700">
            <Plug className="h-3.5 w-3.5 text-sky-600" />
            Agent 桥接
          </span>
          <StatusPill
            tone={!snapshot.agentPolicy.enabled ? 'idle' : snapshot.bridgeStatus.connected ? 'ok' : 'warn'}
            text={!snapshot.agentPolicy.enabled ? '未启用' : snapshot.bridgeStatus.connected ? '在线' : '离线'}
          />
        </button>
      </aside>

      {/* Main Content */}
      <main className="glass-panel flex min-w-0 flex-1 flex-col gap-3.5 p-4">
        {/* Global Top Bar — strictly Space-scoped (no misleading single-domain breadcrumb!) */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 pb-3">
          <div className="flex min-w-0 max-w-[480px] flex-1 items-center gap-2.5">
            <span
              className="h-3 w-3 rounded-full"
              style={{ background: binding && enabled ? binding.color : '#94a3b8' }}
            />
            {selectedSpace && (
              <WindowLabel
                key={selectedSpace.windowId}
                space={selectedSpace}
                onSaved={setSnapshot}
                onError={(msg) => setToast({ msg, tone: 'error' })}
              />
            )}
            <StatusPill {...status} />
          </div>

          <div className="glass-segment">
            {(
              [
                ['headers', 'Headers'],
                ['site', '站点数据'],
                ['agent', 'Agent'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="glass-segment-btn"
                data-active={mainTab === id}
                onClick={() => void switchTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        <ToastBanner
          message={toast?.msg ?? snapshot.syncError}
          tone={toast?.tone ?? 'error'}
          onClose={() => setToast(null)}
        />

        {exporting && (
          <div className="glass-card flex flex-wrap items-center gap-2 p-3">
            <Dropdown
              label="导出格式"
              value={exportFormat}
              onChange={(v) => setExportFormat(v as ExportFormat)}
              options={[
                { value: 'egoheader', label: 'EgoHeader' },
                { value: 'modheader', label: 'ModHeader V3' },
                { value: 'openmodheader', label: 'OpenModHeader' },
              ]}
            />
            <Dropdown
              label="导出 Header 组"
              value={exportId}
              onChange={setExportId}
              className="max-w-[240px]"
              options={[{ value: '', label: '全部组' }, ...groups.map((g) => ({ value: g.id, label: g.name }))]}
            />
            <span className="text-caption text-amber-800">导出文件包含原始请求头值，请妥善保管。</span>
            <button className="ego-btn" onClick={() => setExporting(false)}>
              取消
            </button>
            <button className="ego-btn ego-btn-primary" onClick={handleExport}>
              下载 JSON
            </button>
          </div>
        )}
        {importing && (
          <ImportDialog
            onCancel={closeImport}
            onImported={(next, count) => {
              setSnapshot(next)
              closeImport()
              setToast({ msg: '已导入 ' + count + ' 组 Header，点选后使用', tone: 'info' })
            }}
          />
        )}

        {mainTab === 'headers' && (
          <div className="flex flex-col gap-3">
            <div className="glass-card flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="flex min-w-0 items-center gap-4">
                <HeaderToggle key={selectedSpace?.windowId} checked={enabled} onChange={toggle} />
                {selectedSpace && (
                  <GroupPicker
                    key={selectedSpace.windowId}
                    binding={binding}
                    groups={groups}
                    onChange={selectGroup}
                    onCreate={async (name, color) => {
                      setSavingPreset(false)
                      await createGroup(name, color)
                    }}
                  />
                )}
              </div>
              <div className="flex items-center gap-2">
                {lastUndo && selectedSpace && (
                  <button
                    type="button"
                    className="ego-btn"
                    onClick={async () => {
                      editor.current?.cancel()
                      const next = await sendRuntimeMessage<ExtensionSnapshot>({
                        type: 'UNDO_SPACE',
                        windowId: selectedSpace.windowId,
                      })
                      setSnapshot(next)
                      setToast({ msg: '已撤销', tone: 'info' })
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />{' '}
                    {!binding && lastUndo.prevBinding ? '恢复上次的 Header' : '撤销'}
                  </button>
                )}
                {binding && (
                  <button type="button" className="ego-btn" onClick={() => setSavingPreset((v) => !v)}>
                    <Save className="h-3.5 w-3.5" /> {group ? '保存修改' : '保存为组'}
                  </button>
                )}
              </div>
            </div>

            {savingPreset && binding && (
              <SavePresetForm
                key={binding.windowId + ':' + binding.presetId}
                binding={binding}
                editor={editor}
                preset={group}
                onSaved={(next, msg) => {
                  setSnapshot(next)
                  setSavingPreset(false)
                  setToast({ msg, tone: 'info' })
                }}
                onCancel={() => setSavingPreset(false)}
              />
            )}

            {binding?.filter.mode === 'domains' && !binding.filter.domains.length && (
              <p className="text-label text-amber-800">
                {binding.responseHeaders?.some((h) => h.enabled)
                  ? '响应头和 CSP 需要先在 Filter 指定域名。'
                  : '勾选后用于整个 Space。如需限制网站，请先设置 Filter。'}
              </p>
            )}
            {/* Live Auto-Apply Header Table */}
            <div className="glass-card flex flex-col gap-2 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-label font-semibold text-slate-800">请求头（勾选与编辑自动即时生效）</span>
                {selectedSpace && (
                  <button
                    type="button"
                    className="ego-btn !py-1"
                    onClick={async () => {
                      if ((await editor.current?.flush()) !== false)
                        await sendRuntimeMessage({ type: 'RELOAD_ACTIVE_TAB', windowId: selectedSpace.windowId })
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> 刷新当前 Space 活跃页
                  </button>
                )}
              </div>
              <HeaderEditor
                key={`${selectedSpace?.windowId}:${binding?.presetId}`}
                ref={editor}
                headers={binding?.headers || []}
                isAllDomains={!binding || binding.filter.mode === 'all' || !binding.filter.domains.length}
                onChange={(headers) => patchBinding({ headers })}
                onImport={!binding?.headers.length ? () => setImporting(true) : undefined}
              />
            </div>

            {selectedSpace && (
              <TrafficControls
                key={selectedSpace.windowId + ':' + binding?.presetId}
                space={selectedSpace}
                onChange={patchBinding}
              />
            )}
            {/* Controlled Open URL bar */}
            <div className="glass-card flex items-center gap-2 p-3">
              <ExternalLink className="h-4 w-4 shrink-0 text-sky-600" />
              <input
                type="text"
                value={openUrl}
                onChange={(e) => setOpenUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleControlledOpen()}
                placeholder="输入网址，让首次页面请求也带上 Header"
                className="ego-input flex-1"
              />
              <button type="button" className="ego-btn ego-btn-primary" onClick={() => void handleControlledOpen()}>
                带规则开新页
              </button>
            </div>
          </div>
        )}

        {mainTab === 'site' && (
          <SiteDataPanel
            space={selectedSpace}
            allSpaces={snapshot.spaces}
            initialTabId={initialTabId ?? selectedSpace?.activeTabId ?? null}
          />
        )}

        {mainTab === 'agent' && (
          <AgentPanel snapshot={snapshot} selectedSpace={selectedSpace} onSnapshot={(next) => setSnapshot(next)} />
        )}
      </main>
    </div>
  )
}
