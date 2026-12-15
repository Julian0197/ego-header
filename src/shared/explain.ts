import { normalizeEnabledHeaders, parseDomainFilter } from './compiler'
import { METHODS, RESOURCES, resolveFilters, urlExpression, validateTraffic } from './traffic'
import type { HeaderRow, SpaceBinding } from './types'

export interface ExplainInput {
  binding: SpaceBinding | null
  tabIds: number[]
  url: string
  method?: string
  resourceType?: string
  tabId?: number
  formatHeader?: (
    row: HeaderRow,
    kind: 'request' | 'response'
  ) => { name: string; operation: string; value?: string; valueRedacted?: boolean }
}

export interface ExplainResult {
  matched: boolean
  url: string
  method: string
  resourceType: string
  tabId?: number
  ruleState: 'off' | 'paused' | 'pending' | 'installed'
  coveredTabCount: number
  reasons: string[]
  appliedRequestHeaders: Array<{ name: string; operation: string; value?: string; valueRedacted?: boolean }>
  appliedResponseHeaders: Array<{ name: string; operation: string; value?: string; valueRedacted?: boolean }>
}

function normalizeUrl(raw: string): URL {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('URL 不能为空')
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(candidate)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 HTTP(S) URL 诊断')
  }
  return parsed
}

function matchesHost(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith('.' + domain)
}

function matchesPrefix(target: URL, prefix: string): boolean {
  if (prefix.startsWith('||')) {
    const [host, port] = prefix.slice(2, -1).split(':')
    const effectivePort = target.port || (target.protocol === 'https:' ? '443' : '80')
    return matchesHost(target.hostname, host) && effectivePort === port
  }
  if (prefix.startsWith('|')) {
    return target.href.startsWith(prefix.slice(1))
  }
  return false
}

