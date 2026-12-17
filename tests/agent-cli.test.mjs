import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { attachJsonLineReader, writeJsonLine } from '../native/lib/protocol.mjs'

const run = promisify(execFile)
const bin = fileURLToPath(new URL('../native/bin/ego-header.mjs', import.meta.url))
function fixture(t) {
  const tmp = fs.mkdtempSync('/tmp/egoh-cli-')
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const home = path.join(tmp, "Agent's Home")
  const dir = path.join(home, '.local/bin')
  fs.mkdirSync(dir, { recursive: true })
  const env = { ...process.env, HOME: home, PATH: dir + ':/usr/bin:/bin', EGOHEADER_HOSTS_DIR: tmp }
  const cli = async (...args) => JSON.parse((await run(process.execPath, [bin, ...args, '--json'], { env })).stdout)
  return { tmp, home, dir, env, cli }
}

test('one-step setup is repeatable, works without Node on PATH and distinguishes offline from uninstalled', async (t) => {
  const { home, env, cli } = fixture(t)
  for (let i = 0; i < 2; i++) {
    const state = await cli('setup')
    assert.equal(state.installed, true)
    assert.equal(state.ready, false)
    assert.equal(state.bridgeError, 'BRIDGE_OFFLINE')
  }
  const codex = path.join(home, '.agents/skills/ego-header/SKILL.md')
  const claude = path.join(home, '.claude/skills/ego-header/SKILL.md')
  assert.equal(fs.realpathSync(codex), fs.realpathSync(claude))
  assert.equal(fs.realpathSync(codex), path.resolve('skills/ego-header/SKILL.md'))
  const a = await run('egoh', ['skill'], { env, cwd: home })
  const b = await run('ego-header', ['skill'], { env, cwd: home })
  assert.equal(a.stdout, b.stdout)
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
  assert.ok(a.stdout.includes(pkg.version))
  await assert.rejects(cli('doctor'), (err) => err.code === 1 && JSON.parse(err.stdout).installed)
  assert.ok(!fs.existsSync(path.join(home, '.codex/config.toml')))
  assert.ok(!fs.existsSync(path.join(home, '.claude/settings.json')))
})

test('refuses conflicting commands or skills before changing any installation', async (t) => {
  const { home, dir, cli } = fixture(t)
  for (const file of [path.join(dir, 'egoh'), path.join(home, '.claude/skills/ego-header')]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'mine')
    await assert.rejects(cli('setup'), /未覆盖/)
    assert.equal(fs.readFileSync(file, 'utf8'), 'mine')
    assert.ok(!fs.existsSync(path.join(dir, 'ego-header')))
    assert.ok(!fs.existsSync(path.join(home, '.ego-header/native-host-launcher.sh')))
    fs.unlinkSync(file)
  }
})

test('setup migrates the old host and refuses to replace custom launchers and manifests', async (t) => {
  const { home, cli } = fixture(t)
  const { manifestPath, launcherPath } = await cli('install-host')
  fs.writeFileSync(launcherPath, `#!/bin/sh\nexec "/old/node" "${bin}" --host "$@"\n`)
  assert.ok((await cli('setup')).installed)
  const wrapper = path.join(home, '.ego-header/cli.sh')
  for (const file of [wrapper, launcherPath, manifestPath]) {
    const original = fs.readFileSync(file, 'utf8')
    const custom =
      file === manifestPath
        ? JSON.stringify({ ...JSON.parse(original), description: 'custom' })
        : original + 'echo custom\n'
    fs.writeFileSync(file, custom)
    await assert.rejects(cli('setup'), /未覆盖/)
    assert.equal(fs.readFileSync(file, 'utf8'), custom)
    fs.writeFileSync(file, original)
  }
})

async function fakeInstance(t, dir, pid, browserName, authorizedSpaces) {
  const commands = []
  const server = net.createServer((socket) =>
    attachJsonLineReader(socket, (msg) => {
      if (msg.type === 'meta') writeJsonLine(socket, { ok: true, data: { pid, browserName, strictWindowId: true } })
      else if (msg.cmd === 'spaces.list')
        writeJsonLine(socket, { ok: true, data: { authorizedSpaces, totalOpenSpaces: 3 } })
      else {
        commands.push(msg)
        writeJsonLine(socket, { ok: true, data: { pid, windowId: msg.params.space } })
      }
      socket.end()
    })
  )
  await new Promise((resolve) => server.listen(path.join(dir, pid + '.sock'), resolve))
  t.after(() => server.close())
  return commands
}

