import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { sendBridgeCommand } from '../native/lib/client.mjs'
import { startNativeHost } from '../native/lib/host.mjs'
import { createNativeMessageReader, writeNativeMessage } from '../native/lib/protocol.mjs'

test('Native Host bridges Unix Socket CLI commands to extension stdio cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join('/tmp', 'egoh-test-'))
  const toHost = new PassThrough()
  const fromHost = new PassThrough()

  const host = startNativeHost({ stdin: toHost, stdout: fromHost, hostsDir: tmpDir })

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
    await new Promise((r) => setTimeout(r, 80))
    writeNativeMessage(toHost, { type: 'hello', extensionId: 'mlgekgcdlfajhigfbmknaopcabeohnka', browser: 'EgoLite' })
    await new Promise((r) => setTimeout(r, 50))

    const spacesRes = await sendBridgeCommand('spaces.list', {}, { hostsDir: tmpDir })
    assert.equal(spacesRes.authorizedSpaces[0].alias, '结算联调 A')

    assert.deepEqual(await sendBridgeCommand('headers.get', { space: '结算联调 A' }, { hostsDir: tmpDir }), {
      windowId: 101,
    })
    assert.deepEqual(
      await sendBridgeCommand(
        'headers.explain',
        { space: '101', url: 'https://api.example.test/v1', method: 'POST' },
        { hostsDir: tmpDir }
      ),
      { windowId: 101, matched: true, url: 'https://api.example.test/v1', method: 'POST' }
    )
    assert.deepEqual(
      await sendBridgeCommand('space.rename', { space: '101', name: '1215 工作台修复' }, { hostsDir: tmpDir }),
      { windowId: 101, alias: '1215 工作台修复' }
    )
    assert.deepEqual(
      await sendBridgeCommand('groups.save', { space: '101', name: '1215 工作台修复' }, { hostsDir: tmpDir }),
      { windowId: 101, group: '1215 工作台修复' }
    )
    const setRes = await sendBridgeCommand(
      'headers.set',
      { space: '101', headers: [{ name: 'x-tt-env', value: 'ppe_fix' }] },
      { hostsDir: tmpDir }
    )
    assert.equal(setRes.revision, 4)
    assert.deepEqual(setRes.changed, ['x-tt-env=ppe_fix'])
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
  await sendBridgeCommand('headers.set', { space: 'same', headers: [] }, { hostsDir, instancePid: 2 })
  assert.deepEqual(writes, [
    [2, 2],
    [2, 2],
  ])
  lists.length = 0
  await sendBridgeCommand('headers.set', { space: '2' }, { hostsDir, instancePid: 2 })
  assert.deepEqual(lists, [])
  assert.deepEqual(writes.at(-1), [2, 2])
  await assert.rejects(sendBridgeCommand('headers.set', { space: '2' }, { hostsDir, instancePid: 1 }), {
    code: 'NEEDS_USER_GRANT',
  })
  assert.deepEqual(lists, [1])
  assert.equal(writes.length, 3)
})

test('native handshake returns hello_ack with pid and socket EOF fails fast', async (t) => {
  const net = await import('node:net')
  const hostsDir = fs.mkdtempSync('/tmp/egoh-handshake-')
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const host = startNativeHost({ stdin, stdout, hostsDir })
  t.after(() => {
    host.cleanup()
    fs.rmSync(hostsDir, { recursive: true, force: true })
  })
  await new Promise((resolve) => host.server.once('listening', resolve))
  const response = new Promise((resolve) => createNativeMessageReader(stdout, resolve))
  writeNativeMessage(stdin, { type: 'hello' })
  const ack = await response
  assert.equal(ack.type, 'hello_ack')
  assert.equal(typeof ack.pid, 'number')

  const eofDir = fs.mkdtempSync('/tmp/egoh-eof-')
  t.after(() => fs.rmSync(eofDir, { recursive: true, force: true }))
  const eofServer = net.createServer((socket) => socket.end())
  await new Promise((resolve) => eofServer.listen(path.join(eofDir, '500.sock'), resolve))
  t.after(() => eofServer.close())

  const started = Date.now()
  await assert.rejects(sendBridgeCommand('spaces.list', {}, { hostsDir: eofDir }), { code: 'SOCKET_CLOSED' })
  assert.ok(Date.now() - started < 800, 'EOF socket should reject immediately, not wait for 1500ms timeout')
})
