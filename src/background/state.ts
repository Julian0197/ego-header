import {
  DEFAULT_AGENT_POLICY,
  DEFAULT_PRESETS,
  LANE_COLORS,
  STORAGE_KEYS,
  deriveShortName,
  makeId,
} from '../shared/constants'
import type {
  AgentPolicy,
  AuditEntry,
  Preset,
  SpaceBinding,
  UndoRecord,
} from '../shared/types'

const MAX_UNDO_PER_WINDOW = 15
const MAX_AUDIT_ENTRIES = 60

function clone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val))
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

export async function getAgentPolicy(): Promise<AgentPolicy> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.AGENT_POLICY)
  const stored = res[STORAGE_KEYS.AGENT_POLICY] as Partial<AgentPolicy> | undefined
  if (!stored || typeof stored !== 'object') {
    return clone(DEFAULT_AGENT_POLICY)
  }
  return {
    enabled: Boolean(stored.enabled),
    allowedWindowIds: Array.isArray(stored.allowedWindowIds) ? stored.allowedWindowIds.map(Number) : [],
    allowedHeaders: Array.isArray(stored.allowedHeaders)
      ? stored.allowedHeaders.map((h) => String(h).trim().toLowerCase()).filter(Boolean)
      : [...DEFAULT_AGENT_POLICY.allowedHeaders],
    allowedDomains: Array.isArray(stored.allowedDomains)
      ? stored.allowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
      : [],
  }
}

export async function saveAgentPolicy(patch: Partial<AgentPolicy>): Promise<AgentPolicy> {
  const current = await getAgentPolicy()
  const next: AgentPolicy = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    allowedWindowIds:
      patch.allowedWindowIds !== undefined
        ? Array.from(new Set(patch.allowedWindowIds.map(Number)))
        : current.allowedWindowIds,
    allowedHeaders:
      patch.allowedHeaders !== undefined
        ? Array.from(new Set(patch.allowedHeaders.map((h) => h.trim().toLowerCase()).filter(Boolean)))
        : current.allowedHeaders,
    allowedDomains:
      patch.allowedDomains !== undefined
        ? Array.from(new Set(patch.allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)))
        : current.allowedDomains,
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.AGENT_POLICY]: next })
  return next
}

export async function getBindings(): Promise<Record<number, SpaceBinding>> {
  const res = await chrome.storage.session.get(STORAGE_KEYS.SESSION_BINDINGS)
  const stored = res[STORAGE_KEYS.SESSION_BINDINGS]
  if (!stored || typeof stored !== 'object') return {}
  return stored as Record<number, SpaceBinding>
}

export async function setBindings(bindings: Record<number, SpaceBinding>): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION_BINDINGS]: bindings })
}

export async function getUndoMap(): Promise<Record<number, UndoRecord[]>> {
  const res = await chrome.storage.session.get(STORAGE_KEYS.SESSION_UNDOS)
  const stored = res[STORAGE_KEYS.SESSION_UNDOS]
  if (!stored || typeof stored !== 'object') return {}
  return stored as Record<number, UndoRecord[]>
}

export async function pushUndo(record: Omit<UndoRecord, 'id' | 'createdAt'>): Promise<UndoRecord> {
  const map = await getUndoMap()
  const entry: UndoRecord = {
    ...record,
    id: makeId('undo'),
    createdAt: Date.now(),
  }
  const list = map[record.windowId] ? [...map[record.windowId]] : []
  list.unshift(entry)
  map[record.windowId] = list.slice(0, MAX_UNDO_PER_WINDOW)
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION_UNDOS]: map })
  return entry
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

