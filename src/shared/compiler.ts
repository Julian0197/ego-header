import { DNR_RESOURCE_TYPES, SENSITIVE_HEADER_NAMES } from './constants'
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
  return lower.includes('token') || lower.includes('secret') || lower.includes('apikey')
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

    // Full URL / Origin prefix (e.g. "https://api.example.test" or "http://127.0.0.1:8080/api")
    if (/^https?:\/\//i.test(entry)) {
      try {
        const u = new URL(entry)
        const hasPath = u.pathname && u.pathname !== '/'
        const hasPort = Boolean(u.port)
        if (hasPath || hasPort) {
          const normalized = `${u.protocol}//${u.host}${u.pathname}`
          urlPrefixes.add(`|${normalized}`)
        } else {
          urlPrefixes.add(`|${u.origin}/`)
        }
      } catch {
        warnings.push(`无法解析 URL 规则: ${entry}`)
      }
      continue
    }

    // Strip leading wildcard "*.example.test" or ".example.test" -> requestDomains matches host & subdomains
    const cleaned = entry.replace(/^\*\./, '').replace(/^\./, '').replace(/\/.*$/, '')
    if (!cleaned) continue

    if (cleaned.includes(':')) {
      // Host with explicit port (e.g. localhost:3000 or 127.0.0.1:8080)
      urlPrefixes.add(`||${cleaned}/`)
    } else if (/^[a-z0-9.-]+$/i.test(cleaned)) {
      requestDomains.add(cleaned.toLowerCase())
    } else {
      warnings.push(`跳过无效域名规则: ${entry}`)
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

    const { effective, warnings: headerWarnings } = normalizeEnabledHeaders(binding.headers)
    warnings.push(...headerWarnings)
    if (effective.length === 0) continue

    const requestHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = effective.map((row) =>
      row.operation === 'remove'
        ? { header: row.name, operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation }
        : { header: row.name, operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: row.value }
    )

    const parsed = parseDomainFilter(binding.filter)
    warnings.push(...parsed.warnings)

    const action: chrome.declarativeNetRequest.RuleAction = {
      type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
      requestHeaders,
    }

    if (parsed.mode === 'all') {
      // Two rules for http and https so non-HTTP schemes are never touched
      rules.push({
        id: nextRuleId++,
        priority: 1,
        action,
        condition: {
          tabIds,
          urlFilter: '|http',
          resourceTypes: DNR_RESOURCE_TYPES,
        },
      })
      coveredTabsByWindow[windowId] = tabIds
      continue
    }

    // Domain mode with empty domain list => safe default: apply to no domains unless user explicitly adds domains or switches to 'all'
    if (parsed.requestDomains.length === 0 && parsed.urlPrefixes.length === 0) {
      warnings.push(`Space "${binding.alias || windowId}" 未配置目标域名，已跳过规则下发`)
      continue
    }

    let emitted = false
    if (parsed.requestDomains.length > 0) {
      rules.push({
        id: nextRuleId++,
        priority: 1,
        action,
        condition: {
          tabIds,
          requestDomains: parsed.requestDomains,
          resourceTypes: DNR_RESOURCE_TYPES,
        },
      })
      emitted = true
    }

    for (const prefix of parsed.urlPrefixes) {
      rules.push({
        id: nextRuleId++,
        priority: 1,
        action,
        condition: {
          tabIds,
          urlFilter: prefix,
          resourceTypes: DNR_RESOURCE_TYPES,
        },
      })
      emitted = true
    }

    if (emitted) {
      coveredTabsByWindow[windowId] = tabIds
    }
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
