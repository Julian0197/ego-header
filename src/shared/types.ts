export type HeaderOperation = 'set' | 'remove'

export interface HeaderRow {
  id: string
  enabled: boolean
  name: string
  value: string
  operation: HeaderOperation
}

export interface FilterRule {
  type: 'url' | 'regex' | 'resource' | 'method' | 'tab'
  mode: 'include' | 'exclude'
  value: string
}

export interface DomainFilter {
  rules?: FilterRule[]
  mode: 'domains' | 'all'
  /** Domain names (e.g. "example.test", "api.example.test") or explicit URL prefixes (e.g. "https://api.example.test/v1") */
  domains: string[]
}

export interface Preset {
  id: string
  name: string
  shortName: string
  color: string
  headers: HeaderRow[]
  responseHeaders?: HeaderRow[]
  filter: DomainFilter
  updatedAt: number
}

/** Inactive edits stay with this window and never become part of a saved preset. */
export type HeaderDraft = Pick<Preset, 'headers' | 'responseHeaders' | 'filter' | 'shortName' | 'color'> & {
  presetId: string | null
}

export interface SpaceBinding {
  drafts?: HeaderDraft[]
  windowId: number
  alias: string
  presetId: string | null
  shortName: string
  color: string
  paused: boolean
  headers: HeaderRow[]
  responseHeaders?: HeaderRow[]
  filter: DomainFilter
  revision: number
  updatedAt: number
  updatedBy: 'user' | 'agent'
}

export interface UndoRecord {
  id: string
  windowId: number
  actor: 'user' | 'agent'
  summary: string
  prevBinding: SpaceBinding | null
  prevRevision: number
  appliedRevision: number
  createdAt: number
}

export interface AgentPolicy {
  enabled: boolean
  allowAllWindows?: boolean
  blockedWindowIds?: number[]
  allowedWindowIds: number[]
  allowedHeaders: string[]
  allowedDomains: string[]
}

export interface AuditEntry {
  id: string
  ts: number
  actor: 'user' | 'cli' | 'mcp'
  action: string
  windowId?: number
  spaceAlias?: string
  summary: string
  ok: boolean
  undoId?: string
  error?: string
}

export interface TabBrief {
  id: number
  windowId: number
  active: boolean
  title: string
  url: string
  origin: string | null
}

export interface SpaceSummary {
  windowId: number
  name: string
  customName?: string
  pageTitle: string
  pageHost: string
  focused: boolean
  tabCount: number
  activeTabId: number | null
  activeTabTitle: string
  activeTabUrl: string
  activeTabOrigin: string | null
  tabs: TabBrief[]
  binding: SpaceBinding | null
  revision: number
  ruleInstalled: boolean
  coveredTabCount: number
  agentAllowed: boolean
  lastError?: string | null
}

export interface BridgeStatus {
  connected: boolean
  failed: boolean
}

export type WindowTerm = 'Space' | '窗口'

export interface ExtensionSnapshot {
  currentWindowId: number | null
  currentTabId: number | null
  windowTerm?: WindowTerm
  recentWindowNames?: string[]
  headerValueHistory?: Record<string, string[]>
  spaces: SpaceSummary[]
  presets: Preset[]
  agentPolicy: AgentPolicy
  auditLog: AuditEntry[]
  bridgeStatus: BridgeStatus
  lastUndoByWindow: Record<number, UndoRecord | null>
  syncError: string | null
}

export interface CookieItem {
  key: string
  name: string
  value: string
  domain: string
  hostOnly: boolean
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: string
  session: boolean
  expirationDate?: number
  storeId: string
  partitionTopLevelSite?: string
  hasCrossSiteAncestor?: boolean
  sensitive: boolean
}

export interface StorageEntry {
  key: string
  value: string
  size: number
  sensitive: boolean
}

export interface SiteDataSnapshot {
  tabId: number
  windowId: number
  origin: string | null
  url: string
  documentId?: string
  storeId?: string
  cookies: CookieItem[]
  localStorage: StorageEntry[]
  sessionStorage: StorageEntry[]
  error?: string
}

export interface SiteDiffItem {
  key: string
  status: 'only_left' | 'only_right' | 'different'
  leftValue?: string
  rightValue?: string
  sensitive: boolean
}

export interface SiteDiffResult {
  kind: 'cookies' | 'local' | 'session'
  leftLabel: string
  rightLabel: string
  sharedStorageLikely: boolean
  items: SiteDiffItem[]
}

export interface SiteTarget {
  tabId: number
  windowId: number
  origin: string
  url: string
  storeId: string
  documentId: string
}

export type RuntimeRequest =
  | { type: 'GET_SNAPSHOT'; windowId?: number; tabId?: number }
  | { type: 'RENAME_SPACE'; windowId: number; name: string }
  | { type: 'APPLY_PRESET'; windowId: number; presetId: string | null }
  | {
      type: 'UPDATE_BINDING'
      windowId: number
      patch: Partial<
        Pick<
          SpaceBinding,
          'alias' | 'paused' | 'headers' | 'responseHeaders' | 'filter' | 'color' | 'shortName' | 'presetId' | 'drafts'
        >
      >
    }
  | { type: 'UNBIND_SPACE'; windowId: number }
  | { type: 'UNDO_SPACE'; windowId: number; undoId?: string }
  | { type: 'SAVE_PRESET'; preset: Omit<Preset, 'id' | 'updatedAt'> & { id?: string } }
  | { type: 'DELETE_PRESET'; presetId: string }
  | { type: 'IMPORT_PRESETS'; presets: Preset[] }
  | { type: 'CONTROLLED_OPEN'; windowId: number; url: string; active?: boolean }
  | { type: 'RELOAD_ACTIVE_TAB'; windowId: number }
  | { type: 'SNIFF_PAGE_DOMAINS'; tabId: number }
  | { type: 'SET_SPACE_ACCESS'; windowId: number; allowed: boolean }
  | { type: 'SET_HEADER_ACCESS'; name: string; allowed: boolean }
  | { type: 'RECONNECT_BRIDGE' }
  | { type: 'GET_SITE_DATA'; tabId: number; windowId: number }
  | { type: 'SET_COOKIE'; target: SiteTarget; cookie: { name: string; value: string }; cookieKey?: string }
  | { type: 'DELETE_COOKIE'; target: SiteTarget; cookieKey: string }
  | { type: 'SET_WEB_STORAGE'; target: SiteTarget; area: 'local' | 'session'; key: string; value: string }
  | { type: 'DELETE_WEB_STORAGE'; target: SiteTarget; area: 'local' | 'session'; key: string }
  | { type: 'SET_WINDOW_TERM'; term: WindowTerm }
  | { type: 'DIFF_SITE_DATA'; leftTabId: number; rightTabId: number; kind: 'cookies' | 'local' | 'session' }
