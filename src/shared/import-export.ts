import { LANE_COLORS, deriveShortName, makeId } from './constants'
import type { DomainFilter, HeaderRow, Preset } from './types'

export interface ImportPreview {
  sourceFormat: 'egoheader' | 'modheader' | 'openmodheader' | 'unknown'
  presets: Preset[]
  warnings: string[]
}

export interface EgoHeaderExportPayload {
  format: 'egoheader'
  version: 1
  exportedAt: string
  presets: Preset[]
}

export function exportPresetsPayload(presets: Preset[]): EgoHeaderExportPayload {
  return {
    format: 'egoheader',
    version: 1,
    exportedAt: new Date().toISOString(),
    presets,
  }
}

function normalizeColor(candidate: unknown, index: number): string {
  if (typeof candidate === 'string' && /^#[0-9a-f]{3,8}$/i.test(candidate.trim())) {
    return candidate.trim()
  }
  return LANE_COLORS[index % LANE_COLORS.length].hex
}

function extractDomainsFromModHeaderFilters(filters: unknown): {
  filter: DomainFilter
  warnings: string[]
} {
  const warnings: string[] = []
  if (!Array.isArray(filters) || filters.length === 0) {
    return { filter: { mode: 'all', domains: [] }, warnings }
  }

  const domains: string[] = []
  for (const f of filters) {
    if (!f || typeof f !== 'object') continue
    const item = f as Record<string, unknown>
    if (item.enabled === false) continue
    const type = String(item.type || '')
    const mode = String(item.mode || 'include')
    const val = String(item.value || '').trim()
    if (!val) continue

    if (mode !== 'include') {
      warnings.push(`暂不支持排除过滤器 (${type}: ${val})，已跳过`)
      continue
    }

    if (type === 'url' || type === 'urlFilter') {
      const cleaned = val
        .replace(/^\*+:\/\//, '')
        .replace(/^\*\./, '')
        .replace(/\/\*+$/, '')
        .replace(/\*+/g, '')
        .trim()
      if (cleaned) domains.push(cleaned)
    } else if (type === 'domain' || type === 'requestDomain') {
      domains.push(val.replace(/^\*\./, ''))
    } else {
      warnings.push(`暂不支持过滤器类型 "${type}" (${val})，已跳过`)
    }
  }

  return {
    filter: domains.length > 0 ? { mode: 'domains', domains: Array.from(new Set(domains)) } : { mode: 'all', domains: [] },
    warnings,
  }
}

export function parseImportJson(rawText: string): ImportPreview {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { sourceFormat: 'unknown', presets: [], warnings: ['JSON 解析失败，请检查文件格式'] }
  }

  const warnings: string[] = []
  const now = Date.now()

  // 1. EgoHeader native format or single-file declarative template
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>

    if (obj.format === 'egoheader' && Array.isArray(obj.presets)) {
      const presets: Preset[] = obj.presets
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .map((p, idx) => {
          const name = String(p.name || `Preset ${idx + 1}`)
          const rawHeaders = Array.isArray(p.headers) ? p.headers : []
          const headers: HeaderRow[] = rawHeaders
            .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
            .map((h) => ({
              id: makeId('h'),
              enabled: h.enabled !== false,
              name: String(h.name || ''),
              value: String(h.value || ''),
              operation: h.operation === 'remove' ? 'remove' : 'set',
            }))
          const rawFilter = (p.filter && typeof p.filter === 'object' ? p.filter : {}) as Record<string, unknown>
          const filter: DomainFilter = {
            mode: rawFilter.mode === 'all' ? 'all' : 'domains',
            domains: Array.isArray(rawFilter.domains) ? rawFilter.domains.map(String).filter(Boolean) : [],
          }
          return {
            id: makeId('preset'),
            name,
            shortName: String(p.shortName || deriveShortName(name)),
            color: normalizeColor(p.color, idx),
            headers,
            filter,
            updatedAt: now,
          }
        })
      return { sourceFormat: 'egoheader', presets, warnings }
    }

    // Single declarative file format (e.g. spaceheaders.example.json / egoheader.json)
    if (Array.isArray(obj.requestHeaders)) {
      const name = String(obj.name || 'Imported Preset')
      const headers: HeaderRow[] = (obj.requestHeaders as Record<string, unknown>[]).map((h) => ({
        id: makeId('h'),
        enabled: h.enabled !== false,
        name: String(h.name || ''),
        value: String(h.value || ''),
        operation: h.operation === 'remove' ? 'remove' : 'set',
      }))
      const domains = Array.isArray(obj.origins)
        ? obj.origins.map(String).filter(Boolean)
        : Array.isArray(obj.domains)
          ? obj.domains.map(String).filter(Boolean)
          : []
      const preset: Preset = {
        id: makeId('preset'),
        name,
        shortName: deriveShortName(name),
        color: normalizeColor(obj.color, 0),
        headers,
        filter: domains.length > 0 ? { mode: 'domains', domains } : { mode: 'all', domains: [] },
        updatedAt: now,
      }
      return { sourceFormat: 'egoheader', presets: [preset], warnings }
    }

    // ModHeader V3 state object: { profiles: [ { name, color, sections: { request: { rules } }, filters } ] }
    if (Array.isArray(obj.profiles)) {
      const presets: Preset[] = []
      ;(obj.profiles as Record<string, unknown>[]).forEach((prof, idx) => {
        const name = String(prof.name || `ModHeader ${idx + 1}`)
        const sections = (prof.sections && typeof prof.sections === 'object' ? prof.sections : {}) as Record<
          string,
          { enabled?: boolean; rules?: Record<string, unknown>[] }
        >
        const reqRules = sections.request?.rules || (Array.isArray(prof.headers) ? (prof.headers as Record<string, unknown>[]) : [])
        const headers: HeaderRow[] = reqRules.map((r) => ({
          id: makeId('h'),
          enabled: r.enabled !== false && sections.request?.enabled !== false,
          name: String(r.name || ''),
          value: String(r.value || ''),
          operation: r.operation === 'remove' ? 'remove' : 'set',
        }))
        if (sections.response?.rules?.length) {
          warnings.push(`配置 "${name}" 包含 ${sections.response.rules.length} 条响应头规则，首版未导入`)
        }
        if (sections.redirect?.rules?.length) {
          warnings.push(`配置 "${name}" 包含重定向规则，首版未导入`)
        }
        const { filter, warnings: fWarn } = extractDomainsFromModHeaderFilters(prof.filters)
        warnings.push(...fWarn)
        presets.push({
          id: makeId('preset'),
          name,
          shortName: deriveShortName(name),
          color: normalizeColor(prof.color, idx),
          headers,
          filter,
          updatedAt: now,
        })
      })
      return { sourceFormat: 'modheader', presets, warnings }
    }
  }

  // 2. Classic ModHeader array export: [ { title, headers: [{ name, value, enabled }], urlFilters } ]
  if (Array.isArray(parsed)) {
    const presets: Preset[] = []
    parsed.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return
      const item = entry as Record<string, unknown>
      const name = String(item.title || item.name || `Profile ${idx + 1}`)
      const rawHeaders = Array.isArray(item.headers)
        ? (item.headers as Record<string, unknown>[])
        : Array.isArray(item.requestHeaders)
          ? (item.requestHeaders as Record<string, unknown>[])
          : []
      const headers: HeaderRow[] = rawHeaders.map((h) => ({
        id: makeId('h'),
        enabled: h.enabled !== false,
        name: String(h.name || ''),
        value: String(h.value || ''),
        operation: h.operation === 'remove' ? 'remove' : 'set',
      }))
      const { filter, warnings: fWarn } = extractDomainsFromModHeaderFilters(item.filters || item.urlFilters)
      warnings.push(...fWarn)
      presets.push({
        id: makeId('preset'),
        name,
        shortName: deriveShortName(name),
        color: normalizeColor(item.color, idx),
        headers,
        filter,
        updatedAt: now,
      })
    })
    return {
      sourceFormat: presets.length > 0 ? 'modheader' : 'unknown',
      presets,
      warnings: presets.length > 0 ? warnings : ['未识别到有效的 Header 配置项'],
    }
  }

  return { sourceFormat: 'unknown', presets: [], warnings: ['未识别的配置文件格式'] }
}
