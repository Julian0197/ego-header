import { resolveFilters, validateTraffic } from './traffic'
import { SENSITIVE_HEADER_NAMES } from './constants'
import type { DomainFilter, HeaderRow, SpaceBinding } from './types'

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const CRLF_RE = /[\r\n\0]/

export interface HeaderValidationResult {
  valid: boolean
  reason?: string
}

export function validateHeaderRow(row: Pick<HeaderRow, 'name' | 'value' | 'operation'>): HeaderValidationResult {
  const name = row.name.trim()
  if (!name) return { valid: false, reason: 'Header 名称不能为空' }
  if (!HEADER_NAME_RE.test(name)) {
    return { valid: false, reason: `非法 Header 名称: "${name}"` }
  }
  if (row.operation === 'set' && CRLF_RE.test(row.value)) {
    return { valid: false, reason: `Header "${name}" 的值不能包含换行符` }
  }
  return { valid: true }
}

export function isSensitiveHeaderName(name: string): boolean {
  const lower = name.trim().toLowerCase()
  if (SENSITIVE_HEADER_NAMES.has(lower)) return true
  return /token|secret|api[-_]?key|cookie|auth|credential|session|password|jwt|csrf|xsrf/i.test(lower)
}

export function normalizeEnabledHeaders(headers: HeaderRow[]): {
  effective: HeaderRow[]
  warnings: string[]
} {
  const warnings: string[] = []
  const byLower = new Map<string, HeaderRow>()

  for (const row of headers) {
    if (!row.enabled) continue
    const name = row.name.trim()
    if (!name) continue
    const check = validateHeaderRow({ ...row, name })
    if (!check.valid) {
      warnings.push(check.reason || `跳过无效头 ${name}`)
      continue
    }
    const lower = name.toLowerCase()
    if (byLower.has(lower)) {
      warnings.push(`重复 Header "${name}"，已保留靠后的一项`)
    }
    byLower.set(lower, { ...row, name })
  }

  return { effective: Array.from(byLower.values()), warnings }
}

export interface ParsedDomainFilter {
  mode: 'all' | 'domains'
  requestDomains: string[]
  urlPrefixes: string[]
  warnings: string[]
}

