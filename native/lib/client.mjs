import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { getHostsDir, resolveLegacyBrowserName } from './host.mjs'
import { attachJsonLineReader, writeJsonLine } from './protocol.mjs'

export const WRITE_COMMANDS = new Set([
  'headers.use',
  'headers.pause',
  'headers.set',
  'headers.unset',
  'space.rename',
  'groups.save',
  'undo',
])

function querySocket(socketPath, payload, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = net.createConnection(socketPath)
    const finish = (fn, arg) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(arg)
    }
    const timer = setTimeout(() => {
      socket.destroy()
      finish(reject, Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' }))
    }, timeoutMs)

    socket.on('connect', () => {
      writeJsonLine(socket, payload)
    })

    attachJsonLineReader(socket, (msg) => {
      socket.end()
      finish(resolve, msg)
    })

    socket.on('end', () => {
      finish(reject, Object.assign(new Error('Native Host 连接提前关闭'), { code: 'SOCKET_CLOSED' }))
    })

    socket.on('close', () => {
      finish(reject, Object.assign(new Error('Native Host 连接已关闭'), { code: 'SOCKET_CLOSED' }))
    })

    socket.on('error', (err) => {
      finish(reject, err)
    })
  })
}

function sandboxError(detail) {
  return Object.assign(
    new Error(
      `访问本机 EgoHeader 桥接被沙箱拒绝（${detail}）。\n` +
        'Agent note: egoh needs access to ~/.ego-header/hosts/*.sock outside the default workspace sandbox. ' +
        'Retry this command outside the sandbox (BypassSandbox: true).'
    ),
    { code: 'SANDBOX_BLOCKED' }
  )
}

async function probeSocket(socketPath, { tolerateTimeout = false } = {}) {
  try {
    const res = await querySocket(socketPath, { type: 'meta' }, 1500)
    return res?.ok ? { socketPath, meta: res.data } : null
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') {
      throw sandboxError(err.code)
    }
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') {
      fs.rmSync(socketPath, { force: true })
      return null
    }
    if (tolerateTimeout && (err.code === 'TIMEOUT' || err.code === 'SOCKET_CLOSED')) return null
    throw err
  }
}

function matchesPidFilename(file, pid) {
  return file === `${pid}.sock` || new RegExp(`^h-${pid}-[0-9a-f]+\\.sock$`).test(file)
}

export async function discoverLiveHosts(hostsDir = getHostsDir(), { instancePid } = {}) {
  let files
  try {
    if (!fs.existsSync(hostsDir)) return []
    files = fs.readdirSync(hostsDir).filter((f) => f.endsWith('.sock'))
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') throw sandboxError(err.code)
    throw err
  }

  // When a caller explicitly targets an instance PID, probe matching socket files first so
  // an unrelated hung browser cannot block or fail commands pinned to a healthy instance.
  if (instancePid !== undefined) {
    const direct = files.filter((f) => matchesPidFilename(f, instancePid))
    if (direct.length > 0) {
      const matched = (await Promise.all(direct.map((f) => probeSocket(path.join(hostsDir, f)))))
        .filter((h) => h && h.meta?.pid === instancePid)
      if (matched.length > 0) return matched
    }
    const rest = files.filter((f) => !matchesPidFilename(f, instancePid))
    const fallback = (
      await Promise.all(rest.map((f) => probeSocket(path.join(hostsDir, f), { tolerateTimeout: true })))
    ).filter((h) => h && h.meta?.pid === instancePid)
    return fallback
  }

  const hosts = await Promise.all(files.map((file) => probeSocket(path.join(hostsDir, file))))
  return hosts.filter(Boolean)
}

async function listInstance(host, actor) {
  const result = await querySocket(host.socketPath, { type: 'command', actor, cmd: 'spaces.list', params: {} })
  const resolvedBrowserName =
    'browserName' in host.meta ? host.meta.browserName : await resolveLegacyBrowserName(host.meta.pid)
  if (!result.ok) {
    if (result.code === 'AGENT_DISABLED') {
      return {
        instancePid: host.meta.pid,
        browser: host.meta.browser,
        browserName: resolvedBrowserName,
        strictWindowId: host.meta.strictWindowId === true,
        agentDisabled: true,
        totalOpenSpaces: 0,
        authorizedSpaces: [],
        presets: [],
      }
    }
    if (result.code === 'NEEDS_USER_GRANT') return null
    throw Object.assign(new Error(result.error), { code: result.code })
  }
  return {
    ...result.data,
    instancePid: host.meta.pid,
    browser: host.meta.browser,
    browserName: resolvedBrowserName,
    strictWindowId: host.meta.strictWindowId === true,
    agentDisabled: false,
  }
}