// Exercise the actual lookup script against the documented subset of the Ego SDK.
function fakeEgo(dir) {
  fs.writeFileSync(
    path.join(dir, 'ego-browser'),
    `#!${process.execPath}
const assert=require('node:assert/strict')
let moved=false
const task={
 spaceId:89, ownership:'agent',
 tabs:async()=>moved?[]:[{active:true,targetId:'T'}],
 cdp:async(method,{targetId})=>{
   assert.equal(method,'Browser.getWindowForTarget')
   assert.equal(targetId,'T')
   if(process.env.PROBE==='moved')moved=true
   if(process.env.PROBE==='duplicate')console.error('EGOHEADER 99')
   return {windowId:42}
 }
}
global.listTaskSpaces=async()=>[{id:89,ownership:'agent'},{id:90,ownership:'user'}]
global.taskSpace=async id=>{assert.equal(id,89);return task}
console.log=console.error
assert.equal(process.argv[2],'nodejs')
assert.equal(process.argv[3],'-e')
require('node:vm').runInThisContext('(async()=>{'+process.argv[4]+'})()')
`,
    { mode: 0o755 }
  )
}

const space = {
  windowId: 42,
  alias: '资金',
  revision: 8,
  headers: [{ name: 'x-tt-env', enabled: true, value: 'PRIVATE' }],
}

test('maps a controlled task to the authorized Ego Lite host even when Chrome has the same window ID', async (t) => {
  const { tmp, dir, cli } = fixture(t)
  fakeEgo(dir)
  const chrome = await fakeInstance(t, tmp, 100, 'Chrome', [space])
  const ego = await fakeInstance(t, tmp, 200, 'Ego Lite', [space])
  const resolved = await cli('resolve', '--ego-space', '89')
  assert.equal(resolved.taskSpaceId, 89)
  assert.equal(resolved.instancePid, 200)
  assert.equal(resolved.windowId, 42)
  assert.equal(resolved.revision, 8)
  assert.deepEqual(resolved.checkedHeaders, ['x-tt-env'])
  assert.ok(!JSON.stringify(resolved).includes('PRIVATE'))
  const brief = await cli('spaces', '--brief')
  assert.equal(brief.instances.length, 2)
  assert.ok(!JSON.stringify(brief).includes('PRIVATE'))
  await cli('set', '--ego-space', '89', 'x-tt-env=aaa=bbb', 'x-use-ppe=1', '--domain', 'a.test', '--domain', 'b.test')
  assert.deepEqual(ego[0].params, {
    space: 42,
    expectedRev: 8,
    headers: [
      { name: 'x-tt-env', value: 'aaa=bbb' },
      { name: 'x-use-ppe', value: '1' },
    ],
    domains: ['a.test', 'b.test'],
  })
  await cli('pause', '--ego-space', '89', '--rev', '6')
  assert.equal(ego[1].params.expectedRev, 6)
  assert.deepEqual(chrome, [])
  assert.equal(ego.length, 2)
  await cli('setup')
  const status = await cli('doctor')
  assert.ok(status.ready)
  assert.ok(!JSON.stringify(status).includes('PRIVATE'))
})

test('fails closed on user-owned tasks, missing grants, unknown browsers, ambiguous instances and malformed flags', async (t) => {
  const { tmp, dir, cli } = fixture(t)
  fakeEgo(dir)
  const chrome = await fakeInstance(t, tmp, 100, 'Chrome', [space])
  const unknown = await fakeInstance(t, tmp, 101, null, [space])
  const ego = await fakeInstance(t, tmp, 200, 'Ego Lite', [{ ...space, windowId: 89 }])
  const pause = (...args) => cli('pause', ...args)
  await assert.rejects(pause('--ego-space', '90'), /NOT_CONTROLLED/)
  await assert.rejects(pause('--ego-space', '89'), /NEEDS_USER_GRANT/)
  const other = await fakeInstance(t, tmp, 201, 'Ego Lite', [space])
  await assert.rejects(pause('--ego-space', '89'), /AMBIGUOUS_SPACE/)
  await assert.rejects(pause('--ego-space', '89', '--instance', '100'), /EGO_BRIDGE_OFFLINE/)
  for (const args of [
    ['--ego-space', '89;other'],
    ['--space', ''],
    ['--space', '42', '--ego-space', '89'],
    ['--space', '1', '--space', '42'],
    ['--ego-spac', '89'],
    ['--rev', 'bad'],
    ['--space'],
  ])
    await assert.rejects(pause(...args))
  assert.deepEqual([...chrome, ...unknown, ...ego, ...other], [])
})

