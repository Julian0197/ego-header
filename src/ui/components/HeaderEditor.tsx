import { ClipboardPaste, Eye, EyeOff, Plus, Save, ShieldAlert, Trash2, Upload } from 'lucide-react'
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { isSensitiveHeaderName, parseBulkHeadersText, validateHeaderRow } from '../../shared/compiler'
import { makeId } from '../../shared/constants'
import type { HeaderRow, WindowTerm } from '../../shared/types'

export interface HeaderEditorHandle {
  flush: () => Promise<boolean>
  cancel: () => void
}

export function HeaderEditor({
  ref,
  headers,
  onChange,
  onImport,
  onSavePreset,
  saveLabel = '保存为组',
  compact = false,
  isAllDomains = false,
  term = 'Space',
  valueHistory = {},
}: {
  headers: HeaderRow[]
  ref?: Ref<HeaderEditorHandle>
  onChange: (next: HeaderRow[]) => Promise<boolean>
  onImport?: () => void
  onSavePreset?: () => void
  saveLabel?: string
  compact?: boolean
  isAllDomains?: boolean
  term?: WindowTerm
  valueHistory?: Record<string, string[]>
}) {
  const [draft, setDraft] = useState<HeaderRow[]>(headers)
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({})
  const [showBulk, setShowBulk] = useState(false)
  const [bulkText, setBulkText] = useState('')
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const lastSubmitted = useRef<string | null>(null)
  const pending = useRef<HeaderRow[] | null>(null)
  const saving = useRef<Promise<boolean>>(Promise.resolve(true))

  const cancel = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    pending.current = null
  }
  const flush = () => {
    const next = pending.current
    cancel()
    if (next) {
      lastSubmitted.current = JSON.stringify(next)
      saving.current = onChange(next)
    }
    return saving.current
  }
  useImperativeHandle(ref, () => ({
    flush,
    cancel: () => {
      cancel()
      setDraft(headers)
    },
  }))
  const signature = JSON.stringify(headers)
  useEffect(() => cancel, [])
  useEffect(() => {
    // A toolbar popup can disappear before the debounce timer fires.
    const savePending = () => void flush()
    window.addEventListener('pagehide', savePending)
    return () => window.removeEventListener('pagehide', savePending)
  }, [onChange])
  useEffect(() => {
    if (pending.current && lastSubmitted.current === signature) return
    cancel()
    setDraft(headers)
    setRevealedIds({})
    saving.current = Promise.resolve(true)
  }, [signature])

  const commit = (next: HeaderRow[], immediate = false) => {
    setDraft(next)
    cancel()
    pending.current = next
    if (immediate) void flush()
    else debounceRef.current = setTimeout(flush, 240)
  }

  const updateRow = (id: string, patch: Partial<HeaderRow>, immediate = false) => {
    const next = draft.map((row) => {
      if (row.id !== id) return row
      const updated = { ...row, ...patch }
      if (isAllDomains && patch.name && isSensitiveHeaderName(patch.name) && !isSensitiveHeaderName(row.name))
        updated.enabled = false
      return updated
    })
    commit(next, immediate)
  }

  const addRow = () => {
    const next: HeaderRow[] = [...draft, { id: makeId('h'), enabled: true, name: '', value: '', operation: 'set' }]
    commit(next, true)
  }

  const removeRow = (id: string) => {
    commit(
      draft.filter((r) => r.id !== id),
      true
    )
  }

  const handleBulkApply = () => {
    const parsed = parseBulkHeadersText(bulkText)
    if (parsed.length > 0) {
      commit(
        [
          ...draft,
          ...parsed.map((h) => (isAllDomains && isSensitiveHeaderName(h.name) ? { ...h, enabled: false } : h)),
        ],
        true
      )
    }
    setBulkText('')
    setShowBulk(false)
  }

  const empty = draft.length === 0
  const sensitiveRows = isAllDomains && draft.some((h) => isSensitiveHeaderName(h.name))
  const hasSensitiveOnAll = isAllDomains && draft.some((h) => h.enabled && isSensitiveHeaderName(h.name))

  return (
    <div className="flex flex-col gap-1.5">
      {sensitiveRows && (
        <div className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/90 px-2 py-1 text-caption text-amber-800">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>
            {hasSensitiveOnAll
              ? `敏感头可能发往此 ${term} 的所有网站。建议用 Filter 指定域名。`
              : '新增的敏感头默认不勾选。请先在 Filter 指定域名，再勾选需要的行。'}
          </span>
        </div>
      )}

      {!empty && (
        <div className="divide-y divide-slate-200/80 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {draft.map((row, rowIndex) => {
            const check = row.name.trim() ? validateHeaderRow(row) : { valid: true }
            const sensitive = isSensitiveHeaderName(row.name)
            const masked = sensitive && !revealedIds[row.id]
            return (
              <div
                key={row.id}
                className={`flex items-center gap-3 px-2.5 transition-colors ${compact ? 'h-[36px]' : 'h-[40px]'} ${
                  !check.valid
                    ? 'bg-rose-50 text-rose-800'
                    : row.enabled
                      ? 'text-slate-900 focus-within:bg-sky-50'
                      : 'bg-slate-50/60 text-slate-500 focus-within:bg-sky-50'
                }`}
                title={!check.valid ? check.reason : undefined}
              >
                <input
                  type="checkbox"
                  className="ego-checkbox"
                  checked={row.enabled}
                  onChange={(e) => updateRow(row.id, { enabled: e.target.checked }, true)}
                  aria-label={row.name ? '启用 ' + row.name : '启用第 ' + (rowIndex + 1) + ' 行'}
                />

                {!compact && (
                  <button
                    type="button"
                    onClick={() => updateRow(row.id, { operation: row.operation === 'set' ? 'remove' : 'set' }, true)}
                    className={`w-10 shrink-0 cursor-pointer rounded-md border py-0.5 text-micro ${
                      row.operation === 'remove'
                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                        : 'border-sky-200 bg-sky-50 text-sky-700'
                    }`}
                    title="点击切换 set / remove"
                  >
                    {row.operation === 'remove' ? 'DEL' : 'SET'}
                  </button>
                )}

                <input
                  type="text"
                  value={row.name}
                  title={row.name}
                  aria-label={`第 ${rowIndex + 1} 行请求头名称`}
                  placeholder="Header Name"
                  onChange={(e) => updateRow(row.id, { name: e.target.value })}
                  className={`min-w-0 shrink-0 border-r border-slate-200 bg-transparent pr-2 text-body outline-none placeholder:text-slate-400 focus:border-sky-300 ${
                    compact ? 'w-[28%]' : 'w-[32%]'
                  }`}
                />

                {row.operation === 'remove' ? (
                  <span className="flex-1 text-caption text-rose-500">移除该请求头</span>
                ) : (
                  (() => {
                    const keyLower = row.name.trim().toLowerCase()
                    const suggestions = !sensitive && keyLower ? valueHistory[keyLower] : undefined
                    const listId = suggestions?.length ? `ego-val-${row.id}` : undefined
                    return (
                      <>
                        <input
                          type={masked ? 'password' : 'text'}
                          value={row.value}
                          list={listId}
                          title={sensitive ? undefined : row.value}
                          aria-label={`第 ${rowIndex + 1} 行请求头值`}
                          placeholder="Value"
                          onChange={(e) => updateRow(row.id, { value: e.target.value })}
                          className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-slate-400"
                        />
                        {listId && suggestions && (
                          <datalist id={listId}>
                            {suggestions.map((val) => (
                              <option key={val} value={val} />
                            ))}
                          </datalist>
                        )}
                      </>
                    )
                  })()
                )}

                {sensitive && row.operation === 'set' && (
                  <button
                    type="button"
                    onClick={() => setRevealedIds((m) => ({ ...m, [row.id]: !m[row.id] }))}
                    className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 hover:text-slate-700"
                    title={masked ? '显示敏感值' : '隐藏敏感值'}
                  >
                    {masked ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => removeRow(row.id)}
                  className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 opacity-70 hover:text-rose-600 hover:opacity-100"
                  title="删除这一行"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )
          })}
        </div>
      )}

      {showBulk && (
        <div className="glass-card flex flex-col gap-1.5 p-2">
          <textarea
            autoFocus
            aria-label="批量粘贴请求头"
            rows={3}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'每行一条，例如：\nx-use-ppe: 1\nx-tt-env: ppe_settle_a'}
            className="ego-input w-full resize-none"
          />
          <div className="flex justify-end gap-1.5">
            <button type="button" className="ego-btn" onClick={() => setShowBulk(false)}>
              取消
            </button>
            <button type="button" className="ego-btn ego-btn-primary" onClick={handleBulkApply}>
              解析并添加
            </button>
          </div>
        </div>
      )}

      {!showBulk && (
        <div className={empty ? 'glass-card flex flex-col items-center gap-2.5 px-2 py-3' : ''}>
          {empty && <p className="text-body font-semibold text-slate-700">还没有请求头</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={empty ? 'ego-btn ego-btn-primary' : 'ego-btn'} onClick={addRow}>
              <Plus className="h-3.5 w-3.5" /> 添加 Header
            </button>
            <button type="button" className="ego-btn" onClick={() => setShowBulk((v) => !v)}>
              <ClipboardPaste className="h-3.5 w-3.5" /> 批量粘贴
            </button>
            {onImport && (
              <button type="button" className="ego-btn" onClick={onImport} title="从文件或粘贴的 JSON 导入配置">
                <Upload className="h-3.5 w-3.5" /> {empty && !onSavePreset ? '导入配置' : '导入'}
              </button>
            )}
            {onSavePreset && (
              <button
                type="button"
                className="ml-auto inline-flex cursor-pointer items-center gap-1 py-1 text-label text-sky-700 hover:text-sky-900"
                onClick={onSavePreset}
                title={`保存到本机，在其他 ${term} 或重启后复用`}
              >
                <Save className="h-3.5 w-3.5" /> {saveLabel}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
