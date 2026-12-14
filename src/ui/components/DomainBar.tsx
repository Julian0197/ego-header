import { Globe, Plus, Radar, X } from 'lucide-react'
import { useState } from 'react'
import type { DomainFilter } from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'

export function DomainBar({
  filter,
  tabId,
  onChange,
}: {
  filter: DomainFilter
  tabId: number | null
  onChange: (next: DomainFilter) => void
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
    const nextDomains = Array.from(new Set([...(filter.mode === 'all' ? [] : filter.domains), ...items]))
    onChange({ ...filter, mode: 'domains', domains: nextDomains })
    setInput('')
  }

  const toggleDomain = (domain: string) => {
    const domains = filter.mode === 'all' ? [] : filter.domains
    const exists = domains.includes(domain)
    const nextDomains = exists ? domains.filter((d) => d !== domain) : [...domains, domain]
    onChange({ ...filter, mode: 'domains', domains: nextDomains })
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
        <span className="inline-flex items-center gap-1 text-caption text-slate-600">
          <Globe className="h-3.5 w-3.5 text-sky-600" />
          域名过滤
        </span>
        <div className="flex items-center gap-2">
          {tabId !== null && (
            <button
              type="button"
              onClick={handleSniff}
              disabled={sniffing}
              className="ego-btn !px-2 !py-0.5 !text-caption"
              title="自动列出当前标签实际请求过的域名，点一下就能加入"
            >
              <Radar className="h-3 w-3 text-sky-600" />
              {sniffing ? '嗅探中...' : '嗅探当前页域名'}
            </button>
          )}
          {filter.mode === 'domains' && (
            <button
              className="ego-btn !py-0.5 !text-caption"
              type="button"
              onClick={() => onChange({ ...filter, mode: 'all', domains: [] })}
            >
              不限域名
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {filter.mode === 'domains' &&
          filter.domains.map((d) => (
            <span
              key={d}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-sky-200 bg-sky-50/90 px-2 py-0.5 text-caption text-sky-900"
            >
              <span className="truncate" title={d}>
                {d}
              </span>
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
        {filter.mode === 'domains' && !filter.domains.length && (
          <span className="text-caption text-amber-700">未选域名，不会发送请求头。添加域名或点「不限域名」。</span>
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
          placeholder={filter.mode === 'all' ? '不限域名，输入域名后回车可缩小范围' : '添加域名，如 example.test'}
          className="ego-input min-w-0 flex-1"
        />
        <button type="button" className="ego-btn" onClick={addDomainsFromInput}>
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {sniffed.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200/80 bg-white/60 p-1.5">
          <span className="text-micro text-slate-500">当前页请求域（点击勾选）：</span>
          {sniffed.map((host) => {
            const selected = filter.mode === 'domains' && filter.domains.includes(host)
            return (
              <button
                key={host}
                type="button"
                onClick={() => toggleDomain(host)}
                className={`cursor-pointer rounded-full border px-2 py-0.5 text-caption transition-colors ${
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
    </div>
  )
}
