import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { sendBridgeCommand } from '../native/lib/client.mjs'
import { startNativeHost } from '../native/lib/host.mjs'
import { handleMcpRequest } from '../native/lib/mcp.mjs'
import { createNativeMessageReader, writeNativeMessage } from '../native/lib/protocol.mjs'

test('Native Host bridges Unix Socket CLI & MCP commands to extension stdio cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'egoh-test-'))
  const toHost = new PassThrough()
  const fromHost = new PassThrough()

  const host = startNativeHost({ stdin: toHost, stdout: fromHost, hostsDir: tmpDir })

  // Mock Extension Service Worker reading fromHost and replying toHost
  createNativeMessageReader(fromHost, (msg) => {
    if (msg.type === 'request') {
      if (msg.cmd === 'spaces.list') {
        writeNativeMessage(toHost, {
          type: 'response',
          id: msg.id,
          ok: true,
          data: {
            authorizedSpaces: [{ windowId: 101, alias: '结算联调 A', shortName: 'PPE-A', revision: 3 }],
            presets: [{ id: 'preset_ppe_a', name: 'PPE · A' }],
            allowedHeaders: ['x-use-ppe', 'x-tt-env'],
          },
        })
      } else if (msg.cmd === 'headers.set') {
        writeNativeMessage(toHost, {
          type: 'response',
          id: msg.id,
          ok: true,
          data: {
            windowId: 101,
            revision: 4,
            changed: msg.params.headers.map((h) => `${h.name}=${h.value}`),
            ruleState: 'installed',
          },
        })
      }
    }
  })

  try {
    // Wait briefly for socket listen
    await new Promise((r) => setTimeout(r, 80))

    // Extension sends hello
    writeNativeMessage(toHost, { type: 'hello', extensionId: 'mlgekgcdlfajhigfbmknaopcabeohnka', browser: 'EgoLite' })
    await new Promise((r) => setTimeout(r, 50))

    // 1. CLI client path
    const spacesRes = await sendBridgeCommand('spaces.list', {}, { hostsDir: tmpDir })
    assert.equal(spacesRes.authorizedSpaces[0].alias, '结算联调 A')

    // 2. MCP JSON-RPC path
    const init = await handleMcpRequest({ method: 'initialize' }, { hostsDir: tmpDir })
    assert.equal(init.serverInfo.name, 'ego-header')

    const tools = await handleMcpRequest({ method: 'tools/list' }, { hostsDir: tmpDir })
    assert.ok(tools.tools.some((t) => t.name === 'ego_header_set'))

    const callRes = await handleMcpRequest(
      {
        method: 'tools/call',
        params: {
          name: 'ego_header_set',
          arguments: { space: '101', headers: [{ name: 'x-tt-env', value: 'ppe_fix' }] },
        },
      },
      { hostsDir: tmpDir }
    )
    const parsed = JSON.parse(callRes.content[0].text)
    assert.equal(parsed.revision, 4)
    assert.deepEqual(parsed.changed, ['x-tt-env=ppe_fix'])
  } finally {
    host.cleanup()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
