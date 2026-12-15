import type { AgentPolicy, Preset } from './types'

export const EXTENSION_ID = 'mlgekgcdlfajhigfbmknaopcabeohnka'
export const NATIVE_HOST_NAME = 'com.egoheader.bridge'

export const STORAGE_KEYS = {
  PRESETS: 'egoheader:presets:v1',
  AGENT_POLICY: 'egoheader:agentPolicy:v1',
  UI_PREFS: 'egoheader:uiPrefs:v1',
  SESSION_NAMES: 'egoheader:session:names:v1',
  SESSION_BINDINGS: 'egoheader:session:bindings:v1',
  SESSION_UNDOS: 'egoheader:session:undos:v1',
  SESSION_AUDIT: 'egoheader:session:audit:v1',
  SESSION_REVISIONS: 'egoheader:session:revisions:v1',
} as const

export const LANE_COLORS = [
  { name: 'Sky', hex: '#0284c7', soft: 'rgba(2, 132, 199, 0.14)' },
  { name: 'Emerald', hex: '#059669', soft: 'rgba(5, 150, 105, 0.14)' },
  { name: 'Violet', hex: '#7c3aed', soft: 'rgba(124, 58, 237, 0.14)' },
  { name: 'Amber', hex: '#d97706', soft: 'rgba(217, 119, 6, 0.15)' },
  { name: 'Rose', hex: '#e11d48', soft: 'rgba(225, 29, 72, 0.14)' },
  { name: 'Slate', hex: '#475569', soft: 'rgba(71, 85, 105, 0.14)' },
] as const

export const DNR_RESOURCE_TYPES = [
  'main_frame',
  'sub_frame',
  'xmlhttprequest',
  'script',
  'stylesheet',
  'image',
  'font',
  'media',
  'ping',
  'other',
] as chrome.declarativeNetRequest.ResourceType[]

export const DEFAULT_AGENT_ALLOWED_HEADERS = ['x-use-ppe', 'x-tt-env', 'x-tt-stress', 'x-canary', 'x-traffic-env']

export const DEFAULT_AGENT_POLICY: AgentPolicy = {
  enabled: true,
  allowAllWindows: true,
  blockedWindowIds: [],
  allowedWindowIds: [],
  allowedHeaders: [...DEFAULT_AGENT_ALLOWED_HEADERS],
  allowedDomains: [],
}

export const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
])

export const DEFAULT_PRESETS: Preset[] = [
  {
    id: 'preset_ppe_a',
    name: 'PPE · A',
    shortName: 'PPE-A',
    color: '#0284c7',
    headers: [
      { id: 'h_ppe_a_1', enabled: true, name: 'x-use-ppe', value: '1', operation: 'set' },
      { id: 'h_ppe_a_2', enabled: true, name: 'x-tt-env', value: 'ppe_lane_a', operation: 'set' },
    ],
    filter: { mode: 'domains', domains: [] },
    updatedAt: 0,
  },
  {
    id: 'preset_ppe_b',
    name: 'PPE · B',
    shortName: 'PPE-B',
    color: '#059669',
    headers: [
      { id: 'h_ppe_b_1', enabled: true, name: 'x-use-ppe', value: '1', operation: 'set' },
      { id: 'h_ppe_b_2', enabled: true, name: 'x-tt-env', value: 'ppe_lane_b', operation: 'set' },
    ],
    filter: { mode: 'domains', domains: [] },
    updatedAt: 0,
  },
]

export function makeId(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

export function deriveShortName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return 'LANE'
  const compact = trimmed.replace(/[·\s]+/g, '')
  if (compact.length <= 4) return compact.toUpperCase()
  const parts = trimmed.split(/[·\s_-]+/).filter(Boolean)
  if (parts.length >= 2) {
    const tail = parts[parts.length - 1]
    if (tail.length <= 4) return tail.toUpperCase()
  }
  return compact.slice(0, 4).toUpperCase()
}
