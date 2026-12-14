import { useState } from 'react'
import type { Preset, SpaceBinding } from '../../shared/types'
import { currentGroup } from '../headerGroups'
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

export function GroupPicker({
  binding,
  groups,
  onChange,
}: {
  binding: SpaceBinding | null
  groups: Preset[]
  onChange: (id: string | null) => void
}) {
  if (!groups.length) return null
  return (
    <Dropdown
      label="切换 Header 组"
      className="max-w-[205px] !py-1 !text-label"
      value={currentGroup(binding, groups)?.id ?? ''}
      options={[{ value: '', label: '默认组' }, ...groups.map((p) => ({ value: p.id, label: p.name }))]}
      onChange={(id) => onChange(id || null)}
    />
  )
}
