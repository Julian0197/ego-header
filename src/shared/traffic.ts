import { DNR_RESOURCE_TYPES } from './constants'
import type { DomainFilter, FilterRule, HeaderRow } from './types'

export const RESOURCES = [...DNR_RESOURCE_TYPES, 'object', 'csp_report'] as chrome.declarativeNetRequest.ResourceType[]
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'OTHER']
export const CSP_HEADER = 'content-security-policy'
export const FILTER_TYPES = {
  url: 'URL 通配符',
  regex: 'URL 正则',
  method: '请求方法',
  resource: '资源类型',
  tab: '标签页',
}

export function checkFilter(rule: FilterRule) {
  if (
    !rule ||
    !Object.hasOwn(FILTER_TYPES, rule.type) ||
    !['include', 'exclude'].includes(rule.mode) ||
    typeof rule.value !== 'string' ||
    !rule.value.trim()
  )
    throw new Error('请检查 Filter 类型和匹配值')
  const { type, value } = rule
  if (type === 'tab' && !/^\d+$/.test(value)) throw new Error('请选择当前窗口中的标签')
  if (type === 'method' && !METHODS.includes(value.toUpperCase())) throw new Error('不支持的请求方法')
  if (type === 'resource' && !RESOURCES.some((t) => t === value)) throw new Error('不支持的资源类型')
  if ((type === 'regex' || type === 'url') && /[^\x20-\x7e]/.test(value))
    throw new Error('URL 过滤请使用 ASCII 或编码后的地址')
}

export function validateTraffic(input: { filter: DomainFilter; responseHeaders?: HeaderRow[] }, prefixes: string[]) {
  const { filter, responseHeaders = [] } = input
  const rules = filter.rules ?? []
  rules.forEach(checkFilter)
  if (prefixes.length && rules.some((r) => (r.type === 'url' || r.type === 'regex') && r.mode === 'include'))
    throw new Error('包含 URL 过滤时，生效范围请填纯域名，端口或路径写到 Filter 中')
  if (responseHeaders.some((h) => h.enabled) && filter.mode === 'all')
    throw new Error('响应头和 CSP 需要指定目标域名，请取消「全部站点」')
  for (const h of responseHeaders) {
    if (h.name.trim().toLowerCase() === CSP_HEADER && (h.operation !== 'set' || !h.value.trim()))
      throw new Error('请填写完整的 CSP 策略')
  }
}

export function urlExpression(r: FilterRule) {
  if (r.type === 'regex') return r.value
  return r.value
    .split('*')
    .map((s) => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'))
    .join('.*')
}

export function resolveFilters(rules: FilterRule[], ids: number[]) {
  const values = (type: FilterRule['type'], mode: FilterRule['mode']) =>
    rules.filter((r) => r.type === type && r.mode === mode).map((r) => r.value)
  const tabs = values('tab', 'include').map(Number)
  const skipTabs = values('tab', 'exclude').map(Number)
  const tabIds = ids.filter((id) => (!tabs.length || tabs.includes(id)) && !skipTabs.includes(id))
  const resources = values('resource', 'include')
  const skipResources = values('resource', 'exclude')
  const resourceTypes = (resources.length ? RESOURCES : DNR_RESOURCE_TYPES).filter(
    (t) => (!resources.length || resources.includes(t)) && !skipResources.includes(t)
  )
  const include = values('method', 'include').map((v) => v.toLowerCase())
  const exclude = values('method', 'exclude').map((v) => v.toLowerCase())
  const methods = [...new Set(include.filter((v) => !exclude.includes(v)))]
  if (!tabIds.length || !resourceTypes.length || (include.length && !methods.length)) return null
  const condition: chrome.declarativeNetRequest.RuleCondition = { tabIds, resourceTypes }
  if (methods.length) condition.requestMethods = methods as chrome.declarativeNetRequest.RequestMethod[]
  else if (exclude.length)
    condition.excludedRequestMethods = [...new Set(exclude)] as chrome.declarativeNetRequest.RequestMethod[]
  const urls = rules.filter((r) => r.type === 'url' || r.type === 'regex')
  const pattern = (mode: FilterRule['mode']) => {
    const parts = urls.filter((r) => r.mode === mode).map(urlExpression)
    return parts.length > 1 ? parts.map((p) => '(?:' + p + ')').join('|') : parts[0]
  }
  return { tabIds, condition, include: pattern('include'), exclude: pattern('exclude') }
}
