import { diffKeyValueEntries, isSensitiveCookie, isSensitiveStorageKey, makeCookieKey } from '../shared/storage-utils'
import type { CookieItem, SiteDataSnapshot, SiteDiffResult, SiteTarget, StorageEntry } from '../shared/types'

function safeOrigin(url?: string): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin
    }
    return null
  } catch {
    return null
  }
}

async function resolveCookieStoreId(tabId: number): Promise<string> {
  const stores = await chrome.cookies.getAllCookieStores()
  const match = stores.find((s) => s.tabIds.includes(tabId))
  if (!match) throw new Error('找不到标签的 Cookie Store，请重新读取')
  return match.id
}

async function getCookiesForUrl(url: string, storeId: string): Promise<CookieItem[]> {
  const collected = new Map<string, CookieItem>()

  const addRaw = (rawList: chrome.cookies.Cookie[]) => {
    for (const c of rawList) {
      const partitionTopLevelSite = c.partitionKey?.topLevelSite
      const hasCrossSiteAncestor = c.partitionKey?.hasCrossSiteAncestor
      const key = makeCookieKey({
        storeId: c.storeId,
        partitionTopLevelSite,
        hasCrossSiteAncestor,
        domain: c.domain,
        hostOnly: c.hostOnly,
        path: c.path,
        name: c.name,
      })
      collected.set(key, {
        key,
        name: c.name,
        value: c.value,
        domain: c.domain,
        hostOnly: c.hostOnly,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite || 'unspecified',
        session: c.session,
        expirationDate: c.expirationDate,
        storeId: c.storeId,
        partitionTopLevelSite,
        hasCrossSiteAncestor,
        sensitive: isSensitiveCookie({ name: c.name, httpOnly: c.httpOnly }),
      })
    }
  }

  const base = await chrome.cookies.getAll({ url, storeId })
  addRaw(base)

  // Also query CHIPS partitioned cookies for the top-level site if supported
  try {
    const topLevelSite = new URL(url).origin
    const partitioned = await chrome.cookies.getAll({
      url,
      storeId,
      partitionKey: { topLevelSite },
    } as chrome.cookies.GetAllDetails)
    addRaw(partitioned)
  } catch {
    // Browser version may not support partitionKey filter
  }

  return Array.from(collected.values()).sort((a, b) => a.name.localeCompare(b.name))
}

async function readWebStorageInTab(tabId: number): Promise<{
  origin: string | null
  documentId?: string
  local: StorageEntry[]
  session: StorageEntry[]
  error?: string
}> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: () => {
        const collect = (store: Storage) => {
          const items: Array<{ key: string; value: string; size: number }> = []
          for (let i = 0; i < store.length; i++) {
            const key = store.key(i)
            if (key === null) continue
            const value = store.getItem(key) ?? ''
            items.push({ key, value, size: key.length + value.length })
          }
          return items
        }
        return {
          origin: window.location.origin,
          local: collect(window.localStorage),
          session: collect(window.sessionStorage),
        }
      },
    })
    const first = results[0]?.result
    if (!first) {
      return { origin: null, local: [], session: [], error: '无法读取页面 Storage' }
    }
    return {
      origin: first.origin,
      documentId: results[0].documentId,
      local: first.local
        .map((e) => ({ ...e, sensitive: isSensitiveStorageKey(e.key) }))
        .sort((a, b) => a.key.localeCompare(b.key)),
      session: first.session
        .map((e) => ({ ...e, sensitive: isSensitiveStorageKey(e.key) }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    }
  } catch (err) {
    return {
      origin: null,
      local: [],
      session: [],
      error: err instanceof Error ? err.message : '当前页面不允许脚本读取 Storage',
    }
  }
}

export async function readSiteData(
  tabId: number,
  expectedWindowId?: number,
  allowOrigin?: (origin: string) => boolean
): Promise<SiteDataSnapshot> {
  const tab = await chrome.tabs.get(tabId)
  if (expectedWindowId !== undefined && tab.windowId !== expectedWindowId) throw new Error('标签页不属于授权的 Space')
  const url = tab.url || ''
  const origin = safeOrigin(url)

  if (!origin) {
    return {
      tabId,
      windowId: tab.windowId,
      origin: null,
      url,
      cookies: [],
      localStorage: [],
      sessionStorage: [],
      error: '当前页面不是 HTTP(S) 站点，无站点数据可查看',
    }
  }

  if (allowOrigin && !allowOrigin(origin)) throw new Error('站点未授权')
  const storeId = await resolveCookieStoreId(tabId)
  const [cookies, storage] = await Promise.all([getCookiesForUrl(url, storeId), readWebStorageInTab(tabId)])

  const current = await chrome.tabs.get(tabId)
  if (current.windowId !== tab.windowId || current.url !== url || (storage.origin && storage.origin !== origin)) {
    throw new Error('标签页已移动或跳转，请刷新后重试')
  }
  return {
    tabId,
    windowId: tab.windowId,
    origin: storage.origin || origin,
    storeId,
    documentId: storage.documentId,
    url,
    cookies,
    localStorage: storage.local,
    sessionStorage: storage.session,
    error: storage.error,
  }
}

async function checkTarget(target: SiteTarget) {
  const tab = await chrome.tabs.get(target.tabId)
  if (
    tab.windowId !== target.windowId ||
    tab.url !== target.url ||
    !target.origin ||
    safeOrigin(tab.url) !== target.origin ||
    (await resolveCookieStoreId(target.tabId)) !== target.storeId
  ) {
    throw new Error('标签已移动、跳转或存储区发生变化，请重新读取')
  }
}

async function currentCookie(target: SiteTarget, key: string) {
  const items = await getCookiesForUrl(target.url, target.storeId)
  const cookie = items.find((c) => c.key === key)
  if (!cookie) throw new Error('Cookie 已发生变化，请重新读取')
  return cookie
}

