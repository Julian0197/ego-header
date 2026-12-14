import type { CookieItem, SiteDiffItem, StorageEntry } from './types'

const SENSITIVE_KEY_PATTERNS = [
  /session/i,
  /token/i,
  /auth/i,
  /jwt/i,
  /secret/i,
  /csrf/i,
  /xsrf/i,
  /passport/i,
  /ticket/i,
  /sid($|[_-])/i,
  /password/i,
  /passwd/i,
  /cookie/i,
  /credential/i,
]

export function isSensitiveStorageKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((re) => re.test(key))
}

export function isSensitiveCookie(cookie: Pick<CookieItem, 'name' | 'httpOnly'>): boolean {
  return cookie.httpOnly || isSensitiveStorageKey(cookie.name)
}

export function maskValue(value: string): string {
  if (!value) return ''
  if (value.length <= 6) return '••••••'
  return `${value.slice(0, 2)}••••••${value.slice(-2)}`
}

export function makeCookieKey(c: {
  storeId: string
  partitionTopLevelSite?: string
  domain: string
  hostOnly: boolean
  path: string
  name: string
}): string {
  return [c.storeId, c.partitionTopLevelSite || '', c.domain, c.hostOnly ? '1' : '0', c.path, c.name].join('|')
}

export function tryFormatJson(value: string): { isJson: boolean; formatted: string } {
  const trimmed = value.trim()
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return { isJson: false, formatted: value }
  }
  try {
    const parsed = JSON.parse(trimmed)
    return { isJson: true, formatted: JSON.stringify(parsed, null, 2) }
  } catch {
    return { isJson: false, formatted: value }
  }
}

export interface DecodedJwt {
  header: Record<string, unknown>
  payload: Record<string, unknown>
}

function base64UrlDecode(segment: string): string {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export function tryDecodeJwt(value: string): DecodedJwt | null {
  const trimmed = value.trim().replace(/^Bearer\s+/i, '')
  const parts = trimmed.split('.')
  if (parts.length !== 3) return null
  try {
    const header = JSON.parse(base64UrlDecode(parts[0]))
    const payload = JSON.parse(base64UrlDecode(parts[1]))
    if (header && typeof header === 'object' && payload && typeof payload === 'object') {
      return { header, payload }
    }
  } catch {
    return null
  }
  return null
}

export function diffKeyValueEntries(
  left: Array<{ key: string; value: string; sensitive: boolean }>,
  right: Array<{ key: string; value: string; sensitive: boolean }>
): SiteDiffItem[] {
  const leftMap = new Map(left.map((item) => [item.key, item]))
  const rightMap = new Map(right.map((item) => [item.key, item]))
  const allKeys = Array.from(new Set([...leftMap.keys(), ...rightMap.keys()])).sort()
  const diffs: SiteDiffItem[] = []

  for (const key of allKeys) {
    const l = leftMap.get(key)
    const r = rightMap.get(key)
    const sensitive = Boolean(l?.sensitive || r?.sensitive)
    if (l && !r) {
      diffs.push({ key, status: 'only_left', leftValue: l.value, sensitive })
    } else if (!l && r) {
      diffs.push({ key, status: 'only_right', rightValue: r.value, sensitive })
    } else if (l && r && l.value !== r.value) {
      diffs.push({ key, status: 'different', leftValue: l.value, rightValue: r.value, sensitive })
    }
  }

  return diffs
}

/** Strict redaction before any site data ever crosses the boundary to an AI Agent */
export function redactSiteSummaryForAgent(params: {
  origin: string | null
  cookies: CookieItem[]
  localStorage: StorageEntry[]
  sessionStorage: StorageEntry[]
}) {
  return {
    origin: params.origin,
    cookieCount: params.cookies.length,
    sessionCookieCount: params.cookies.filter((c) => c.session).length,
    cookies: params.cookies.map((c) => ({
      name: c.name,
      domain: c.domain,
      path: c.path,
      session: c.session,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite,
      valueRedacted: true,
    })),
    localStorageKeys: params.localStorage.map((e) => ({
      key: e.key,
      size: e.size,
      sensitive: e.sensitive,
      valuePreview: e.sensitive ? '[REDACTED]' : e.value.slice(0, 120),
    })),
    sessionStorageKeys: params.sessionStorage.map((e) => ({
      key: e.key,
      size: e.size,
      sensitive: e.sensitive,
      valuePreview: e.sensitive ? '[REDACTED]' : e.value.slice(0, 120),
    })),
  }
}
