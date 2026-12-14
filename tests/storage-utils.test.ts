import { describe, expect, it } from 'vitest'
import {
  diffKeyValueEntries,
  isSensitiveCookie,
  isSensitiveStorageKey,
  maskValue,
  redactSiteSummaryForAgent,
  tryDecodeJwt,
  tryFormatJson,
} from '../src/shared/storage-utils'

describe('storage-utils', () => {
  it('detects sensitive keys and cookies and masks values', () => {
    expect(isSensitiveStorageKey('auth_token')).toBe(true)
    expect(isSensitiveStorageKey('debug_panel')).toBe(false)
    expect(isSensitiveCookie({ name: 'plain', httpOnly: true })).toBe(true)
    expect(maskValue('super-secret-value')).toBe('su••••••ue')
  })

  it('formats JSON and decodes JWT payloads cleanly', () => {
    expect(tryFormatJson('{"a":1}')).toEqual({ isJson: true, formatted: '{\n  "a": 1\n}' })
    const b64url = (o: unknown) =>
      btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const jwt = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: 'u_1', env: 'ppe' })}.sig`
    const decoded = tryDecodeJwt(jwt)
    expect(decoded?.payload).toEqual({ sub: 'u_1', env: 'ppe' })
  })

  it('diffs entries and strictly redacts cookie/secret values for Agent summaries', () => {
    const diffs = diffKeyValueEntries(
      [
        { key: 'a', value: '1', sensitive: false },
        { key: 'onlyL', value: 'x', sensitive: false },
      ],
      [
        { key: 'a', value: '2', sensitive: false },
        { key: 'onlyR', value: 'y', sensitive: false },
      ]
    )
    expect(diffs.map((d) => `${d.key}:${d.status}`)).toEqual([
      'a:different',
      'onlyL:only_left',
      'onlyR:only_right',
    ])

    const summary = redactSiteSummaryForAgent({
      origin: 'https://finance.example.test',
      cookies: [
        {
          key: 'k',
          name: 'session_id',
          value: 'SECRET_COOKIE_RAW',
          domain: 'finance.example.test',
          hostOnly: true,
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
          session: true,
          storeId: '0',
          sensitive: true,
        },
      ],
      localStorage: [
        { key: 'access_token', value: 'SECRET_TOKEN', size: 24, sensitive: true },
        { key: 'debug_flag', value: 'true', size: 14, sensitive: false },
      ],
      sessionStorage: [],
    })
    const serialized = JSON.stringify(summary)
    expect(serialized).not.toContain('SECRET_COOKIE_RAW')
    expect(serialized).not.toContain('SECRET_TOKEN')
    expect(serialized).toContain('debug_flag')
  })
})
