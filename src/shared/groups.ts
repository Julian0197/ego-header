import { DEFAULT_PRESETS, LANE_COLORS } from './constants'
import type { DomainFilter, HeaderDraft, Preset, SpaceBinding, SpaceSummary, WindowTerm } from './types'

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
