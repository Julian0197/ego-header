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
            authorizedSpaces: [
              {
                windowId: 101,
                alias: '结算联调 A',
                shortName: 'PPE-A',
                revision: 3,
                headers: [
                  { name: 'x-tt-env', enabled: true, value: 'private-value' },
                  { name: 'x-use-ppe', enabled: false, value: '1' },
                ],
              },
            ],
            presets: [{ id: 'preset_ppe_a', name: 'PPE · A' }],
            allowedHeaders: ['x-use-ppe', 'x-tt-env'],
          },
        })
      } else if (msg.cmd === 'headers.get') {
        writeNativeMessage(toHost, { type: 'response', id: msg.id, ok: true, data: { windowId: msg.params.space } })
      } else if (msg.cmd === 'headers.explain') {
        writeNativeMessage(toHost, {
          type: 'response',
          id: msg.id,
          ok: true,
          data: { windowId: msg.params.space, matched: true, url: msg.params.url, method: msg.params.method || 'GET' },
        })
      } else if (msg.cmd === 'space.rename') {
        writeNativeMessage(toHost, {
          type: 'response',
          id: msg.id,
          ok: true,
          data: { windowId: msg.params.space, alias: msg.params.name },
        })
      } else if (msg.cmd === 'groups.save') {
        writeNativeMessage(toHost, {
          type: 'response',
          id: msg.id,
          ok: true,
          data: { windowId: msg.params.space, group: msg.params.name },
        })
      } else if (msg.cmd === 'headers.pause') {
        writeNativeMessage(toHost, { type: 'response', id: msg.id, ok: true, data: msg.params })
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

    assert.deepEqual(await sendBridgeCommand('headers.get', { space: '结算联调 A' }, { hostsDir: tmpDir }), {
      windowId: 101,
    })
    const byAlias = await handleMcpRequest(
      {
        method: 'tools/call',
        params: { name: 'ego_header_get', arguments: { space: '结算联调 A' } },
      },
      { hostsDir: tmpDir }
    )
    assert.deepEqual(JSON.parse(byAlias.content[0].text), { windowId: 101 })

    // 2. MCP JSON-RPC path
    const init = await handleMcpRequest({ method: 'initialize' }, { hostsDir: tmpDir })
    assert.equal(init.serverInfo.name, 'ego-header')

    const tools = await handleMcpRequest({ method: 'tools/list' }, { hostsDir: tmpDir })
    assert.ok(tools.tools.some((t) => t.name === 'ego_header_set'))

    assert.ok(tools.tools.some((t) => t.name === 'ego_header_pause'))
    assert.ok(tools.tools.some((t) => t.name === 'ego_header_explain'))
    assert.ok(tools.tools.some((t) => t.name === 'ego_header_rename'))
    assert.ok(tools.tools.some((t) => t.name === 'ego_header_save_group'))
    const renameRes = await handleMcpRequest(
      {
        method: 'tools/call',
        params: { name: 'ego_header_rename', arguments: { space: '101', name: '1215 工作台修复', expectedRev: 3 } },
      },
      { hostsDir: tmpDir }
    )
    assert.deepEqual(JSON.parse(renameRes.content[0].text), { windowId: 101, alias: '1215 工作台修复' })
    const saveGroupRes = await handleMcpRequest(
      {
        method: 'tools/call',
        params: { name: 'ego_header_save_group', arguments: { space: '101', name: '1215 工作台修复', expectedRev: 3 } },
      },
      { hostsDir: tmpDir }
    )
    assert.deepEqual(JSON.parse(saveGroupRes.content[0].text), { windowId: 101, group: '1215 工作台修复' })
    const explainRes = await handleMcpRequest(
      {
        method: 'tools/call',
        params: {
          name: 'ego_header_explain',
          arguments: { space: '101', url: 'https://api.example.test/v1', method: 'POST', resourceType: 'xmlhttprequest' },
        },
      },
      { hostsDir: tmpDir }
    )
    assert.deepEqual(JSON.parse(explainRes.content[0].text), {
      windowId: 101,
      matched: true,
      url: 'https://api.example.test/v1',
      method: 'POST',
    })
    const brief = await handleMcpRequest(
      { method: 'tools/call', params: { name: 'ego_header_spaces', arguments: { brief: true } } },
      { hostsDir: tmpDir }
    )
    assert.ok(!brief.content[0].text.includes('private-value'))
    assert.deepEqual(JSON.parse(brief.content[0].text).instances[0].authorizedSpaces[0].checkedHeaders, ['x-tt-env'])
    const paused = await handleMcpRequest(
      {
        method: 'tools/call',
        params: { name: 'ego_header_pause', arguments: { space: '101', paused: false, expectedRev: 3 } },
      },
      { hostsDir: tmpDir }
    )
    assert.deepEqual(JSON.parse(paused.content[0].text), { space: 101, paused: false, expectedRev: 3 })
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

test('routes only to a unique instance and surfaces ambiguity before a write', async (t) => {
  const net = await import('node:net')
  const { attachJsonLineReader, writeJsonLine } = await import('../native/lib/protocol.mjs')
  const hostsDir = fs.mkdtempSync('/tmp/egoh-route-')
  const writes = []
  const lists = []
  const servers = []
  t.after(() => {
    for (const server of servers) server.close()
    fs.rmSync(hostsDir, { recursive: true, force: true })
  })
  for (const pid of [1, 2]) {
    const server = net.createServer((socket) =>
      attachJsonLineReader(socket, (msg) => {
        if (msg.type === 'meta') writeJsonLine(socket, { ok: true, data: { pid, strictWindowId: pid === 2 } })
        else if (msg.cmd === 'spaces.list') {
          lists.push(pid)
          writeJsonLine(socket, {
            ok: true,
            data: {
              authorizedSpaces: [
                { windowId: pid, alias: 'same', shortName: 'PPE-A' },
                { windowId: pid + 10, alias: 'other', shortName: 'PPE-A' },
              ],
            },
          })
        } else {
          writes.push([pid, msg.params.space])
          writeJsonLine(socket, { ok: true, data: { pid } })
        }
        socket.end()
      })
    )
    servers.push(server)
    await new Promise((resolve) => server.listen(path.join(hostsDir, pid + '.sock'), resolve))
  }
  await assert.rejects(sendBridgeCommand('headers.set', { space: 'same' }, { hostsDir }), { code: 'AMBIGUOUS_SPACE' })
  await assert.rejects(sendBridgeCommand('headers.set', { space: 'PPE-A' }, { hostsDir, instancePid: 1 }), {
    code: 'AMBIGUOUS_SPACE',
  })
  assert.deepEqual(writes, [])
  await sendBridgeCommand('headers.set', { space: '2' }, { hostsDir })
  await handleMcpRequest(
    {
      method: 'tools/call',
      params: { name: 'ego_header_set', arguments: { instancePid: 2, space: 'same', headers: [] } },
    },
    { hostsDir }
  )
  assert.deepEqual(writes, [
    [2, 2],
    [2, 2],
  ])
  lists.length = 0
  await sendBridgeCommand('headers.set', { space: '2' }, { hostsDir, instancePid: 2 })
  assert.deepEqual(lists, [])
  assert.deepEqual(writes.at(-1), [2, 2])
  // A legacy host can interpret missing numeric IDs as aliases. Require a read-only lookup.
  await assert.rejects(sendBridgeCommand('headers.set', { space: '2' }, { hostsDir, instancePid: 1 }), {
    code: 'NEEDS_USER_GRANT',
  })
  assert.deepEqual(lists, [1])
  assert.equal(writes.length, 3)
})

test('native handshake returns the same absolute launch config as mcp-config', async (t) => {
  const { execFileSync } = await import('node:child_process')
  const hostsDir = fs.mkdtempSync('/tmp/egoh-config-')
  const stdin = new PassThrough(),
    stdout = new PassThrough()
  const host = startNativeHost({ stdin, stdout, hostsDir })
  t.after(() => {
    host.cleanup()
    fs.rmSync(hostsDir, { recursive: true, force: true })
  })
  await new Promise((resolve) => host.server.once('listening', resolve))
  const response = new Promise((resolve) => createNativeMessageReader(stdout, resolve))
  writeNativeMessage(stdin, { type: 'hello' })
  const expected = JSON.parse(
    execFileSync(process.execPath, ['native/bin/ego-header.mjs', 'mcp-config'], { encoding: 'utf8' })
  )
  assert.deepEqual((await response).mcpConfig, expected)
  assert.ok(path.isAbsolute(expected.mcpServers['ego-header'].command))
})

test('MCP validates arguments strictly and socket EOF fails fast instead of waiting for timeout', async (t) => {
  const net = await import('node:net')
  const hostsDir = fs.mkdtempSync('/tmp/egoh-mcp-val-')
  t.after(() => fs.rmSync(hostsDir, { recursive: true, force: true }))

  // Fast-fail on abrupt EOF without waiting 1500ms
  const eofServer = net.createServer((socket) => socket.end())
  await new Promise((resolve) => eofServer.listen(path.join(hostsDir, '500.sock'), resolve))
  t.after(() => eofServer.close())

  const started = Date.now()
  await assert.rejects(sendBridgeCommand('spaces.list', {}, { hostsDir }), { code: 'SOCKET_CLOSED' })
  assert.ok(Date.now() - started < 800, 'EOF socket should reject immediately, not wait for 1500ms timeout')

  // String instancePid & empty space rejected with INVALID_ARGUMENT
  await assert.rejects(
    handleMcpRequest(
      { method: 'tools/call', params: { name: 'ego_header_spaces', arguments: { instancePid: '200' } } },
      { hostsDir }
    ),
    { code: 'INVALID_ARGUMENT' }
  )
  await assert.rejects(
    handleMcpRequest(
      {
        method: 'tools/call',
        params: { name: 'ego_header_set', arguments: { space: '', headers: [{ name: 'x-tt-env', value: 'a' }] } },
      },
      { hostsDir }
    ),
    { code: 'INVALID_ARGUMENT' }
  )
})