test('rejects a moved tab or an ambiguous lookup, and accepts an explicit Ego Lite instance', async (t) => {
  const { tmp, dir, env, cli } = fixture(t)
  fakeEgo(dir)
  const a = await fakeInstance(t, tmp, 200, 'Ego Lite', [space])
  const b = await fakeInstance(t, tmp, 201, 'Ego Lite', [space])
  const resume = () => cli('resume', '--instance', '201', '--ego-space', '89')
  env.PROBE = 'moved'
  await assert.rejects(resume(), /未返回可验证的窗口|无法确认/)
  env.PROBE = 'duplicate'
  await assert.rejects(resume(), /无法确认/)
  delete env.PROBE
  await resume()
  assert.deepEqual(a, [])
  assert.deepEqual(
    b.map((x) => x.params),
    [{ space: 42, paused: false, expectedRev: 8 }]
  )
})

test('preserves explicit CLI selectors and only sends a valid batch', async (t) => {
  const { tmp, cli } = fixture(t)
  const commands = await fakeInstance(t, tmp, 100, 'Chrome', [space])
  await cli('use', '--space', '资金', '--instance', '100', '测试组', '--rev', '8')
  await cli('undo', '--ref', 'abc', '--space', '资金', '--rev', '8')
  await assert.rejects(cli('set', 'x-tt-env=first', 'typo', '--space', '42'))
  await assert.rejects(cli('set', 'x-tt-env=first', '--domain', ''))
  await assert.rejects(cli('undo', '--ref', ''))
  assert.deepEqual(
    commands.map((c) => c.params),
    [
      { space: 42, preset: '测试组', expectedRev: 8 },
      { space: 42, undoId: 'abc', expectedRev: 8 },
    ]
  )
})

test('blocks write commands without explicit space, isolates hung instances, and surfaces AGENT_DISABLED', async (t) => {
  const { tmp, dir, cli } = fixture(t)
  fakeEgo(dir)
  const chrome = await fakeInstance(t, tmp, 100, 'Chrome', [space])

  // Write commands must never silently target the sole authorized Chrome window when --space is omitted
  await assert.rejects(cli('set', 'x-tt-env=oops'), /MISSING_SPACE/)
  await assert.rejects(cli('pause'), /MISSING_SPACE/)
  assert.deepEqual(chrome, [])

  // Hung unrelated Chrome socket must not break an explicit --instance call to healthy Ego Lite
  const hung = net.createServer(() => {
    // intentionally never reply
  })
  await new Promise((resolve) => hung.listen(path.join(tmp, 'h-999-abcd.sock'), resolve))
  t.after(() => hung.close())
  const ego = await fakeInstance(t, tmp, 200, 'Ego Lite', [space])
  await cli('set', '--instance', '200', '--space', '42', '--rev', '8', 'x-tt-env=ppe_ok')
  assert.equal(ego.length, 1)
  assert.deepEqual(ego[0].params.headers, [{ name: 'x-tt-env', value: 'ppe_ok' }])
})

test('handles corrupted manifest JSON, custom extension ID, single-quoted node path, and AGENT_DISABLED', async (t) => {
  const { tmp, dir, cli } = fixture(t)
  fakeEgo(dir)

  // 1. Corrupted manifest JSON gives a clean refuse message instead of raw SyntaxError
  const { manifestPath } = await cli('install-host')
  fs.writeFileSync(manifestPath, '{corrupted json')
  await assert.rejects(cli('setup'), /未覆盖/)
  fs.unlinkSync(manifestPath)

  // 2. Single-quoted node path with apostrophe is recognized by checkLauncher during setup
  const { checkLauncher, launcher } = await import('../native/install-host.mjs')
  const quotedLauncher = path.join(tmp, 'quoted.sh')
  fs.writeFileSync(quotedLauncher, launcher(true, "/Users/O'Brien/node"), { mode: 0o755 })
  assert.doesNotThrow(() => checkLauncher(quotedLauncher, true))

  // 3. Custom extension-id works end-to-end with setup & doctor
  const customId = 'abcdefghijklmnopabcdefghijklmnop'
  const setupReport = await cli('setup', '--extension-id', customId)
  assert.equal(setupReport.installed, true)
  const customDoctor = await cli('doctor', '--extension-id', customId).catch((e) => JSON.parse(e.stdout))
  assert.equal(customDoctor.installed, true)

  // 4. AGENT_DISABLED & legacy detection (even with 0 authorized spaces) are clearly reported
  const disabledServer = net.createServer((socket) =>
    attachJsonLineReader(socket, (msg) => {
      if (msg.type === 'meta')
        writeJsonLine(socket, { ok: true, data: { pid: 300, browserName: 'Ego Lite', strictWindowId: false } })
      else if (msg.cmd === 'spaces.list')
        writeJsonLine(socket, { ok: false, code: 'AGENT_DISABLED', error: 'Agent 访问已关闭' })
      socket.end()
    })
  )
  await new Promise((resolve) => disabledServer.listen(path.join(tmp, '300.sock'), resolve))
  t.after(() => disabledServer.close())

  const doc = await cli('doctor', '--extension-id', customId).catch((e) => JSON.parse(e.stdout))
  assert.equal(doc.bridgeError, 'AGENT_DISABLED')
  assert.equal(doc.instances[0].disabled, true)
  assert.equal(doc.instances[0].legacy, true)
  await assert.rejects(cli('resolve', '--ego-space', '89'), /AGENT_DISABLED/)
})

