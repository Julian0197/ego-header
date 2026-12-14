import { compileSessionRules } from '../shared/compiler'
import type { ExtensionSnapshot, RuntimeRequest, SpaceSummary } from '../shared/types'
import { controlledOpenUrl } from './controlled-open'
import { NativeBridgeController } from './native-bridge'
import {
  deleteCookieForTab,
  diffSiteDataBetweenTabs,
  readSiteData,
  setCookieForTab,
  updateWebStorage,
  sniffPageDomains,
} from './site-data'
import {
  appendAudit,
  changeSpace,
  serialize,
  getRevisions,
  type SyncRules,
  deletePresetRecord,
  getAgentPolicy,
  getAuditLog,
  getBindings,
  getWindowNames,
  renameWindow,
  getPresets,
  getUndoMap,
  importPresetRecords,
  pruneStaleWindows,
  saveAgentPolicy,
  savePresetRecord,
} from './state'

const CONTEXT_MENU_OPEN_LINK = 'egoheader-open-link-in-space'

let syncQueued = false
let lastCoveredTabsByWindow: Record<number, number[]> = {}
let lastSyncError: string | null = null

interface SyncResult {
  ok: boolean
  error?: string
  coveredTabsByWindow: Record<number, number[]>
  ruleCount: number
}

function safeOrigin(url?: string): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null
  } catch {
    return null
  }
}

function ruleSignature(rule: chrome.declarativeNetRequest.Rule) {
  const { tabIds, requestDomains, resourceTypes, urlFilter } = rule.condition
  return JSON.stringify([
    rule.id,
    rule.priority ?? 1,
    rule.action.type,
    rule.action.requestHeaders?.map((h) => [h.header.toLowerCase(), h.operation, h.value]),
    rule.action.responseHeaders?.map((h) => [h.header.toLowerCase(), h.operation, h.value]),
    rule.condition.requestMethods?.slice().sort(),
    rule.condition.excludedRequestMethods?.slice().sort(),
    rule.condition.regexFilter,
    tabIds?.slice().sort(),
    requestDomains?.slice().sort(),
    resourceTypes?.slice().sort(),
    urlFilter,
    rule.condition.isUrlFilterCaseSensitive ?? false,
  ])
}

type Rule = chrome.declarativeNetRequest.Rule

function sameRules(expected: Rule[], actual: Rule[]) {
  const signatures = new Set(expected.map(ruleSignature))
  return actual.length === signatures.size && actual.every((rule) => signatures.has(ruleSignature(rule)))
}

async function replaceRules(previous: Rule[], next: Rule[]) {
  if (sameRules(next, previous)) return
  const dnr = chrome.declarativeNetRequest
  await dnr.updateSessionRules({ removeRuleIds: previous.map((r) => r.id), addRules: next })
  try {
    const verified = await dnr.getSessionRules()
    if (!sameRules(next, verified)) throw new Error('浏览器规则回读不一致')
  } catch (err) {
    await dnr.updateSessionRules({ removeRuleIds: next.map((r) => r.id), addRules: previous })
    throw err
  }
}

