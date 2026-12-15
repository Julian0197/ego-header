import { Dropdown } from './Dropdown'
import { DomainBar } from './DomainBar'
import { Braces, Globe, ListFilter, ShieldCheck, X } from 'lucide-react'
import { useState, useEffect, useRef } from 'react'
import { makeId } from '../../shared/constants'
import { isSensitiveHeaderName, validateHeaderRow } from '../../shared/compiler'
import { CSP_HEADER, FILTER_TYPES, METHODS, RESOURCES } from '../../shared/traffic'
import type { DomainFilter, FilterRule, HeaderRow, SpaceSummary } from '../../shared/types'

const panes = [
  ['Filter', ListFilter],
  ['响应头', Braces],
  ['CSP', ShieldCheck],
] as const

export function TrafficControls({
  space,
  onChange,
}: {
  space: SpaceSummary
  onChange: (patch: { filter?: DomainFilter; responseHeaders?: HeaderRow[] }) => Promise<boolean>
}) {
  const [pane, setPane] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (pane) panel.current?.scrollIntoView?.({ block: 'nearest' })
  }, [pane, space.binding?.filter.rules?.length, space.binding?.responseHeaders?.length])
  const [type, setType] = useState<FilterRule['type']>('url')
  const [mode, setMode] = useState<FilterRule['mode']>('include')
  const [value, setValue] = useState('')
  const [header, setHeader] = useState('')
  const [content, setContent] = useState('')
  const [remove, setRemove] = useState(false)
  const [error, setError] = useState('')
  const filter: DomainFilter = space.binding?.filter ?? { mode: 'all', domains: [] }
  const rules = filter.rules ?? []
  const headers = space.binding?.responseHeaders ?? []
  const other = headers.filter((h) => h.name.toLowerCase() !== CSP_HEADER)
  const csp = headers.find((h) => h.name.toLowerCase() === CSP_HEADER)
  const [policy, setPolicy] = useState<string | null>(null)
  const choices = type === 'method' ? METHODS : type === 'resource' ? RESOURCES : null
  const options =
    choices?.map((v) => ({
      value: v,
      label: v === 'xmlhttprequest' ? 'Fetch / XHR' : v === 'main_frame' ? '页面主文档' : v,
    })) ??
    (type === 'tab'
      ? space.tabs.filter((t) => t.origin).map((t) => ({ value: String(t.id), label: t.title || t.origin! }))
      : null)
  const scoped = filter.mode === 'domains' && filter.domains.length > 0
  const currentHost = (() => {
    if (!space.activeTabOrigin) return null
    try {
      return new URL(space.activeTabOrigin).hostname.toLowerCase()
    } catch {
      return null
    }
  })()
  const showQuickScope =
    !scoped &&
    filter.mode === 'all' &&
    Boolean(currentHost) &&
    Boolean(space.binding?.headers?.some((h) => h.name.trim()))
  const saveFilters = (next: FilterRule[]) => onChange({ filter: { ...filter, rules: next } })
  const addFilter = async () => {
    const target = value.trim()
    if (!target) return
    if (rules.some((r) => r.type === type && r.mode === mode && r.value === target))
      return setError('这条过滤条件已存在')
    if (await saveFilters([...rules, { type, mode, value: target }])) setValue('')
  }
  const setResponse = async (name: string, text: string, del = false) => {
    const row: HeaderRow = {
      name: name.trim(),
      value: del ? '' : text.trim(),
      id: makeId('resp'),
      enabled: true,
      operation: del ? 'remove' : 'set',
    }
    const check = validateHeaderRow(row)
    if (!check.valid) return setError(check.reason ?? '请检查响应头')
    const next = headers.filter((h) => h.name.toLowerCase() !== row.name.toLowerCase())
    if (await onChange({ responseHeaders: [...next, row] })) {
      setError('')
      setHeader('')
      setContent('')
      setPolicy(null)
    }
  }
  const updatePolicy = () => {
    const parts = (policy ?? csp?.value ?? '')
      .split(/[;\n]/)
      .map((p) => p.trim())
      .filter(Boolean)
    if (!parts.length || parts.some((p) => !/^[a-zA-Z][\w-]*(\s|$)/.test(p)))
      return setError('请按每行一条填写 CSP 指令')
    void setResponse(CSP_HEADER, parts.join('; '))
  }
  const counts = [
    rules.length + (filter.mode === 'domains' ? filter.domains.length : 0),
    other.length,
    csp?.enabled ? 1 : 0,
  ]
  return (
    <div ref={panel} className="glass-card flex shrink-0 flex-col gap-2 p-2">
      <div className="flex gap-1.5">
        {panes.map(([label, Icon], i) => (
          <button
            type="button"
            key={label}
            aria-expanded={pane === label}
            onClick={() => {
              setPane(pane === label ? '' : label)
              setError('')
            }}
            className="ego-btn traffic-tab min-w-0 flex-1"
            aria-label={label}
          >
            <Icon size={14} />
            {label}
            {counts[i] > 0 && <span className="text-sky-700">{i === 2 ? '开' : counts[i]}</span>}
          </button>
        ))}
      </div>
      {showQuickScope && currentHost && (
        <div className="flex items-center justify-between gap-2 px-1 text-caption text-slate-600">
          <span className="inline-flex min-w-0 items-center gap-1 truncate">
            <Globe size={12} className="shrink-0 text-sky-600" />
            <span className="truncate">当前全部站点生效</span>
          </span>
          <button
            type="button"
            onClick={() => void onChange({ filter: { ...filter, mode: 'domains', domains: [currentHost] } })}
            className="ego-btn shrink-0 !px-2 !py-0.5 !text-caption text-sky-800"
            title={`将 Filter 一键收窄到 ${currentHost}（含子域），避免第三方跨域 CORS 预检失败`}
          >
            仅限 {currentHost}
          </button>
        </div>
      )}
      {pane === 'Filter' && (
        <>
          <DomainBar filter={filter} tabId={space.activeTabId} onChange={(filter) => void onChange({ filter })} />
          {rules.map((r, i) => (
            <div key={i} className="flex items-center gap-1 text-label">
              <span className={r.mode === 'include' ? 'text-sky-800' : 'text-rose-700'}>
                {r.mode === 'include' ? '包含' : '排除'} · {FILTER_TYPES[r.type]}
              </span>
              <span className="min-w-0 flex-1 truncate" title={r.value}>
                {r.type === 'tab' ? space.tabs.find((t) => String(t.id) === r.value)?.title || '标签已离开' : r.value}
              </span>
              <button
                title="删除条件"
                className="ego-btn !p-1"
                onClick={() => void saveFilters(rules.filter((_, j) => j !== i))}
              >
                <X size={13} />
              </button>
            </div>
          ))}
          <div className="flex gap-1.5">
            <Dropdown
              label="包含或排除"
              value={mode}
              onChange={(v) => setMode(v as FilterRule['mode'])}
              options={[
                { value: 'include', label: '包含' },
                { value: 'exclude', label: '排除' },
              ]}
            />
            <Dropdown
              label="过滤类型"
              className="flex-1"
              value={type}
              options={Object.entries(FILTER_TYPES).map(([value, label]) => ({ value, label }))}
              onChange={(v) => {
                setType(v as FilterRule['type'])
                setValue('')
                setError('')
              }}
            />
          </div>
          <div className="flex gap-1.5">
            {options ? (
              <Dropdown label="匹配值" className="flex-1" value={value} options={options} onChange={setValue} />
            ) : (
              <input
                className="ego-input min-w-0 flex-1"
                aria-label="匹配值"
                value={value}
                placeholder={type === 'url' ? '如 */api/*' : 'RE2，如 /api/v[12]/'}
                onChange={(e) => {
                  setValue(e.target.value)
                  setError('')
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void addFilter()
                }}
              />
            )}
            <button className="ego-btn" disabled={!value.trim()} onClick={() => void addFilter()}>
              添加条件
            </button>
          </div>
          <p className="text-caption text-slate-600">
            同类条件满足任一即可，不同类同时满足，排除优先。{type === 'tab' ? '标签条件仅限本次会话。' : ''}
          </p>
        </>
      )}
      {pane && pane !== 'Filter' && !scoped && (
        <p className="text-label text-amber-800">响应头和 CSP 需要指定网站。请先在 Filter 添加域名。</p>
      )}
      {pane === '响应头' && (
        <>
          {other.map((h) => (
            <div key={h.id} className="flex items-center gap-1 text-label">
              <button
                className="min-w-0 flex-1 cursor-pointer truncate text-left"
                onClick={() => {
                  setHeader(h.name)
                  setContent(h.value)
                  setRemove(h.operation === 'remove')
                }}
              >
                {!h.enabled && '已停用 · '}
                {h.name} · {h.operation === 'remove' ? '移除' : isSensitiveHeaderName(h.name) ? '••••' : h.value}
              </button>
              <button
                title="删除响应规则"
                className="ego-btn !p-1"
                onClick={() => void onChange({ responseHeaders: headers.filter((x) => x.id !== h.id) })}
              >
                <X size={13} />
              </button>
            </div>
          ))}
          <div className="flex gap-1.5">
            <Dropdown
              label="响应头操作"
              value={remove ? 'remove' : 'set'}
              onChange={(v) => setRemove(v === 'remove')}
              options={[
                { value: 'set', label: '设置' },
                { value: 'remove', label: '移除' },
              ]}
            />
            <input
              className="ego-input min-w-0 flex-1"
              placeholder="响应头名称"
              value={header}
              onChange={(e) => {
                setHeader(e.target.value)
                setError('')
              }}
            />
          </div>
          {!remove && (
            <input
              className="ego-input min-w-0"
              placeholder="响应头值"
              type={isSensitiveHeaderName(header) ? 'password' : 'text'}
              autoComplete="off"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          )}
          <button
            className="ego-btn self-end"
            disabled={!scoped || !header.trim() || (!remove && !content.trim())}
            onClick={() =>
              header.trim().toLowerCase() === CSP_HEADER
                ? setError('请使用 CSP 面板编辑策略')
                : void setResponse(header, content, remove)
            }
          >
            应用响应头
          </button>
        </>
      )}
      {pane === 'CSP' && (
        <>
          <p className="text-label text-slate-700">
            覆盖响应中的 Content-Security-Policy。每行一条指令，仅用于自己的测试站点。
          </p>
          <textarea
            aria-label="CSP 指令"
            rows={3}
            className="ego-input min-w-0"
            value={policy ?? csp?.value.split('; ').join('\n') ?? ''}
            placeholder={"default-src 'self'\nimg-src 'self' data:"}
            onChange={(e) => {
              setPolicy(e.target.value)
              setError('')
            }}
          />
          <div className="flex items-center justify-end gap-2">
            {csp && (
              <button
                className="ego-btn"
                onClick={async () => {
                  if (await onChange({ responseHeaders: other })) setPolicy(null)
                }}
              >
                恢复站点策略
              </button>
            )}
            <button
              className="ego-btn ego-btn-primary"
              disabled={!scoped || !(policy ?? csp?.value)?.trim()}
              onClick={updatePolicy}
            >
              应用 CSP
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-label text-rose-700">
          {error}
        </p>
      )}
    </div>
  )
}
