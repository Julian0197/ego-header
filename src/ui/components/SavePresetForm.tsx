import { useState, type RefObject } from 'react'
import { isSensitiveHeaderName } from '../../shared/compiler'
import { LANE_COLORS, deriveShortName } from '../../shared/constants'
import { findMatchingGroup, findSimilarHeaderGroup } from '../../shared/groups'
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
  groups = [],
  editor,
  onSaved,
  onReuse,
  onCancel,
  term = 'Space',
}: {
  binding: SpaceBinding
  preset?: Preset
  groups?: Preset[]
  editor: RefObject<HeaderEditorHandle | null>
  onSaved: (next: ExtensionSnapshot, message: string) => void
  onReuse?: (existing: Preset) => Promise<void> | void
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
  const duplicate = !updating
    ? findMatchingGroup(groups, binding.headers, binding.filter, binding.responseHeaders ?? [], preset?.id)
    : undefined
  const similar =
    !updating && !duplicate ? findSimilarHeaderGroup(groups, binding.headers, preset?.id) : undefined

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
      {duplicate && onReuse && (
        <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/85 px-2.5 py-1.5 text-caption text-sky-900">
          <span className="min-w-0 truncate">
            已有相同配置的组「<strong>{duplicate.name}</strong>」
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={() => void onReuse(duplicate)}
            className="ego-btn shrink-0 !border-sky-300 !bg-white !px-2 !py-0.5 !text-caption text-sky-800"
          >
            直接复用
          </button>
        </div>
      )}
      {similar && onReuse && (
        <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/85 px-2.5 py-1.5 text-caption text-amber-900">
          <span className="min-w-0 truncate">
            组「<strong>{similar.name}</strong>」请求头相同（Filter 范围不同）
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={() => void onReuse(similar)}
            className="ego-btn shrink-0 !border-amber-300 !bg-white !px-2 !py-0.5 !text-caption text-amber-900"
          >
            改用该组
          </button>
        </div>
      )}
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