export async function scheduleSync(change?: Parameters<SyncRules>[0]): Promise<SyncResult> {
  try {
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] })
    const openWindowIds = new Set<number>()
    const tabsByWindow: Record<number, number[]> = {}

    for (const win of windows) {
      if (typeof win.id !== 'number') continue
      openWindowIds.add(win.id)
      tabsByWindow[win.id] = (win.tabs || [])
        .map((t) => t.id)
        .filter((id): id is number => typeof id === 'number' && id >= 0)
    }

    if (!change) await pruneStaleWindows(openWindowIds)
    const bindings = await getBindings()
    if (change) {
      if (!openWindowIds.has(change.windowId)) throw new Error('目标 Space 已关闭')
      if (change.binding) bindings[change.windowId] = change.binding
      else delete bindings[change.windowId]
    }
    const compiled = compileSessionRules(bindings, tabsByWindow)

    const existing = await chrome.declarativeNetRequest.getSessionRules()
    let installed = compiled.rules
    lastSyncError = null
    try {
      await replaceRules(existing, installed)
    } catch (err) {
      if (!change || (change.binding && !change.binding.paused)) throw err
      // Stop this window without rebuilding other windows from rejected input.
      const stop = new Set(tabsByWindow[change.windowId])
      installed = existing.flatMap((rule) => {
        const tabIds = rule.condition.tabIds?.filter((id) => id >= 0 && !stop.has(id))
        return tabIds?.length ? [{ ...rule, condition: { ...rule.condition, tabIds } }] : []
      })
      await replaceRules(existing, installed)
      lastSyncError = '当前 Space 已停用，其他窗口仍使用原规则'
    }
    const coveredIds = new Set(installed.flatMap((rule) => rule.condition.tabIds ?? []))
    lastCoveredTabsByWindow = {}
    for (const id of openWindowIds) {
      lastCoveredTabsByWindow[id] = tabsByWindow[id].filter((tabId) => coveredIds.has(tabId))
    }

    // Update per-tab colorful badges across all normal windows
    await Promise.all(
      windows.flatMap((win) => {
        if (typeof win.id !== 'number') return []
        const binding = bindings[win.id]
        const covered = new Set(lastCoveredTabsByWindow[win.id] || [])
        return (win.tabs || [])
          .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
          .map(async (tab) => {
            try {
              if (!binding) {
                await chrome.action.setBadgeText({ tabId: tab.id, text: '' })
              } else if (binding.paused) {
                await chrome.action.setBadgeText({ tabId: tab.id, text: '||' })
                await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#64748b' })
              } else if (covered.has(tab.id)) {
                await chrome.action.setBadgeText({
                  tabId: tab.id,
                  text: binding.shortName.replace(/[-_·\s]/g, '').slice(0, 4),
                })
                await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: binding.color || '#0284c7' })
              } else {
                await chrome.action.setBadgeText({ tabId: tab.id, text: '!' })
                await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#d97706' })
              }
            } catch {
              // Tab may have closed mid-update
            }
          })
      })
    )

    return {
      ok: true,
      coveredTabsByWindow: lastCoveredTabsByWindow,
      ruleCount: installed.length,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    lastSyncError = message
    return {
      ok: false,
      error: message,
      coveredTabsByWindow: lastCoveredTabsByWindow,
      ruleCount: 0,
    }
  }
}

function queueSync() {
  if (syncQueued) return
  syncQueued = true
  void serialize(async () => {
    syncQueued = false
    await scheduleSync()
    broadcastStateChanged()
  })
}

async function buildSpaces(): Promise<SpaceSummary[]> {
  const [windows, bindings, agentPolicy, revisions, names] = await Promise.all([
    chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
    getBindings(),
    getAgentPolicy(),
    getRevisions(),
    getWindowNames(),
  ])

  const allowedSet = new Set(agentPolicy.allowedWindowIds)
  return windows
    .filter((w): w is chrome.windows.Window & { id: number } => typeof w.id === 'number')
    .map((win, index) => {
      const tabs = (win.tabs || [])
        .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
        .map((t) => ({
          id: t.id,
          windowId: win.id,
          active: Boolean(t.active),
          title: t.title || t.url || 'New Tab',
          url: t.url || '',
          origin: safeOrigin(t.url),
        }))
      const activeTab = tabs.find((t) => t.active) || tabs[0] || null
      const binding = bindings[win.id] || null
      const covered = lastCoveredTabsByWindow[win.id] || []
      // Opening the dashboard must not hide the page that identifies the window.
      const page = activeTab?.origin
        ? activeTab
        : win.tabs?.filter((t) => safeOrigin(t.url)).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0]
      const pageHost = page?.url ? new URL(page.url).host : ''
      const customName = names[win.id] || binding?.alias || undefined
      const pageTitle = page?.title && page.title !== page.url ? page.title : ''

      return {
        windowId: win.id,
        name: customName || pageHost || `窗口 ${index + 1}`,
        customName,
        pageTitle,
        pageHost,
        focused: Boolean(win.focused),
        tabCount: tabs.length,
        activeTabId: activeTab?.id ?? null,
        activeTabTitle: activeTab?.title || '',
        activeTabUrl: activeTab?.url || '',
        activeTabOrigin: activeTab?.origin ?? null,
        tabs,
        binding,
        revision: binding?.revision ?? revisions[win.id] ?? 0,
        ruleInstalled: Boolean(binding && !binding.paused && covered.length > 0),
        coveredTabCount: covered.length,
        agentAllowed: allowedSet.has(win.id),
        lastError: lastSyncError,
      }
    })
}

