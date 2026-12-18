import { assertAgentChange } from './policy'
import { validateTraffic } from '../shared/traffic'
import { isSensitiveHeaderName, parseDomainFilter, validateHeaderRow } from '../shared/compiler'
import {
  extractWindowFingerprint,
  matchPersistedSpaces,
  sanitizeRestoredBinding,
  type PersistedSpaceRecord,
  type WindowFingerprint,
} from '../shared/recovery'
import {
  DEFAULT_PRESETS,
  LANE_COLORS,
  STORAGE_KEYS,
  deriveShortName,
  makeId,
} from '../shared/constants'
import type { AgentPolicy, AuditEntry, Preset, SpaceBinding, UndoRecord, WindowTerm } from '../shared/types'

const MAX_UNDO_PER_WINDOW = 15
const MAX_AUDIT_ENTRIES = 60
const MAX_PERSISTED_SPACES = 20
const PERSISTED_SPACE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const STARTUP_RECOVERY_WINDOW_MS = 30_000

interface RecoverySessionState {
  startedAt: number
  restoredIds: string[]
  touchedWindowIds: number[]
}

async function getRecoveryState(): Promise<RecoverySessionState> {
  const res = await chrome.storage.session.get(STORAGE_KEYS.SESSION_RECOVERY)
  const raw = res[STORAGE_KEYS.SESSION_RECOVERY] as Partial<RecoverySessionState> | undefined
  return {
    startedAt: typeof raw?.startedAt === 'number' ? raw.startedAt : Date.now(),
    restoredIds: Array.isArray(raw?.restoredIds) ? raw.restoredIds : [],
    touchedWindowIds: Array.isArray(raw?.touchedWindowIds) ? raw.touchedWindowIds : [],
  }
}

async function markWindowTouched(windowId: number): Promise<void> {
  const state = await getRecoveryState()
  if (state.touchedWindowIds.includes(windowId)) return
  state.touchedWindowIds = [...state.touchedWindowIds, windowId]
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION_RECOVERY]: state })
}

export async function getPersistedSpaces(): Promise<PersistedSpaceRecord[]> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.PERSISTED_SPACES)
  const raw = res[STORAGE_KEYS.PERSISTED_SPACES]
  if (!Array.isArray(raw)) return []
  const now = Date.now()
  return (raw as PersistedSpaceRecord[]).filter(
    (r) => r && typeof r.id === 'string' && typeof r.savedAt === 'number' && now - r.savedAt <= PERSISTED_SPACE_TTL_MS
  )
}

export async function persistOpenSpaces(
  windowsOverride?: chrome.windows.Window[],
  preserveUnrestored = false
): Promise<void> {
  const windows = windowsOverride ?? (await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }))
  if (!windows.length) return
  const [bindings, names, existing, recovery] = await Promise.all([
    getBindings(),
    getWindowNames(),
    getPersistedSpaces(),
    getRecoveryState(),
  ])
  const now = Date.now()
  const openIds = new Set<number>()
  const existingByWindow = new Map(existing.map((r) => [r.windowId, r]))
  const next: PersistedSpaceRecord[] = []

  const liveRecordIds: string[] = []
  windows.forEach((win, idx) => {
    const fp = extractWindowFingerprint(win, idx)
    if (!fp) return
    openIds.add(fp.windowId)
    const binding = bindings[fp.windowId] ?? null
    const customName = names[fp.windowId]
    if (!binding && !customName) return
    const prev = existingByWindow.get(fp.windowId)
    const id = prev?.id ?? makeId('space')
    liveRecordIds.push(id)
    next.push({
      id,
      windowId: fp.windowId,
      windowIndex: idx,
      ...(customName ? { customName } : {}),
      binding: binding ? clone(binding) : null,
      tabUrls: fp.tabUrls,
      tabOrigins: fp.tabOrigins,
      savedAt: now,
    })
  })

  // During startup recovery window, keep not-yet-restored records so late-loading windows can still match
  if (preserveUnrestored && now - recovery.startedAt <= STARTUP_RECOVERY_WINDOW_MS) {
    const usedIds = new Set(next.map((r) => r.id))
    const restoredSet = new Set(recovery.restoredIds)
    for (const r of existing) {
      if (!openIds.has(r.windowId) && !usedIds.has(r.id) && !restoredSet.has(r.id)) {
        next.push(r)
      }
    }
  }

  // Mark live-session records as already active in this session so they never cross-match onto other windows
  const mergedRestored = [...new Set([...recovery.restoredIds, ...liveRecordIds])]
  await Promise.all([
    chrome.storage.local.set({ [STORAGE_KEYS.PERSISTED_SPACES]: next.slice(0, MAX_PERSISTED_SPACES) }),
    chrome.storage.session.set({
      [STORAGE_KEYS.SESSION_RECOVERY]: { ...recovery, restoredIds: mergedRestored },
    }),
  ])
}

