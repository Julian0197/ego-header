import { execFile, execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { attachJsonLineReader, createNativeMessageReader, writeJsonLine, writeNativeMessage } from './protocol.mjs'

const execFileAsync = promisify(execFile)
export const MAX_NATIVE_MESSAGE_BYTES = 512 * 1024
const legacyBrowserCache = new Map()

export function mcpConfig() {
  const binPath = fileURLToPath(new URL('../bin/ego-header.mjs', import.meta.url))
  return { mcpServers: { 'ego-header': { command: process.execPath, args: [binPath, '--mcp'] } } }
}

export function getHostsDir() {
  return process.env.EGOHEADER_HOSTS_DIR || path.join(os.homedir(), '.ego-header', 'hosts')
}

function parseBrowserFromComm(command) {
  const name = path.basename(command.trim()).toLowerCase()
  if (name === 'ego lite') return 'Ego Lite'
  if (name === 'google chrome' || name === 'google chrome for testing') return 'Chrome'
  return null
}

// Ego Lite and Chrome can send the same UA. Inspect only our parent executable
// once at startup and never forward process paths or command-line arguments.
export function browserName(legacyHostPid) {
  if (process.platform !== 'darwin') return null
  try {
    // Older live hosts predate browserName. Resolve just their parent PID on macOS.
    const pid =
      legacyHostPid === undefined
        ? String(process.ppid)
        : execFileSync('/bin/ps', ['-p', String(legacyHostPid), '-o', 'ppid='], {
            encoding: 'utf8',
            timeout: 500,
          }).trim()
    if (!/^\d+$/.test(pid)) return null
    const command = execFileSync('/bin/ps', ['-p', pid, '-o', 'comm='], {
      encoding: 'utf8',
      timeout: 500,
    })
    return parseBrowserFromComm(command)
  } catch {
    // An instance PID still identifies this browser when ps isn't available.
  }
  return null
}

export async function resolveLegacyBrowserName(legacyHostPid) {
  if (process.platform !== 'darwin' || !Number.isSafeInteger(legacyHostPid) || legacyHostPid <= 0) return null
  if (legacyBrowserCache.has(legacyHostPid)) return legacyBrowserCache.get(legacyHostPid)
  let resolved = null
  try {
    const { stdout: ppidOut } = await execFileAsync('/bin/ps', ['-p', String(legacyHostPid), '-o', 'ppid='], {
      encoding: 'utf8',
      timeout: 500,
    })
    const pid = ppidOut.trim()
    if (/^\d+$/.test(pid)) {
      const { stdout: commOut } = await execFileAsync('/bin/ps', ['-p', pid, '-o', 'comm='], {
        encoding: 'utf8',
        timeout: 500,
      })
      resolved = parseBrowserFromComm(commOut)
    }
  } catch {
    // Ignore when ps isn't available or process exited.
  }
  if (legacyBrowserCache.size >= 64) legacyBrowserCache.clear()
  legacyBrowserCache.set(legacyHostPid, resolved)
  return resolved
}

export function startNativeHost({ stdin = process.stdin, stdout = process.stdout, hostsDir = getHostsDir() } = {}) {
  fs.mkdirSync(hostsDir, { recursive: true, mode: 0o700 })
  const socketPath = path.join(hostsDir, `h-${process.pid}-${crypto.randomBytes(2).toString('hex')}.sock`)

  const pending = new Map()
  let meta = {
    pid: process.pid,
    extensionId: null,
    browser: null,
    browserName: browserName(),
    startedAt: Date.now(),
  }

  const cleanup = () => {
    clearInterval(pingInterval)
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      writeJsonLine(entry.socket, { ok: false, code: 'HOST_DISCONNECTED', error: 'Native Host 已断开' })
      entry.socket.end()
    }
    pending.clear()
    try {
      server.close()
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(socketPath)
    } catch {
      // ignore
    }
  }

  const server = net.createServer((client) => {
    attachJsonLineReader(client, (msg) => {
      if (msg.type === 'meta') {
        writeJsonLine(client, { ok: true, data: meta })
        client.end()
        return
      }
      if (msg.type !== 'command' || typeof msg.cmd !== 'string') {
        writeJsonLine(client, { ok: false, code: 'BAD_REQUEST', error: '无效命令格式' })
        client.end()
        return
      }

      const id = crypto.randomUUID()
      const outbound = {
        type: 'request',
        id,
        actor: msg.actor === 'mcp' ? 'mcp' : 'cli',
        cmd: msg.cmd,
        params: msg.params || {},
      }
      if (Buffer.byteLength(JSON.stringify(outbound), 'utf8') > MAX_NATIVE_MESSAGE_BYTES) {
        writeJsonLine(client, {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          error: `请求体超过 ${Math.floor(MAX_NATIVE_MESSAGE_BYTES / 1024)} KiB 上限，已拒绝发送以保护桥接连接`,
        })
        client.end()
        return
      }

      const timer = setTimeout(() => {
        pending.delete(id)
        writeJsonLine(client, { ok: false, code: 'TIMEOUT', error: '扩展响应超时' })
        client.end()
      }, 15_000)

      pending.set(id, { socket: client, timer })
      writeNativeMessage(stdout, outbound)
    })
  })

  let listening = false
  let listenError = null
  let pendingHello = false

  const emitHelloAck = () => {
    if (!pendingHello) return
    if (listenError) {
      pendingHello = false
      writeNativeMessage(stdout, {
        type: 'hello_error',
        pid: process.pid,
        error: `本地桥接 Socket 监听失败: ${listenError.message || String(listenError)}`,
      })
      return
    }
    if (!listening) return
    pendingHello = false
    writeNativeMessage(stdout, {
      type: 'hello_ack',
      pid: process.pid,
      browserName: meta.browserName,
      socketPath,
      mcpConfig: mcpConfig(),
    })
  }

  server.on('error', (err) => {
    listenError = err
    emitHelloAck()
  })

  server.listen(socketPath, () => {
    listening = true
    try {
      fs.chmodSync(socketPath, 0o600)
    } catch {
      // ignore
    }
    emitHelloAck()
  })

  createNativeMessageReader(
    stdin,
    (msg) => {
      if (msg.type === 'hello') {
        meta = {
          ...meta,
          extensionId: msg.extensionId || null,
          browser: msg.browser || null,
          strictWindowId: msg.strictWindowId === true,
        }
        pendingHello = true
        emitHelloAck()
        return
      }
      if (msg.type === 'response' && typeof msg.id === 'string') {
        const entry = pending.get(msg.id)
        if (!entry) return
        clearTimeout(entry.timer)
        pending.delete(msg.id)
        writeJsonLine(entry.socket, {
          ok: Boolean(msg.ok),
          data: msg.data,
          code: msg.code,
          error: msg.error,
        })
        entry.socket.end()
      }
    },
    () => {
      cleanup()
      if (stdin === process.stdin) process.exit(0)
    }
  )

  // Gentle heartbeat every 20s to keep MV3 SW + Native Messaging pipe healthy
  const pingInterval = setInterval(() => {
    try {
      writeNativeMessage(stdout, { type: 'ping', ts: Date.now() })
    } catch {
      cleanup()
    }
  }, 20_000)
  pingInterval.unref?.()

  process.on('SIGINT', cleanup)
  process.on('SIGTERM', cleanup)

  return { socketPath, server, cleanup }
}