test('egoh explain forwards url, method, resourceType and tabId to headers.explain', async (t) => {
  const { tmp, cli } = fixture(t)
  const commands = await fakeInstance(t, tmp, 100, 'Chrome', [space])
  await cli(
    'explain',
    '--instance',
    '100',
    '--space',
    '42',
    'https://api.example.test/v1/order',
    '--method',
    'POST',
    '--type',
    'xmlhttprequest',
    '--tab',
    '11'
  )
  assert.equal(commands.length, 1)
  assert.equal(commands[0].cmd, 'headers.explain')
  assert.deepEqual(commands[0].params, {
    space: 42,
    url: 'https://api.example.test/v1/order',
    method: 'POST',
    resourceType: 'xmlhttprequest',
    tabId: 11,
  })
})

test('egoh set --name --group, rename and save-group forward explicit targets and revisions', async (t) => {
  const { tmp, cli } = fixture(t)
  const commands = await fakeInstance(t, tmp, 200, 'Ego Lite', [space])
  await cli(
    'set',
    '--instance',
    '200',
    '--space',
    '42',
    '--rev',
    '8',
    '--name',
    '1215 工作台修复',
    '--group',
    '1215 工作台修复',
    'x-use-ppe=1'
  )
  await cli('rename', '--instance', '200', '--space', '42', '--rev', '8', '1215 工作台修复')
  await cli('save-group', '--instance', '200', '--space', '42', '--rev', '8', '1215 工作台修复', '--color', '#0284c7')
  await assert.rejects(cli('rename', '无目标'), /MISSING_SPACE/)
  await assert.rejects(cli('save-group', '无目标'), /MISSING_SPACE/)
  assert.deepEqual(
    commands.map((c) => [c.cmd, c.params]),
    [
      [
        'headers.set',
        {
          space: 42,
          headers: [{ name: 'x-use-ppe', value: '1' }],
          name: '1215 工作台修复',
          group: '1215 工作台修复',
          expectedRev: 8,
        },
      ],
      ['space.rename', { space: 42, name: '1215 工作台修复', expectedRev: 8 }],
      ['groups.save', { space: 42, name: '1215 工作台修复', color: '#0284c7', expectedRev: 8 }],
    ]
  )
})

test('egoh delete-group deletes on unique instance and requires --instance when ambiguous', async (t) => {
  const { tmp, cli } = fixture(t)
  const ego = await fakeInstance(t, tmp, 200, 'Ego Lite', [space])
  await cli('delete-group', '1215 工作台修复')
  assert.deepEqual(ego[0].cmd, 'groups.delete')
  assert.deepEqual(ego[0].params, { name: '1215 工作台修复' })

  const chrome = await fakeInstance(t, tmp, 100, 'Chrome', [space])
  await assert.rejects(cli('delete-group', '1215 工作台修复'), /AMBIGUOUS_SPACE/)
  await cli('delete-group', '--instance', '200', '1215 工作台修复')
  assert.equal(chrome.length, 0)
  assert.equal(ego.length, 2)
})

test('setup installs self-contained runtime under ~/.ego-header/runtime and ego-space surfaces SANDBOX_BLOCKED', async (t) => {
  const { tmp, home, dir, env, cli } = fixture(t)
  const report = await cli('setup')
  assert.equal(report.installed, true)
  const runtimeBin = path.join(home, '.ego-header/runtime/native/bin/ego-header.mjs')
  assert.ok(fs.existsSync(runtimeBin))
  // Installed egoh binary runs cleanly from an unrelated cwd and reports installed=true in doctor
  const fromInstalled = await run('egoh', ['doctor', '--json'], { env, cwd: '/tmp' }).catch((e) => e)
  const docJson = JSON.parse(fromInstalled.stdout)
  assert.equal(docJson.installed, true)
  assert.equal(docJson.checks.codex, true)
  assert.equal(docJson.checks.cli, true)

  // Fake ego-browser failing with sandbox exit code 4 surfaces SANDBOX_BLOCKED + Agent note
  fs.writeFileSync(
    path.join(dir, 'ego-browser'),
    `#!/bin/sh\necho 'Failed to start ego lite.' >&2\nexit 4\n`,
    { mode: 0o755 }
  )
  await assert.rejects(cli('resolve', '--ego-space', '89'), /SANDBOX_BLOCKED/)
  assert.ok(tmp)
})