export async function applyPresetToSpace(
  windowId: number,
  presetId: string | null,
  actor: 'user' | 'agent' = 'user'
): Promise<{ binding: SpaceBinding | null; undo: UndoRecord }> {
  const [bindings, presets] = await Promise.all([getBindings(), getPresets()])
  const prev = bindings[windowId] ? clone(bindings[windowId]) : null
  const prevRevision = prev?.revision ?? 0

  if (presetId === null) {
    delete bindings[windowId]
    await setBindings(bindings)
    const undo = await pushUndo({
      windowId,
      actor,
      summary: '解除环境绑定',
      prevBinding: prev,
      prevRevision,
    })
    return { binding: null, undo }
  }

  const preset = presets.find((p) => p.id === presetId)
  if (!preset) {
    throw new Error(`未找到预设: ${presetId}`)
  }

  const next: SpaceBinding = {
    windowId,
    alias: prev?.alias || `Space ${windowId.toString().slice(-2)}`,
    presetId: preset.id,
    shortName: preset.shortName || deriveShortName(preset.name),
    color: preset.color || LANE_COLORS[0].hex,
    paused: false,
    headers: clone(preset.headers),
    filter: clone(preset.filter),
    revision: prevRevision + 1,
    updatedAt: Date.now(),
    updatedBy: actor,
  }

  bindings[windowId] = next
  await setBindings(bindings)
  const undo = await pushUndo({
    windowId,
    actor,
    summary: `切换到预设 ${preset.name}`,
    prevBinding: prev,
    prevRevision,
  })
  return { binding: next, undo }
}

export async function updateSpaceBinding(
  windowId: number,
  patch: Partial<Pick<SpaceBinding, 'alias' | 'paused' | 'headers' | 'filter' | 'color' | 'shortName' | 'presetId'>>,
  actor: 'user' | 'agent' = 'user',
  summary = '更新 Space 配置'
): Promise<{ binding: SpaceBinding; undo: UndoRecord }> {
  const bindings = await getBindings()
  const prev = bindings[windowId] ? clone(bindings[windowId]) : null
  const prevRevision = prev?.revision ?? 0

  const base: SpaceBinding = prev ?? {
    windowId,
    alias: `Space ${windowId.toString().slice(-2)}`,
    presetId: null,
    shortName: 'CUST',
    color: LANE_COLORS[0].hex,
    paused: false,
    headers: [],
    filter: { mode: 'domains', domains: [] },
    revision: 0,
    updatedAt: Date.now(),
    updatedBy: actor,
  }

  const next: SpaceBinding = {
    ...base,
    ...patch,
    windowId,
    revision: prevRevision + 1,
    updatedAt: Date.now(),
    updatedBy: actor,
  }

  bindings[windowId] = next
  await setBindings(bindings)
  const undo = await pushUndo({
    windowId,
    actor,
    summary,
    prevBinding: prev,
    prevRevision,
  })
  return { binding: next, undo }
}

export async function undoSpaceChange(
  windowId: number,
  undoId?: string
): Promise<{ binding: SpaceBinding | null; undone: UndoRecord }> {
  const [map, bindings] = await Promise.all([getUndoMap(), getBindings()])
  const list = map[windowId] || []
  const idx = undoId ? list.findIndex((u) => u.id === undoId) : 0
  if (idx < 0 || !list[idx]) {
    throw new Error('当前 Space 没有可撤销的变更')
  }

  const target = list[idx]
  const currentRevision = bindings[windowId]?.revision ?? 0

  if (target.prevBinding) {
    bindings[windowId] = {
      ...clone(target.prevBinding),
      revision: currentRevision + 1,
      updatedAt: Date.now(),
    }
  } else {
    delete bindings[windowId]
  }

  list.splice(idx, 1)
  map[windowId] = list
  await Promise.all([
    setBindings(bindings),
    chrome.storage.session.set({ [STORAGE_KEYS.SESSION_UNDOS]: map }),
  ])

  return { binding: bindings[windowId] ?? null, undone: target }
}

export async function savePresetRecord(
  input: Omit<Preset, 'id' | 'updatedAt'> & { id?: string }
): Promise<Preset[]> {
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
  return presets
}

export async function importPresetRecords(incoming: Preset[]): Promise<Preset[]> {
  const existing = await getPresets()
  const merged = [...existing, ...clone(incoming)]
  await setPresets(merged)
  return merged
}

export async function pruneStaleWindows(openWindowIds: Set<number>): Promise<boolean> {
  const bindings = await getBindings()
  let changed = false
  for (const key of Object.keys(bindings)) {
    const id = Number(key)
    if (!openWindowIds.has(id)) {
      delete bindings[id]
      changed = true
    }
  }
  if (changed) {
    await setBindings(bindings)
  }
  return changed
}
