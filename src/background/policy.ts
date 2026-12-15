import { isSensitiveHeaderName } from '../shared/compiler'
import type { AgentPolicy, SpaceBinding } from '../shared/types'

export function isWindowAllowed(windowId: number, policy: AgentPolicy): boolean {
  if (!policy.enabled) return false
  if (policy.allowAllWindows !== false) {
    return !(policy.blockedWindowIds ?? []).includes(windowId)
  }
  return policy.allowedWindowIds.includes(windowId)
}

export function allowedHeader(name: string, policy: AgentPolicy) {
  return !isSensitiveHeaderName(name) && policy.allowedHeaders.includes(name.trim().toLowerCase())
}

export function allowedDomain(raw: string, policy: AgentPolicy) {
  if (!policy.allowedDomains.length) return true
  const input = raw.trim().replace(/^\*?\./, '')
  const host = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input).hostname
  return policy.allowedDomains.some((domain) => {
    const base = domain.replace(/^\*?\./, '')
    return host === base || host.endsWith('.' + base)
  })
}

// Authorize the resulting binding, including changes caused indirectly by use, unset and undo.
export function assertAgentChange(
  before: SpaceBinding | null,
  after: SpaceBinding | null,
  policy: AgentPolicy,
  windowId: number
) {
  if (!isWindowAllowed(windowId, policy)) throw new Error('当前 Space 已锁定或未授权')
  const protectedRows = (binding: SpaceBinding | null) =>
    binding?.headers.filter((row) => !allowedHeader(row.name, policy)) ?? []
  const responses = (b: SpaceBinding | null) => b?.responseHeaders ?? []
  if (JSON.stringify(responses(before)) !== JSON.stringify(responses(after)))
    throw new Error('Agent 不能修改响应头或 CSP')
  const prev = protectedRows(before)
  const next = protectedRows(after)
  if (
    JSON.stringify(prev) !== JSON.stringify(next) ||
    ((prev.length || responses(before).length) &&
      (before?.paused !== after?.paused || JSON.stringify(before?.filter) !== JSON.stringify(after?.filter)))
  ) {
    throw new Error('Agent 不能修改非白名单请求头或其生效范围')
  }
  if (!policy.allowedHeaders.length) throw new Error('Agent Header 白名单为空')
  if (
    after &&
    policy.allowedDomains.length &&
    (after.filter.mode === 'all' || after.filter.domains.some((d) => !allowedDomain(d, policy)))
  ) {
    throw new Error('目标域名不在 Agent 白名单中')
  }
}
