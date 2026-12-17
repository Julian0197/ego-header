import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { LANE_COLORS } from '../../shared/constants'
import { GroupColors } from './SavePresetForm'
import type { Preset, SpaceBinding } from '../../shared/types'
import { currentGroup } from '../../shared/groups'
import { Dropdown } from './Dropdown'

export function HeaderToggle({
  checked,
  onChange,
}: {
  checked: boolean
  onChange: (enabled: boolean) => Promise<boolean | void>
}) {
  const [pending, setPending] = useState<boolean | null>(null)
  return (
    <label
      title="取消勾选保留所有内容，再次勾选即可恢复"
      className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-body text-slate-800"
    >
      <input
        type="checkbox"
        className="ego-checkbox"
        aria-label="启用 Header"
        checked={pending ?? checked}
        disabled={pending !== null}
        onChange={async (e) => {
          const next = e.target.checked
          setPending(next)
          try {
            await onChange(next)
          } finally {
            setPending(null)
          }
        }}
      />
      启用 Header
    </label>
  )
}

type CreateGroup = (name: string, color: string) => Promise<void>

export function GroupPicker({
  binding,
  groups,
  onChange,
  onCreate,
  onDelete,
}: {
  binding: SpaceBinding | null
  groups: Preset[]
  onChange: (id: string | null) => void
  onCreate: CreateGroup
  onDelete?: (preset: Preset) => Promise<void> | void
}) {
  const [creating, setCreating] = useState(false)
  return (
    <>
      {groups.length > 0 && (
        <Dropdown
          label="切换 Header 组"
          className="max-w-[205px] !py-1 !text-label"
          value={currentGroup(binding, groups)?.id ?? ''}
          options={[
            { value: 'create', label: '＋ 新建组' },
            { value: '', label: '默认组' },
            ...groups.map((p) => ({ value: p.id, label: p.name, deletable: Boolean(onDelete) })),
          ]}
          onChange={(id) => (id === 'create' ? setCreating(true) : onChange(id || null))}
          onDelete={
            onDelete
              ? (opt) => {
                  const found = groups.find((p) => p.id === opt.value)
                  if (found) void onDelete(found)
                }
              : undefined
          }
        />
      )}
      <button
        type="button"
        aria-label="新建组"
        title="新建空白组"
        className="ego-btn shrink-0 !px-1.5 !py-1 !text-label !text-sky-700"
        onClick={() => setCreating(true)}
      >
        <Plus size={15} />
        {!groups.length && '新建组'}
      </button>
      {creating && (
        <NewGroupDialog
          initialColor={LANE_COLORS.find((c) => c.hex !== binding?.color)?.hex ?? LANE_COLORS[0].hex}
          onCreate={onCreate}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  )
}

function NewGroupDialog({
  initialColor,
  onCreate,
  onClose,
}: {
  initialColor: string
  onCreate: CreateGroup
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [color, setColor] = useState(initialColor)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const submit = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      await onCreate(name, color)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败')
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="new-group-title"
      className="m-auto w-[370px] rounded-2xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-900/20"
      onCancel={(e) => (busy ? e.preventDefault() : onClose())}
    >
      <form
        className="flex flex-col gap-3 text-slate-800"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <h2 className="text-title font-semibold" id="new-group-title">
          新建组
        </h2>
        <p className="text-label text-slate-600">切换到空白组，原组的内容和勾选状态会保留。</p>
        <input
          autoFocus
          className="ego-input w-full"
          aria-label="组名称"
          placeholder="组名称，如回归测试"
          value={name}
          disabled={busy}
          onChange={(e) => {
            setName(e.target.value)
            setError('')
          }}
        />
        {error && (
          <p role="alert" className="text-label text-rose-700">
            {error}
          </p>
        )}
        <div className="flex items-center gap-3 text-label text-slate-600">
          组颜色
          <GroupColors color={color} onChange={setColor} />
        </div>
        <div className="mt-1 flex justify-end gap-2">
          <button type="button" className="ego-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="ego-btn ego-btn-primary" disabled={!name.trim() || busy}>
            创建并切换
          </button>
        </div>
      </form>
    </dialog>
  )
}
