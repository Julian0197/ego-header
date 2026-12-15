// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { explainSpaceRequest } from '../src/shared/explain'
import type { HeaderRow, SpaceBinding } from '../src/shared/types'

function row(name: string, value = 'v1', overrides: Partial<HeaderRow> = {}): HeaderRow {
  return { id: name, name, value, operation: 'set', enabled: true, ...overrides }
}

function binding(overrides: Partial<SpaceBinding> = {}): SpaceBinding {
  return {
    windowId: 1,
    alias: '结算联调',
    presetId: null,
    shortName: 'PPE',
    color: '#345bd2',
    paused: false,
    headers: [row('x-use-ppe', '1'), row('x-tt-env', 'ppe_settle_a')],
    filter: { mode: 'domains', domains: ['api.example.test'] },
    revision: 1,
    updatedAt: 1,
    updatedBy: 'user',
    ...overrides,
  }
}

describe('explainSpaceRequest', () => {
  it('reports off, paused, empty tabs, unchecked headers and missing domains', () => {
    expect(explainSpaceRequest({ binding: null, tabIds: [11], url: 'https://api.example.test/' })).toMatchObject({
      matched: false,
      ruleState: 'off',
    })

    expect(
      explainSpaceRequest({ binding: binding({ paused: true }), tabIds: [11], url: 'https://api.example.test/' })
    ).toMatchObject({
      matched: false,
      ruleState: 'paused',
    })

    expect(
      explainSpaceRequest({ binding: binding(), tabIds: [], url: 'https://api.example.test/' })
    ).toMatchObject({
      matched: false,
      ruleState: 'pending',
    })

    expect(
      explainSpaceRequest({
        binding: binding({ headers: [row('x-tt-env', 'ppe_a', { enabled: false })] }),
        tabIds: [11],
        url: 'https://api.example.test/',
      })
    ).toMatchObject({
      matched: false,
      ruleState: 'pending',
    })

    expect(
      explainSpaceRequest({
        binding: binding({ filter: { mode: 'domains', domains: [] } }),
        tabIds: [11],
        url: 'https://api.example.test/',
      })
    ).toMatchObject({
      matched: false,
      ruleState: 'pending',
    })
  })

  it('matches subdomains, URL prefixes and explicit ports accurately', () => {
    const sub = explainSpaceRequest({
      binding: binding(),
      tabIds: [11, 12],
      url: 'https://sub.api.example.test/v1/orders',
      method: 'POST',
      resourceType: 'xmlhttprequest',
    })
    expect(sub.matched).toBe(true)
    expect(sub.ruleState).toBe('installed')
    expect(sub.coveredTabCount).toBe(2)
    expect(sub.appliedRequestHeaders).toEqual([
      { name: 'x-use-ppe', operation: 'set', value: '1' },
      { name: 'x-tt-env', operation: 'set', value: 'ppe_settle_a' },
    ])

    const portHit = explainSpaceRequest({
      binding: binding({ filter: { mode: 'domains', domains: ['api.example.test:443', 'localhost:8080'] } }),
      tabIds: [11],
      url: 'https://api.example.test/check',
    })
    expect(portHit.matched).toBe(true)

    const prefixMiss = explainSpaceRequest({
      binding: binding({ filter: { mode: 'domains', domains: ['https://api.example.test/v1/'] } }),
      tabIds: [11],
      url: 'https://api.example.test/v2/orders',
    })
    expect(prefixMiss.matched).toBe(false)
    expect(prefixMiss.reasons[0]).toContain('Filter 范围')
  })

  it('evaluates method, resource type, tab filter and exclude-over-include precedence', () => {
    const b = binding({
      filter: {
        mode: 'domains',
        domains: ['api.example.test'],
        rules: [
          { type: 'method', mode: 'include', value: 'POST' },
          { type: 'resource', mode: 'include', value: 'xmlhttprequest' },
          { type: 'url', mode: 'include', value: '*/v1/*' },
          { type: 'url', mode: 'exclude', value: '*/v1/health*' },
          { type: 'tab', mode: 'include', value: '11' },
        ],
      },
    })

    const hit = explainSpaceRequest({
      binding: b,
      tabIds: [11, 12],
      url: 'https://api.example.test/v1/orders',
      method: 'POST',
      resourceType: 'xmlhttprequest',
      tabId: 11,
    })
    expect(hit.matched).toBe(true)
    expect(hit.coveredTabCount).toBe(1)

    const excluded = explainSpaceRequest({
      binding: b,
      tabIds: [11, 12],
      url: 'https://api.example.test/v1/health',
      method: 'POST',
      resourceType: 'xmlhttprequest',
      tabId: 11,
    })
    expect(excluded.matched).toBe(false)
    expect(excluded.reasons.some((r) => r.includes('exclude'))).toBe(true)

    const multiMiss = explainSpaceRequest({
      binding: b,
      tabIds: [11, 12],
      url: 'https://other.test/v2/home',
      method: 'GET',
      resourceType: 'main_frame',
      tabId: 12,
    })
    expect(multiMiss.matched).toBe(false)
    expect(multiMiss.reasons.length).toBeGreaterThanOrEqual(4)
  })

  it('rejects unsupported HTTP methods or resource types', () => {
    expect(() =>
      explainSpaceRequest({ binding: binding(), tabIds: [11], url: 'https://api.example.test/', method: 'FOOBAR' })
    ).toThrow(/请求方法/)
    expect(() =>
      explainSpaceRequest({
        binding: binding(),
        tabIds: [11],
        url: 'https://api.example.test/',
        resourceType: 'unknown_type',
      })
    ).toThrow(/资源类型/)
  })
})
