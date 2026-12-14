import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { getHostsDir } from './host.mjs'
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
  const live = []

  for (const file of files) {
    const full = path.join(hostsDir, file)
    try {
      const res = await querySocket(full, { type: 'meta' }, 1500)
      if (res?.ok) {
        live.push({ socketPath: full, meta: res.data })
      }
    } catch {
      // Prune stale socket from a crashed/closed browser instance
      try {
        fs.unlinkSync(full)
      } catch {
        // ignore
      }
    }
  }
  return live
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
    const results = []
    for (const h of hosts) {
      const res = await querySocket(h.socketPath, { type: 'command', actor, cmd, params })
      if (res.ok) {
        results.push({
          instancePid: h.meta?.pid,
          browser: h.meta?.browser,
          ...res.data,
        })
      }
    }
    if (results.length === 1) return results[0]
    return {
      instances: results,
      authorizedSpaces: results.flatMap((r) =>
        (r.authorizedSpaces || []).map((s) => ({ ...s, instancePid: r.instancePid }))
      ),
      presets: results[0]?.presets || [],
      allowedHeaders: results[0]?.allowedHeaders || [],
    }
  }

  // Resolve using read-only calls. Never probe an instance with a mutation.
  const q = String(params.space ?? '')
    .trim()
    .toLowerCase()
  const matches = []
  for (const host of hosts) {
    const result = await querySocket(host.socketPath, { type: 'command', actor, cmd: 'spaces.list', params: {} })
    if (!result.ok) {
      if (['NEEDS_USER_GRANT', 'AGENT_DISABLED'].includes(result.code)) continue
      throw Object.assign(new Error(result.error), { code: result.code })
    }
    for (const space of result.data.authorizedSpaces) {
      const match = /^\d+$/.test(q)
        ? String(space.windowId) === q
        : [space.alias, space.shortName].some((name) => name?.toLowerCase() === q)
      if (!q || match) matches.push({ host, windowId: space.windowId })
    }
  }
  if (!matches.length) throw Object.assign(new Error('未找到已授权的目标 Space'), { code: 'NEEDS_USER_GRANT' })
  if (matches.length !== 1)
    throw Object.assign(new Error('目标不唯一，请用实例 PID 和 windowId 指定目标'), { code: 'AMBIGUOUS_SPACE' })
  const [{ host, windowId }] = matches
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