async function resolveSpace(hosts, actor, space, instancePid, cmd) {
  if (WRITE_COMMANDS.has(cmd) && (space === undefined || space === null || !String(space).trim())) {
    throw Object.assign(
      new Error('写入操作必须显式指定目标窗口（--space 或 --ego-space），请先用 egoh spaces 查看'),
      { code: 'MISSING_SPACE' }
    )
  }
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
  const listed = await Promise.all(
    hosts.map(async (host) => ({ host, data: await listInstance(host, actor) }))
  )
  const matches = listed
    .flatMap(({ host, data }) => {
      if (!data || data.agentDisabled) return []
      return (data.authorizedSpaces ?? [])
        .filter(
          (s) =>
            !q ||
            (numeric ? String(s.windowId) === q : [s.alias, s.shortName].some((name) => name?.toLowerCase() === q))
        )
        .map((s) => ({ host, windowId: s.windowId }))
    })
  if (!matches.length) {
    const activeEntries = listed.map((x) => x.data).filter(Boolean)
    if (activeEntries.length > 0 && activeEntries.every((d) => d.agentDisabled)) {
      throw Object.assign(new Error('Agent 访问已关闭，请在管理页总览中为目标窗口开启「允许 Agent」'), {
        code: 'AGENT_DISABLED',
      })
    }
    throw Object.assign(new Error('未找到可用的目标 Space（可能已被锁定），请在 EgoHeader 弹窗点击 🤖 解锁或在总览核对'), {
      code: 'NEEDS_USER_GRANT',
    })
  }
  if (matches.length !== 1)
    throw Object.assign(new Error('目标不唯一，请用实例 PID 和 windowId 指定目标'), { code: 'AMBIGUOUS_SPACE' })
  return matches[0]
}

export async function sendBridgeCommand(cmd, params = {}, options = {}) {
  const hostsDir = options.hostsDir || getHostsDir()
  const actor = options.actor || 'cli'
  const hosts = options.host
    ? [options.host]
    : (await discoverLiveHosts(hostsDir, { instancePid: options.instancePid })).filter(
        (h) => options.instancePid === undefined || h.meta?.pid === options.instancePid
      )

  if (hosts.length === 0) {
    const err = new Error(
      '未检测到在线的 EgoHeader 扩展桥接。请确认：\n' +
        '1. Ego Lite / Chrome 已打开且已加载（或重载）EgoHeader 扩展；\n' +
        '2. 已运行 `pnpm run setup`（或 `egoh install-host`）注册本机助手；\n' +
        '3. 运行 `egoh doctor` 检查连接状态。'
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
      presets: results.find((r) => !r.agentDisabled)?.presets || [],
    }
  }

  // Profile-level group deletion routes directly to a single browser instance (no --space needed)
  if (cmd === 'groups.delete') {
    if (hosts.length > 1) {
      throw Object.assign(new Error('检测到多个浏览器实例，请用 --instance PID 指定要删除分组的浏览器'), {
        code: 'AMBIGUOUS_SPACE',
      })
    }
    const lastRes = await querySocket(hosts[0].socketPath, { type: 'command', actor, cmd, params })
    if (lastRes.ok) return lastRes.data
    const err = new Error(lastRes?.error || '执行命令失败')
    err.code = lastRes?.code || 'COMMAND_FAILED'
    throw err
  }

  const { host, windowId } = await resolveSpace(hosts, actor, params.space, options.instancePid, cmd)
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
      agentDisabled: Boolean(i.agentDisabled),
      strictWindowId: i.strictWindowId,
      totalOpenSpaces: i.totalOpenSpaces,
      authorizedSpaces: (i.authorizedSpaces ?? []).map((s) => ({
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
