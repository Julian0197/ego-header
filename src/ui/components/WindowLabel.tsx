import { Dropdown } from './Dropdown'
import { Pencil } from 'lucide-react'
import { useState } from 'react'
import type { SpaceSummary, ExtensionSnapshot, WindowTerm } from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'
import { spaceLabel } from '../../shared/groups'

export function WindowLabel({
  space,
  spaces,
  currentId,
  term = 'Space',
  recentNames = [],
  onSelect,
  onSaved,
  onError,
}: {
  space: SpaceSummary
  spaces?: SpaceSummary[]
  currentId?: number | null
  term?: WindowTerm
  recentNames?: string[]
  onSelect?: (id: number) => void
  onSaved: (snapshot: ExtensionSnapshot) => void
  onError: (msg: string) => void
}) {
  const [edit, setEdit] = useState(false)
  const [name, setName] = useState('')
  const save = async (override?: string) => {
    const trimmed = (override ?? name).trim()
    setEdit(false)
    if (trimmed === (space.customName ?? '')) return
    if (/^\d+$/.test(trimmed)) return onError(`纯数字用于 ${term} ID，名称请加上文字`)
    try {
      onSaved(
        await sendRuntimeMessage<ExtensionSnapshot>({ type: 'RENAME_SPACE', windowId: space.windowId, name: trimmed })
      )
    } catch (e) {
      onError(e instanceof Error ? e.message : '命名失败')
    }
  }
  const usedByOther = new Set(
    (spaces ?? [])
      .filter((s) => s.windowId !== space.windowId && s.customName)
      .map((s) => s.customName!.toLowerCase())
  )
  const suggestions = recentNames.filter((n) => !usedByOther.has(n.toLowerCase()))
  const listId = `ego-window-names-${space.windowId}`
  if (edit)
    return (
      <div className="relative min-w-0 flex-1">
        <input
          autoFocus
          aria-label="窗口名称"
          list={suggestions.length ? listId : undefined}
          className="ego-input w-full min-w-0"
          maxLength={36}
          placeholder="输入名称，留空恢复 ID"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setEdit(false)
          }}
        />
        {suggestions.length > 0 && (
          <>
            <datalist id={listId}>
              {suggestions.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
            <div className="absolute top-full left-0 z-30 mt-1 flex max-w-[260px] flex-wrap gap-1 rounded-xl border border-slate-200 bg-white/95 p-1.5 shadow-md">
              {suggestions.slice(0, 5).map((item) => (
                <button
                  key={item}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    void save(item)
                  }}
                  className="cursor-pointer rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-caption text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800"
                >
                  {item}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    )
  const multi = spaces && spaces.length > 1
  const tip = spaceLabel(space, true, term)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {multi ? (
        <Dropdown
          label="切换窗口"
          plain
          className="max-w-full text-heading font-bold text-slate-900"
          value={String(space.windowId)}
          display={spaceLabel(space, false, term)}
          options={spaces.map((s) => ({
            value: String(s.windowId),
            label: (s.windowId === currentId ? '当前 · ' : '') + spaceLabel(s, true, term),
          }))}
          onChange={(id) => onSelect?.(Number(id))}
        />
      ) : (
        <span className="truncate text-heading font-bold text-slate-900" title={tip}>
          {spaceLabel(space, false, term)}
        </span>
      )}
      <button
        type="button"
        aria-label="重命名窗口"
        title={`为 ${term} 命名，授权后 Agent 可按名称操作。本次会话有效`}
        onClick={() => {
          setName(space.customName ?? '')
          setEdit(true)
        }}
        className="cursor-pointer rounded-md p-1.5 text-slate-600 hover:bg-sky-50 hover:text-sky-700"
      >
        <Pencil size={14} />
      </button>
    </div>
  )
}
