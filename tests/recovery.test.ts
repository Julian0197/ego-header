// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  extractWindowFingerprint,
  matchPersistedSpaces,
  sanitizeRestoredBinding,
  type PersistedSpaceRecord,
} from '../src/shared/recovery'
import type { SpaceBinding } from '../src/shared/types'

function sampleBinding(windowId: number, env: string): SpaceBinding {
  return {
    windowId,
    alias: '',
    presetId: null,
    shortName: env,
    color: '#0284c7',
    paused: false,
    headers: [{ id: 'h1', enabled: true, name: 'x-tt-env', value: env, operation: 'set' }],
    filter: { mode: 'all', domains: [] },
    revision: 1,
    updatedAt: 100,
    updatedBy: 'user',
  }
}

describe('Space restart recovery matcher', () => {
  it('restores exact windowId matches first (extension reload)', () => {
    const records: PersistedSpaceRecord[] = [
      {
        id: 'r1',
        windowId: 10,
        windowIndex: 0,
        customName: 'N2 画布',
        binding: sampleBinding(10, 'ppe_a'),
        tabUrls: ['https://doubao.byteintl.net/project_admin'],
        tabOrigins: ['https://doubao.byteintl.net'],
        savedAt: 1000,
      },
    ]
    const open = [extractWindowFingerprint({ id: 10, tabs: [{ url: 'chrome://newtab/' }] }, 0)!]
    const matched = matchPersistedSpaces(records, open)
    expect(matched).toHaveLength(1)
    expect(matched[0]).toMatchObject({ windowId: 10, sameWindowId: true })
  })

  it('matches restored Spaces 1-to-1 by tab URLs across new windowIds and preserves sidebar order on ties', () => {
    const records: PersistedSpaceRecord[] = [
      {
        id: 'r1',
        windowId: 100,
        windowIndex: 0,
        customName: '联调 A',
        binding: sampleBinding(100, 'ppe_a'),
        tabUrls: ['https://doubao.byteintl.net/workbench'],
        tabOrigins: ['https://doubao.byteintl.net'],
        savedAt: 1000,
      },
      {
        id: 'r2',
        windowId: 200,
        windowIndex: 1,
        customName: '联调 B',
        binding: sampleBinding(200, 'ppe_b'),
        tabUrls: ['https://doubao.byteintl.net/workbench'],
        tabOrigins: ['https://doubao.byteintl.net'],
        savedAt: 1000,
      },
      {
        id: 'r3',
        windowId: 300,
        windowIndex: 2,
        customName: '管理端',
        binding: sampleBinding(300, 'ppe_admin'),
        tabUrls: ['https://doubao.byteintl.net/project_admin'],
        tabOrigins: ['https://doubao.byteintl.net'],
        savedAt: 1000,
      },
    ]
    // Simulate browser restart: completely new windowIds, tab 3 uses pendingUrl during load, plus a blank window
    const open = [
      extractWindowFingerprint({ id: 901, tabs: [{ url: 'https://doubao.byteintl.net/workbench/' }] }, 0)!,
      extractWindowFingerprint({ id: 902, tabs: [{ url: 'https://doubao.byteintl.net/workbench' }] }, 1)!,
      extractWindowFingerprint({ id: 903, tabs: [{ pendingUrl: 'https://doubao.byteintl.net/project_admin' }] }, 2)!,
      extractWindowFingerprint({ id: 904, tabs: [{ url: 'chrome://newtab/' }] }, 3)!,
    ]
    const matched = matchPersistedSpaces(records, open)
    expect(matched.map((m) => [m.record.customName, m.windowId, m.sameWindowId])).toEqual([
      ['联调 A', 901, false],
      ['联调 B', 902, false],
      ['管理端', 903, false],
    ])
  })

  it('strips session-only tab filter rules when restoring onto a new windowId', () => {
    const binding = sampleBinding(10, 'ppe_a')
    binding.filter.rules = [
      { type: 'tab', mode: 'include', value: '55' },
      { type: 'method', mode: 'include', value: 'POST' },
    ]
    const crossRestart = sanitizeRestoredBinding(binding, 99, false)
    expect(crossRestart.windowId).toBe(99)
    expect(crossRestart.filter.rules).toEqual([{ type: 'method', mode: 'include', value: 'POST' }])

    const sameReload = sanitizeRestoredBinding(binding, 10, true)
    expect(sameReload.filter.rules).toHaveLength(2)
  })
})
