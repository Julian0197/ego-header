import { Globe, Plus, Radar, X } from 'lucide-react'
import { useState } from 'react'
import type { DomainFilter } from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'

export function DomainBar({
  filter,
  tabId,
  onChange,
  compact = false,
}: {
  filter: DomainFilter
  tabId: number | null
  onChange: (next: DomainFilter) => void
  compact?: boolean
}) {
  const [input, setInput] = useState('')
  const [sniffed, setSniffed] = useState<string[]>([])
  const [sniffing, setSniffing] = useState(false)

  const addDomainsFromInput = () => {
    const items = input
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (items.length === 0) return
    const nextDomains = Array.from(new Set([...filter.domains, ...items]))
    onChange({ mode: 'domains', domains: nextDomains })
    setInput('')
  }

  const toggleDomain = (domain: string) => {
    const exists = filter.domains.includes(domain)
    const nextDomains = exists
      ? filter.domains.filter((d) => d !== domain)
      : [...filter.domains, domain]
    onChange({ mode: 'domains', domains: nextDomains })
  }

  const handleSniff = async () => {
    if (!tabId) return
    setSniffing(true)
    try {
      const domains = await sendRuntimeMessage<string[]>({ type: 'SNIFF_PAGE_DOMAINS', tabId })
      setSniffed(domains)
    } catch {
      setSniffed([])
    } finally {
      setSniffing(false)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-600">
          <Globe className="h-3.5 w-3.5 text-sky-600" />
          生效范围
        </span>
        <div className="flex items-center gap-2">
          {tabId !== null && (
            <button
              type="button"
              onClick={handleSniff}
              disabled={sniffing}
              className="ego-btn !px-2 !py-0.5 !text-[11px]"
              title="自动列出当前标签实际请求过的域名，点一下就能加入"
            >
              <Radar className="h-3 w-3 text-sky-600" />
              {sniffing ? '嗅探中...' : '嗅探当前页域名'}
            </button>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-600">
            <input
              type="checkbox"
              className="ego-checkbox !h-3.5 !w-3.5"
              checked={filter.mode === 'all'}
              onChange={(e) =>
                onChange({
                  mode: e.target.checked ? 'all' : 'domains',
                  domains: filter.domains,
                })
              }
            />
            全部站点
          </label>
        </div>
      </div>

      {filter.mode === 'all' ? (
        <div className="rounded-lg border border-amber-200/80 bg-amber-50/70 px-2 py-1 text-[11px] text-amber-800">
          对当前 Space 所有 HTTP(S) 请求生效（注意：自定义头可能触发第三方跨域 CORS 预检）
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1">
            {filter.domains.map((d) => (
              <span
                key={d}
                className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50/90 px-2 py-0.5 text-[11px] text-sky-900"
              >
                {d}
                <button
                  type="button"
                  onClick={() => toggleDomain(d)}
                  className="cursor-pointer border-0 bg-transparent p-0 text-sky-600 hover:text-rose-600"
                  aria-label={`移除 ${d}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            {filter.domains.length === 0 && (
              <span className="text-[11px] text-amber-700">
                请至少加一个域名（如 bytedance.net），或勾选「全部站点」
              </span>
            )}
          </div>

          <div className="flex gap-1.5">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addDomainsFromInput()
                }
              }}
              placeholder={compact ? '输入域名回车，如 bytedance.net' : '输入主域（自动含子域）或精确前缀，如 bytedance.net / localhost:3000'}
              className="ego-input flex-1"
            />
            <button type="button" className="ego-btn" onClick={addDomainsFromInput}>
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {sniffed.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200/80 bg-white/60 p-1.5">
              <span className="text-[10px] text-slate-500">当前页请求域（点击勾选）：</span>
              {sniffed.map((host) => {
                const selected = filter.domains.includes(host)
                return (
                  <button
                    key={host}
                    type="button"
                    onClick={() => toggleDomain(host)}
                    className={`cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                      selected
                        ? 'border-sky-500 bg-sky-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300'
                    }`}
                  >
                    {selected ? '✓ ' : '+ '}
                    {host}
                  </button>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