function broadcastStateChanged(): void {
  chrome.runtime.sendMessage({ type: 'EGOHEADER_STATE_UPDATED' }).catch(() => {
    // No open popup/dashboard listeners
  })
}

const bridge = new NativeBridgeController({
  getSpaces: buildSpaces,
  syncRules: scheduleSync,
  notifyUi: broadcastStateChanged,
})

async function buildSnapshot(windowId?: number, tabId?: number): Promise<ExtensionSnapshot> {
  const [spaces, presets, agentPolicy, auditLog, undoMap, bridgeStatus] = await Promise.all([
    buildSpaces(),
    getPresets(),
    getAgentPolicy(),
    getAuditLog(),
    getUndoMap(),
    bridge.getStatus(),
  ])

  let resolvedWindowId = windowId ?? null
  let resolvedTabId = tabId ?? null

  if (resolvedWindowId === null) {
    const focused = spaces.find((s) => s.focused) || spaces[0]
    resolvedWindowId = focused?.windowId ?? null
  }
  if (resolvedTabId === null && resolvedWindowId !== null) {
    const space = spaces.find((s) => s.windowId === resolvedWindowId)
    resolvedTabId = space?.activeTabId ?? null
  }

  const lastUndoByWindow: Record<number, ExtensionSnapshot['lastUndoByWindow'][number]> = {}
  for (const s of spaces) {
    lastUndoByWindow[s.windowId] = undoMap[s.windowId]?.[0] ?? null
  }

  return {
    extensionId: chrome.runtime.id,
    currentWindowId: resolvedWindowId,
    currentTabId: resolvedTabId,
    spaces,
    presets,
    agentPolicy,
    auditLog,
    bridgeStatus,
    lastUndoByWindow,
    syncError: lastSyncError,
  }
}

function setupContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_OPEN_LINK,
      title: '用 EgoHeader 带规则打开链接',
      contexts: ['link'],
    })
  })
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_OPEN_LINK || !info.linkUrl || !tab?.windowId) return
  void serialize(() =>
    controlledOpenUrl({
      windowId: tab.windowId,
      url: info.linkUrl!,
      active: true,
      syncRules: scheduleSync,
    })
  ).catch((err) => {
    console.error('[EgoHeader] controlled open from context menu failed:', err)
  })
})

// Tab & Window lifecycle listeners for automatic Space tracking
chrome.tabs.onCreated.addListener(queueSync)
chrome.tabs.onActivated?.addListener(broadcastStateChanged)
chrome.tabs.onRemoved.addListener(queueSync)
chrome.tabs.onAttached.addListener(queueSync)
chrome.tabs.onDetached.addListener(queueSync)
chrome.tabs.onReplaced.addListener(queueSync)
chrome.windows.onRemoved.addListener(queueSync)
chrome.tabs.onUpdated.addListener((_tabId, change) => {
  if (change.url || change.title) broadcastStateChanged()
})

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus()
  queueSync()
  void bridge.ensureConnection()
})

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus()
  queueSync()
  void bridge.ensureConnection()
})