export async function restorePersistedSpaces(
  windows: chrome.windows.Window[]
): Promise<{ restored: boolean; hasPending: boolean }> {
  const existing = await getPersistedSpaces()
  if (!existing.length) return { restored: false, hasPending: false }

  const [bindings, names, recovery] = await Promise.all([getBindings(), getWindowNames(), getRecoveryState()])
  const now = Date.now()
  const restoredSet = new Set(recovery.restoredIds)
  const pending = existing.filter((r) => !restoredSet.has(r.id) && (r.binding || r.customName))
  if (!pending.length) return { restored: false, hasPending: false }
  if (now - recovery.startedAt > STARTUP_RECOVERY_WINDOW_MS) return { restored: false, hasPending: false }

  const openFingerprints = windows
    .map((win, idx) => extractWindowFingerprint(win, idx))
    .filter((fp): fp is WindowFingerprint => fp !== null)
  const skipWindowIds = new Set<number>([
    ...Object.keys(bindings).map(Number),
    ...Object.keys(names).map(Number),
    ...recovery.touchedWindowIds,
  ])
  const matches = matchPersistedSpaces(pending, openFingerprints, skipWindowIds)
  if (!matches.length) {
    // Persist initial startedAt so the 30s window is anchored cleanly in session storage
    await chrome.storage.session.set({ [STORAGE_KEYS.SESSION_RECOVERY]: recovery })
    return { restored: false, hasPending: true }
  }

  for (const { record, windowId, sameWindowId } of matches) {
    if (record.binding) {
      bindings[windowId] = sanitizeRestoredBinding(record.binding, windowId, sameWindowId)
    }
    if (record.customName) {
      const taken = Object.entries(names).some(
        ([id, n]) => Number(id) !== windowId && n.toLowerCase() === record.customName!.toLowerCase()
      )
      if (!taken) names[windowId] = record.customName
    }
    recovery.restoredIds.push(record.id)
    if (!recovery.touchedWindowIds.includes(windowId)) recovery.touchedWindowIds.push(windowId)
  }

  await chrome.storage.session.set({
    [STORAGE_KEYS.SESSION_BINDINGS]: bindings,
    [STORAGE_KEYS.SESSION_NAMES]: names,
    [STORAGE_KEYS.SESSION_RECOVERY]: recovery,
  })
  const remaining = pending.filter((r) => !recovery.restoredIds.includes(r.id))
  await persistOpenSpaces(windows, remaining.length > 0)
  return { restored: true, hasPending: remaining.length > 0 }
}

function clone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val))
}

interface UiPrefs {
  windowTerm?: WindowTerm
  detectedBrowser?: string
  recentWindowNames?: string[]
  headerValueHistory?: Record<string, string[]>
}

const MAX_RECENT_WINDOW_NAMES = 8
const MAX_HISTORY_HEADERS = 24
const MAX_HISTORY_VALUES_PER_HEADER = 10
const MAX_HISTORY_VALUE_LENGTH = 120

export async function getUiHistory(): Promise<{
  recentWindowNames: string[]
  headerValueHistory: Record<string, string[]>
}> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.UI_PREFS)
  const prefs = res[STORAGE_KEYS.UI_PREFS] as UiPrefs | undefined
  return {
    recentWindowNames: Array.isArray(prefs?.recentWindowNames) ? prefs.recentWindowNames : [],
    headerValueHistory:
      prefs?.headerValueHistory && typeof prefs.headerValueHistory === 'object' ? prefs.headerValueHistory : {},
  }
}

