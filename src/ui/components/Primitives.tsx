export function GlassSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full border transition-all disabled:cursor-not-allowed disabled:opacity-50"
      style={{
        background: checked ? 'var(--ego-accent)' : 'rgba(148, 163, 184, 0.32)',
        borderColor: checked ? 'rgba(2, 132, 199, 0.5)' : 'rgba(15, 23, 42, 0.12)',
      }}
    >
      <span
        className="inline-block h-[16px] w-[16px] rounded-full bg-white shadow-sm transition-transform"
        style={{
          transform: checked ? 'translateX(18px)' : 'translateX(2px)',
        }}
      />
    </button>
  )
}

export function StatusPill({ tone, text }: { tone: 'ok' | 'paused' | 'warn' | 'idle'; text: string }) {
  const styles = {
    ok: { bg: 'rgba(16, 185, 129, 0.13)', dot: '#059669', fg: '#065f46' },
    paused: { bg: 'rgba(100, 116, 139, 0.13)', dot: '#64748b', fg: '#334155' },
    warn: { bg: 'rgba(245, 158, 11, 0.15)', dot: '#d97706', fg: '#92400e' },
    idle: { bg: 'rgba(148, 163, 184, 0.14)', dot: '#94a3b8', fg: '#475569' },
  }[tone]

  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-caption"
      style={{ background: styles.bg, color: styles.fg }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: styles.dot }} />
      {text}
    </span>
  )
}

export function ToastBanner({
  message,
  tone = 'info',
  onClose,
}: {
  message: string | null
  tone?: 'info' | 'error' | 'warn'
  onClose?: () => void
}) {
  if (!message) return null
  const cls =
    tone === 'error'
      ? 'border-rose-200 bg-rose-50/95 text-rose-800'
      : tone === 'warn'
        ? 'border-amber-200 bg-amber-50/95 text-amber-800'
        : 'border-sky-200 bg-sky-50/95 text-sky-900'

  return (
    <div className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-caption ${cls}`}>
      <span className="line-clamp-2 break-all" title={message}>
        {message}
      </span>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          className="cursor-pointer border-0 bg-transparent text-current opacity-70 hover:opacity-100"
        >
          ×
        </button>
      )}
    </div>
  )
}
