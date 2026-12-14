import {
  diffKeyValueEntries,
  isSensitiveCookie,
  isSensitiveStorageKey,
  makeCookieKey,
} from '../shared/storage-utils'
import type { CookieItem, SiteDataSnapshot, SiteDiffResult, StorageEntry } from '../shared/types'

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
  try {
    const stores = await chrome.cookies.getAllCookieStores()
    const match = stores.find((s) => s.tabIds.includes(tabId))
    if (match) return match.id
  } catch {
    // Fallback to default store
  }
  return '0'
}

async function getCookiesForUrl(url: string, storeId: string): Promise<CookieItem[]> {
  const collected = new Map<string, CookieItem>()

  const addRaw = (rawList: chrome.cookies.Cookie[]) => {
    for (const c of rawList) {
      const partitionTopLevelSite = (c as unknown as { partitionKey?: { topLevelSite?: string } }).partitionKey
        ?.topLevelSite
      const key = makeCookieKey({
        storeId: c.storeId,
        partitionTopLevelSite,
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

export async function readSiteData(tabId: number): Promise<SiteDataSnapshot> {
  const tab = await chrome.tabs.get(tabId)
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

  const storeId = await resolveCookieStoreId(tabId)
  const [cookies, storage] = await Promise.all([getCookiesForUrl(url, storeId), readWebStorageInTab(tabId)])

  return {
    tabId,
    windowId: tab.windowId,
    origin: storage.origin || origin,
    url,
    cookies,
    localStorage: storage.local,
    sessionStorage: storage.session,
    error: storage.error,
  }
}

export async function setCookieForTab(
  tabId: number,
  cookie: {
    name: string
    value: string
    domain?: string
    path?: string
    secure?: boolean
    httpOnly?: boolean
    sameSite?: chrome.cookies.SameSiteStatus
    expirationDate?: number
    hostOnly?: boolean
    partitionTopLevelSite?: string
  }
): Promise<void> {
  const tab = await chrome.tabs.get(tabId)
  if (!tab.url || !safeOrigin(tab.url)) {
    throw new Error('仅支持在 HTTP(S) 页面写入 Cookie')
  }
  const storeId = await resolveCookieStoreId(tabId)
  const details: chrome.cookies.SetDetails = {
    url: tab.url,
    storeId,
    name: cookie.name.trim(),
    value: cookie.value,
    path: cookie.path || '/',
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    expirationDate: cookie.expirationDate,
  }
  // Preserve hostOnly by omitting `domain` when hostOnly is true
  if (cookie.domain && !cookie.hostOnly) {
    details.domain = cookie.domain
  }
  if (cookie.partitionTopLevelSite) {
    ;(details as unknown as { partitionKey?: { topLevelSite: string } }).partitionKey = {
      topLevelSite: cookie.partitionTopLevelSite,
    }
  }
  const saved = await chrome.cookies.set(details)
  if (!saved) {
    throw new Error('写入 Cookie 失败（请检查 Domain / Secure / SameSite 属性约束）')
  }
}

export async function deleteCookieForTab(
  _tabId: number,
  cookie: {
    name: string
    domain: string
    path: string
    secure: boolean
    storeId: string
    partitionTopLevelSite?: string
  }
): Promise<void> {
  const cleanHost = cookie.domain.replace(/^\./, '')
  const protocol = cookie.secure ? 'https:' : 'http:'
  const url = `${protocol}//${cleanHost}${cookie.path || '/'}`
  const details: chrome.cookies.CookieDetails = {
    url,
    name: cookie.name,
    storeId: cookie.storeId,
  }
  if (cookie.partitionTopLevelSite) {
    ;(details as unknown as { partitionKey?: { topLevelSite: string } }).partitionKey = {
      topLevelSite: cookie.partitionTopLevelSite,
    }
  }
  await chrome.cookies.remove(details)
}

export async function setWebStorageInTab(
  tabId: number,
  area: 'local' | 'session',
  key: string,
  value: string,
  expectedOrigin?: string
): Promise<void> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    args: [area, key, value, expectedOrigin || null],
    func: (storageArea: string, k: string, v: string, originGuard: string | null) => {
      if (originGuard && window.location.origin !== originGuard) {
        return { ok: false, error: `页面已跳转到 ${window.location.origin}，已取消写入` }
      }
      const target = storageArea === 'local' ? window.localStorage : window.sessionStorage
      target.setItem(k, v)
      return { ok: true }
    },
  })
  const res = results[0]?.result as { ok: boolean; error?: string } | undefined
  if (!res?.ok) {
    throw new Error(res?.error || '写入 Web Storage 失败')
  }
}

export async function deleteWebStorageInTab(
  tabId: number,
  area: 'local' | 'session',
  key: string,
  expectedOrigin?: string
): Promise<void> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    args: [area, key, expectedOrigin || null],
    func: (storageArea: string, k: string, originGuard: string | null) => {
      if (originGuard && window.location.origin !== originGuard) {
        return { ok: false, error: `页面已跳转到 ${window.location.origin}，已取消删除` }
      }
      const target = storageArea === 'local' ? window.localStorage : window.sessionStorage
      target.removeItem(k)
      return { ok: true }
    },
  })
  const res = results[0]?.result as { ok: boolean; error?: string } | undefined
  if (!res?.ok) {
    throw new Error(res?.error || '删除 Web Storage 失败')
  }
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