export async function recordWindowNameHistory(name: string): Promise<void> {
  const text = name.trim()
  if (!text || /^\d+$/.test(text)) return
  const res = await chrome.storage.local.get(STORAGE_KEYS.UI_PREFS)
  const prefs = (res[STORAGE_KEYS.UI_PREFS] as UiPrefs | undefined) ?? {}
  const prev = Array.isArray(prefs.recentWindowNames) ? prefs.recentWindowNames : []
  const next = [text, ...prev.filter((n) => n.toLowerCase() !== text.toLowerCase())].slice(0, MAX_RECENT_WINDOW_NAMES)
  await chrome.storage.local.set({ [STORAGE_KEYS.UI_PREFS]: { ...prefs, recentWindowNames: next } })
}

export async function recordHeaderValueHistory(
  rows: { name: string; value: string; enabled: boolean; operation: string }[]
): Promise<void> {
  const candidates = rows.filter(
    (r) =>
      r.enabled &&
      r.operation === 'set' &&
      r.name.trim() &&
      r.value.trim() &&
      r.value.length <= MAX_HISTORY_VALUE_LENGTH &&
      !isSensitiveHeaderName(r.name) &&
      validateHeaderRow({ name: r.name, value: r.value, operation: 'set' }).valid
  )
  if (!candidates.length) return
  const res = await chrome.storage.local.get(STORAGE_KEYS.UI_PREFS)
  const prefs = (res[STORAGE_KEYS.UI_PREFS] as UiPrefs | undefined) ?? {}
  const map: Record<string, string[]> = { ...(prefs.headerValueHistory ?? {}) }
  let changed = false
  for (const row of candidates) {
    const key = row.name.trim().toLowerCase()
    const val = row.value.trim()
    const existing = Array.isArray(map[key]) ? map[key] : []
    if (existing[0] === val) continue
    map[key] = [val, ...existing.filter((v) => v !== val)].slice(0, MAX_HISTORY_VALUES_PER_HEADER)
    changed = true
  }
  if (!changed) return
  const keys = Object.keys(map)
  if (keys.length > MAX_HISTORY_HEADERS) {
    for (const oldKey of keys.slice(0, keys.length - MAX_HISTORY_HEADERS)) delete map[oldKey]
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.UI_PREFS]: { ...prefs, headerValueHistory: map } })
}

export async function getWindowTerm(): Promise<WindowTerm> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.UI_PREFS)
  const prefs = res[STORAGE_KEYS.UI_PREFS] as UiPrefs | undefined
  if (prefs?.windowTerm === '窗口' || prefs?.windowTerm === 'Space') return prefs.windowTerm
  return prefs?.detectedBrowser === 'Chrome' ? '窗口' : 'Space'
}

export async function setWindowTerm(term: WindowTerm): Promise<WindowTerm> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.UI_PREFS)
  const prefs = (res[STORAGE_KEYS.UI_PREFS] as UiPrefs | undefined) ?? {}
  await chrome.storage.local.set({ [STORAGE_KEYS.UI_PREFS]: { ...prefs, windowTerm: term } })
  return term
}

export async function recordDetectedBrowser(browserName: string): Promise<void> {
  if (browserName !== 'Chrome' && browserName !== 'Ego Lite') return
  const res = await chrome.storage.local.get(STORAGE_KEYS.UI_PREFS)
  const prefs = (res[STORAGE_KEYS.UI_PREFS] as UiPrefs | undefined) ?? {}
  if (prefs.detectedBrowser === browserName) return
  await chrome.storage.local.set({ [STORAGE_KEYS.UI_PREFS]: { ...prefs, detectedBrowser: browserName } })
}

export async function getPresets(): Promise<Preset[]> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.PRESETS)
  const stored = res[STORAGE_KEYS.PRESETS]
  if (Array.isArray(stored)) return stored as Preset[]
  await chrome.storage.local.set({ [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS })
  return clone(DEFAULT_PRESETS)
}

