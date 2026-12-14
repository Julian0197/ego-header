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
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(candidate)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('受控打开仅支持 HTTP/HTTPS 地址')
  }
  return parsed.toString()
}

export async function controlledOpenUrl(params: {
  windowId: number
  url: string
  active?: boolean
  syncRules: () => Promise<{ ok: boolean; error?: string; coveredTabsByWindow: Record<number, number[]> }>
}): Promise<ControlledOpenResult> {
  const targetUrl = normalizeHttpUrl(params.url)

  // Verify target window exists before creating placeholder tab
  await chrome.windows.get(params.windowId)

  // 1. Create about:blank placeholder inside target Space/Window (0 business requests fired yet)
  const tab = await chrome.tabs.create({
    windowId: params.windowId,
    url: 'about:blank',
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

  // 3. Re-verify tab still belongs to target window
  const freshTab = await chrome.tabs.get(tab.id)
  if (freshTab.windowId !== params.windowId) {
    throw new Error('占位标签页所属窗口已发生变化，已中止导航')
  }

  const covered = syncResult.coveredTabsByWindow[params.windowId] || []
  const ruleInstalled = covered.includes(tab.id)

  // 4. Navigate to real URL now that DNR session rule is confirmed active
  await chrome.tabs.update(tab.id, { url: targetUrl })

  return {
    tabId: tab.id,
    windowId: params.windowId,
    url: targetUrl,
    ruleInstalled,
    serverObservation: 'unknown',
  }
}
