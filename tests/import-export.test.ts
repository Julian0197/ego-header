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

  it('imports ModHeader V3 state format and warns on unsupported response rules', () => {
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
    expect(preview.presets[0].filter.domains).toEqual([
      'https://finance.example.test',
      'https://api.example.test',
    ])
  })
})
