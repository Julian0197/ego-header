import { isSensitiveHeaderName, parseDomainFilter } from './compiler'
import { LANE_COLORS, deriveShortName, makeId } from './constants'
import { checkFilter, CSP_HEADER, validateTraffic } from './traffic'
import type { DomainFilter, FilterRule, HeaderRow, Preset } from './types'

export interface ImportPreview {
  sourceFormat: 'egoheader' | 'modheader' | 'openmodheader' | 'unknown'
  presets: Preset[]
  warnings: string[]
}

export interface EgoHeaderExportPayload {
  format: 'egoheader'
  version: 1
  exportedAt: string
  presets: Preset[]
}

export type ExportFormat = 'egoheader' | 'modheader' | 'openmodheader'

// Both external formats support RE2. Restrict the conversion to patterns we can round-trip.
function domainRegex(domain: string) {
  const parsed = parseDomainFilter({ mode: 'domains', domains: [domain] })
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const host = parsed.requestDomains[0]
  if (host) return '^https?://(?:[^./:?#]+\\.)*' + escape(host) + '(?::[0-9]+)?/'
  const prefix = parsed.urlPrefixes[0]
  if (prefix?.startsWith('||')) return '^https?://(?:[^./:?#]+\\.)*' + escape(prefix.slice(2))
  if (prefix) return '^' + escape(prefix.slice(1))
  throw new Error('无效的导出域名')
}

export function exportPresetsPayload(presets: Preset[], format: ExportFormat = 'egoheader') {
  const exportedAt = new Date().toISOString()
  const advanced = presets.some((p) => p.filter.rules?.length || p.responseHeaders?.length)
  if (advanced) {
    if (format !== 'egoheader') throw new Error('高级过滤和响应规则请使用 EgoHeader 格式导出，避免丢失条件')
    // Old versions do not understand this envelope, so they cannot silently discard extra constraints.
    return { format, version: 2, exportedAt, profilesV2: presets }
  }
  if (format === 'egoheader') return { format, version: 1, exportedAt, presets } satisfies EgoHeaderExportPayload
  const open = format === 'openmodheader'
  const profiles = presets.map((p) => {
    if (p.filter.mode === 'domains' && !p.filter.domains.length)
      throw new Error(`「${p.name}」未配置域名，不能导出为全站规则`)
    if (!open && p.headers.some((h) => h.operation !== 'set'))
      throw new Error('ModHeader V3 不支持移除请求头，请改用 EgoHeader 或 OpenModHeader 格式')
    const filters = (p.filter.mode === 'all' ? [] : p.filter.domains).map((domain) => ({
      id: makeId('filter'),
      enabled: true,
      type: open ? 'urlRegex' : 'regex',
      mode: 'include',
      value: domainRegex(domain),
      egoHeaderDomain: domain,
    }))
    const common = { id: p.id, name: p.name, color: p.color, enabled: true, filters }
    if (open) return { ...common, requestHeaders: p.headers, responseHeaders: [], cookies: [], redirects: [] }
    return { ...common, paused: false, sections: { request: { enabled: true, rules: p.headers } } }
  })
  if (open)
    return {
      app: 'OpenModHeader',
      version: 3,
      exportedAt,
      profiles,
      containsCredentials: presets.some((p) => p.headers.some((h) => isSensitiveHeaderName(h.name))),
    }
  return { modheader: 2, exportedAt, profiles }
}

function normalizeColor(candidate: unknown, index: number): string {
  if (typeof candidate === 'string' && /^#[0-9a-f]{3,8}$/i.test(candidate.trim())) {
    return candidate.trim()
  }
  return LANE_COLORS[index % LANE_COLORS.length].hex
}