export function parseDomainFilter(filter: DomainFilter): ParsedDomainFilter {
  if (filter.mode === 'all') {
    return { mode: 'all', requestDomains: [], urlPrefixes: [], warnings: [] }
  }

  const requestDomains = new Set<string>()
  const urlPrefixes = new Set<string>()
  const warnings: string[] = []

  for (const rawEntry of filter.domains) {
    const entry = rawEntry.trim()
    if (!entry) continue

    try {
      if (/^https?:\/\//i.test(entry)) {
        const url = new URL(entry)
        if (url.username || url.password || /[?#*|^\\]/.test(entry)) throw new Error()
        urlPrefixes.add(`|${url.origin}${url.pathname}`)
        continue
      }

      const host = entry.replace(/^\*?\./, '')
      if (!host || /[\s/@?#*|^\\%]/.test(host)) throw new Error()
      const url = new URL('http://' + host)
      if (!/^[a-z0-9.-]+$/i.test(url.hostname) || url.hostname.includes('..')) throw new Error()
      if (host.includes(':')) {
        const port = host.split(':')[1]
        if (!/^\d+$/.test(port)) throw new Error()
        urlPrefixes.add(`||${url.hostname}:${Number(port)}/`)
      } else {
        requestDomains.add(url.hostname)
      }
    } catch {
      warnings.push(`无效的域名或 URL 前缀: ${entry}`)
    }
  }

  return {
    mode: 'domains',
    requestDomains: Array.from(requestDomains),
    urlPrefixes: Array.from(urlPrefixes),
    warnings,
  }
}

export interface CompiledRulesResult {
  rules: chrome.declarativeNetRequest.Rule[]
  coveredTabsByWindow: Record<number, number[]>
  warnings: string[]
}

export function compileSessionRules(
  bindings: Record<number, SpaceBinding>,
  tabsByWindow: Record<number, number[]>
): CompiledRulesResult {
  const rules: chrome.declarativeNetRequest.Rule[] = []
  const coveredTabsByWindow: Record<number, number[]> = {}
  const warnings: string[] = []
  let nextRuleId = 1

  const sortedWindowIds = Object.keys(bindings)
    .map(Number)
    .filter((id) => Number.isInteger(id))
    .sort((a, b) => a - b)

  for (const windowId of sortedWindowIds) {
    const binding = bindings[windowId]
    if (!binding || binding.paused) continue

    const tabIds = Array.from(
      new Set((tabsByWindow[windowId] || []).filter((id) => Number.isInteger(id) && id >= 0))
    ).sort((a, b) => a - b)

    // Never emit a rule with empty tabIds — it would become global!
    if (tabIds.length === 0) continue

    const parsed = parseDomainFilter(binding.filter)
    if (parsed.warnings.length) {
      warnings.push(...parsed.warnings)
      continue
    }
    try {
      validateTraffic(binding, parsed.urlPrefixes)
    } catch (err) {
      warnings.push(String(err))
      continue
    }
    const selected = resolveFilters(binding.filter.rules ?? [], tabIds)
    if (!selected) continue
    const headers = (rows: HeaderRow[]) => {
      const result = normalizeEnabledHeaders(rows)
      warnings.push(...result.warnings)
      return result.effective.map((row) => ({
        header: row.name,
        operation: row.operation as chrome.declarativeNetRequest.HeaderOperation,
        ...(row.operation === 'set' ? { value: row.value } : {}),
      }))
    }
    const requestHeaders = headers(binding.headers)
    const responseHeaders = headers(binding.responseHeaders ?? [])
    if (!requestHeaders.length && !responseHeaders.length) continue
    const action: chrome.declarativeNetRequest.RuleAction = {
      type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
      ...(requestHeaders.length ? { requestHeaders } : {}),
      ...(responseHeaders.length ? { responseHeaders } : {}),
    }
    const scopes: chrome.declarativeNetRequest.RuleCondition[] = []
    if (parsed.mode === 'all') scopes.push(selected.include ? {} : { urlFilter: '|http' })
    if (parsed.requestDomains.length) scopes.push({ requestDomains: parsed.requestDomains })
    for (const urlFilter of parsed.urlPrefixes) scopes.push({ urlFilter, isUrlFilterCaseSensitive: true })
    if (!scopes.length) {
      warnings.push('请指定至少一个目标域名')
      continue
    }
    for (const scope of scopes) {
      rules.push({
        id: nextRuleId++,
        priority: 1,
        action,
        condition: {
          ...selected.condition,
          ...scope,
          ...(selected.include ? { regexFilter: selected.include } : {}),
        },
      })
    }
    // A window has a single binding. Higher-priority allow suppresses only our lower-priority changes in the same tabs.
    if (selected.exclude) {
      rules.push({
        id: nextRuleId++,
        priority: 2,
        action: { type: 'allow' as chrome.declarativeNetRequest.RuleActionType },
        condition: { ...selected.condition, regexFilter: selected.exclude },
      })
    }
    coveredTabsByWindow[windowId] = selected.tabIds
  }

  return { rules, coveredTabsByWindow, warnings }
}

/** Parse multiline "Name: Value" text pasted by developers into HeaderRows */
export function parseBulkHeadersText(text: string): HeaderRow[] {
  const rows: HeaderRow[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const sepIdx = line.indexOf(':') !== -1 ? line.indexOf(':') : line.indexOf('=')
    if (sepIdx <= 0) continue
    const name = line.slice(0, sepIdx).trim()
    const value = line.slice(sepIdx + 1).trim()
    if (!name) continue
    rows.push({
      id: `h_${Math.random().toString(36).slice(2, 9)}`,
      enabled: true,
      name,
      value,
      operation: 'set',
    })
  }
  return rows
}
