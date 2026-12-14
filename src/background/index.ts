import { compileSessionRules } from '../shared/compiler'
import type { ExtensionSnapshot, RuntimeRequest, SpaceSummary } from '../shared/types'
import { controlledOpenUrl } from './controlled-open'
import { NativeBridgeController } from './native-bridge'
import {
  deleteCookieForTab,
  deleteWebStorageInTab,
  diffSiteDataBetweenTabs,
  readSiteData,
  setCookieForTab,
  setWebStorageInTab,
  sniffPageDomains,
} from './site-data'
import {
  appendAudit,
  applyPresetToSpace,
  deletePresetRecord,
  getAgentPolicy,
  getAuditLog,
  getBindings,
  getPresets,
  getUndoMap,
  importPresetRecords,
  pruneStaleWindows,
  saveAgentPolicy,
  savePresetRecord,
  undoSpaceChange,
  updateSpaceBinding,
} from './state'

const CONTEXT_MENU_OPEN_LINK = 'egoheader-open-link-in-space'

let syncInFlight: Promise<SyncResult> | null = null
let syncRerunRequested = false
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

async function runSyncOnce(): Promise<SyncResult> {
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

    await pruneStaleWindows(openWindowIds)
    const bindings = await getBindings()
    const compiled = compileSessionRules(bindings, tabsByWindow)

    const existing = await chrome.declarativeNetRequest.getSessionRules()
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: existing.map((r) => r.id),
      addRules: compiled.rules,
    })

    // Read-back verification
    const verified = await chrome.declarativeNetRequest.getSessionRules()
    lastCoveredTabsByWindow = compiled.coveredTabsByWindow
    lastSyncError = null

    // Update per-tab colorful badges across all normal windows
    await Promise.all(
      windows.flatMap((win) => {
        if (typeof win.id !== 'number') return []
        const binding = bindings[win.id]
        const covered = new Set(compiled.coveredTabsByWindow[win.id] || [])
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
                await chrome.action.setBadgeText({ tabId: tab.id, text: binding.shortName.slice(0, 4) })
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
      coveredTabsByWindow: compiled.coveredTabsByWindow,
      ruleCount: verified.length,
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

export function scheduleSync(): Promise<SyncResult> {
  if (syncInFlight) {
    syncRerunRequested = true
    return syncInFlight
  }

  syncInFlight = (async () => {
    let result: SyncResult = { ok: true, coveredTabsByWindow: {}, ruleCount: 0 }
    try {
      do {
        syncRerunRequested = false
        result = await runSyncOnce()
      } while (syncRerunRequested)
    } finally {
      syncInFlight = null
    }
    return result
  })()

  return syncInFlight
}

async function buildSpaces(): Promise<SpaceSummary[]> {
  const [windows, bindings, agentPolicy] = await Promise.all([
    chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
    getBindings(),
    getAgentPolicy(),
  ])

  const allowedSet = new Set(agentPolicy.allowedWindowIds)
  return windows
    .filter((w): w is chrome.windows.Window & { id: number } => typeof w.id === 'number')
    .map((win) => {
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

      return {
        windowId: win.id,
        focused: Boolean(win.focused),
        tabCount: tabs.length,
        activeTabId: activeTab?.id ?? null,
        activeTabTitle: activeTab?.title || '',
        activeTabUrl: activeTab?.url || '',
        activeTabOrigin: activeTab?.origin ?? null,
        tabs,
        binding,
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
      title: '用 EgoHeader 当前 Space 环境打开链接',
      contexts: ['link'],
    })
  })
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_OPEN_LINK || !info.linkUrl || !tab?.windowId) return
  void controlledOpenUrl({
    windowId: tab.windowId,
    url: info.linkUrl,
    active: true,
    syncRules: scheduleSync,
  }).catch((err) => {
    console.error('[EgoHeader] controlled open from context menu failed:', err)
  })
})

// Tab & Window lifecycle listeners for automatic Space tracking
chrome.tabs.onCreated.addListener(() => void scheduleSync())
chrome.tabs.onRemoved.addListener(() => void scheduleSync())
chrome.tabs.onAttached.addListener(() => void scheduleSync())
chrome.tabs.onDetached.addListener(() => void scheduleSync())
chrome.tabs.onReplaced.addListener(() => void scheduleSync())
chrome.windows.onRemoved.addListener(() => void scheduleSync())

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus()
  void scheduleSync()
  void bridge.ensureConnection()
})

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus()
  void scheduleSync()
  void bridge.ensureConnection()
})

async function handleRequest(msg: RuntimeRequest): Promise<unknown> {
  switch (msg.type) {
    case 'GET_SNAPSHOT':
      await scheduleSync()
      return buildSnapshot(msg.windowId, msg.tabId)

    case 'APPLY_PRESET': {
      const { binding, undo } = await applyPresetToSpace(msg.windowId, msg.presetId, 'user')
      const sync = await scheduleSync()
      await appendAudit({
        actor: 'user',
        action: 'applyPreset',
        windowId: msg.windowId,
        spaceAlias: binding?.alias,
        summary: undo.summary,
        ok: sync.ok,
        undoId: undo.id,
      })
      broadcastStateChanged()
      return buildSnapshot(msg.windowId)
    }

    case 'UPDATE_BINDING': {
      const { binding } = await updateSpaceBinding(msg.windowId, msg.patch, 'user')
      await scheduleSync()
      broadcastStateChanged()
      return { binding, snapshot: await buildSnapshot(msg.windowId) }
    }

    case 'UNBIND_SPACE': {
      await applyPresetToSpace(msg.windowId, null, 'user')
      await scheduleSync()
      broadcastStateChanged()
      return buildSnapshot(msg.windowId)
    }

    case 'UNDO_SPACE': {
      await undoSpaceChange(msg.windowId, msg.undoId)
      await scheduleSync()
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
      return readSiteData(msg.tabId)

    case 'SET_COOKIE':
      await setCookieForTab(msg.tabId, msg.cookie)
      return readSiteData(msg.tabId)

    case 'DELETE_COOKIE':
      await deleteCookieForTab(msg.tabId, msg.cookie)
      return readSiteData(msg.tabId)

    case 'SET_WEB_STORAGE':
      await setWebStorageInTab(msg.tabId, msg.area, msg.key, msg.value, msg.expectedOrigin)
      return readSiteData(msg.tabId)

    case 'DELETE_WEB_STORAGE':
      await deleteWebStorageInTab(msg.tabId, msg.area, msg.key, msg.expectedOrigin)
      return readSiteData(msg.tabId)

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

  handleRequest(msg)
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
void scheduleSync()
void bridge.ensureConnection()
