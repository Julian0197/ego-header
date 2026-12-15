import readline from 'node:readline'
import { version } from './guide.mjs'
import { briefSpaces, sendBridgeCommand } from './client.mjs'

const TOOLS = [
  {
    name: 'ego_header_spaces',
    description:
      '先列出已授权的 Space。用 instancePid 和 windowId 定位目标，将 windowId 作为后续工具的 space，写入时带上 revision 作为 expectedRev。未授权窗口仅计数。',
    inputSchema: {
      type: 'object',
      properties: { brief: { type: 'boolean', description: '只列出窗口、状态与勾选的白名单头名，省略值和其他配置。' } },
    },
  },
  {
    name: 'ego_header_get',
    description: '读取指定 Space 当前的请求头配置、版本号与规则安装状态（敏感头值已脱敏）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: 'Space 别名、短名或 windowId（仅一个已授权 Space 时可省略）' },
      },
    },
  },
  {
    name: 'ego_header_explain',
    description:
      '纯本地干跑诊断：不发网络请求，检查指定 URL、请求方法和资源类型在当前 Space 规则下是否会注入 Header，以及未命中的精确原因。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: 'Space 别名、短名或 windowId（仅一个已授权 Space 时可省略）' },
        url: { type: 'string', description: '待诊断的 HTTP(S) URL' },
        method: { type: 'string', description: '可选：HTTP 请求方法，默认 GET' },
        resourceType: { type: 'string', description: '可选：资源类型（如 main_frame、xmlhttprequest），默认 main_frame' },
        tabId: { type: 'integer', minimum: 0, description: '可选：指定标签页 ID 检查标签页过滤条件' },
      },
      required: ['url'],
    },
  },
  {
    name: 'ego_header_use',
    description: '切换当前 Space 的 Header 组。off 会解除绑定，临时暂停请用 ego_header_pause。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（写入时必填）' },
        preset: { type: 'string', description: '组名、短名、ID、默认组，或 "off" 解除绑定' },
        expectedRev: { type: 'integer', minimum: 0, description: '可选：乐观锁版本号，防止并发覆盖' },
      },
      required: ['space', 'preset'],
    },
  },
  {
    name: 'ego_header_pause',
    description: '暂停或恢复指定 Space 的 Header，保留当前组、所有输入、勾选和 Filter。影响受保护规则时会拒绝。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（写入时必填）' },
        paused: { type: 'boolean', description: 'true 暂停，false 恢复' },
        expectedRev: { type: 'integer', minimum: 0 },
      },
      required: ['space', 'paused'],
    },
  },
  {
    name: 'ego_header_set',
    description:
      '一次设置并勾选多个白名单请求头。保留已有 Filter 和暂停状态。首次配置建议指定 domains。检查返回的 ruleState 和 coveredTabs。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（写入时必填）' },
        headers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              value: { type: 'string' },
            },
            required: ['name', 'value'],
          },
        },
        domains: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：更新该 Space 的生效域名列表',
        },
        expectedRev: { type: 'integer', minimum: 0 },
      },
      required: ['space', 'headers'],
    },
  },
  {
    name: 'ego_header_unset',
    description: '删除指定白名单请求头的所有同名行，含未勾选行。临时暂停请用 ego_header_pause。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（写入时必填）' },
        names: { type: 'array', items: { type: 'string' } },
        expectedRev: { type: 'integer', minimum: 0 },
      },
      required: ['space', 'names'],
    },
  },
  {
    name: 'ego_header_rename',
    description: '为目标 Space 设置清晰别名（便于用户在 EgoHeader 中快速识别和复验）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（必填）' },
        name: { type: 'string', description: '新的 Space 名称（不能为纯数字，最多 36 字）' },
        expectedRev: { type: 'integer', minimum: 0, description: '可选：校验当前配置版本' },
      },
      required: ['space', 'name'],
    },
  },
  {
    name: 'ego_header_save_group',
    description: '将目标 Space 当前的白名单非敏感 Header 和 Filter 保存为可复用的命名分组，便于用户随时切换复验。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（必填）' },
        name: { type: 'string', description: '分组名称（最多 36 字，不能为「默认组」）' },
        color: { type: 'string', description: '可选：十六进制颜色，如 #0284c7' },
        expectedRev: { type: 'integer', minimum: 0, description: '可选：校验当前配置版本后再保存' },
      },
      required: ['space', 'name'],
    },
  },
  {
    name: 'ego_header_open',
    description:
      '在指定 Space 中先安装并校验该 Space 的 DNR 规则，再受控打开目标 HTTP(S) URL，未命中主文档规则时中止导航。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（必填）' },
        url: { type: 'string', description: '要打开的 HTTP(S) URL' },
        active: { type: 'boolean', description: '是否切到前台，默认 false' },
        expectedRev: { type: 'integer', minimum: 0, description: '可选：校验当前配置版本后再导航' },
      },
      required: ['space', 'url'],
    },
  },
  {
    name: 'ego_header_undo',
    description: '仅撤销指定 Space 最新的 Agent 变更，可用 undoId 核对版本。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: '目标 Space 别名或 windowId（必填）' },
        undoId: { type: 'string' },
        expectedRev: { type: 'integer', minimum: 0, description: '可选：校验当前配置版本后再撤销' },
      },
      required: ['space'],
    },
  },
  {
    name: 'ego_header_site_summary',
    description:
      '查看指定 Space 当前活跃页面的脱敏站点数据摘要（Cookie 数量/会话属性与 Storage 键名及大小，不含凭据明文）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        tabId: { type: 'number' },
      },
    },
  },
]

