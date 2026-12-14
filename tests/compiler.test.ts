import { describe, expect, it } from 'vitest'
import {
  compileSessionRules,
  isSensitiveHeaderName,
  parseBulkHeadersText,
  parseDomainFilter,
  validateHeaderRow,
} from '../src/shared/compiler'
import type { SpaceBinding } from '../src/shared/types'

function makeBinding(partial: Partial<SpaceBinding> & { windowId: number }): SpaceBinding {
  return {
    alias: `Space ${partial.windowId}`,
    presetId: null,
    shortName: 'PPE',
    color: '#0284c7',
    paused: false,
    headers: [
      { id: '1', enabled: true, name: 'x-use-ppe', value: '1', operation: 'set' },
      { id: '2', enabled: true, name: 'x-tt-env', value: 'ppe_a', operation: 'set' },
    ],
    filter: { mode: 'domains', domains: ['bytedance.net'] },
    revision: 1,
    updatedAt: 0,
    updatedBy: 'user',
    ...partial,
  }
}

describe('compiler', () => {
  it('validates header names and rejects CRLF injection', () => {
    expect(validateHeaderRow({ name: 'x-tt-env', value: 'ppe_a', operation: 'set' }).valid).toBe(true)
    expect(validateHeaderRow({ name: 'bad header', value: '1', operation: 'set' }).valid).toBe(false)
    expect(validateHeaderRow({ name: 'x-tt-env', value: 'a\r\nb', operation: 'set' }).valid).toBe(false)
    expect(isSensitiveHeaderName('Authorization')).toBe(true)
    expect(isSensitiveHeaderName('x-tt-env')).toBe(false)
  })

  it('parses wildcard domains, ports, and URL prefixes cleanly', () => {
    const res = parseDomainFilter({
      mode: 'domains',
      domains: ['*.bytedance.net', 'https://api.example.test', 'localhost:3000'],
    })
    expect(res.requestDomains).toEqual(['bytedance.net'])
    expect(res.urlPrefixes).toContain('|https://api.example.test/')
    expect(res.urlPrefixes).toContain('||localhost:3000/')
  })

  it('isolates two spaces by tabIds and never emits global rules for empty tab sets', () => {
    const bindings: Record<number, SpaceBinding> = {
      10: makeBinding({
        windowId: 10,
        headers: [{ id: 'a', enabled: true, name: 'x-tt-env', value: 'ppe_a', operation: 'set' }],
      }),
      20: makeBinding({
        windowId: 20,
        headers: [{ id: 'b', enabled: true, name: 'x-tt-env', value: 'ppe_b', operation: 'set' }],
      }),
      30: makeBinding({
        windowId: 30,
        headers: [{ id: 'c', enabled: true, name: 'x-tt-env', value: 'ppe_empty', operation: 'set' }],
      }),
      40: makeBinding({
        windowId: 40,
        paused: true,
      }),
    }

    const compiled = compileSessionRules(bindings, {
      10: [101, 102, -1],
      20: [201],
      30: [],
      40: [401],
    })

    expect(compiled.rules).toHaveLength(2)
    expect(compiled.rules[0].condition.tabIds).toEqual([101, 102])
    expect(compiled.rules[0].action.requestHeaders).toEqual([{ header: 'x-tt-env', operation: 'set', value: 'ppe_a' }])
    expect(compiled.rules[1].condition.tabIds).toEqual([201])
    expect(compiled.rules[1].action.requestHeaders).toEqual([{ header: 'x-tt-env', operation: 'set', value: 'ppe_b' }])
    expect(compiled.coveredTabsByWindow[30]).toBeUndefined()
    expect(compiled.coveredTabsByWindow[40]).toBeUndefined()
  })

  it('skips domain mode bindings with empty domain lists instead of leaking globally', () => {
    const compiled = compileSessionRules(
      { 10: makeBinding({ windowId: 10, filter: { mode: 'domains', domains: [] } }) },
      { 10: [101] }
    )
    expect(compiled.rules).toHaveLength(0)
    expect(compiled.warnings.length).toBeGreaterThan(0)
  })

  it('parses bulk pasted Name: Value headers', () => {
    const rows = parseBulkHeadersText('# comment\nx-use-ppe: 1\nx-tt-env = ppe_fix\n')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ name: 'x-use-ppe', value: '1', enabled: true })
    expect(rows[1]).toMatchObject({ name: 'x-tt-env', value: 'ppe_fix', enabled: true })
  })
})

it('normalizes IDN host:port and rejects ambiguous URL pattern operators', () => {
  const parsed = parseDomainFilter({
    mode: 'domains',
    domains: ['例子.test:8080', 'abc:bad', 'https://example.test/a*'],
  })
  expect(parsed.urlPrefixes).toEqual(['||xn--fsqu00a.test:8080/'])
  expect(parsed.warnings).toHaveLength(2)
})

describe('advanced traffic controls', () => {
  const csp = {
    id: 'p',
    name: 'Content-Security-Policy',
    enabled: true,
    operation: 'set' as const,
    value: "default-src 'self'",
  }
  it('intersects tab selection with this window and narrows URL, resource and method together', () => {
    const b = makeBinding({
      windowId: 8,
      filter: {
        mode: 'domains',
        domains: ['a.test'],
        rules: [
          { type: 'tab', mode: 'include', value: '80' },
          { type: 'tab', mode: 'include', value: '90' },
          { type: 'method', mode: 'include', value: 'POST' },
          { type: 'resource', mode: 'include', value: 'xmlhttprequest' },
          { type: 'url', mode: 'include', value: '*/api/*' },
          { type: 'regex', mode: 'exclude', value: '/private/' },
        ],
      },
    })
    const { rules } = compileSessionRules({ 8: b }, { 8: [80, 81, -1], 9: [90] })
    expect(rules).toHaveLength(2)
    expect(rules[0].condition).toMatchObject({
      tabIds: [80],
      requestDomains: ['a.test'],
      regexFilter: expect.stringContaining('/api/'),
      requestMethods: ['post'],
      resourceTypes: ['xmlhttprequest'],
    })
    expect(rules[1]).toMatchObject({
      priority: 2,
      action: { type: 'allow' },
      condition: { tabIds: [80], regexFilter: '/private/' },
    })
    expect(compileSessionRules({ 8: b }, { 8: [81] }).rules).toHaveLength(0)
  })
  it('applies response-only CSP with an explicit scope', () => {
    const b = makeBinding({ windowId: 8, headers: [], responseHeaders: [csp] })
    const [rule] = compileSessionRules({ 8: b }, { 8: [81] }).rules
    expect(rule.condition.tabIds).toEqual([81])
    expect(rule.action.requestHeaders).toBeUndefined()
    expect(rule.action.responseHeaders).toEqual([{ header: csp.name, operation: 'set', value: csp.value }])
  })
  it('never broadens conflicting or invalid constraints', () => {
    const b = makeBinding({
      windowId: 8,
      filter: {
        mode: 'domains',
        domains: ['a.test'],
        rules: [
          { type: 'resource', mode: 'include', value: 'image' },
          { type: 'resource', mode: 'exclude', value: 'image' },
        ],
      },
    })
    expect(compileSessionRules({ 8: b }, { 8: [80] }).rules).toEqual([])
    expect(
      compileSessionRules({ 8: { ...b, responseHeaders: [csp], filter: { mode: 'all', domains: [] } } }, { 8: [80] })
        .rules
    ).toEqual([])
  })
})
