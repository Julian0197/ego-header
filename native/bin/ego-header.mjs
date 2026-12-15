#!/usr/bin/env node
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { doctor, printDoctor, setup } from '../lib/setup.mjs'
import { guide, version } from '../lib/guide.mjs'
import { RESOLVED_HOST, resolveEgoSpace } from '../lib/ego-space.mjs'
import { installNativeHost } from '../install-host.mjs'
import { briefSpaces, sendBridgeCommand as sendCommand } from '../lib/client.mjs'
import { MAX_NATIVE_MESSAGE_BYTES, startNativeHost, mcpConfig } from '../lib/host.mjs'
import { startMcpServer } from '../lib/mcp.mjs'

const args = process.argv.slice(2)

if (args[0] === '--host') {
  startNativeHost()
} else if (args[0] === '--mcp') {
  startMcpServer()
} else {
  runCli(args).catch((err) => {
    const out = { ok: false, code: err.code || 'CLI_ERROR', error: err.message || String(err) }
    if (args.includes('--json')) {
      console.error(JSON.stringify(out, null, 2))
    } else {
      console.error(`✗ [${out.code}] ${out.error}`)
    }
    process.exit(1)
  })
}

function printHelp() {
  console.log(`EgoHeader CLI v${version} · ego-header / egoh

Usage (可用 --instance <PID> 指定实例，写操作必须指定 --space 或 --ego-space，并可用 --rev <版本号> 防止并发覆盖):
  egoh setup                                             安装 CLI、Skill、Native Host 并检查连接
  egoh doctor [--json]                                   检查安装、连接和授权数量
  egoh skill                                             输出当前版本的 Agent 指南
  egoh resolve --ego-space <taskId>                      核对 Ego Lite Task Space 与授权窗口
  操作窗口时可用 --ego-space <taskId> 代替 --space，不自动接管窗口。
  ego-header spaces [--brief] [--json]                              列出所有已授权的在线 Space
  ego-header get [--space <id|alias>] [--json]            查看指定 Space 的 Header 配置
  ego-header explain [--space <id|alias>] <url> [--method GET] [--type main_frame] [--tab ID]
                                                          本地干跑诊断某请求是否会命中当前窗口规则
  ego-header use [--space <id|alias>] <preset|off>        切换组或解除绑定
  ego-header pause|resume [--space <id|alias>]            暂停或恢复，保留输入与勾选
  ego-header set [--space <id|alias>] key=val [...]       设置一个或多个白名单 Header
  ego-header unset [--space <id|alias>] key [...]         移除一个或多个白名单 Header
  ego-header rename [--space <id|alias>] <name>           为目标 Space 命名（便于人类识别与复验）
  ego-header save-group [--space <id|alias>] <name>       将当前 Space 的白名单 Header 保存为命名分组
  ego-header apply-file [--space <id|alias>] <file.json>  从声明式 JSON 文件应用配置
  ego-header open [--space <id|alias>] <url> [--active]   先装规则再受控打开页面
  ego-header undo [--space <id|alias>] [--ref <undoId>]   撤销上一次变更
  ego-header site [--space <id|alias>] [--json]           查看脱敏站点数据摘要
  ego-header install-host [--extension-id <id>]           注册 Native Messaging Host (ego lite + Chrome)
  ego-header mcp-config                                   打印 MCP Server JSON 配置
  ego-header --mcp                                        以 MCP stdio 模式启动
`)
}

function integer(raw, flag, min = 1) {
  if (raw === undefined) return undefined
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min)
    throw new Error(`--${flag} 需要至少为 ${min} 的整数`)
  return Number(raw)
}

