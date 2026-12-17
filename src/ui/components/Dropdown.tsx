import { Check, ChevronDown, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'

type Option = { value: string; label: string; deletable?: boolean }

export function Dropdown({
  label,
  value,
  options,
  onChange,
  onDelete,
  display,
  placeholder = '请选择',
  className = '',
  plain = false,
}: {
  label: string
  value: string
  options: Option[]
  onChange: (value: string) => void
  onDelete?: (option: Option) => void | Promise<void>
  display?: string
  placeholder?: string
  className?: string
  plain?: boolean
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<CSSProperties | null>(null)
  const [index, setIndex] = useState(0)
  const [confirmValue, setConfirmValue] = useState<string | null>(null)
  const selected = options.findIndex((o) => o.value === value)
  const title = options[selected]?.label ?? placeholder
  const close = () => {
    setPosition(null)
    setConfirmValue(null)
  }
  const open = () => {
    const rect = trigger.current!.getBoundingClientRect()
    const width = Math.min(innerWidth - 16, Math.max(rect.width, plain ? 320 : 232))
    const above = innerHeight - rect.bottom < 200 && rect.top > innerHeight - rect.bottom
    setIndex(Math.max(0, selected))
    setConfirmValue(null)
    setPosition({
      width,
      left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)),
      maxHeight: Math.min(260, (above ? rect.top : innerHeight - rect.bottom) - 14),
      ...(above ? { bottom: innerHeight - rect.top + 5 } : { top: rect.bottom + 5 }),
    })
  }
  const choose = (i: number) => {
    close()
    trigger.current?.focus()
    if (options[i] && i !== selected) onChange(options[i].value)
  }
  useEffect(() => {
    if (!position) return
    const dismiss = (e: Event) => {
      if (!(e.target instanceof Node) || (!menu.current?.contains(e.target) && !trigger.current?.contains(e.target)))
        close()
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [position])
  useEffect(() => {
    if (position) menu.current?.children[index]?.scrollIntoView?.({ block: 'nearest' })
  }, [index, position])
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        title={title}
        role="combobox"
        aria-expanded={!!position}
        aria-controls={position ? id : undefined}
        aria-activedescendant={position ? id + '-' + index : undefined}
        disabled={!options.length}
        className={'ego-dropdown ' + (plain ? '' : 'ego-input ') + className}
        onClick={() => (position ? close() : open())}
        onBlur={() => close()}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && position) {
            e.preventDefault()
            e.stopPropagation()
            close()
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(e.key)) return
          e.preventDefault()
          if (!position) return open()
          if (e.key === 'Enter' || e.key === ' ') return choose(index)
          if (e.key === 'Home') return setIndex(0)
          if (e.key === 'End') return setIndex(options.length - 1)
          setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
        }}
      >
        <span className="truncate">{display ?? title}</span>
        <ChevronDown size={15} className="shrink-0 text-slate-600" />
      </button>
      {position &&
        createPortal(
          <div
            ref={menu}
            id={id}
            aria-label={label}
            role="listbox"
            style={position}
            className="ego-menu ego-scroll"
            onMouseDown={(e) => e.preventDefault()}
          >
            {options.map((option, i) => (
              <div
                key={option.value}
                id={id + '-' + i}
                role="option"
                aria-selected={i === selected}
                data-active={i === index}
                onPointerMove={() => setIndex(i)}
                onClick={() => choose(i)}
              >
                <span className="min-w-0 flex-1 wrap-anywhere">{option.label}</span>
                {i === selected && confirmValue !== option.value && <Check size={15} className="shrink-0 text-sky-700" />}
                {option.deletable && onDelete && (
                  confirmValue === option.value ? (
                    <button
                      type="button"
                      aria-label={`确认删除 ${option.label}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmValue(null)
                        void onDelete(option)
                      }}
                      className="shrink-0 cursor-pointer rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-caption font-medium text-rose-700 hover:bg-rose-100"
                    >
                      删除
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={`删除组 ${option.label}`}
                      title={`删除组「${option.label}」`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmValue(option.value)
                      }}
                      className="shrink-0 cursor-pointer rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 size={13} />
                    </button>
                  )
                )}
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  )
}