export function explainSpaceRequest(input: ExplainInput): ExplainResult {
  const target = normalizeUrl(input.url)
  const method = (input.method || 'GET').trim().toUpperCase()
  if (!METHODS.includes(method)) {
    throw new Error(`不支持的请求方法: ${method}`)
  }
  const resourceType = (input.resourceType || 'main_frame').trim().toLowerCase()
  if (!RESOURCES.some((r) => r === resourceType)) {
    throw new Error(`不支持的资源类型: ${resourceType}`)
  }

  const formatRow =
    input.formatHeader ??
    ((row: HeaderRow) => ({
      name: row.name,
      operation: row.operation,
      ...(row.operation === 'set' ? { value: row.value } : {}),
    }))

  const base = (
    ruleState: ExplainResult['ruleState'],
    reasons: string[],
    coveredTabCount = 0
  ): ExplainResult => ({
    matched: false,
    url: target.href,
    method,
    resourceType,
    ...(input.tabId !== undefined ? { tabId: input.tabId } : {}),
    ruleState,
    coveredTabCount,
    reasons,
    appliedRequestHeaders: [],
    appliedResponseHeaders: [],
  })

  const { binding } = input
  if (!binding) return base('off', ['当前窗口未配置任何 Header'])
  if (binding.paused) return base('paused', ['当前窗口已暂停 Header（取消暂停即可恢复）'])

  const validTabIds = Array.from(new Set(input.tabIds.filter((id) => Number.isInteger(id) && id >= 0)))
  if (validTabIds.length === 0) {
    return base('pending', ['当前窗口没有可覆盖的标签页'])
  }

  const reqNorm = normalizeEnabledHeaders(binding.headers)
  const respNorm = normalizeEnabledHeaders(binding.responseHeaders ?? [])
  if (!reqNorm.effective.length && !respNorm.effective.length) {
    const hasDrafts = binding.headers.length > 0 || (binding.responseHeaders?.length ?? 0) > 0
    return base('pending', [
      hasDrafts ? '已填写 Header 行但均未勾选（或包含非法名称/换行）' : '当前没有配置任何 Header 行',
    ])
  }

  const parsed = parseDomainFilter(binding.filter)
  if (parsed.warnings.length) {
    return base('pending', parsed.warnings)
  }
  try {
    validateTraffic(binding, parsed.urlPrefixes)
  } catch (err) {
    return base('pending', [err instanceof Error ? err.message : String(err)])
  }

  const rules = binding.filter.rules ?? []
  const selected = resolveFilters(rules, validTabIds)
  if (!selected) {
    return base('pending', ['Filter 条件冲突或无可用标签/资源类型，未生成有效规则'])
  }

  const hasDomainScope =
    parsed.mode === 'all' || parsed.requestDomains.length > 0 || parsed.urlPrefixes.length > 0
  if (!hasDomainScope) {
    return base('pending', ['Filter 处于域名模式但未指定任何目标域名'])
  }

  const reasons: string[] = []
  const coveredTabCount = selected.tabIds.length

  // 1. Tab filter check
  if (input.tabId !== undefined) {
    if (!validTabIds.includes(input.tabId)) {
      reasons.push(`标签页 ${input.tabId} 不在当前窗口中`)
    } else if (!selected.tabIds.includes(input.tabId)) {
      reasons.push(`标签页 ${input.tabId} 被标签页 Filter 排除或不在包含列表中`)
    }
  }

  // 2. Domain / URL prefix scope check
  if (parsed.mode === 'domains') {
    const domainHit = parsed.requestDomains.some((d) => matchesHost(target.hostname, d))
    const prefixHit = parsed.urlPrefixes.some((p) => matchesPrefix(target, p))
    if (!domainHit && !prefixHit) {
      reasons.push(
        `目标域名 ${target.host} 不在当前 Filter 范围 [${binding.filter.domains.join(', ')}] 中`
      )
    }
  }

  // 3. Resource type check
  const allowedResources = selected.condition.resourceTypes ?? []
  if (!allowedResources.some((r) => r === resourceType)) {
    reasons.push(`资源类型 ${resourceType} 不在允许范围 [${allowedResources.join(', ')}] 中`)
  }

  // 4. Request method check
  const lowerMethod = method.toLowerCase()
  const reqMethods = selected.condition.requestMethods
  const exclMethods = selected.condition.excludedRequestMethods
  if (reqMethods && !reqMethods.some((m) => m === lowerMethod)) {
    reasons.push(`请求方法 ${method} 不在允许列表 [${reqMethods.map((m) => m.toUpperCase()).join(', ')}] 中`)
  } else if (exclMethods && exclMethods.some((m) => m === lowerMethod)) {
    reasons.push(`请求方法 ${method} 被排除规则拦截`)
  }

  // 5. URL wildcard / regex include & exclude check (exclude takes precedence)
  const urlRules = rules.filter((r) => r.type === 'url' || r.type === 'regex')
  const excludeRules = urlRules.filter((r) => r.mode === 'exclude')
  for (const r of excludeRules) {
    try {
      if (new RegExp(urlExpression(r)).test(target.href)) {
        reasons.push(`被排除规则 exclude (${r.type}: ${r.value}) 拦截`)
        break
      }
    } catch {
      reasons.push(`排除正则无法在本地求值 (${r.value})`)
    }
  }

  const includeRules = urlRules.filter((r) => r.mode === 'include')
  if (includeRules.length > 0) {
    let anyHit = false
    for (const r of includeRules) {
      try {
        if (new RegExp(urlExpression(r)).test(target.href)) {
          anyHit = true
          break
        }
      } catch {
        // invalid regex handled below
      }
    }
    if (!anyHit) {
      reasons.push(`URL 未命中任何包含规则 [${includeRules.map((r) => r.value).join(', ')}]`)
    }
  }

  if (reasons.length > 0) {
    return base('installed', reasons, coveredTabCount)
  }

  return {
    matched: true,
    url: target.href,
    method,
    resourceType,
    ...(input.tabId !== undefined ? { tabId: input.tabId } : {}),
    ruleState: 'installed',
    coveredTabCount,
    reasons: [],
    appliedRequestHeaders: reqNorm.effective.map((row) => formatRow(row, 'request')),
    appliedResponseHeaders: respNorm.effective.map((row) => formatRow(row, 'response')),
  }
}