async function runCli([cmd, ...args]) {
  if (!cmd || ['-h', '--help', 'help'].includes(cmd)) return printHelp()
  if (cmd === '--version') return console.log(version)
  const string = { type: 'string' }
  const boolean = { type: 'boolean' }
  const instance = { instance: string }
  const target = { ...instance, space: string, 'ego-space': string }
  const change = { ...target, rev: string }
  const options = {
    setup: { 'extension-id': string },
    doctor: { 'extension-id': string },
    skill: {},
    'mcp-config': {},
    'install-host': { 'extension-id': string },
    spaces: { ...instance, brief: boolean },
    resolve: { ...instance, 'ego-space': string },
    get: target,
    explain: { ...target, url: string, method: string, type: string, tab: string },
    site: target,
    pause: change,
    resume: change,
    use: { ...change, preset: string },
    set: { ...change, domain: { ...string, multiple: true } },
    unset: change,
    rename: { ...change, name: string },
    'save-group': { ...change, name: string, color: string },
    'apply-file': change,
    open: { ...change, url: string, active: boolean },
    undo: { ...change, ref: string },
  }
  if (!Object.hasOwn(options, cmd)) throw new Error(`未知子命令 ${cmd}，运行 egoh --help 查看帮助`)
  const {
    values: v,
    positionals: items,
    tokens,
  } = parseArgs({ args, options: { ...options[cmd], json: boolean }, allowPositionals: true, tokens: true })
  const seen = new Set()
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name === 'domain') continue
    if (seen.has(token.name)) throw new Error(`--${token.name} 不能重复`)
    seen.add(token.name)
  }
  const print = (data) => console.log(JSON.stringify(data, null, 2))
  const rawSpace = v['ego-space']
  if (rawSpace !== undefined && v.space !== undefined) throw new Error('--space 和 --ego-space 只能选一个')
  if (v.space !== undefined && !v.space.trim()) throw new Error('--space 不能为空')
  if (!['set', 'unset', 'use', 'open', 'apply-file', 'explain', 'rename', 'save-group'].includes(cmd) && items.length)
    throw new Error(`${cmd} 不接受额外参数`)
  if (cmd === 'skill') return console.log(guide())
  if (cmd === 'install-host') return print({ ok: true, ...installNativeHost({ extensionId: v['extension-id'] }) })
  if (cmd === 'mcp-config') return print(mcpConfig())
  if (cmd === 'setup' || cmd === 'doctor') {
    const extOpts = v['extension-id'] !== undefined ? { extensionId: v['extension-id'] } : undefined
    if (cmd === 'setup') setup(extOpts)
    const report = await doctor(extOpts)
    if (v.json) print(report)
    else printDoctor(report)
    if (!report.installed || (cmd === 'doctor' && !report.ready)) process.exitCode = 1
    return
  }

  if (v.domain?.some((d) => !d.trim())) throw new Error('--domain 不能为空')
  if (v.ref !== undefined && !v.ref.trim()) throw new Error('--ref 不能为空')
  const pid = integer(v.instance, 'instance')
  const rev = integer(v.rev, 'rev', 0)
  const resolved = rawSpace === undefined ? null : await resolveEgoSpace(rawSpace, pid)
  if (cmd === 'resolve') {
    if (!resolved) throw new Error('需要 --ego-space <Task Space ID>')
    return print(resolved)
  }
  const instancePid = resolved?.instancePid ?? pid
  const space = resolved?.windowId ?? v.space
  const expectedRev = rev ?? resolved?.revision
  const resolvedHost = resolved?.[RESOLVED_HOST]
  const send = (command, params = {}) => sendCommand(command, params, { instancePid, host: resolvedHost })
  const one = (flag) => {
    const values = flag === undefined ? items : [flag, ...items]
    if (values.length !== 1 || !values[0].trim()) throw new Error(`${cmd} 需要一个参数`)
    return values[0]
  }

  switch (cmd) {
    case 'spaces': {
      const data = await send('spaces.list')
      const brief = briefSpaces(data)
      if (v.json) return print(v.brief ? brief : data)
      for (const i of brief.instances) {
        const unit = i.browserName === 'Chrome' ? '窗口' : 'Space'
        console.log(
          `${i.browserName || '浏览器'} PID ${i.instancePid} · 已授权 ${i.authorizedSpaces.length}/${i.totalOpenSpaces} 个 ${unit}`
        )
        for (const s of i.authorizedSpaces) {
          const state = s.paused ? '已暂停' : s.ruleInstalled ? '已安装' : '未安装规则'
          console.log(
            `[${i.instancePid}/${s.windowId}] ${s.alias} | ${s.group || '默认组'} | ${state} | rev=${s.revision} | 覆盖 ${s.coveredTabCount}/${s.tabCount} | 勾选 ${s.checkedHeaders.join(', ') || '无'}`
          )
        }
      }
      if (!data.authorizedSpaces.length) console.log('请在管理页总览中为目标窗口开启「允许 Agent」。')
      return
    }
    case 'get':
      return print(await send('headers.get', { space }))
    case 'explain': {
      const tabId = integer(v.tab, 'tab', 0)
      return print(
        await send('headers.explain', {
          space,
          url: one(v.url),
          method: v.method,
          resourceType: v.type,
          tabId,
        })
      )
    }
    case 'pause':
    case 'resume':
      return print(await send('headers.pause', { space, paused: cmd === 'pause', expectedRev }))
    case 'use':
      return print(await send('headers.use', { space, preset: one(v.preset), expectedRev }))
    case 'set': {
      if (!items.length || items.some((item) => item.indexOf('=') < 1)) throw new Error('请提供一个或多个 key=value')
      const headers = items.map((item) => {
        const sep = item.indexOf('=')
        return { name: item.slice(0, sep), value: item.slice(sep + 1) }
      })
      return print(await send('headers.set', { space, headers, domains: v.domain, expectedRev }))
    }
    case 'unset': {
      if (!items.length) throw new Error('请提供要移除的 Header 名称')
      return print(await send('headers.unset', { space, headers: items.map((name) => ({ name })), expectedRev }))
    }
    case 'rename':
      return print(await send('space.rename', { space, name: one(v.name), expectedRev }))
    case 'save-group':
      return print(await send('groups.save', { space, name: one(v.name), color: v.color, expectedRev }))
    case 'apply-file': {
      const filePath = one()
      const stat = fs.statSync(filePath)
      if (stat.size > MAX_NATIVE_MESSAGE_BYTES) {
        throw Object.assign(
          new Error(`配置文件超过 ${Math.floor(MAX_NATIVE_MESSAGE_BYTES / 1024)} KiB 上限，已拒绝发送`),
          { code: 'PAYLOAD_TOO_LARGE' }
        )
      }
      return print(await send('headers.applyFile', { space, content: fs.readFileSync(filePath, 'utf8'), expectedRev }))
    }
    case 'open':
      return print(await send('open', { space, url: one(v.url), active: v.active === true, expectedRev }))
    case 'undo':
      return print(await send('undo', { space, undoId: v.ref, expectedRev }))
    case 'site':
      return print(await send('site.summary', { space }))
  }
}
