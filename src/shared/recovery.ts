import type { SpaceBinding } from './types'

export interface PersistedSpaceRecord {
  id: string
  windowId: number
  windowIndex: number
  customName?: string
  binding: SpaceBinding | null
  tabUrls: string[]
  tabOrigins: string[]
  savedAt: number
}

export interface WindowFingerprint {
  windowId: number
  windowIndex: number
  tabUrls: string[]
  tabOrigins: string[]
}

export interface MatchedSpaceRestore {
  record: PersistedSpaceRecord
  windowId: number
  sameWindowId: boolean
}

function normalizeHttpUrl(raw?: string): { url: string; origin: string } | null {
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const pathname = u.pathname.length > 1 && u.pathname.endsWith('/') ? u.pathname.slice(0, -1) : u.pathname
    return { url: `${u.origin}${pathname}`, origin: u.origin }
  } catch {
    return null
  }
}

export function extractWindowFingerprint(
  win: { id?: number; tabs?: Array<{ url?: string; pendingUrl?: string }> },
  windowIndex: number
): WindowFingerprint | null {
  if (typeof win.id !== 'number') return null
  const urls = new Set<string>()
  const origins = new Set<string>()
  for (const tab of win.tabs ?? []) {
    const parsed = normalizeHttpUrl(tab.url || tab.pendingUrl)
    if (!parsed) continue
    urls.add(parsed.url)
    origins.add(parsed.origin)
  }
  return {
    windowId: win.id,
    windowIndex,
    tabUrls: [...urls].sort(),
    tabOrigins: [...origins].sort(),
  }
}

export function sanitizeRestoredBinding(binding: SpaceBinding, windowId: number, sameWindowId: boolean): SpaceBinding {
  const cloned = JSON.parse(JSON.stringify(binding)) as SpaceBinding
  cloned.windowId = windowId
  if (!sameWindowId && cloned.filter.rules?.some((r) => r.type === 'tab')) {
    cloned.filter = {
      ...cloned.filter,
      rules: cloned.filter.rules.filter((r) => r.type !== 'tab'),
    }
  }
  return cloned
}

function overlapStats(a: string[], b: string[]): { hits: number; jaccard: number } {
  if (!a.length || !b.length) return { hits: 0, jaccard: 0 }
  const setB = new Set(b)
  let hits = 0
  for (const item of a) if (setB.has(item)) hits++
  const union = a.length + b.length - hits
  return { hits, jaccard: union > 0 ? hits / union : 0 }
}

/**
 * Matches persisted Space snapshots 1-to-1 against currently open browser windows.
 * Pass 1: exact windowId match (covers extension reloads with 100% fidelity).
 * Pass 2: best HTTP(S) tab URL / origin overlap with sidebar-order tie-breaking (covers browser restarts).
 */
export function matchPersistedSpaces(
  records: PersistedSpaceRecord[],
  openWindows: WindowFingerprint[],
  skipWindowIds: Set<number> = new Set()
): MatchedSpaceRestore[] {
  const activeRecords = records.filter((r) => Boolean(r.binding || r.customName))
  const availableWindows = openWindows.filter((w) => !skipWindowIds.has(w.windowId))
  if (!activeRecords.length || !availableWindows.length) return []

  const usedRecordIds = new Set<string>()
  const usedWindowIds = new Set<number>()
  const matches: MatchedSpaceRestore[] = []

  // Pass 1: exact windowId match (extension reload)
  for (const record of activeRecords) {
    const exact = availableWindows.find((w) => w.windowId === record.windowId && !usedWindowIds.has(w.windowId))
    if (!exact) continue
    usedRecordIds.add(record.id)
    usedWindowIds.add(exact.windowId)
    matches.push({ record, windowId: exact.windowId, sameWindowId: true })
  }

  // Pass 2: URL / origin fingerprint 1-to-1 match (browser restart with new windowIds)
  interface Candidate {
    record: PersistedSpaceRecord
    win: WindowFingerprint
    tier: number
    urlJaccard: number
    urlHits: number
    originJaccard: number
    orderDist: number
  }
  const candidates: Candidate[] = []
  for (const record of activeRecords) {
    if (usedRecordIds.has(record.id) || !record.tabUrls.length) continue
    for (const win of availableWindows) {
      if (usedWindowIds.has(win.windowId) || !win.tabUrls.length) continue
      const urlStats = overlapStats(record.tabUrls, win.tabUrls)
      const originStats = overlapStats(record.tabOrigins, win.tabOrigins)
      if (urlStats.hits === 0 && (originStats.hits === 0 || originStats.jaccard < 0.5)) continue
      candidates.push({
        record,
        win,
        tier: urlStats.hits > 0 ? 2 : 1,
        urlJaccard: urlStats.jaccard,
        urlHits: urlStats.hits,
        originJaccard: originStats.jaccard,
        orderDist: Math.abs(record.windowIndex - win.windowIndex),
      })
    }
  }

  candidates.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier
    if (b.urlJaccard !== a.urlJaccard) return b.urlJaccard - a.urlJaccard
    if (b.urlHits !== a.urlHits) return b.urlHits - a.urlHits
    if (b.originJaccard !== a.originJaccard) return b.originJaccard - a.originJaccard
    if (a.orderDist !== b.orderDist) return a.orderDist - b.orderDist
    return b.record.savedAt - a.record.savedAt
  })

  for (const c of candidates) {
    if (usedRecordIds.has(c.record.id) || usedWindowIds.has(c.win.windowId)) continue
    usedRecordIds.add(c.record.id)
    usedWindowIds.add(c.win.windowId)
    matches.push({ record: c.record, windowId: c.win.windowId, sameWindowId: false })
  }

  return matches
}
