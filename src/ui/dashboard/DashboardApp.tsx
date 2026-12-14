import {
  Bot,
  Download,
  ExternalLink,
  Layers,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { LANE_COLORS, deriveShortName } from '../../shared/constants'
import {
  exportPresetsPayload,
  parseImportJson,
  type ImportPreview,
  type ExportFormat,
} from '../../shared/import-export'
import type { DomainFilter, ExtensionSnapshot, HeaderRow, Preset } from '../../shared/types'
import { AgentPanel } from '../components/AgentPanel'
import { DomainBar } from '../components/DomainBar'
import { HeaderEditor, type HeaderEditorHandle } from '../components/HeaderEditor'
import { GlassSwitch, StatusPill, ToastBanner } from '../components/Primitives'
import { SiteDataPanel } from '../components/SiteDataPanel'
import { sendRuntimeMessage, useEgoHeader } from '../hooks/useEgoHeader'

type MainTab = 'headers' | 'site' | 'agent'

export function DashboardApp() {
  const initialParams = useMemo(() => new URLSearchParams(window.location.search), [])
  const initialWindowId = initialParams.get('windowId') ? Number(initialParams.get('windowId')) : undefined
  const initialTabId = initialParams.get('tabId') ? Number(initialParams.get('tabId')) : null
  const initialView = (initialParams.get('view') as MainTab) || 'headers'

  const { snapshot, setSnapshot, loading, error } = useEgoHeader({ windowId: initialWindowId })
  const [selectedWindowId, setSelectedWindowId] = useState<number | null>(initialWindowId ?? null)
  const [mainTab, setMainTab] = useState<MainTab>(initialView)
  const [editingAlias, setEditingAlias] = useState(false)
  const [aliasDraft, setAliasDraft] = useState('')
  const [openUrl, setOpenUrl] = useState('')
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' | 'warn' } | null>(null)

  // Save-as-preset inline form
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetNameDraft, setPresetNameDraft] = useState('')
  const [presetColorDraft, setPresetColorDraft] = useState<string>(LANE_COLORS[0].hex)

  // Import preview state
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportFormat, setExportFormat] = useState<ExportFormat>('egoheader')
  const [exportId, setExportId] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)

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
  const displayAlias =
    binding?.alias || (selectedSpace ? `Space ${selectedSpace.windowId.toString().slice(-2)}` : '未选择 Space')
  const lastUndo = selectedSpace && snapshot ? snapshot.lastUndoByWindow[selectedSpace.windowId] : null

  const editor = useRef<HeaderEditorHandle>(null)
  const applyPreset = async (presetId: string | null) => {
    if (!selectedSpace) return
    editor.current?.cancel()
    try {
      const next = await sendRuntimeMessage<ExtensionSnapshot>({
        type: 'APPLY_PRESET',
        windowId: selectedSpace.windowId,
        presetId,
      })
      setSnapshot(next)
      const installed = next.spaces.find((s) => s.windowId === selectedSpace.windowId)?.ruleInstalled
      setToast({
        msg: !presetId
          ? '已关闭当前 Space 的 Header 注入'
          : installed
            ? '已安装泳道规则'
            : '已选择预设，请配置有效域名和请求头',
        tone: presetId && !installed ? 'warn' : 'info',
      })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '操作失败', tone: 'error' })
    }
  }

  const patchBinding = async (
    patch: Partial<{
      alias: string
      paused: boolean
      headers: HeaderRow[]
      filter: DomainFilter
      color: string
      shortName: string
    }>
  ) => {
    if (!selectedSpace) return false
    try {
      const res = await sendRuntimeMessage<{ snapshot: ExtensionSnapshot }>({
        type: 'UPDATE_BINDING',
        windowId: selectedSpace.windowId,
        patch,
      })
      setSnapshot(res.snapshot)
      return true
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '保存失败', tone: 'error' })
      return false
    }
  }

  const handleSavePreset = async (overwriteId?: string) => {
    if (!binding || (await editor.current?.flush()) === false) return
    const latest = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'GET_SNAPSHOT', windowId: binding.windowId })
    const saved = latest.spaces.find((s) => s.windowId === binding.windowId)?.binding
    if (!saved) return
    const name = overwriteId
      ? snapshot?.presets.find((p) => p.id === overwriteId)?.name || presetNameDraft || 'PPE 预设'
      : presetNameDraft.trim() || `${displayAlias} 预设`
    try {
      const next = await sendRuntimeMessage<ExtensionSnapshot>({
        type: 'SAVE_PRESET',
        preset: {
          id: overwriteId,
          name,
          shortName: deriveShortName(name),
          color: overwriteId ? binding.color : presetColorDraft,
          headers: saved.headers,
          filter: saved.filter,
        },
      })
      setSnapshot(next)
      setSavingPreset(false)
      setPresetNameDraft('')
      setToast({ msg: overwriteId ? `已更新预设「${name}」` : `已存为新预设「${name}」`, tone: 'info' })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '保存预设失败', tone: 'error' })
    }
  }

  const handleDeletePreset = async (preset: Preset) => {
    const next = await sendRuntimeMessage<ExtensionSnapshot>({
      type: 'DELETE_PRESET',
      presetId: preset.id,
    })
    setSnapshot(next)
    setToast({ msg: `已删除预设「${preset.name}」`, tone: 'info' })
  }

  const handleExport = () => {
    if (!snapshot) return
    const selected = snapshot.presets.filter((p) => !exportId || p.id === exportId)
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

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const text = await file.text()
    setImportPreview(parseImportJson(text))
  }

  const confirmImport = async () => {
    if (!importPreview || importPreview.presets.length === 0) return
    const next = await sendRuntimeMessage<ExtensionSnapshot>({
      type: 'IMPORT_PRESETS',
      presets: importPreview.presets,
    })
    setSnapshot(next)
    setToast({ msg: `已导入 ${importPreview.presets.length} 个泳道预设`, tone: 'info' })
    setImportPreview(null)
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
      <div className="flex min-h-screen items-center justify-center text-[13px] text-slate-500">
        {error || '加载 EgoHeader 工作台...'}
      </div>
    )
  }

  const statusTone = !binding ? 'idle' : binding.paused ? 'paused' : selectedSpace?.ruleInstalled ? 'ok' : 'warn'
  const statusText = !binding
    ? '未绑定'
    : binding.paused
      ? '已暂停'
      : selectedSpace?.ruleInstalled
        ? `规则已生效 · ${selectedSpace.coveredTabCount} 标签`
        : '待配目标域名'

  return (
    <div className="mx-auto flex min-h-screen max-w-[1220px] gap-4 p-5">
      {/* Left Glass Sidebar: Spaces & Presets */}
      <aside className="glass-panel flex w-[276px] shrink-0 flex-col justify-between p-3.5">
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between px-1">
            <div>
              <div className="text-[16px] font-bold tracking-tight text-slate-900">EgoHeader</div>
              <div className="text-[11px] text-slate-500">ModHeader for Ego Lite</div>
            </div>
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] text-sky-700">
              v0.1
            </span>
          </div>

          {/* Open Spaces */}
          <div className="flex flex-col gap-1.5">
            <div className="px-1 text-[11px] font-medium text-slate-500">当前 Spaces ({snapshot.spaces.length})</div>
            {snapshot.spaces.map((s) => {
              const active = s.windowId === selectedSpace?.windowId
              const name = s.binding?.alias || `Space ${s.windowId.toString().slice(-2)}`
              return (
                <button
                  key={s.windowId}
                  type="button"
                  onClick={() => setSelectedWindowId(s.windowId)}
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
                      <div className="flex items-center gap-1 text-[12px] font-semibold text-slate-900">
                        <span className="truncate">{name}</span>
                        {s.agentAllowed && (
                          <span title="已授权 Agent 操作">
                            <Bot className="h-3 w-3 shrink-0 text-sky-600" />
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {s.tabCount} 标签 · {s.binding ? (s.binding.paused ? '已暂停' : s.binding.shortName) : '未绑定'}
                      </div>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>

          {/* Presets */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <Layers className="h-3 w-3" /> 泳道预设 ({snapshot.presets.length})
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="cursor-pointer border-0 bg-transparent p-1 text-slate-500 hover:text-sky-700"
                  title="导入 ModHeader / OpenModHeader / EgoHeader JSON"
                >
                  <Upload className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportId('')
                    setExporting((v) => !v)
                  }}
                  className="cursor-pointer border-0 bg-transparent p-1 text-slate-500 hover:text-sky-700"
                  title="导出预设 JSON"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => void handleImportFile(e)}
                />
              </div>
            </div>

            <div className="ego-scroll max-h-[240px] flex flex-col gap-1">
              {snapshot.presets.map((preset) => {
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
                      onClick={() => void applyPreset(preset.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left"
                      title="点击应用到当前选中的 Space"
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: preset.color }} />
                      <span className="truncate text-[12px] text-slate-800">{preset.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeletePreset(preset)}
                      className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 opacity-0 hover:text-rose-600 group-hover:opacity-100"
                      title="删除预设"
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
          onClick={() => setMainTab('agent')}
          className="mt-4 flex w-full cursor-pointer items-center justify-between rounded-xl border border-slate-200/80 bg-white/75 px-2.5 py-2 text-left text-[11px] hover:bg-white"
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
          <div className="flex items-center gap-2.5">
            <span
              className="h-3 w-3 rounded-full"
              style={{ background: binding && !binding.paused ? binding.color : '#94a3b8' }}
            />
            {editingAlias ? (
              <input
                autoFocus
                value={aliasDraft}
                onChange={(e) => setAliasDraft(e.target.value)}
                onBlur={() => {
                  setEditingAlias(false)
                  if (aliasDraft.trim() && aliasDraft.trim() !== displayAlias) {
                    void patchBinding({ alias: aliasDraft.trim() })
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setEditingAlias(false)
                    if (aliasDraft.trim() && aliasDraft.trim() !== displayAlias) {
                      void patchBinding({ alias: aliasDraft.trim() })
                    }
                  }
                }}
                className="ego-input text-[14px] font-semibold"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAliasDraft(displayAlias)
                  setEditingAlias(true)
                }}
                className="group flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0"
              >
                <span className="text-[16px] font-bold text-slate-900">{displayAlias}</span>
                <Pencil className="h-3.5 w-3.5 text-slate-400 opacity-0 group-hover:opacity-100" />
              </button>
            )}
            <StatusPill tone={statusTone} text={statusText} />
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
                onClick={() => setMainTab(id)}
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
            <select
              aria-label="导出格式"
              value={exportFormat}
              className="ego-input"
              onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
            >
              <option value="egoheader">EgoHeader</option>
              <option value="modheader">ModHeader V3</option>
              <option value="openmodheader">OpenModHeader</option>
            </select>
            <select
              aria-label="导出预设"
              className="ego-input"
              value={exportId}
              onChange={(e) => setExportId(e.target.value)}
            >
              <option value="">全部预设</option>
              {snapshot.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <span className="text-xs text-amber-800">导出文件包含原始请求头值，请妥善保管。</span>
            <button className="ego-btn" onClick={() => setExporting(false)}>
              取消
            </button>
            <button className="ego-btn ego-btn-primary" onClick={handleExport}>
              下载 JSON
            </button>
          </div>
        )}
        {/* Import preview banner */}
        {importPreview && (
          <div className="glass-card flex flex-col gap-2 border-sky-200 bg-sky-50/70 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-sky-900">
                导入预览（识别格式：{importPreview.sourceFormat}，共 {importPreview.presets.length} 个预设）
              </span>
              <div className="flex gap-1.5">
                <button type="button" className="ego-btn" onClick={() => setImportPreview(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="ego-btn ego-btn-primary"
                  disabled={importPreview.presets.length === 0}
                  onClick={() => void confirmImport()}
                >
                  确认导入为本地预设
                </button>
              </div>
            </div>
            {importPreview.warnings.length > 0 && (
              <ul className="m-0 pl-4 text-[11px] text-amber-800">
                {importPreview.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {mainTab === 'headers' && (
          <div className="flex flex-col gap-3">
            {/* Quick lane bar + controls */}
            <div className="glass-card flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void applyPreset(null)}
                  className={`cursor-pointer px-3 py-1 text-[12px] ${
                    !binding ? 'glass-pill-active' : 'glass-pill text-slate-600'
                  }`}
                >
                  关闭
                </button>
                {snapshot.presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void applyPreset(p.id)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 px-3 py-1 text-[12px] ${
                      binding?.presetId === p.id ? 'glass-pill-active' : 'glass-pill text-slate-700'
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ background: binding?.presetId === p.id ? '#ffffff' : p.color }}
                    />
                    {p.name}
                  </button>
                ))}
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
                    <RotateCcw className="h-3.5 w-3.5" /> 撤销
                  </button>
                )}
                {binding && (
                  <>
                    <button type="button" className="ego-btn" onClick={() => setSavingPreset((v) => !v)}>
                      <Save className="h-3.5 w-3.5" /> 存为预设
                    </button>
                    <GlassSwitch
                      checked={!binding.paused}
                      onChange={(enabled) => void patchBinding({ paused: !enabled })}
                      label="开关当前 Space 规则"
                    />
                  </>
                )}
              </div>
            </div>

            {savingPreset && binding && (
              <div className="glass-card flex flex-wrap items-center gap-2 p-3">
                <input
                  type="text"
                  value={presetNameDraft}
                  onChange={(e) => setPresetNameDraft(e.target.value)}
                  placeholder="新预设名称，如 PPE · 结算联调"
                  className="ego-input w-[220px]"
                />
                <div className="flex items-center gap-1">
                  {LANE_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => setPresetColorDraft(c.hex)}
                      className={`h-5 w-5 cursor-pointer rounded-full border-2 ${
                        presetColorDraft === c.hex ? 'border-slate-900 scale-110' : 'border-white'
                      }`}
                      style={{ background: c.hex }}
                      title={c.name}
                    />
                  ))}
                </div>
                <button type="button" className="ego-btn ego-btn-primary" onClick={() => void handleSavePreset()}>
                  <Plus className="h-3.5 w-3.5" /> 保存新预设
                </button>
                {binding.presetId && (
                  <button
                    type="button"
                    className="ego-btn"
                    onClick={() => void handleSavePreset(binding.presetId || undefined)}
                  >
                    覆盖当前关联预设
                  </button>
                )}
              </div>
            )}

            {/* Domain Filter Card */}
            <div className="glass-card p-3.5">
              <DomainBar
                filter={binding?.filter || { mode: 'domains', domains: [] }}
                tabId={selectedSpace?.activeTabId ?? null}
                onChange={(filter) => void patchBinding({ filter })}
              />
            </div>

            {/* Live Auto-Apply Header Table */}
            <div className="glass-card flex flex-col gap-2 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-slate-800">请求头（勾选与编辑自动即时生效）</span>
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
                isAllDomains={binding?.filter.mode === 'all'}
                onChange={(headers) => patchBinding({ headers })}
              />
            </div>

            {/* Controlled Open URL bar */}
            <div className="glass-card flex items-center gap-2 p-3">
              <ExternalLink className="h-4 w-4 shrink-0 text-sky-600" />
              <input
                type="text"
                value={openUrl}
                onChange={(e) => setOpenUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleControlledOpen()}
                placeholder="输入 URL，校验主文档规则后打开，未命中会停止导航"
                className="ego-input flex-1"
              />
              <button type="button" className="ego-btn ego-btn-primary" onClick={() => void handleControlledOpen()}>
                按此环境打开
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