function partition(cookie?: CookieItem) {
  return cookie?.partitionTopLevelSite
    ? {
        topLevelSite: cookie.partitionTopLevelSite,
        hasCrossSiteAncestor: cookie.hasCrossSiteAncestor,
      }
    : undefined
}

export async function setCookieForTab(target: SiteTarget, input: { name: string; value: string }, key?: string) {
  await checkTarget(target)
  const cookie = key ? await currentCookie(target, key) : undefined
  const name = cookie?.name ?? input.name.trim()
  if (
    !cookie &&
    (await getCookiesForUrl(target.url, target.storeId)).some((c) => c.name === name && c.path === '/' && c.hostOnly)
  ) {
    throw new Error('同名 Cookie 已存在，请选中后编辑')
  }
  await checkTarget(target)
  const saved = await chrome.cookies.set({
    url: target.url,
    storeId: target.storeId,
    name,
    value: input.value,
    domain: cookie?.hostOnly ? undefined : cookie?.domain,
    path: cookie?.path ?? '/',
    secure: cookie?.secure,
    httpOnly: cookie?.httpOnly,
    sameSite: cookie?.sameSite as chrome.cookies.SameSiteStatus | undefined,
    expirationDate: cookie?.expirationDate,
    partitionKey: partition(cookie),
  })
  if (!saved) throw new Error('写入 Cookie 失败，请检查 Cookie 属性')
}

export async function deleteCookieForTab(target: SiteTarget, key: string) {
  await checkTarget(target)
  const cookie = await currentCookie(target, key)
  const details = {
    url: `${cookie.secure ? 'https' : 'http'}://${cookie.domain.replace(/^\./, '')}${cookie.path}`,
    storeId: target.storeId,
    name: cookie.name,
    partitionKey: partition(cookie),
  }
  // cookies.remove selects by URL/name. Refuse an ambiguous same-name match.
  const match = await chrome.cookies.get(details)
  if (
    !match ||
    makeCookieKey({
      ...match,
      partitionTopLevelSite: match.partitionKey?.topLevelSite,
      hasCrossSiteAncestor: match.partitionKey?.hasCrossSiteAncestor,
    }) !== key
  )
    throw new Error('Cookie 匹配不唯一，已取消删除')
  await checkTarget(target)
  if (!(await chrome.cookies.remove(details))) throw new Error('Cookie 删除失败')
}

export async function updateWebStorage(
  target: SiteTarget,
  area: 'local' | 'session',
  key: string,
  value: string | null
) {
  await checkTarget(target)
  if (!target.documentId) throw new Error('缺少目标文档，请重新读取')
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: target.tabId, documentIds: [target.documentId] },
    world: 'ISOLATED',
    args: [area, key, value, target.origin],
    func: (area: string, key: string, value: string | null, origin: string) => {
      if (window.location.origin !== origin) return false
      const storage = area === 'local' ? window.localStorage : window.sessionStorage
      if (value === null) storage.removeItem(key)
      else storage.setItem(key, value)
      return true
    },
  })
  if (!result?.result) throw new Error('页面已跳转或 Storage 不可写，请重新读取')
}

export async function diffSiteDataBetweenTabs(
  leftTabId: number,
  rightTabId: number,
  kind: 'cookies' | 'local' | 'session'
): Promise<SiteDiffResult> {
  const [left, right] = await Promise.all([readSiteData(leftTabId), readSiteData(rightTabId)])
  const sameOrigin = Boolean(left.origin && left.origin === right.origin)
  const sharedStorageLikely = sameOrigin && (kind === 'cookies' || kind === 'local')

  if (kind === 'cookies') {
    const items = diffKeyValueEntries(
      left.cookies.map((c) => ({ key: `${c.name} (${c.domain}${c.path})`, value: c.value, sensitive: c.sensitive })),
      right.cookies.map((c) => ({ key: `${c.name} (${c.domain}${c.path})`, value: c.value, sensitive: c.sensitive }))
    )
    return {
      kind,
      leftLabel: `Tab #${leftTabId} (${left.origin || 'unknown'})`,
      rightLabel: `Tab #${rightTabId} (${right.origin || 'unknown'})`,
      sharedStorageLikely,
      items,
    }
  }

  const leftList = kind === 'local' ? left.localStorage : left.sessionStorage
  const rightList = kind === 'local' ? right.localStorage : right.sessionStorage
  const items = diffKeyValueEntries(leftList, rightList)

  return {
    kind,
    leftLabel: `Tab #${leftTabId} (${left.origin || 'unknown'})`,
    rightLabel: `Tab #${rightTabId} (${right.origin || 'unknown'})`,
    sharedStorageLikely,
    items,
  }
}

/** Sniff hostnames actually requested by the given tab (page host + performance resource entries) */
export async function sniffPageDomains(tabId: number): Promise<string[]> {
  const tab = await chrome.tabs.get(tabId)
  const domains = new Set<string>()
  const addHost = (raw?: string) => {
    if (!raw) return
    try {
      const u = new URL(raw)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) {
        domains.add(u.hostname.toLowerCase())
      }
    } catch {
      // ignore non-URL
    }
  }
  addHost(tab.url)

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: () => {
        const urls: string[] = [window.location.href]
        try {
          const entries = performance.getEntriesByType('resource')
          for (const e of entries) {
            if (e.name) urls.push(e.name)
          }
        } catch {
          // ignore
        }
        return urls
      },
    })
    const urls = (results[0]?.result as string[] | undefined) || []
    for (const u of urls) addHost(u)
  } catch {
    // Restricted page (chrome:// etc.)
  }

  return Array.from(domains).sort()
}
