import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { browserName, getHostsDir } from './host.mjs'
import { attachJsonLineReader, writeJsonLine } from './protocol.mjs'

function querySocket(socketPath, payload, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = net.createConnection(socketPath)
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        socket.destroy()
        reject(new Error('TIMEOUT'))
      }
    }, timeoutMs)

    socket.on('connect', () => {
      writeJsonLine(socket, payload)
    })

    attachJsonLineReader(socket, (msg) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        socket.end()
        resolve(msg)
      }
    })

    socket.on('error', (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })
  })
}

export async function discoverLiveHosts(hostsDir = getHostsDir()) {
  if (!fs.existsSync(hostsDir)) return []
  const files = fs.readdirSync(hostsDir).filter((f) => f.endsWith('.sock'))
  const hosts = await Promise.all(
    files.map(async (file) => {
      const socketPath = path.join(hostsDir, file)
      try {
        const res = await querySocket(socketPath, { type: 'meta' }, 1500)
        return res?.ok ? { socketPath, meta: res.data } : null
      } catch (err) {
        // Never unlink a live but slow instance or assume a name is unique on timeout.
        if (err.code !== 'ECONNREFUSED' && err.code !== 'ENOENT') throw err
        fs.rmSync(socketPath, { force: true })
        return null
      }
    })
  )
  return hosts.filter(Boolean)
}

async function listInstance(host, actor) {
  const result = await querySocket(host.socketPath, { type: 'command', actor, cmd: 'spaces.list', params: {} })
  if (!result.ok) {
    if (['NEEDS_USER_GRANT', 'AGENT_DISABLED'].includes(result.code)) return null
    throw Object.assign(new Error(result.error), { code: result.code })
  }
  return {
    ...result.data,
    instancePid: host.meta.pid,
    browser: host.meta.browser,
    browserName: 'browserName' in host.meta ? host.meta.browserName : browserName(host.meta.pid),
  }
}

async function resolveSpace(hosts, actor, space, instancePid) {
  const q = String(space ?? '')
    .trim()
    .toLowerCase()
  const numeric = /^\d+$/.test(q)
  // Only newer workers guarantee strict numeric lookup, including closed windows.
  if (
    instancePid !== undefined &&
    hosts.length === 1 &&
    hosts[0].meta.strictWindowId &&
    numeric &&
    Number.isSafeInteger(Number(q))
  ) {
    return { host: hosts[0], windowId: Number(q) }
  }
  const matches = (
    await Promise.all(
      hosts.map(async (host) => {
        const data = await listInstance(host, actor)
        return (data?.authorizedSpaces ?? [])
          .filter(
            (s) =>
              !q ||
              (numeric ? String(s.windowId) === q : [s.alias, s.shortName].some((name) => name?.toLowerCase() === q))
          )
          .map((s) => ({ host, windowId: s.windowId }))
      })
    )
  ).flat()
  if (!matches.length)
    throw Object.assign(new Error('未找到已授权的目标 Space，请在 EgoHeader 的 Agent 页勾选目标窗口'), {
      code: 'NEEDS_USER_GRANT',
    })
  if (matches.length !== 1)
    throw Object.assign(new Error('目标不唯一，请用实例 PID 和 windowId 指定目标'), { code: 'AMBIGUOUS_SPACE' })
  return matches[0]
}

export async function sendBridgeCommand(cmd, params = {}, options = {}) {
  const hostsDir = options.hostsDir || getHostsDir()
  const actor = options.actor || 'cli'
  const hosts = (await discoverLiveHosts(hostsDir)).filter(
    (h) => options.instancePid === undefined || h.meta?.pid === options.instancePid
  )

  if (hosts.length === 0) {
    const err = new Error(
      '未检测到在线的 EgoHeader 扩展桥接。请确认：\n' +
        '1. Ego Lite / Chrome 已打开且已加载 EgoHeader 扩展；\n' +
        '2. 已在扩展的 Agent 标签页开启「本机桥接总开关」；\n' +
        '3. 已运行 `ego-header install-host` 注册本机助手。'
    )
    err.code = 'BRIDGE_OFFLINE'
    throw err
  }

  // For spaces.list, aggregate across all connected browser instances
  if (cmd === 'spaces.list') {
    const results = (await Promise.all(hosts.map((h) => listInstance(h, actor)))).filter(Boolean)
    if (results.length === 1) return results[0]
    return {
      instances: results,
      totalOpenSpaces: results.reduce((sum, r) => sum + (r.totalOpenSpaces ?? 0), 0),
      authorizedSpaces: results.flatMap((r) =>
        (r.authorizedSpaces || []).map((s) => ({ ...s, instancePid: r.instancePid }))
      ),
      presets: results[0]?.presets || [],
      allowedHeaders: results[0]?.allowedHeaders || [],
    }
  }

  const { host, windowId } = await resolveSpace(hosts, actor, params.space, options.instancePid)
  const lastRes = await querySocket(host.socketPath, {
    type: 'command',
    actor,
    cmd,
    params: { ...params, space: windowId },
  })
  if (lastRes.ok) return lastRes.data
  const err = new Error(lastRes?.error || '执行命令失败')
  err.code = lastRes?.code || 'COMMAND_FAILED'
  throw err
}

export function briefSpaces(data) {
  return {
    instances: (data.instances ?? [data]).map((i) => ({
      instancePid: i.instancePid,
      browserName: i.browserName,
      totalOpenSpaces: i.totalOpenSpaces,
      authorizedSpaces: i.authorizedSpaces.map((s) => ({
        windowId: s.windowId,
        alias: s.alias,
        focused: s.focused,
        group: s.group ?? s.shortName,
        revision: s.revision,
        paused: s.paused,
        ruleInstalled: s.ruleInstalled,
        tabCount: s.tabCount,
        coveredTabCount: s.coveredTabCount,
        checkedHeaders: (s.headers ?? []).filter((h) => h.enabled).map((h) => h.name),
      })),
    })),
  }
}
