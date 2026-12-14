import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { attachJsonLineReader, createNativeMessageReader, writeJsonLine, writeNativeMessage } from './protocol.mjs'

export function mcpConfig() {
  const binPath = fileURLToPath(new URL('../bin/ego-header.mjs', import.meta.url))
  return { mcpServers: { 'ego-header': { command: process.execPath, args: [binPath, '--mcp'] } } }
}

export function getHostsDir() {
  return process.env.EGOHEADER_HOSTS_DIR || path.join(os.homedir(), '.ego-header', 'hosts')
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
    const name = path.basename(command.trim()).toLowerCase()
    if (name === 'ego lite') return 'Ego Lite'
    if (name === 'google chrome' || name === 'google chrome for testing') return 'Chrome'
  } catch {
    // An instance PID still identifies this browser when ps isn't available.
  }
  return null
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
      const timer = setTimeout(() => {
        pending.delete(id)
        writeJsonLine(client, { ok: false, code: 'TIMEOUT', error: '扩展响应超时' })
        client.end()
      }, 15_000)

      pending.set(id, { socket: client, timer })
      writeNativeMessage(stdout, {
        type: 'request',
        id,
        actor: msg.actor === 'mcp' ? 'mcp' : 'cli',
        cmd: msg.cmd,
        params: msg.params || {},
      })
    })
  })

  server.on('error', () => {
    // Surface cleanly without crashing stdio bridge
  })

  server.listen(socketPath, () => {
    try {
      fs.chmodSync(socketPath, 0o600)
    } catch {
      // ignore
    }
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
        writeNativeMessage(stdout, { type: 'hello_ack', pid: process.pid, socketPath, mcpConfig: mcpConfig() })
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
