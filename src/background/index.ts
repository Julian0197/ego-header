import { isWindowAllowed } from './policy'
import { compileSessionRules } from '../shared/compiler'
import type { AgentPolicy, ExtensionSnapshot, RuntimeRequest, SpaceBinding, SpaceSummary } from '../shared/types'
import { controlledOpenUrl, openSpaceLink } from './controlled-open'
import { onTabLoad, syncLinkHandlers } from './new-tab-links'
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
  getUiHistory,
  getUndoMap,
  getWindowTerm,
  importPresetRecords,
  persistOpenSpaces,
  pruneStaleWindows,
  restorePersistedSpaces,
  setSpaceAccess,
  setWindowTerm,
  savePresetRecord,
} from './state'

const CONTEXT_MENU_OPEN_LINK = 'egoheader-open-link-in-space'

let syncQueued = false
let hasPendingRestore = false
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
const windowRules = new Map<number, Rule[]>()

function sameRules(expected: Rule[], actual: Rule[]) {
  const signatures = new Set(expected.map(ruleSignature))
  return actual.length === signatures.size && actual.every((rule) => signatures.has(ruleSignature(rule)))
}

async function replaceRules(previous: Rule[], next: Rule[]) {
  const signatures = new Set(next.map(ruleSignature))
  const unchanged = new Set(previous.filter((rule) => signatures.has(ruleSignature(rule))).map((r) => r.id))
  const removed = previous.filter((r) => !unchanged.has(r.id))
  const added = next.filter((r) => !unchanged.has(r.id))
  if (!removed.length && !added.length) return
  const dnr = chrome.declarativeNetRequest
  await dnr.updateSessionRules({ removeRuleIds: removed.map((r) => r.id), addRules: added })
  try {
    const verified = await dnr.getSessionRules()
    if (!sameRules(next, verified)) throw new Error('浏览器规则回读不一致')
  } catch (err) {
    await dnr.updateSessionRules({ removeRuleIds: added.map((r) => r.id), addRules: removed })
    throw err
  }
}

// Reconcile on lifecycle events and writes. A UI read only needs a retry if it
// raced a tab change, storage was reset, or the previous sync failed.
let syncedInputs = ''
function syncKey(windows: chrome.windows.Window[], bindings: Record<number, SpaceBinding>) {
  return JSON.stringify(
    windows.map((w) => [w.id, w.id == null ? null : bindings[w.id]?.revision, w.tabs?.map((t) => t.id)])
  )
}

const badges = new Map<number, string>()
async function updateBadge(tabId: number, text: string, color?: string) {
  const key = JSON.stringify([text, color])
  if (badges.get(tabId) === key) return
  try {
    await chrome.action.setBadgeText({ tabId, text })
    if (color) await chrome.action.setBadgeBackgroundColor({ tabId, color })
    badges.set(tabId, key)
  } catch {
    // A closed tab or failed write must not leave a false cache hit.
    badges.delete(tabId)
  }
}

export async function scheduleSync(change?: Parameters<SyncRules>[0]): Promise<SyncResult> {
  try {
    // Read the independent inputs together. New blank tabs can navigate immediately.
    const [windows, initialBindings, existing] = await Promise.all([
      chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
      getBindings(),
      chrome.declarativeNetRequest.getSessionRules(),
    ])
    let bindings = initialBindings
    if (!change) {
      const recovery = await restorePersistedSpaces(windows)
      hasPendingRestore = recovery.hasPending
      if (recovery.restored) bindings = await getBindings()
    }
    const openWindowIds = new Set<number>()
    const tabsByWindow: Record<number, number[]> = {}

    for (const win of windows) {
      if (typeof win.id !== 'number') continue
      openWindowIds.add(win.id)
      tabsByWindow[win.id] = (win.tabs || [])
        .map((t) => t.id)
        .filter((id): id is number => typeof id === 'number' && id >= 0)
    }

    if (change) {
      if (!openWindowIds.has(change.windowId)) throw new Error('目标 Space 已关闭')
      if (change.binding) bindings[change.windowId] = change.binding
      else delete bindings[change.windowId]
    }
    const compiled = compileSessionRules(bindings, tabsByWindow)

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
    windowRules.clear()
    for (const id of openWindowIds) {
      lastCoveredTabsByWindow[id] = tabsByWindow[id].filter((tabId) => coveredIds.has(tabId))
      const first = lastCoveredTabsByWindow[id][0]
      if (
        lastSyncError ||
        !bindings[id] ||
        bindings[id].paused ||
        first == null ||
        bindings[id].filter.rules?.some((r) => r.type === 'tab' && r.mode === 'include')
      )
        continue
      // All compiled rules for one Space share the same tab list, including URL exclusions.
      windowRules.set(
        id,
        installed.filter((r) => r.condition.tabIds?.includes(first))
      )
    }
    syncLinkHandlers(windows, windowRules)

    if (!change && await pruneStaleWindows(openWindowIds)) bridge.disconnect()

    const openTabs = new Set<number>()
    const updates: Promise<void>[] = []
    for (const id of openWindowIds) {
      const binding = bindings[id]
      const label = binding?.shortName.replace(/[-_·\s]/g, '').slice(0, 4)
      for (const tabId of tabsByWindow[id]) {
        openTabs.add(tabId)
        if (!binding) updates.push(updateBadge(tabId, ''))
        else if (binding.paused) updates.push(updateBadge(tabId, '||', '#64748b'))
        else if (coveredIds.has(tabId)) updates.push(updateBadge(tabId, label, binding.color || '#0284c7'))
        else updates.push(updateBadge(tabId, '!', '#d97706'))
      }
    }
    for (const id of badges.keys()) if (!openTabs.has(id)) badges.delete(id)
    await Promise.all(updates)
    syncedInputs = syncKey(windows, bindings)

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

// Start updating DNR before any window/storage reads. A full reconciliation below
// verifies the result and handles cold starts, concurrent edits and moved tabs.
async function includeNewTab(tab: chrome.tabs.Tab) {
  const id = tab.id
  const rules = windowRules.get(tab.windowId)
  if (id == null || id < 0 || !rules?.length || rules[0].condition.tabIds?.includes(id)) return
  const addRules = rules.map((r) => ({
    ...r,
    condition: { ...r.condition, tabIds: [...(r.condition.tabIds ?? []), id] },
  }))
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: rules.map((r) => r.id), addRules })
}