export async function setPresets(presets: Preset[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.PRESETS]: presets })
}

// One queue covers UI, native commands and lifecycle reconciliation, including revision checks.
let tail = Promise.resolve()
export function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = tail.then(operation)
  tail = next.then(
    () => {},
    () => {}
  )
  return next
}

export async function getAgentPolicy(): Promise<AgentPolicy> {
  const key = STORAGE_KEYS.AGENT_POLICY
  const [local, session] = await Promise.all([chrome.storage.local.get(key), chrome.storage.session.get(key)])
  const prefs = local[key] as Partial<AgentPolicy> | undefined
  const locks = session[key] as Partial<AgentPolicy> | undefined
  return {
    blockedWindowIds: Array.isArray(locks?.blockedWindowIds) ? locks.blockedWindowIds : [],
    allowedDomains: Array.isArray(prefs?.allowedDomains) ? prefs.allowedDomains : [],
  }
}

export async function saveAgentPolicy(patch: Partial<AgentPolicy>): Promise<AgentPolicy> {
  const current = await getAgentPolicy()
  const normalize = (items: string[]) => [...new Set(items.map((h) => h.trim().toLowerCase()).filter(Boolean))]
  const allowedDomains = normalize(patch.allowedDomains ?? current.allowedDomains)
  const blockedWindowIds = [...new Set(patch.blockedWindowIds ?? current.blockedWindowIds)]
  const key = STORAGE_KEYS.AGENT_POLICY
  await chrome.storage.local.set({ [key]: { allowedDomains } })
  await chrome.storage.session.set({ [key]: { blockedWindowIds } })
  return { blockedWindowIds, allowedDomains }
}

// Run inside serialize(): multiple dashboards can be open with different snapshots.
export async function setSpaceAccess(windowId: number, allowed: boolean) {
  const policy = await getAgentPolicy()
  if (allowed) {
    await chrome.windows.get(windowId, { windowTypes: ['normal'] })
  }
  const blocked = new Set(policy.blockedWindowIds)
  if (allowed) blocked.delete(windowId)
  else blocked.add(windowId)
  await saveAgentPolicy({ blockedWindowIds: [...blocked] })
}

export async function getWindowNames(): Promise<Record<number, string>> {
  const key = STORAGE_KEYS.SESSION_NAMES
  return (await chrome.storage.session.get(key))[key] ?? {}
}

export async function renameWindow(windowId: number, name: string) {
  await chrome.windows.get(windowId)
  const names = await getWindowNames()
  const text = name.trim()
  if (
    text &&
    Object.entries(names).some(([id, n]) => Number(id) !== windowId && n.toLowerCase() === text.toLowerCase())
  )
    throw new Error('该名称已在其他窗口使用')
  if (text) {
    names[windowId] = text
    await recordWindowNameHistory(text)
  } else delete names[windowId]
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION_NAMES]: names })
  await markWindowTouched(windowId)
  await persistOpenSpaces()
}

export async function getBindings(): Promise<Record<number, SpaceBinding>> {
  const res = await chrome.storage.session.get(STORAGE_KEYS.SESSION_BINDINGS)
  const stored = res[STORAGE_KEYS.SESSION_BINDINGS]
  if (!stored || typeof stored !== 'object') return {}
  return stored as Record<number, SpaceBinding>
}

export async function getRevisions(): Promise<Record<number, number>> {
  const key = STORAGE_KEYS.SESSION_REVISIONS
  return ((await chrome.storage.session.get(key))[key] as Record<number, number>) || {}
}

export async function getUndoMap(): Promise<Record<number, UndoRecord[]>> {
  const res = await chrome.storage.session.get(STORAGE_KEYS.SESSION_UNDOS)
  const stored = res[STORAGE_KEYS.SESSION_UNDOS]
  if (!stored || typeof stored !== 'object') return {}
  return stored as Record<number, UndoRecord[]>
}

