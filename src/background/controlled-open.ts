export interface ControlledOpenResult {
  tabId: number
  windowId: number
  url: string
  ruleInstalled: boolean
  serverObservation: 'unknown'
}

export function normalizeHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) throw new Error('URL 不能为空')
  if (/^[a-z][\w+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) throw new Error('仅支持 HTTP(S)')
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(candidate)
  if (parsed.username || parsed.password || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new Error('受控打开仅支持 HTTP/HTTPS 地址')
  }
  return parsed.toString()
}

// Simple domain / prefix rules can also be checked outside unpacked builds.
export function matchesMainFrame(rule: chrome.declarativeNetRequest.Rule, tabId: number, target: URL) {
  const { tabIds, requestDomains, resourceTypes, urlFilter } = rule.condition
  if (
    !tabIds?.includes(tabId) ||
    !resourceTypes?.includes('main_frame' as chrome.declarativeNetRequest.ResourceType) ||
    (rule.condition.requestMethods && !rule.condition.requestMethods.some((method) => method === 'get')) ||
    rule.condition.excludedRequestMethods?.some((method) => method === 'get') ||
    rule.condition.regexFilter ||
    !(rule.action.requestHeaders?.length || rule.action.responseHeaders?.length)
  )
    return false
  const matchesHost = (host: string) => target.hostname === host || target.hostname.endsWith('.' + host)
  if (requestDomains) return requestDomains.some(matchesHost)
  if (urlFilter === '|http') return ['http:', 'https:'].includes(target.protocol)
  if (urlFilter?.startsWith('||')) {
    const [host, port] = urlFilter.slice(2, -1).split(':')
    return matchesHost(host) && target.port === port
  }
  return Boolean(urlFilter?.startsWith('|') && target.href.startsWith(urlFilter.slice(1)))
}

async function matchesNavigation(rules: chrome.declarativeNetRequest.Rule[], tabId: number, target: URL) {
  const relevant = rules.filter((r) => r.condition.tabIds?.includes(tabId))
  if (!relevant.some((r) => r.condition.regexFilter || r.action.type === 'allow'))
    return relevant.some((r) => matchesMainFrame(r, tabId, target))
  const dnr = chrome.declarativeNetRequest
  if (!dnr.testMatchOutcome) throw new Error('当前浏览器无法预检 URL 过滤，已停止导航')
  const { matchedRules } = await dnr.testMatchOutcome({ tabId, type: 'main_frame', method: 'get', url: target.href })
  const matched = relevant.filter((rule) => matchedRules.some((m) => m.ruleId === rule.id))
  return !matched.some((r) => r.action.type === 'allow') && matched.some((r) => r.action.type === 'modifyHeaders')
}

type OpenParams = {
  windowId: number
  url: string
  active?: boolean
  syncRules: () => Promise<{ ok: boolean; error?: string; coveredTabsByWindow: Record<number, number[]> }>
}

export async function openSpaceLink(
  sender: chrome.runtime.MessageSender,
  message: { url?: unknown; active?: unknown },
  syncRules: OpenParams['syncRules']
) {
  const source = sender.tab
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    source?.id == null ||
    !/^https?:\/\//i.test(sender.url ?? '') ||
    typeof message.url !== 'string' ||
    !/^https?:\/\//i.test(message.url) ||
    typeof message.active !== 'boolean'
  )
    throw new Error('无效的链接请求')
  const current = await chrome.tabs.get(source.id)
  if (current.windowId !== source.windowId || current.url !== sender.url) throw new Error('原标签页已变更')
  await openNewTab({ windowId: current.windowId, url: message.url, active: message.active, syncRules }, source.id)
}

export function controlledOpenUrl(params: OpenParams) {
  return openNewTab(params)
}

async function openNewTab(params: OpenParams, openerTabId?: number): Promise<ControlledOpenResult> {
  const targetUrl = normalizeHttpUrl(params.url)

  // Verify target window exists before creating placeholder tab
  await chrome.windows.get(params.windowId)

  // 1. Create about:blank placeholder inside target Space/Window (0 business requests fired yet)
  const tab = await chrome.tabs.create({
    windowId: params.windowId,
    url: 'about:blank',
    ...(openerTabId == null ? {} : { openerTabId }),
    active: params.active !== false,
  })
  if (typeof tab.id !== 'number') {
    throw new Error('创建占位标签页失败')
  }

  // 2. Install & verify session rules covering the placeholder tab BEFORE navigation
  const syncResult = await params.syncRules()
  if (!syncResult.ok) {
    throw new Error(`规则安装失败，已停在空白页（未发起业务请求）: ${syncResult.error || 'unknown'}`)
  }

  const { id: tabId } = tab
  // A normal link must still open when Filter intentionally excludes its document.
  // Only explicit controlled opens (menu, dashboard and Agent) require a match.
  if (!syncResult.coveredTabsByWindow[params.windowId]?.includes(tabId)) {
    throw new Error('规则未覆盖新标签页，已停止导航')
  }
  if (openerTabId == null) {
    const rules = await chrome.declarativeNetRequest.getSessionRules()
    if (!(await matchesNavigation(rules, tabId, new URL(targetUrl)))) {
      throw new Error('页面未命中主文档规则，请检查域名、标签、GET 和资源过滤，已停止导航')
    }
  }
  // 3. Re-verify tab still belongs to target window
  const freshTab = await chrome.tabs.get(tab.id)
  if (freshTab.windowId !== params.windowId) {
    throw new Error('占位标签页所属窗口已发生变化，已中止导航')
  }

  if ((freshTab.pendingUrl || freshTab.url) !== 'about:blank') throw new Error('新标签页已打开其他网址')
  // 4. Navigate only after the browser has applied the Space rules.
  await chrome.tabs.update(tab.id, { url: targetUrl })

  return {
    tabId: tab.id,
    windowId: params.windowId,
    url: targetUrl,
    ruleInstalled: true,
    serverObservation: 'unknown',
  }
}