async function handleRequest(msg: RuntimeRequest): Promise<unknown> {
  switch (msg.type) {
    case 'GET_SNAPSHOT':
      await scheduleSync()
      return buildSnapshot(msg.windowId, msg.tabId)

    case 'RENAME_SPACE':
      await renameWindow(msg.windowId, msg.name)
      broadcastStateChanged()
      return buildSnapshot(msg.windowId)

    case 'APPLY_PRESET': {
      const { undo } = await changeSpace(msg.windowId, { presetId: msg.presetId }, 'user', scheduleSync)
      await appendAudit({
        actor: 'user',
        action: 'applyPreset',
        windowId: msg.windowId,
        spaceAlias: (await getWindowNames())[msg.windowId],
        summary: undo.summary,
        ok: true,
        undoId: undo.id,
      })
      broadcastStateChanged()
      return buildSnapshot(msg.windowId)
    }

    case 'UPDATE_BINDING': {
      const { binding } = await changeSpace(msg.windowId, { patch: msg.patch }, 'user', scheduleSync)
      broadcastStateChanged()
      return { binding, snapshot: await buildSnapshot(msg.windowId) }
    }

    case 'UNBIND_SPACE': {
      await changeSpace(msg.windowId, { presetId: null }, 'user', scheduleSync)
      broadcastStateChanged()
      return buildSnapshot(msg.windowId)
    }

    case 'UNDO_SPACE': {
      await changeSpace(msg.windowId, { undoId: msg.undoId }, 'user', scheduleSync)
      broadcastStateChanged()
      return buildSnapshot(msg.windowId)
    }

    case 'SAVE_PRESET': {
      await savePresetRecord(msg.preset)
      broadcastStateChanged()
      return buildSnapshot()
    }

    case 'DELETE_PRESET': {
      await deletePresetRecord(msg.presetId)
      broadcastStateChanged()
      return buildSnapshot()
    }

    case 'IMPORT_PRESETS': {
      await importPresetRecords(msg.presets)
      broadcastStateChanged()
      return buildSnapshot()
    }

    case 'CONTROLLED_OPEN':
      return controlledOpenUrl({
        windowId: msg.windowId,
        url: msg.url,
        active: msg.active,
        syncRules: scheduleSync,
      })

    case 'RELOAD_ACTIVE_TAB': {
      const [activeTab] = await chrome.tabs.query({ active: true, windowId: msg.windowId })
      if (activeTab?.id) {
        await chrome.tabs.reload(activeTab.id)
      }
      return { reloaded: Boolean(activeTab?.id) }
    }

    case 'SNIFF_PAGE_DOMAINS':
      return sniffPageDomains(msg.tabId)

    case 'UPDATE_AGENT_POLICY': {
      const policy = await saveAgentPolicy(msg.patch)
      if (policy.enabled) {
        await bridge.ensureConnection()
      } else {
        bridge.disconnect()
      }
      broadcastStateChanged()
      return buildSnapshot()
    }

    case 'RECONNECT_BRIDGE': {
      await bridge.reconnect()
      return buildSnapshot()
    }

    case 'GET_SITE_DATA':
      return readSiteData(msg.tabId, msg.windowId)

    case 'SET_COOKIE':
      await setCookieForTab(msg.target, msg.cookie, msg.cookieKey)
      return readSiteData(msg.target.tabId, msg.target.windowId)

    case 'DELETE_COOKIE':
      await deleteCookieForTab(msg.target, msg.cookieKey)
      return readSiteData(msg.target.tabId, msg.target.windowId)

    case 'SET_WEB_STORAGE':
    case 'DELETE_WEB_STORAGE':
      await updateWebStorage(msg.target, msg.area, msg.key, msg.type === 'SET_WEB_STORAGE' ? msg.value : null)
      return readSiteData(msg.target.tabId, msg.target.windowId)

    case 'DIFF_SITE_DATA':
      return diffSiteDataBetweenTabs(msg.leftTabId, msg.rightTabId, msg.kind)

    default:
      throw new Error('未知消息类型')
  }
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !('type' in message)) return false
  const msg = message as RuntimeRequest
  if (String(msg.type).startsWith('EGOHEADER_')) return false

  serialize(() => handleRequest(msg))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    )
  return true
})

// Boot reconcile
queueSync()
void bridge.ensureConnection()