for (const tool of TOOLS) {
  tool.inputSchema.properties.instancePid = {
    type: 'integer',
    minimum: 1,
    description: '由 spaces 返回的本机桥接实例 PID，用于区分重名 Space',
  }
}

function reply(stdout, id, result) {
  stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

function replyError(stdout, id, code, message) {
  stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)
}

function validateOptionalInt(value, name, min = 1) {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw Object.assign(new Error(`${name} 需要是至少为 ${min} 的整数`), { code: 'INVALID_ARGUMENT' })
  }
  return value
}

function validateOptionalSpace(value) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim()) {
    throw Object.assign(new Error('space 必须是非空字符串'), { code: 'INVALID_ARGUMENT' })
  }
  return value
}

export async function handleMcpRequest(req, options = {}) {
  if (req.method === 'initialize') {
    return {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ego-header', version },
    }
  }
  if (req.method === 'tools/list') {
    return { tools: TOOLS }
  }
  if (req.method === 'tools/call') {
    const name = req.params?.name
    const args = req.params?.arguments || {}
    const instancePid = validateOptionalInt(args.instancePid, 'instancePid', 1)
    const space = validateOptionalSpace(args.space)
    const expectedRev = validateOptionalInt(args.expectedRev, 'expectedRev', 0)
    const callOpts = { actor: 'mcp', hostsDir: options.hostsDir, instancePid }

    let data
    switch (name) {
      case 'ego_header_spaces':
        data = await sendBridgeCommand('spaces.list', {}, callOpts)
        if (args.brief === true) data = briefSpaces(data)
        break
      case 'ego_header_get':
        data = await sendBridgeCommand('headers.get', { space }, callOpts)
        break
      case 'ego_header_explain':
        data = await sendBridgeCommand(
          'headers.explain',
          {
            space,
            url: args.url,
            method: args.method,
            resourceType: args.resourceType,
            tabId: validateOptionalInt(args.tabId, 'tabId', 0),
          },
          callOpts
        )
        break
      case 'ego_header_use':
        data = await sendBridgeCommand('headers.use', { space, preset: args.preset, expectedRev }, callOpts)
        break
      case 'ego_header_pause':
        data = await sendBridgeCommand('headers.pause', { space, paused: args.paused, expectedRev }, callOpts)
        break
      case 'ego_header_set':
        data = await sendBridgeCommand(
          'headers.set',
          { space, headers: args.headers, domains: args.domains, expectedRev },
          callOpts
        )
        break
      case 'ego_header_unset':
        data = await sendBridgeCommand(
          'headers.unset',
          {
            space,
            headers: (args.names || []).map((n) => ({ name: n })),
            expectedRev,
          },
          callOpts
        )
        break
      case 'ego_header_rename':
        data = await sendBridgeCommand('space.rename', { space, name: args.name, expectedRev }, callOpts)
        break
      case 'ego_header_save_group':
        data = await sendBridgeCommand(
          'groups.save',
          { space, name: args.name, color: args.color, expectedRev },
          callOpts
        )
        break
      case 'ego_header_open':
        data = await sendBridgeCommand(
          'open',
          { space, url: args.url, active: args.active, expectedRev },
          callOpts
        )
        break
      case 'ego_header_undo':
        data = await sendBridgeCommand('undo', { space, undoId: args.undoId, expectedRev }, callOpts)
        break
      case 'ego_header_site_summary':
        data = await sendBridgeCommand('site.summary', { space, tabId: args.tabId }, callOpts)
        break
      default:
        throw new Error(`Unknown tool: ${name}`)
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(data) }],
    }
  }
  return null
}

export function startMcpServer({ stdin = process.stdin, stdout = process.stdout, hostsDir } = {}) {
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity })
  rl.on('line', async (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let req
    try {
      req = JSON.parse(trimmed)
    } catch {
      return
    }
    if (req.id === undefined) return // notification (e.g. notifications/initialized)

    try {
      const result = await handleMcpRequest(req, { hostsDir })
      if (result !== null) {
        reply(stdout, req.id, result)
      } else {
        replyError(stdout, req.id, -32601, `Method not found: ${req.method}`)
      }
    } catch (err) {
      reply(stdout, req.id, {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, code: err.code || 'TOOL_ERROR', error: err.message || String(err) },
              null,
              2
            ),
          },
        ],
      })
    }
  })
}
