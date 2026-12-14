import { Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { parseImportJson, type ImportPreview } from '../../shared/import-export'
import type { ExtensionSnapshot } from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'

const formats = { egoheader: 'EgoHeader', modheader: 'ModHeader V3', openmodheader: 'OpenModHeader', unknown: '' }

export function ImportDialog({
  onImported,
  onCancel,
}: {
  onImported: (next: ExtensionSnapshot, count: number) => void
  onCancel: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  const inspect = (raw: string) => {
    const result = parseImportJson(raw)
    if (!result.presets.length) {
      setError(result.warnings.join('；'))
      return
    }
    setError('')
    setPreview(result)
  }

  const readFile = async (file: File) => {
    setBusy(true)
    setText('')
    try {
      inspect(await file.text())
    } catch {
      setError('无法读取文件，请重新选择或粘贴 JSON')
    } finally {
      setBusy(false)
    }
  }

  const confirm = async () => {
    if (!preview || busy) return
    setBusy(true)
    try {
      const next = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'IMPORT_PRESETS', presets: preview.presets })
      onImported(next, preview.presets.length)
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="import-title"
      onCancel={onCancel}
      className="m-auto w-[490px] rounded-2xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-900/25"
    >
      <div className="flex flex-col gap-3 text-body text-slate-800">
        <h2 id="import-title" className="text-title font-semibold">
          {preview ? '导入预览 · ' + formats[preview.sourceFormat] : '导入配置'}
        </h2>
        {preview ? (
          <>
            <p>将新增 {preview.presets.length} 组 Header，当前窗口的规则保持不变。</p>
            <ul className="ego-scroll max-h-[260px] space-y-2">
              {preview.presets.map((p) => (
                <li key={p.id} className="rounded-xl bg-slate-50 px-3 py-2 break-all">
                  <div className="flex items-center justify-between gap-3">
                    <strong>{p.name}</strong>
                    <span className="shrink-0 text-label">
                      请求头勾选 {p.headers.filter((h) => h.enabled).length}/{p.headers.length}
                      {!!p.responseHeaders?.length && ' · 响应头 ' + p.responseHeaders.length}
                    </span>
                  </div>
                  <div className="mt-1 text-label text-slate-600">
                    {p.filter.mode === 'all' ? '全部站点' : p.filter.domains.join('、') || '未启用'}
                    {!!p.filter.rules?.length && ' · 另有 ' + p.filter.rules.length + ' 条过滤条件'}
                  </div>
                </li>
              ))}
            </ul>
            {preview.warnings.map((w, i) => (
              <p key={i} className="break-words text-amber-800">
                {w}
              </p>
            ))}
            <p className="text-label text-slate-600">确认后将保存所有头的原始值，包括未勾选的行。</p>
          </>
        ) : (
          <>
            <p className="text-slate-600">
              支持 ModHeader V3、OpenModHeader 和 EgoHeader。Cookie 规则和 URL 重定向会跳过。
            </p>
            <button
              type="button"
              className="ego-btn self-start"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" /> 选择 JSON 文件
            </button>
            <input
              type="file"
              hidden
              ref={fileInput}
              accept="application/json,.json"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void readFile(file)
              }}
            />
            <textarea
              rows={5}
              spellCheck={false}
              autoComplete="off"
              aria-label="粘贴 JSON"
              className="ego-input w-full resize-y"
              value={text}
              disabled={busy}
              onChange={(e) => {
                setText(e.target.value)
                setError('')
              }}
              placeholder="或在这里粘贴导出的 JSON"
            />
          </>
        )}
        {error && (
          <p role="alert" className="break-words text-rose-700">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          {preview && (
            <button
              className="ego-btn mr-auto"
              disabled={busy}
              onClick={() => {
                setPreview(null)
                setError('')
              }}
            >
              {text ? '返回修改' : '重新选择'}
            </button>
          )}
          <button className="ego-btn" disabled={busy} onClick={onCancel}>
            取消
          </button>
          {preview ? (
            <button className="ego-btn ego-btn-primary" disabled={busy} onClick={() => void confirm()}>
              确认导入
            </button>
          ) : (
            <button className="ego-btn ego-btn-primary" disabled={busy || !text.trim()} onClick={() => inspect(text)}>
              预览
            </button>
          )}
        </div>
      </div>
    </dialog>
  )
}
