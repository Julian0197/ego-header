import { describe, expect, it } from 'vitest'
import { exportPresetsPayload, parseImportJson } from '../src/shared/import-export'
import { DEFAULT_PRESETS } from '../src/shared/constants'

describe('import-export', () => {
  it('round-trips native EgoHeader JSON', () => {
    const json = JSON.stringify(exportPresetsPayload(DEFAULT_PRESETS))
    const preview = parseImportJson(json)
    expect(preview.sourceFormat).toBe('egoheader')
    expect(preview.presets).toHaveLength(DEFAULT_PRESETS.length)
    expect(preview.presets[0].name).toBe('PPE · A')
  })

  it('imports ModHeader V3 state format and previews response rules for review', () => {
    const modHeaderV3 = JSON.stringify({
      profiles: [
        {
          name: 'Settlement PPE',
          color: '#059669',
          sections: {
            request: {
              enabled: true,
              rules: [
                { enabled: true, name: 'x-use-ppe', value: '1' },
                { enabled: true, name: 'x-tt-env', value: 'ppe_settle' },
              ],
            },
            response: {
              enabled: true,
              rules: [{ enabled: true, name: 'x-resp', value: '1' }],
            },
          },
          filters: [{ enabled: true, type: 'url', mode: 'include', value: '*://*.bytedance.net/*' }],
        },
      ],
    })
    const preview = parseImportJson(modHeaderV3)
    expect(preview.sourceFormat).toBe('modheader')
    expect(preview.presets).toHaveLength(1)
    expect(preview.presets[0].headers).toHaveLength(2)
    expect(preview.presets[0].responseHeaders?.[0].name).toBe('x-resp')
    expect(preview.presets[0].filter).toEqual({ mode: 'domains', domains: ['bytedance.net'] })
    expect(preview.warnings.length).toBeGreaterThan(0)
  })

  it('imports declarative single-file example JSON', () => {
    const sample = JSON.stringify({
      version: 1,
      name: 'PPE · 结算联调',
      origins: ['https://finance.example.test', 'https://api.example.test'],
      requestHeaders: [
        { name: 'x-use-ppe', operation: 'set', value: '1' },
        { name: 'x-tt-env', operation: 'set', value: 'ppe_settle_fix' },
      ],
    })
    const preview = parseImportJson(sample)
    expect(preview.sourceFormat).toBe('egoheader')
    expect(preview.presets[0].filter.domains).toEqual(['https://finance.example.test', 'https://api.example.test'])
  })
})

it.each([
  [{ type: 'url', mode: 'exclude', value: 'https://a.test/*' }],
  [
    { type: 'domain', value: 'a.test' },
    { type: 'resource', value: 'image' },
  ],
  ['a.test'],
  [{ type: 'windowId', value: '11' }],
  [{ type: 'url', value: '*://a.test/limited/*' }],
])('never widens unsupported filters (%j)', (...filters) => {
  const preview = parseImportJson(JSON.stringify({ profiles: [{ headers: DEFAULT_PRESETS[0].headers, filters }] }))
  expect(preview.presets).toHaveLength(0)
  expect(preview.warnings.length).toBeGreaterThan(0)
})

it('imports OpenModHeader v3 header rows and anchored filters', () => {
  const payload = {
    app: 'OpenModHeader',
    version: 3,
    profiles: [
      {
        name: 'test',
        enabled: true,
        requestHeaders: [{ name: 'x-tt-env', enabled: true, operation: 'set', value: 'ppe' }],
        filters: [{ enabled: true, type: 'urlContains', value: '||example.test^' }],
      },
    ],
  }
  const result = parseImportJson(JSON.stringify(payload))
  expect(result.sourceFormat).toBe('openmodheader')
  expect(result.presets[0]).toMatchObject({
    headers: [{ name: 'x-tt-env', value: 'ppe' }],
    filter: { mode: 'domains', domains: ['example.test'] },
  })
})
it.each(['openmodheader', 'modheader'] as const)(
  'exports scoped %s request profiles and reimports without widening',
  (format) => {
    const preset = {
      ...DEFAULT_PRESETS[0],
      filter: { mode: 'domains' as const, domains: ['example.test', 'https://a.test/api/'] },
    }
    const payload = exportPresetsPayload([preset], format)
    expect(payload).toMatchObject(format === 'modheader' ? { modheader: 2 } : { app: 'OpenModHeader', version: 3 })
    const result = parseImportJson(JSON.stringify(payload))
    expect(result.presets[0].filter).toEqual(preset.filter)
    expect(result.presets[0].headers.map((h) => h.value)).toEqual(['1', 'ppe_lane_a'])
  }
)
it('blocks unsafe export of empty domains or unsupported operations', () => {
  expect(() => exportPresetsPayload(DEFAULT_PRESETS, 'openmodheader')).toThrow()
  const preset = {
    ...DEFAULT_PRESETS[0],
    filter: { mode: 'all' as const, domains: [] },
    headers: [{ ...DEFAULT_PRESETS[0].headers[0], operation: 'remove' as const }],
  }
  expect(() => exportPresetsPayload([preset], 'modheader')).toThrow()
})
it('does not reinterpret a restricted single-file import as unrestricted', () => {
  const input = { requestHeaders: DEFAULT_PRESETS[0].headers, urlFilters: [{ type: 'tab', value: '21' }] }
  expect(parseImportJson(JSON.stringify(input)).presets).toEqual([])
})

it('preserves response rules and URL restrictions in a native round trip', () => {
  const preset = {
    ...DEFAULT_PRESETS[0],
    filter: {
      mode: 'domains' as const,
      domains: ['a.test'],
      rules: [{ type: 'url' as const, mode: 'exclude' as const, value: '*/login*' }],
    },
    responseHeaders: [
      { ...DEFAULT_PRESETS[0].headers[0], name: 'content-security-policy', value: "default-src 'self'" },
    ],
  }
  const preview = parseImportJson(JSON.stringify(exportPresetsPayload([preset])))
  expect(preview.warnings).toEqual([])
  expect(preview.presets[0]).toMatchObject({
    filter: preset.filter,
    responseHeaders: [{ value: "default-src 'self'" }],
  })
  expect(() => exportPresetsPayload([preset], 'openmodheader')).toThrow()
})
it('takes scoped ModHeader V3 CSP directives and method filters into the same profile', () => {
  const profile = {
    sections: {
      request: { enabled: true, rules: [] },
      csp: {
        enabled: true,
        rules: [
          { name: 'img-src', value: "'self'" },
          { name: 'font-src', value: "'none'" },
        ],
      },
    },
    filters: [
      { type: 'url', mode: 'include', value: '*://*.a.test/*' },
      { type: 'method', mode: 'include', value: 'GET' },
    ],
  }
  const preview = parseImportJson(JSON.stringify({ modheader: 2, profiles: [profile] }))
  expect(preview.presets[0]).toMatchObject({
    filter: { domains: ['a.test'], rules: [{ type: 'method', mode: 'include', value: 'GET' }] },
    responseHeaders: [{ name: 'content-security-policy', value: "img-src 'self'; font-src 'none'" }],
  })
})
it('does not revive tab IDs from imported presets', () => {
  const preset = {
    ...DEFAULT_PRESETS[0],
    filter: { mode: 'domains', domains: ['a.test'], rules: [{ type: 'tab', mode: 'include', value: '12' }] },
  }
  expect(parseImportJson(JSON.stringify({ format: 'egoheader', version: 1, presets: [preset] })).presets).toEqual([])
})