export async function getAuditLog(): Promise<AuditEntry[]> {
  const res = await chrome.storage.session.get(STORAGE_KEYS.SESSION_AUDIT)
  const stored = res[STORAGE_KEYS.SESSION_AUDIT]
  return Array.isArray(stored) ? (stored as AuditEntry[]) : []
}

export async function appendAudit(entry: Omit<AuditEntry, 'id' | 'ts'>): Promise<AuditEntry> {
  const list = await getAuditLog()
  const item: AuditEntry = {
    ...entry,
    id: makeId('audit'),
    ts: Date.now(),
  }
  const next = [item, ...list].slice(0, MAX_AUDIT_ENTRIES)
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION_AUDIT]: next })
  return item
}

export type SyncRules = (change?: { windowId: number; binding: SpaceBinding | null }) => Promise<{
  ok: boolean
  error?: string
  coveredTabsByWindow: Record<number, number[]>
}>

type Patch = Partial<
  Pick<
    SpaceBinding,
    'alias' | 'paused' | 'headers' | 'responseHeaders' | 'filter' | 'color' | 'shortName' | 'presetId' | 'drafts'
  >
>
type Change = { patch: Patch; summary?: string } | { presetId: string | null } | { undoId?: string }

export async function changeSpace(windowId: number, change: Change, actor: 'user' | 'agent', syncRules: SyncRules) {
  const [bindings, undos, revisions] = await Promise.all([getBindings(), getUndoMap(), getRevisions()])
  const prev = bindings[windowId] ?? null
  const prevRevision = prev?.revision ?? revisions[windowId] ?? 0
  const revision = prevRevision + 1
  const stack = undos[windowId] ?? []
  const base: SpaceBinding = prev ?? {
    windowId,
    alias: '',
    presetId: null,
    shortName: 'CUST',
    color: LANE_COLORS[0].hex,
    paused: false,
    headers: [],
    filter: { mode: 'domains', domains: [] },
    revision: 0,
    updatedAt: 0,
    updatedBy: actor,
  }
  let binding: SpaceBinding | null
  let undo: UndoRecord
  if ('patch' in change || 'presetId' in change) {
    let summary: string
    if ('patch' in change) {
      binding = { ...base, ...change.patch, windowId }
      summary = change.summary ?? '更新 Space 配置'
    } else if (change.presetId === null) {
      binding = null
      summary = '解除环境绑定'
    } else {
      const preset = (await getPresets()).find((p) => p.id === change.presetId)
      if (!preset) throw new Error('未找到预设')
      binding = {
        ...base,
        presetId: preset.id,
        shortName: preset.shortName || deriveShortName(preset.name),
        color: preset.color,
        paused: false,
        headers: preset.headers,
        responseHeaders: preset.responseHeaders,
        filter: preset.filter,
      }
      summary = `切换到预设 ${preset.name}`
    }
    undo = {
      id: makeId('undo'),
      windowId,
      actor,
      summary,
      prevBinding: prev,
      prevRevision,
      appliedRevision: revision,
      createdAt: Date.now(),
    }
    undos[windowId] = [undo, ...stack].slice(0, MAX_UNDO_PER_WINDOW)
  } else {
    undo = stack[0]
    if (!undo || (change.undoId && change.undoId !== undo.id) || undo.appliedRevision !== prevRevision) {
      throw new Error('没有可撤销的最新变更，或当前版本已变化')
    }
    if (actor === 'agent' && undo.actor !== 'agent') throw new Error('Agent 只能撤销最近一次 Agent 变更')
    binding = undo.prevBinding
    undos[windowId] = stack.slice(1)
    if (undos[windowId][0]) undos[windowId][0].appliedRevision = revision
  }

  if (binding) {
    binding = { ...binding, revision, updatedAt: Date.now(), updatedBy: actor }
    if (!binding.paused) {
      const { warnings, urlPrefixes } = parseDomainFilter(binding.filter)
      validateTraffic(binding, urlPrefixes)
      if (warnings.length) throw new Error(warnings.join('，'))
    }
    bindings[windowId] = binding
  } else {
    delete bindings[windowId]
  }
  if (actor === 'agent') assertAgentChange(prev, binding, await getAgentPolicy(), windowId)
  revisions[windowId] = revision

  const sync = await syncRules({ windowId, binding })
  if (!sync.ok) throw new Error(sync.error || '规则更新失败')
  try {
    await chrome.storage.session.set({
      [STORAGE_KEYS.SESSION_BINDINGS]: bindings,
      [STORAGE_KEYS.SESSION_REVISIONS]: revisions,
      [STORAGE_KEYS.SESSION_UNDOS]: undos,
    })
  } catch (err) {
    await syncRules()
    throw err
  }
  if (binding?.headers?.length) {
    await recordHeaderValueHistory(binding.headers)
  }
  await markWindowTouched(windowId)
  await persistOpenSpaces()
  const coveredTabs = sync.coveredTabsByWindow[windowId]?.length ?? 0
  const ruleState = !binding ? 'off' : binding.paused ? 'paused' : coveredTabs ? 'installed' : 'pending'
  return { binding, undo, revision, coveredTabs, ruleState }
}