type Row = Record<string, unknown>
function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function externalFilter(filters: unknown): DomainFilter {
  if (filters === undefined || (Array.isArray(filters) && !filters.length)) return { mode: 'all', domains: [] }
  if (!Array.isArray(filters)) throw new Error('过滤器格式无效')
  const domains = new Set<string>()
  for (const f of filters) {
    if (!isRow(f)) throw new Error('过滤器格式无效')
    if (f.enabled === false) continue
    const val = String(f.value ?? '').trim()
    if (!val || (f.mode && f.mode !== 'include')) throw new Error('含排除或空过滤器')
    let domain: string | undefined
    if (f.type === 'domain' || f.type === 'requestDomain') domain = val.replace(/^\*\./, '')
    if (f.type === 'url' || f.type === 'urlFilter') {
      const wildcard = /^\*:\/\/\*\.([\w.-]+)\/\*$/.exec(val)
      if (wildcard) domain = wildcard[1]
      else if (/^https?:\/\/[^*]+\*?$/.test(val)) domain = val.replace(/\*$/, '')
    }
    if (f.type === 'urlContains') {
      const host = /^\|\|([\w.-]+)\^$/.exec(val)
      if (host) domain = host[1]
      else if (/^\|https?:\/\/[^/]+\//.test(val)) domain = val.slice(1)
    }
    if (
      (f.type === 'regex' || f.type === 'urlRegex') &&
      typeof f.egoHeaderDomain === 'string' &&
      val === domainRegex(f.egoHeaderDomain)
    )
      domain = f.egoHeaderDomain
    if (!domain || parseDomainFilter({ mode: 'domains', domains: [domain] }).warnings.length) {
      throw new Error(`无法等价转换过滤器 ${String(f.type)}`)
    }
    domains.add(domain)
  }
  if (!domains.size) throw new Error('缺少启用的域名过滤器')
  return { mode: 'domains', domains: [...domains] }
}

function portableRules(input: unknown): FilterRule[] {
  if (!Array.isArray(input)) throw new Error('过滤条件无效')
  return input.map((f) => {
    if (!isRow(f) || typeof f.value !== 'string' || typeof f.type !== 'string' || typeof f.mode !== 'string')
      throw new Error('过滤条件无效')
    const rule = { type: f.type, mode: f.mode, value: f.value } as FilterRule
    checkFilter(rule)
    if (rule.type === 'tab') throw new Error('标签页 ID 不能跨会话复用')
    return rule
  })
}

function modHeaderScope(raw: unknown): DomainFilter {
  if (!Array.isArray(raw) || !raw.length) return externalFilter(raw)
  const base: unknown[] = []
  const extra: unknown[] = []
  const urls: Row[] = []
  for (const f of raw) {
    if (!isRow(f)) throw new Error('过滤条件无效')
    if (f.enabled === false) continue
    if (f.type === 'resource' || f.type === 'method' || f.mode === 'exclude') extra.push(f)
    else if (f.type === 'url' || f.type === 'regex') urls.push(f)
    else base.push(f)
  }
  if (!urls.length && !extra.length && !base.length) throw new Error('缺少启用的过滤器')
  let filter: DomainFilter
  try {
    filter = externalFilter([...base, ...urls])
  } catch (err) {
    if (base.length || !urls.length) throw err
    // Keep the entire URL union intact. Never split it into domain AND path constraints.
    filter = { mode: 'all', domains: [] }
    extra.push(...urls)
  }
  if (extra.length) filter.rules = portableRules(extra)
  return filter
}

function parseHeaders(rows: unknown, enabled: boolean): HeaderRow[] {
  if (!Array.isArray(rows)) throw new Error('缺少请求头列表')
  return rows.map((h) => {
    if (!isRow(h) || typeof h.name !== 'string' || h.requiresCredential || h.value === null)
      throw new Error('请求头不完整或需要重新填写凭据')
    if (h.operation && h.operation !== 'set' && h.operation !== 'remove') throw new Error('不支持此请求头操作')
    return {
      id: makeId('h'),
      enabled: enabled && h.enabled !== false,
      name: h.name,
      value: String(h.value ?? ''),
      operation: h.operation === 'remove' ? 'remove' : 'set',
    }
  })
}

export function parseImportJson(rawText: string): ImportPreview {
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch {
    return { sourceFormat: 'unknown', presets: [], warnings: ['JSON 解析失败，请检查文件格式'] }
  }
  const obj = isRow(raw) ? raw : {}
  const native = obj.format === 'egoheader'
  const single = Array.isArray(obj.requestHeaders) && !('filters' in obj) && !('urlFilters' in obj) && !obj.app
  const list = Array.isArray(raw)
    ? raw
    : native
      ? obj.version === 2
        ? obj.profilesV2
        : obj.presets
      : (obj.profiles ?? (obj.sections || obj.requestHeaders ? [obj] : []))
  if (!Array.isArray(list) || !list.length)
    return { sourceFormat: 'unknown', presets: [], warnings: ['未识别到有效的配置'] }
  const sourceFormat =
    native || single
      ? 'egoheader'
      : obj.app === 'OpenModHeader' || list.some((p) => isRow(p) && p.requestHeaders)
        ? 'openmodheader'
        : 'modheader'
  const presets: Preset[] = []
  const warnings: string[] = []
  list.forEach((item, i) => {
    const p = isRow(item) ? item : {}
    const name = String(p.name || p.title || `Profile ${i + 1}`)
    try {
      const sections = isRow(p.sections) ? p.sections : {}
      const request = isRow(sections.request) ? sections.request : {}
      const isMod = sourceFormat === 'modheader' && (obj.modheader === 2 || isRow(p.sections))
      const enabled = p.enabled !== false && !p.paused
      const headers = parseHeaders(
        request.rules ?? p.requestHeaders ?? p.headers ?? (isMod ? [] : undefined),
        request.enabled !== false && p.enabled !== false && !p.paused
      )
      let responseHeaders: HeaderRow[] = []
      let filter: DomainFilter
      if (native || single) {
        if ('filters' in p || 'urlFilters' in p || (single && 'filter' in p)) throw new Error('不支持混合过滤条件')
        const f = isRow(p.filter) ? p.filter : {}
        const domains = single ? (p.origins ?? p.domains) : f.domains
        filter = {
          mode: f.mode === 'all' || (single && domains === undefined) ? 'all' : 'domains',
          domains: Array.isArray(domains) ? domains.map(String) : [],
        }
        if (f.rules !== undefined) filter.rules = portableRules(f.rules)
        if (native && p.responseHeaders !== undefined) responseHeaders = parseHeaders(p.responseHeaders, enabled)
        if (parseDomainFilter(filter).warnings.length) throw new Error('无效域名')
      } else {
        if (('filters' in p && 'urlFilters' in p) || 'filter' in p || 'origins' in p || 'domains' in p)
          throw new Error('多组过滤器不能合并')
        const rawFilters = 'filters' in p ? p.filters : p.urlFilters
        filter = isMod ? modHeaderScope(rawFilters) : externalFilter(rawFilters)
        if (isMod) {
          const resp = isRow(sections.response) ? sections.response : {}
          const csp = isRow(sections.csp) ? sections.csp : {}
          responseHeaders = parseHeaders(resp.rules ?? [], enabled && resp.enabled !== false)
          const directives = parseHeaders(csp.rules ?? [], true).filter((h) => h.enabled && h.name.trim())
          if (directives.length) {
            if (responseHeaders.some((h) => h.name.toLowerCase() === CSP_HEADER)) throw new Error('重复的 CSP 响应头')
            const value = directives.map((h) => (h.name.trim() + ' ' + h.value.trim()).trim()).join('; ')
            responseHeaders.push({
              id: makeId('csp'),
              name: CSP_HEADER,
              enabled: enabled && csp.enabled !== false,
              operation: 'set',
              value,
            })
          }
          if (responseHeaders.length) warnings.push('「' + name + '」包含响应头或 CSP，应用前请检查目标域名')
          if (!headers.length && !responseHeaders.length) throw new Error('缺少可用的请求头或响应头')
        }
        if (
          (isMod ? ['redirect', 'cookie'] : ['response', 'redirect', 'cookie', 'csp']).some(
            (k) => isRow(sections[k]) && Array.isArray(sections[k].rules) && sections[k].rules.length
          ) ||
          [p.responseHeaders, p.cookies, p.redirects].some((items) => Array.isArray(items) && items.length)
        ) {
          warnings.push(`「${name}」存在不支持的规则，已跳过这些规则`)
        }
      }
      validateTraffic({ filter, responseHeaders }, parseDomainFilter(filter).urlPrefixes)
      presets.push({
        id: makeId('preset'),
        name,
        shortName: String(p.shortName || deriveShortName(name)),
        color: normalizeColor(p.color, i),
        headers,
        ...(responseHeaders.length ? { responseHeaders } : {}),
        filter,
        updatedAt: Date.now(),
      })
    } catch (err) {
      warnings.push(`已跳过「${name}」：${err instanceof Error ? err.message : '配置无效'}`)
    }
  })
  return { sourceFormat, presets, warnings }
}