let pendingNewTab: chrome.tabs.Tab | undefined

function queueSync(created?: chrome.tabs.Tab) {
  // If another tab event (including a move) arrives before the queue drains,
  // rely on the current window snapshot rather than an obsolete creation event.
  pendingNewTab = syncQueued ? undefined : created
  if (syncQueued) return
  syncQueued = true
  void serialize(async () => {
    syncQueued = false
    const tab = pendingNewTab
    pendingNewTab = undefined
    if (tab) await includeNewTab(tab).catch(() => windowRules.clear())
    await scheduleSync()
    broadcastStateChanged()
  })
}

async function readSpaces({
  policy,
  windowId,
  verify,
}: { policy?: AgentPolicy; windowId?: number; verify?: boolean } = {}): Promise<{
  spaces: SpaceSummary[]
  agentPolicy: AgentPolicy
}> {
  const [windows, bindings, agentPolicy, revisions, names] = await Promise.all([
    windowId == null
      ? chrome.windows.getAll({ populate: true, windowTypes: ['normal'] })
      : chrome.windows.get(windowId, { populate: true, windowTypes: ['normal'] }).then((win) => [win]),
    getBindings(),
    policy ?? getAgentPolicy(),
    getRevisions(),
    getWindowNames(),
  ])

  if (verify && (lastSyncError || syncedInputs !== syncKey(windows, bindings))) {
    await scheduleSync()
    return readSpaces()
  }

  const spaces: SpaceSummary[] = windows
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
        agentAllowed: isWindowAllowed(win.id, agentPolicy),
        lastError: lastSyncError,
      }
    })
  return { spaces, agentPolicy }
}

function broadcastStateChanged(): void {
  chrome.runtime.sendMessage({ type: 'EGOHEADER_STATE_UPDATED' }).catch(() => {
    // No open popup/dashboard listeners
  })
}

const bridge = new NativeBridgeController({
  getSpaces: async (policy, windowId) => (await readSpaces({ policy, windowId })).spaces,
  syncRules: scheduleSync,
  notifyUi: broadcastStateChanged,
})

async function buildSnapshot(windowId?: number, tabId?: number, verify = false): Promise<ExtensionSnapshot> {
  const [{ spaces, agentPolicy }, presets, auditLog, undoMap, windowTerm, uiHistory] = await Promise.all([
    readSpaces({ verify }),
    getPresets(),
    getAuditLog(),
    getUndoMap(),
    getWindowTerm(),
    getUiHistory(),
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
    currentWindowId: resolvedWindowId,
    currentTabId: resolvedTabId,
    windowTerm,
    recentWindowNames: uiHistory.recentWindowNames,
    headerValueHistory: uiHistory.headerValueHistory,
    spaces,
    presets,
    agentPolicy,
    auditLog,
    bridgeStatus: bridge.getStatus(),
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
chrome.tabs.onRemoved.addListener(() => queueSync())
chrome.tabs.onAttached.addListener(() => queueSync())
chrome.tabs.onDetached.addListener(() => queueSync())
chrome.tabs.onReplaced.addListener(() => queueSync())
chrome.windows.onRemoved.addListener(() => queueSync())
chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
  if (change.status === 'loading' || change.status === 'complete') onTabLoad(tab)
  if (change.url) {
    if (hasPendingRestore) {
      queueSync()
    } else if (typeof tab.windowId === 'number') {
      void serialize(async () => {
        const [bindings, names] = await Promise.all([getBindings(), getWindowNames()])
        if (bindings[tab.windowId] || names[tab.windowId]) await persistOpenSpaces()
      }).catch(() => {})
    }
  }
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
      return buildSnapshot(msg.windowId, msg.tabId, true)

    case 'RENAME_SPACE':
      await renameWindow(msg.windowId, msg.name)
      broadcastStateChanged()
      return buildSnapshot(msg.windowId)

    case 'APPLY_PRESET': {
      await changeSpace(msg.windowId, { presetId: msg.presetId }, 'user', scheduleSync)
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

    case 'SET_SPACE_ACCESS':
      await setSpaceAccess(msg.windowId, msg.allowed)
      await bridge.ensureConnection()
      broadcastStateChanged()
      return buildSnapshot()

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

    case 'SET_WINDOW_TERM':
      await setWindowTerm(msg.term)
      broadcastStateChanged()
      return buildSnapshot()

    case 'DIFF_SITE_DATA':
      return diffSiteDataBetweenTabs(msg.leftTabId, msg.rightTabId, msg.kind)

    default:
      throw new Error('未知消息类型')
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !('type' in message)) return false
  // Never expose the popup/dashboard API (including storage and credentials) to content scripts.
  if (message.type === 'OPEN_SPACE_LINK') {
    serialize(async () => {
      if (!sender.tab || !windowRules.has(sender.tab.windowId)) throw new Error('窗口未启用新标签规则')
      await openSpaceLink(sender, message as { url?: unknown; active?: unknown }, scheduleSync)
    }).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false })
    )
    return true
  }
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith('chrome-extension://' + chrome.runtime.id + '/')) {
    sendResponse({ ok: false })
    return false
  }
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