export async function savePresetRecord(input: Omit<Preset, 'id' | 'updatedAt'> & { id?: string }): Promise<Preset[]> {
  if (input.filter.rules?.some((r) => r.type === 'tab'))
    throw new Error('标签仅在本次会话有效，请移除标签过滤后再保存预设')
  const presets = await getPresets()
  const now = Date.now()
  const id = input.id || makeId('preset')
  const record: Preset = {
    id,
    name: input.name.trim() || '未命名预设',
    shortName: (input.shortName || deriveShortName(input.name)).trim().slice(0, 5).toUpperCase(),
    color: input.color || LANE_COLORS[0].hex,
    headers: clone(input.headers),
    filter: clone(input.filter),
    responseHeaders: clone(input.responseHeaders ?? []),
    updatedAt: now,
  }

  const idx = presets.findIndex((p) => p.id === id)
  if (idx >= 0) {
    presets[idx] = record
  } else {
    presets.push(record)
  }
  await setPresets(presets)
  return presets
}

export async function deletePresetRecord(presetId: string): Promise<Preset[]> {
  const presets = (await getPresets()).filter((p) => p.id !== presetId)
  await setPresets(presets)
  const bindings = await getBindings()
  let changed = false
  for (const binding of Object.values(bindings)) {
    if (binding.presetId === presetId) {
      binding.presetId = null
      changed = true
    }
    if (binding.drafts?.some((d) => d.presetId === presetId)) {
      binding.drafts = binding.drafts.filter((d) => d.presetId !== presetId)
      changed = true
    }
  }
  if (changed) {
    await chrome.storage.session.set({ [STORAGE_KEYS.SESSION_BINDINGS]: bindings })
  }
  return presets
}

export async function importPresetRecords(incoming: Preset[]): Promise<Preset[]> {
  const existing = await getPresets()
  const merged = [...existing, ...clone(incoming)]
  await setPresets(merged)
  return merged
}

/** Returns true when pruning revoked the last window and the bridge should disconnect. */
export async function pruneStaleWindows(openWindowIds: Set<number>): Promise<boolean> {
  const keys = [
    STORAGE_KEYS.SESSION_NAMES,
    STORAGE_KEYS.SESSION_BINDINGS,
    STORAGE_KEYS.SESSION_REVISIONS,
    STORAGE_KEYS.SESSION_UNDOS,
  ]
  const state = await chrome.storage.session.get(keys)
  let changed = false
  for (const key of keys) {
    const entries = state[key] as Record<string, unknown> | undefined
    if (!entries) continue
    for (const id of Object.keys(entries)) {
      if (!openWindowIds.has(Number(id))) {
        delete entries[id]
        changed = true
      }
    }
  }
  if (changed) await chrome.storage.session.set(state)
  const policy = await getAgentPolicy()
  const nextBlocked = policy.blockedWindowIds.filter((id) => openWindowIds.has(id))
  if (nextBlocked.length !== policy.blockedWindowIds.length) {
    await saveAgentPolicy({ blockedWindowIds: nextBlocked })
  }
  return false
}
