import { useState, type RefObject } from 'react'
import { isSensitiveHeaderName } from '../../shared/compiler'
import { LANE_COLORS, deriveShortName } from '../../shared/constants'
import type { ExtensionSnapshot, Preset, SpaceBinding, WindowTerm } from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'
import type { HeaderEditorHandle } from './HeaderEditor'

export function GroupColors({ color, onChange }: { color: string; onChange: (value: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      {LANE_COLORS.map((c) => (
        <button
          key={c.hex}
          type="button"
          onClick={() => onChange(c.hex)}
          className={`h-5 w-5 cursor-pointer rounded-full border-2 ${color === c.hex ? 'border-slate-900 scale-110' : 'border-white'}`}
          style={{ background: c.hex }}
          title={c.name}
          aria-label={c.name}
          aria-pressed={color === c.hex}
        />
      ))}
    </div>
  )
}

export function SavePresetForm({
  binding,
  preset,
  editor,
  onSaved,
  onCancel,
  term = 'Space',
}: {
  binding: SpaceBinding
  preset?: Preset
  editor: RefObject<HeaderEditorHandle | null>
  onSaved: (next: ExtensionSnapshot, message: string) => void
  onCancel: () => void
  term?: WindowTerm
}) {
  const [name, setName] = useState(preset?.name ?? '')
  const updating = preset && name.trim() === preset.name
  const [color, setColor] = useState(binding.color)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const hasSensitive = [...binding.headers, ...(binding.responseHeaders ?? [])].some((h) =>
    isSensitiveHeaderName(h.name)
  )

  const save = async (overwrite?: Preset) => {
    const title = overwrite?.name ?? name.trim()
    if (!title || saving) return
    setSaving(true)
    try {
      if ((await editor.current?.flush()) === false) return
      const latest = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'GET_SNAPSHOT', windowId: binding.windowId })
      const saved = latest.spaces.find((s) => s.windowId === binding.windowId)?.binding
      if (!saved || saved.presetId !== binding.presetId) throw new Error('当前窗口已切换到其他组，请重新保存')
      const next = await sendRuntimeMessage<ExtensionSnapshot>({
        type: 'SAVE_PRESET',
        preset: {
          id: overwrite?.id,
          name: title,
          shortName: overwrite?.shortName ?? deriveShortName(title),
          color: overwrite?.color ?? color,
          headers: saved.headers,
          responseHeaders: saved.responseHeaders,
          filter: saved.filter,
        },
      })
      onSaved(next, (overwrite ? '已更新「' : '已保存「') + title + '」')
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="glass-card flex flex-wrap items-center gap-2 p-3"
      onSubmit={(e) => {
        e.preventDefault()
        void save(updating ? preset : undefined)
      }}
    >
      <p className="w-full text-label text-slate-700">
        {preset ? '保留组名可更新当前组，改名可另存为新组。' : `保存到本机后，可在其他 ${term} 或重启后复用这组 Header。`}
        {hasSensitive && <span className="block text-amber-800">敏感值也会以明文保存，包括未勾选的行。</span>}
      </p>
      <input
        autoFocus
        aria-label="组名称"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="新组名称，如结算联调"
        className="ego-input min-w-0 flex-1 basis-[160px]"
      />
      {!updating && <GroupColors color={color} onChange={setColor} />}
      <button type="submit" disabled={!name.trim() || saving} className="ego-btn ego-btn-primary">
        {updating ? '更新当前组' : preset ? '另存为新组' : '保存新组'}
      </button>
      <button type="button" className="ego-btn" onClick={onCancel}>
        取消
      </button>
      {error && (
        <p role="alert" className="w-full text-label text-rose-700">
          {error}
        </p>
      )}
    </form>
  )
}
