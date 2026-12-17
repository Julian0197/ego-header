import { TrafficControls } from '../components/TrafficControls'
import { WindowLabel } from '../components/WindowLabel'
import { currentGroup, isUserGroup, spaceLabel } from '../../shared/groups'
import { headerActions, headerStatus } from '../headerGroups'
import { HeaderToggle, GroupPicker } from '../components/HeaderControls'
import { Dropdown } from '../components/Dropdown'
import {
  Bot,
  ChevronDown,
  Download,
  ExternalLink,
  Layers,
  LayoutGrid,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { exportPresetsPayload, type ExportFormat } from '../../shared/import-export'
import type { ExtensionSnapshot, Preset } from '../../shared/types'
import { HeaderNames, SpaceOverview } from './SpaceOverview'
import { HeaderEditor, type HeaderEditorHandle } from '../components/HeaderEditor'
import { StatusPill, ToastBanner } from '../components/Primitives'
import { SiteDataPanel } from '../components/SiteDataPanel'
import { sendRuntimeMessage, useEgoHeader } from '../hooks/useEgoHeader'
import { SavePresetForm } from '../components/SavePresetForm'
import { ImportDialog } from './ImportDialog'

type MainTab = 'headers' | 'site' | 'overview'

export function DashboardApp() {
  const initialParams = useMemo(() => new URLSearchParams(window.location.search), [])
  const initialWindowId = initialParams.get('windowId') ? Number(initialParams.get('windowId')) : undefined
  const initialTabId = initialParams.get('tabId') ? Number(initialParams.get('tabId')) : null
  const view = initialParams.get('view')
  const initialView =
    view === 'site' || view === 'headers'
      ? view
      : !view && (initialWindowId || initialParams.has('action'))
        ? 'headers'
        : 'overview'

  const { snapshot, setSnapshot, loading, error } = useEgoHeader({ windowId: initialWindowId })
  const [selectedWindowId, setSelectedWindowId] = useState<number | null>(initialWindowId ?? null)
  const [mainTab, setMainTab] = useState<MainTab>(initialView)
  const overview = mainTab === 'overview'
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
  const selectSpace = async (id: number) => {
    if ((await editor.current?.flush()) === false) return
    setSelectedWindowId(id)
    setOpenUrl('')
    setSavingPreset(false)
    setToast(null)
    if (overview) setMainTab('headers')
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
    const next = await sendRuntimeMessage<ExtensionSnapshot>({
      type: 'DELETE_PRESET',
      presetId: preset.id,
    })
    setSnapshot(next)
    setSavingPreset(false)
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
  const term = snapshot.windowTerm ?? 'Space'
  const status = headerStatus(selectedSpace)

  const toggleWindowTerm = async () => {
    const nextTerm = term === 'Space' ? '窗口' : 'Space'
    try {
      setSnapshot(await sendRuntimeMessage<ExtensionSnapshot>({ type: 'SET_WINDOW_TERM', term: nextTerm }))
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '切换失败', tone: 'error' })
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-[1300px] flex-col gap-3 p-2 md:flex-row md:gap-4 md:p-5">
      {/* Left Glass Sidebar: Spaces & Presets */}
      <aside className="glass-panel w-full min-w-0 shrink-0 p-3.5 md:w-[254px] lg:w-[276px]">
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between px-1">
            <div>
              <div className="text-title font-bold tracking-tight text-slate-900">EgoHeader</div>
            </div>
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-micro text-sky-700">
              v{chrome.runtime.getManifest().version}
            </span>
          </div>

          {/* Open Spaces */}
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              aria-current={overview ? 'page' : undefined}
              onClick={() => void switchTab('overview')}
              className={`flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-label font-bold ${overview ? 'bg-sky-100 text-sky-800' : 'text-slate-700 hover:bg-white'}`}
            >
              <LayoutGrid size={15} />
              {term === 'Space' ? '全部 Space' : '全部窗口'}
              <span className="ml-auto text-caption">{snapshot.spaces.length}</span>
            </button>
            {snapshot.spaces.map((s) => {
              const active = !overview && s.windowId === selectedSpace?.windowId
              const name = spaceLabel(s, false, term)
              const preset = currentGroup(s.binding, groups)
              return (
                <button
                  key={s.windowId}
                  type="button"
                  title={spaceLabel(s, true, term)}
                  onClick={() => void selectSpace(s.windowId)}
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
                const isApplied = !overview && binding?.presetId === preset.id
                const label = (
                  <>
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: preset.color }} />
                    <span className="truncate text-label text-slate-800">{preset.name}</span>
                  </>
                )
                return (
                  <div
                    key={preset.id}
                    className={`group flex items-center justify-between gap-1 rounded-xl border px-2.5 py-1.5 ${
                      isApplied ? 'border-sky-300 bg-sky-50/90' : 'border-transparent bg-white/50 hover:bg-white/90'
                    }`}
                  >
                    {overview ? (
                      <details className="min-w-0 flex-1">
                        <summary className="flex cursor-pointer items-center gap-2" title="查看组内 Header">
                          {label}
                          <ChevronDown className="ml-auto shrink-0 text-slate-500" size={14} />
                        </summary>
                        <div className="mt-2 flex flex-wrap gap-1">
                          <HeaderNames headers={preset.headers} responseHeaders={preset.responseHeaders} />
                        </div>
                      </details>
                    ) : (
                      <button
                        type="button"
                        onClick={() => selectGroup(preset.id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left"
                        title={`在当前 ${term} 使用这组 Header`}
                      >
                        {label}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDeletePreset(preset)}
                      className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 opacity-50 hover:text-rose-600 group-hover:opacity-100"
                      title="删除组"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200/70 px-1 pt-2.5 text-caption text-slate-500">
            <span>名称显示</span>
            <button
              type="button"
              aria-label="切换 Space 或窗口称呼"
              onClick={() => void toggleWindowTerm()}
              className="cursor-pointer rounded-lg border border-slate-200/80 bg-white/75 px-2 py-0.5 text-caption text-slate-700 hover:bg-white"
              title="Ego Lite 常用 Space，Chrome 常用窗口（本机自动记住）"
            >
              {term === 'Space' ? 'Space · 切为窗口' : '窗口 · 切为 Space'}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="glass-panel flex min-w-0 flex-1 flex-col gap-3.5 p-4">
        {overview ? (
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-3">
            <h1 className="text-title font-bold">{term === 'Space' ? 'Space 总览' : '窗口总览'}</h1>
            <span className="text-label text-slate-600">
              {snapshot.spaces.filter((s) => s.ruleInstalled).length} / {snapshot.spaces.length}{' '}
              {term === 'Space' ? '个 Space 已生效' : '个窗口已生效'}
            </span>
          </header>
        ) : (
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 pb-3">
            <div className="flex min-w-0 max-w-full flex-1 basis-[320px] items-center gap-2.5">
              <span
                className="h-3 w-3 rounded-full"
                style={{ background: binding && enabled ? binding.color : '#94a3b8' }}
              />
              {selectedSpace && (
                <WindowLabel
                  key={selectedSpace.windowId}
                  space={selectedSpace}
                  spaces={snapshot.spaces}
                  term={term}
                  recentNames={snapshot.recentWindowNames}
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
        )}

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
              setToast({ msg: `已导入 ${count} 组 Header，选择 ${term} 后可切换组`, tone: 'info' })
            }}
          />
        )}

        {mainTab === 'headers' && (
          <div className="flex flex-col gap-3">
            <div className="glass-card flex flex-wrap items-center justify-between gap-2 p-3">
              <div key={selectedSpace?.windowId} className="flex min-w-0 flex-wrap items-center gap-2">
                <HeaderToggle checked={enabled} onChange={toggle} />
                {selectedSpace && (
                  <GroupPicker
                    binding={binding}
                    groups={groups}
                    onChange={selectGroup}
                    onDelete={handleDeletePreset}
                    onCreate={async (name, color) => {
                      setSavingPreset(false)
                      await createGroup(name, color)
                    }}
                  />
                )}
              </div>
              <div className="flex items-center gap-2">
                {lastUndo && selectedSpace && (
                  <>
                    {lastUndo.actor === 'agent' && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-caption text-sky-800"
                        title={lastUndo.summary}
                      >
                        <Bot className="h-3 w-3 shrink-0" />
                        由 Agent 修改
                      </span>
                    )}
                    <button
                      type="button"
                      className="ego-btn"
                      title={`撤销：${lastUndo.summary}`}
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
                  </>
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

            {binding?.filter.mode === 'domains' && !binding.filter.domains.length && (
              <p className="text-label text-amber-800">
                {binding.responseHeaders?.some((h) => h.enabled)
                  ? '响应头和 CSP 需要先在 Filter 指定域名。'
                  : `勾选后用于整个 ${term}。如需限制网站，请先设置 Filter。`}
              </p>
            )}
            {/* Live Auto-Apply Header Table */}
            <div className="glass-card flex flex-col gap-2 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-label font-semibold text-slate-800">请求头 · 修改后自动生效</span>
                {selectedSpace && (
                  <button
                    type="button"
                    className="ego-btn !py-1"
                    onClick={async () => {
                      if ((await editor.current?.flush()) !== false)
                        await sendRuntimeMessage({ type: 'RELOAD_ACTIVE_TAB', windowId: selectedSpace.windowId })
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> 刷新当前页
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
                term={term}
                valueHistory={snapshot.headerValueHistory}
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
                className="ego-input min-w-0 flex-1"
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
            term={term}
          />
        )}

        {overview && (
          <SpaceOverview
            snapshot={snapshot}
            onEdit={selectSpace}
            onSnapshot={setSnapshot}
            onError={(msg) => setToast({ msg, tone: 'error' })}
          />
        )}
      </main>
    </div>
  )
}
