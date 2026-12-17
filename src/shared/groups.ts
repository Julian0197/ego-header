import { DEFAULT_PRESETS, LANE_COLORS } from './constants'
import type { DomainFilter, HeaderDraft, HeaderRow, Preset, SpaceBinding, SpaceSummary, WindowTerm } from './types'

export function spaceLabel(space: SpaceSummary, withId = false, term: WindowTerm = 'Space') {
  const id = `${term} ${space.windowId}`
  if (!space.customName) return id
  return withId ? space.customName + ' · ' + id : space.customName
}

export function isUserGroup(preset: Preset) {
  return preset.updatedAt !== 0 || !DEFAULT_PRESETS.some((p) => p.id === preset.id)
}

export const allSites: DomainFilter = { mode: 'all', domains: [] }

export function currentGroup(binding: SpaceBinding | null, groups: Preset[]) {
  return groups.find((p) => p.id === binding?.presetId)
}

// Copy only the selected rows and filters. Avoid nesting the undo stack or older drafts.
function draft(source: Preset | SpaceBinding, presetId: string | null): HeaderDraft {
  const { headers, responseHeaders = [], filter, shortName, color } = source
  return { presetId, headers, responseHeaders, filter, shortName, color }
}

export function switchGroupPatch(
  binding: SpaceBinding | null,
  groups: Preset[],
  id: string | null
): (HeaderDraft & { drafts: HeaderDraft[] }) | null {
  const previous = currentGroup(binding, groups)?.id ?? null
  if (id === previous) return null
  const preset = groups.find((p) => p.id === id)
  if (id && !preset) throw new Error('这组 Header 已删除')
  const drafts = (binding?.drafts ?? []).filter((d) => !d.presetId || groups.some((p) => p.id === d.presetId))
  const target = drafts.find((d) => d.presetId === id)
  const remaining = drafts.filter((d) => d.presetId !== id && d.presetId !== previous)
  if (binding) remaining.push(draft(binding, previous))
  const empty: HeaderDraft = {
    presetId: null,
    shortName: 'CUST',
    color: LANE_COLORS[0].hex,
    headers: [],
    responseHeaders: [],
    filter: allSites,
  }
  return { ...(target ?? (preset ? draft(preset, id) : empty)), drafts: remaining }
}

function normalizeHeaderSignature(rows: HeaderRow[] = []): string {
  const byName = new Map<string, [string, string, string]>()
  for (const row of rows) {
    if (!row.enabled) continue
    const name = row.name.trim().toLowerCase()
    if (!name) continue
    byName.set(name, [name, row.operation, row.operation === 'set' ? row.value : ''])
  }
  return JSON.stringify([...byName.values()].sort((a, b) => a[0].localeCompare(b[0])))
}

function normalizeFilterSignature(filter: DomainFilter): string {
  const domains =
    filter.mode === 'domains'
      ? [...new Set(filter.domains.map((d) => d.trim().toLowerCase()).filter(Boolean))].sort()
      : []
  const rules = (filter.rules ?? [])
    .map((r) => [r.mode, r.type, r.value.trim()])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return JSON.stringify({ mode: filter.mode, domains, rules })
}

export function groupContentSignature(
  headers: HeaderRow[],
  filter: DomainFilter,
  responseHeaders: HeaderRow[] = []
): string {
  return JSON.stringify([
    normalizeHeaderSignature(headers),
    normalizeFilterSignature(filter),
    normalizeHeaderSignature(responseHeaders),
  ])
}

export function findMatchingGroup(
  groups: Preset[],
  headers: HeaderRow[],
  filter: DomainFilter,
  responseHeaders: HeaderRow[] = [],
  excludePresetId?: string | null
): Preset | undefined {
  const hasAny =
    headers.some((h) => h.enabled && h.name.trim()) || responseHeaders.some((h) => h.enabled && h.name.trim())
  if (!hasAny) return undefined
  const targetSig = groupContentSignature(headers, filter, responseHeaders)
  return groups.find(
    (g) => g.id !== excludePresetId && groupContentSignature(g.headers, g.filter, g.responseHeaders ?? []) === targetSig
  )
}

export function findSimilarHeaderGroup(
  groups: Preset[],
  headers: HeaderRow[],
  excludePresetId?: string | null
): Preset | undefined {
  if (!headers.some((h) => h.enabled && h.name.trim())) return undefined
  const targetSig = normalizeHeaderSignature(headers)
  return groups.find((g) => g.id !== excludePresetId && normalizeHeaderSignature(g.headers) === targetSig)
}
