import { DEFAULT_PRESETS } from '../shared/constants'
import type { Preset, SpaceSummary } from '../shared/types'

export function spaceLabel(space: SpaceSummary, withId = false) {
  const id = 'Space ' + space.windowId
  if (!space.customName) return id
  return withId ? space.customName + ' · ' + id : space.customName
}

export function isUserGroup(preset: Preset) {
  return preset.updatedAt !== 0 || !DEFAULT_PRESETS.some((p) => p.id === preset.id)
}
