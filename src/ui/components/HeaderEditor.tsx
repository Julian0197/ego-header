import { ClipboardPaste, Eye, EyeOff, Plus, ShieldAlert, Trash2 } from 'lucide-react'
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { isSensitiveHeaderName, parseBulkHeadersText, validateHeaderRow } from '../../shared/compiler'
import { makeId } from '../../shared/constants'
import type { HeaderRow } from '../../shared/types'

export interface HeaderEditorHandle {
  flush: () => Promise<boolean>
  cancel: () => void
}

export function HeaderEditor({
  ref,
  headers,
  onChange,
  compact = false,
  isAllDomains = false,
}: {
  headers: HeaderRow[]
  ref?: Ref<HeaderEditorHandle>
  onChange: (next: HeaderRow[]) => Promise<boolean>
  compact?: boolean
  isAllDomains?: boolean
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
    const next = draft.map((row) => (row.id === id ? { ...row, ...patch } : row))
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
      commit([...draft, ...parsed], true)
    }
    setBulkText('')
    setShowBulk(false)
  }

  const hasSensitiveOnAll = isAllDomains && draft.some((h) => h.enabled && isSensitiveHeaderName(h.name))

  return (
    <div className="flex flex-col gap-1.5">
      {hasSensitiveOnAll && (
        <div className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/90 px-2 py-1 text-[11px] text-amber-800">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>当前对「全部站点」启用了敏感头（如 Authorization/Cookie），建议限定目标域名。</span>
        </div>
      )}

      {draft.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300/80 bg-white/50 px-3 py-4 text-center text-[12px] text-slate-500">
          暂无 Header，点下方「+ 添加」或批量粘贴 <code className="rounded bg-slate-100 px-1">x-tt-env: ppe_a</code>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          {draft.map((row) => {
            const check = row.name.trim() ? validateHeaderRow(row) : { valid: true }
            const sensitive = isSensitiveHeaderName(row.name)
            const masked = sensitive && !revealedIds[row.id]
            return (
              <div
                key={row.id}
                className={`group flex items-center gap-1.5 rounded-xl border px-2 transition-colors ${
                  compact ? 'h-[36px]' : 'h-[40px]'
                } ${
                  !check.valid
                    ? 'border-rose-300 bg-rose-50/60'
                    : row.enabled
                      ? 'border-slate-200/90 bg-white/90'
                      : 'border-slate-200/50 bg-white/45 opacity-65'
                }`}
                title={!check.valid ? check.reason : undefined}
              >
                <input
                  type="checkbox"
                  className="ego-checkbox"
                  checked={row.enabled}
                  onChange={(e) => updateRow(row.id, { enabled: e.target.checked }, true)}
                  aria-label={`启用 ${row.name || 'Header'}`}
                />

                {!compact && (
                  <button
                    type="button"
                    onClick={() => updateRow(row.id, { operation: row.operation === 'set' ? 'remove' : 'set' }, true)}
                    className={`shrink-0 cursor-pointer rounded-md border px-1.5 py-0.5 text-[10px] ${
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
                  placeholder="Header Name"
                  onChange={(e) => updateRow(row.id, { name: e.target.value })}
                  className={`min-w-0 bg-transparent text-[12px] text-slate-900 outline-none placeholder:text-slate-400 ${
                    compact ? 'w-[38%]' : 'w-[34%]'
                  }`}
                />

                <span className="text-slate-300">:</span>

                {row.operation === 'remove' ? (
                  <span className="flex-1 text-[11px] text-rose-500">移除该请求头</span>
                ) : (
                  <input
                    type={masked ? 'password' : 'text'}
                    value={row.value}
                    placeholder="Value"
                    onChange={(e) => updateRow(row.id, { value: e.target.value })}
                    className="min-w-0 flex-1 bg-transparent text-[12px] text-slate-700 outline-none placeholder:text-slate-400"
                  />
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

      <div className="flex items-center gap-1.5 pt-0.5">
        <button type="button" className="ego-btn" onClick={addRow}>
          <Plus className="h-3.5 w-3.5" /> 添加 Header
        </button>
        <button type="button" className="ego-btn" onClick={() => setShowBulk((v) => !v)}>
          <ClipboardPaste className="h-3.5 w-3.5" /> 批量粘贴
        </button>
      </div>
    </div>
  )
}
