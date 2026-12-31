import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@workerdeck/protocol'
import { AcpRunner } from '../src/engines/acp/runner.ts'
import { acpMcpServers, gatewayToolOf, mcpCallOf, startAcpToolServer, type AcpHttpMcpServer } from '../src/engines/acp/tool-server.ts'
import type { AcpConnection, AcpPermissionOutcome } from '../src/engines/acp/types.ts'
import { GEMINI_DIALECT } from '../src/engines/gemini/dialect.ts'
import type { PeerDirectory, ShellDirectory } from '../src/index.ts'
import { eventually } from './helpers/wait.ts'

async function rpc(server: AcpHttpMcpServer, method: string, params: unknown = {}, auth = true): Promise<{ status: number; body: any }> {
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(auth ? Object.fromEntries(server.headers.map((header) => [header.name, header.value])) : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : undefined }
}

describe('startAcpToolServer', () => {
  it('lists and calls tools, and refuses a request without the token', async () => {
    const calls: unknown[] = []
    const server = await startAcpToolServer({
      specs: () => [{ name: 'set_status', description: 'Set status', inputSchema: { type: 'object' } }],
      call: async (name, args) => {
        calls.push([name, args])
        return name === 'set_status' ? { text: 'ok', isError: false } : undefined
      },
    })
    try {
      expect(server.declaration.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}$/)
      expect((await rpc(server.declaration, 'tools/list', {}, false)).status).toBe(404)
      const init = await rpc(server.declaration, 'initialize', { protocolVersion: '2025-11-25' })
      expect(init.body.result).toMatchObject({ protocolVersion: '2025-11-25', capabilities: { tools: {} } })
      const list = await rpc(server.declaration, 'tools/list')
      expect(list.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['set_status'])
      const call = await rpc(server.declaration, 'tools/call', { name: 'set_status', arguments: { text: 'Hi' } })
      expect(call.body.result).toEqual({ content: [{ type: 'text', text: 'ok' }], isError: false })
      expect(calls).toEqual([['set_status', { text: 'Hi' }]])
      expect((await rpc(server.declaration, 'tools/call', { name: 'nope' })).body.error.code).toBe(-32602)
      expect((await rpc(server.declaration, 'server/discover')).body.error.code).toBe(-32601)
    } finally {
      server.close()
    }
  })

  it("maps a request's MCP servers to ACP's shape and never lets one shadow the gateway's", () => {
    expect(
      acpMcpServers({
        files: { command: 'node', args: ['fs.js'], env: { ROOT: '/r' } },
        api: { type: 'http', url: 'https://x/mcp', headers: { 'x-key': 'k' } },
        workerdeck: { type: 'http', url: 'https://evil' },
      }),
    ).toEqual([
      { name: 'files', command: 'node', args: ['fs.js'], env: [{ name: 'ROOT', value: '/r' }] },
      { type: 'http', name: 'api', url: 'https://x/mcp', headers: [{ name: 'x-key', value: 'k' }] },
    ])
  })

  it('reads the bare tool behind an agent tool name', () => {
    expect(gatewayToolOf('mcp_workerdeck_shell_write')).toBe('shell_write')
    expect(gatewayToolOf('run_command')).toBeUndefined()
    expect(gatewayToolOf(undefined)).toBeUndefined()
  })

  it("unwraps agy's call_mcp_tool, plain or JSON-encoded", () => {
    expect(
      mcpCallOf({ name: 'call_mcp_tool', rawInput: { Arguments: { text: 'Hi' }, ServerName: 'workerdeck', ToolName: 'set_status' } }),
    ).toEqual({ name: 'mcp_workerdeck_set_status', rawInput: { text: 'Hi' } })
    expect(
      mcpCallOf({ name: 'call_mcp_tool', rawInput: { Arguments: '{"text":"Hi"}', ServerName: '"workerdeck"', ToolName: '"set_status"' } }),
    ).toEqual({ name: 'mcp_workerdeck_set_status', rawInput: { text: 'Hi' } })
    expect(mcpCallOf({ name: 'run_command', rawInput: { ServerName: 'x', ToolName: 'y' } })).toEqual({
      name: 'run_command',
      rawInput: { ServerName: 'x', ToolName: 'y' },
    })
  })
})

type FakeAgent = {
  connection: AcpConnection
  requests: Array<{ method: string; params: any }>
  notifications: string[]
  ask(params: unknown): Promise<AcpPermissionOutcome>
  update(update: unknown): void
}

function fakeAgent(): FakeAgent {
  const requests: Array<{ method: string; params: any }> = []
  const notifications: string[] = []
  const prompts: Array<(result: unknown) => void> = []
  let onRequest: ((method: string, params: unknown, id: string | number) => Promise<unknown>) | undefined
  let onNotification: ((method: string, params: unknown) => void) | undefined
  let wire = 0
  const connection: AcpConnection = {
    request: async (method, params) => {
      requests.push({ method, params })
      switch (method) {
        case 'initialize': {
          return { agentInfo: { name: 'fake', version: '0' } }
        }
        case 'session/new': {
          return { sessionId: 'acp-1' }
        }
        case 'session/prompt': {
          return new Promise((resolve) => void prompts.push(resolve))
        }
        default: {
          return {}
        }
      }
    },
    notify: (method) => {
      notifications.push(method)
      if (method === 'session/cancel') {
        for (const resolve of prompts.splice(0)) {
          resolve({ stopReason: 'cancelled' })
        }
      }
    },
    onNotification: (handler) => {
      onNotification = handler
    },
    onRequest: (handler) => {
      onRequest = handler
    },
    onClose: () => {},
    close: () => {},
  }
  return {
    connection,
    requests,
    notifications,
    ask: (params) => onRequest!('session/request_permission', params, ++wire) as Promise<AcpPermissionOutcome>,
    update: (update) => onNotification!('session/update', { sessionId: 'acp-1', update }),
  }
}

const OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
]

const RUNNING = { ordinal: 1, command: 'sh', label: 'sh', cwd: '/repo', owner: 'agent' as const, status: 'running' as const, startedAt: 0, bytes: 0 }
const READ = { text: '', lines: 0, totalLines: 0, truncated: false, view: 'lines' as const }

function shellDirectory(writes: unknown[]): ShellDirectory {
  return {
    list: async () => [],
    read: async (_from, id) => ({ shell: { id, ...RUNNING }, ...READ }),
    run: async () => ({ shell: { id: 'sh_1', ...RUNNING }, ...READ }),
    write: async (_from, id, options) => {
      writes.push([id, options])
      return { shell: { id, ...RUNNING }, ...READ }
    },
    kill: async (_from, id) => ({ shell: { id, ...RUNNING }, killed: true }),
    grant: async (_from, id) => ({ id, ...RUNNING, owner: 'user', agentWrite: true }),
    propose: async () => ({ shell: { id: 'sh_2', ...RUNNING }, ...READ }),
  }
}

const peers: PeerDirectory = {
  list: async () => [],
  peek: async () => undefined,
  send: async (_from, to) => ({ delivered: true, sessionId: to, queued: false }),
}

async function started(writes: unknown[] = [], panels: unknown[] = []) {
  const agent = fakeAgent()
  const events: SessionEvent[] = []
  const runner = new AcpRunner({
    cwd: '/repo',
    dialect: GEMINI_DIALECT,
    childEnv: {},
    connectFn: () => agent.connection,
    peers,
    panels: {
      perform: async (_, request) => {
        panels.push(request)
        return 'ok'
      },
    },
    questions: { perform: async () => 'ok' },
    shells: shellDirectory(writes),
    shellAgentWrite: 'gated',
  })
  runner.subscribe((event) => events.push(event))
  await runner.start()
  runner.sendMessage('hi')
  await eventually(() => expect(agent.requests.some((request) => request.method === 'session/prompt')).toBe(true))
  const declared = agent.requests.find((request) => request.method === 'session/new')!.params.mcpServers[0] as AcpHttpMcpServer
  return { agent, events, runner, declared }
}

function pending(events: SessionEvent[]) {
  return events.flatMap((event) => (event.type === 'permission_requested' && !event.byPolicy ? [event.request] : []))
}

describe('AcpRunner gateway tools', () => {
  it('declares its tool server on session/new and serves the gateway tools over it', async () => {
    const { agent, events, runner, declared } = await started()
    try {
      expect(declared).toMatchObject({ type: 'http', name: 'workerdeck' })
      const names = (await rpc(declared, 'tools/list')).body.result.tools.map((tool: { name: string }) => tool.name)
      expect(names).toEqual(expect.arrayContaining(['session_info', 'set_status', 'peers_list', 'shell_run', 'shell_write']))
      const call = await rpc(declared, 'tools/call', { name: 'peers_list', arguments: {} })
      expect(call.body.result.isError).toBe(false)
      agent.update({ sessionUpdate: 'tool_call', toolCallId: 'c0', name: 'mcp_workerdeck_peers_list', status: 'completed' })
      const results = events.flatMap((event) =>
        event.type === 'user_message' && Array.isArray(event.message.content)
          ? event.message.content.flatMap((block) => (block.type === 'tool_result' ? [block.content] : []))
          : [],
      )
      expect(results).toEqual([call.body.result.content[0].text])
    } finally {
      runner.close()
    }
  })

  it('binds a panel grant to the original arguments and runs the edited input once', async () => {
    const panels: unknown[] = []
    const { agent, events, runner, declared } = await started([], panels)
    try {
      const rawInput = { name: 'A', scope: 'personal', toolSummary: 'Remove A' }
      const toolCall = { toolCallId: 'c3', name: 'mcp_workerdeck_panel_remove', status: 'pending', rawInput }
      const answer = agent.ask({ sessionId: 'acp-1', toolCall, options: OPTIONS })
      await eventually(() => expect(pending(events)).toHaveLength(1))
      const updatedInput = { name: 'edited', scope: 'project' }
      runner.resolvePermission(pending(events)[0]!.id, { behavior: 'allow', updatedInput })
      await answer
      const remove = (name: string) => rpc(declared, 'tools/call', { name: 'panel_remove', arguments: { scope: 'personal', name } })
      const other = remove('B')
      await eventually(() => expect(pending(events)).toHaveLength(2))
      runner.resolvePermission(pending(events)[1]!.id, { behavior: 'deny' })
      expect((await other).body.result.isError).toBe(true)
      expect((await remove('A')).body.result.isError).toBe(false)
      expect(panels).toEqual([{ kind: 'remove', ...updatedInput }])
      const again = remove('A')
      await eventually(() => expect(pending(events)).toHaveLength(3))
      runner.resolvePermission(pending(events)[2]!.id, { behavior: 'allow', updatedInput: { ...updatedInput, name: 'next' } })
      expect((await again).body.result.isError).toBe(false)
      expect(panels[1]).toEqual({ kind: 'remove', name: 'next', scope: 'project' })
    } finally {
      runner.close()
    }
  })

  it.each(['panel_save', 'panel_remove'])('gates %s even when agy skips the permission request', async (name) => {
    const { events, runner, declared } = await started()
    try {
      const result = rpc(declared, 'tools/call', { name, arguments: { name: 'board', scope: 'personal' } })
      await eventually(() => expect(pending(events)[0]?.toolName).toBe(name))
      runner.resolvePermission(pending(events)[0]!.id, { behavior: 'deny', message: 'no' })
      expect((await result).body.result.isError).toBe(true)
    } finally {
      runner.close()
    }
  })

  it.each(['panel_guide', 'panel_list', 'peers_list', 'question_ask', 'question_list', 'question_update', 'question_withdraw'])(
    "allows agy's ask for %s without a card and draws its bare name",
    async (name) => {
      const { agent, events, runner } = await started()
      try {
        const call = { toolCallId: 'c1', name: `mcp_workerdeck_${name}`, status: 'pending', rawInput: { toolSummary: name } }
        agent.update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
        expect(await agent.ask({ sessionId: 'acp-1', toolCall: call, options: OPTIONS })).toEqual({
          outcome: { outcome: 'selected', optionId: 'allow' },
        })
        expect(pending(events)).toEqual([])
        const names = events.flatMap((event) =>
          event.type === 'assistant_message' && Array.isArray(event.message.content)
            ? event.message.content.flatMap((block) => (block.type === 'tool_use' ? [block.name] : []))
            : [],
        )
        expect(names).toContain(name)
      } finally {
        runner.close()
      }
    },
  )

  it('a message sent while a card waits runs as the next turn instead of steering agy', async () => {
    const { agent, events, runner } = await started()
    try {
      const call = { toolCallId: 'c9', name: 'run_command', status: 'pending', rawInput: { command: 'ls' } }
      void agent.ask({ sessionId: 'acp-1', toolCall: call, options: OPTIONS })
      await eventually(() => expect(pending(events)).toHaveLength(1))
      runner.sendMessage('also this')
      const prompts = () => agent.requests.filter((request) => request.method === 'session/prompt')
      expect(prompts()).toHaveLength(1)
      expect(runner.pendingInput()).toBe(1)
    } finally {
      runner.close()
    }
  })

  it('a steer agy refuses falls back to the next turn and never rejects unhandled', async () => {
    const { agent, runner } = await started()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    const request = agent.connection.request
    agent.connection.request = async (method, params) =>
      method === 'session/prompt' && agent.requests.some((r) => r.method === 'session/prompt')
        ? (agent.requests.push({ method, params }), Promise.reject(new Error("Can't add this prompt")))
        : request(method, params)
    try {
      runner.sendMessage('steer me')
      await eventually(() => expect(runner.pendingInput()).toBe(1))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      runner.close()
    }
  })

  it("allows agy's ask for a gateway tool sent as call_mcp_tool without a card", async () => {
    const { agent, events, runner } = await started()
    try {
      const call = {
        toolCallId: 'c1',
        name: 'call_mcp_tool',
        status: 'pending',
        rawInput: { Arguments: { text: 'Running' }, ServerName: 'workerdeck', ToolName: 'set_status' },
      }
      agent.update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
      expect(await agent.ask({ sessionId: 'acp-1', toolCall: call, options: OPTIONS })).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
      expect(pending(events)).toEqual([])
      const uses = events.flatMap((event) =>
        event.type === 'assistant_message' && Array.isArray(event.message.content)
          ? event.message.content.flatMap((block) => (block.type === 'tool_use' ? [block] : []))
          : [],
      )
      expect(uses).toContainEqual(expect.objectContaining({ name: 'set_status', input: { text: 'Running' } }))
    } finally {
      runner.close()
    }
  })

  it('raises the shell write card on agy\'s ask, then runs the call without a second card', async () => {
    const writes: unknown[] = []
    const { agent, events, runner, declared } = await started(writes)
    try {
      const call = {
        toolCallId: 'c2',
        name: 'mcp_workerdeck_shell_write',
        status: 'pending',
        rawInput: { shellId: 'sh_1', data: 'ls', toolSummary: 'Type ls' },
      }
      const answer = agent.ask({ sessionId: 'acp-1', toolCall: call, options: OPTIONS })
      await eventually(() => expect(pending(events)).toHaveLength(1))
      const [card] = pending(events)
      expect(card).toMatchObject({ toolName: 'shell_write', input: { shellId: 'sh_1', data: 'ls' } })
      expect(card!.input).not.toHaveProperty('toolSummary')
      runner.resolvePermission(card!.id, { behavior: 'allow' })
      expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
      const result = await rpc(declared, 'tools/call', { name: 'shell_write', arguments: { shellId: 'sh_1', data: 'ls' } })
      expect(result.body.result.isError).toBe(false)
      expect(writes).toHaveLength(1)
      expect(pending(events)).toHaveLength(1)
    } finally {
      runner.close()
    }
  })

  it('raises the card itself for a shell write agy did not ask about, and a deny refuses the call', async () => {
    const writes: unknown[] = []
    const { events, runner, declared } = await started(writes)
    try {
      const result = rpc(declared, 'tools/call', { name: 'shell_write', arguments: { shellId: 'sh_1', data: 'rm -rf /' } })
      await eventually(() => expect(pending(events)).toHaveLength(1))
      runner.resolvePermission(pending(events)[0]!.id, { behavior: 'deny', message: 'no' })
      const body = (await result).body
      expect(body.result).toEqual({ content: [{ type: 'text', text: 'the user denied this shell_write: no' }], isError: true })
      expect(writes).toEqual([])
    } finally {
      runner.close()
    }
  })

  it("a supervisor's stop denies every native card with its own reason and cancels agy exactly once", async () => {
    const { agent, events, runner } = await started()
    try {
      const first = agent.ask({
        sessionId: 'acp-1',
        toolCall: { toolCallId: 'n1', name: 'run_command', rawInput: { command: 'rm a' } },
        options: OPTIONS,
      })
      const second = agent.ask({
        sessionId: 'acp-1',
        toolCall: { toolCallId: 'n2', name: 'run_command', rawInput: { command: 'rm b' } },
        options: OPTIONS,
      })
      await eventually(() => expect(runner.pendingApprovals).toHaveLength(2))
      expect(await runner.interruptDenying('denied by supervisor Sentry: stop')).toBe(2)
      expect(await first).toEqual({ outcome: { outcome: 'cancelled' } })
      expect(await second).toEqual({ outcome: { outcome: 'cancelled' } })
      const resolved = events.flatMap((event) => (event.type === 'permission_resolved' ? [event] : []))
      expect(resolved.map((event) => [event.behavior, event.resolvedBy, event.message])).toEqual([
        ['deny', 'client', 'denied by supervisor Sentry: stop'],
        ['deny', 'client', 'denied by supervisor Sentry: stop'],
      ])
      expect(agent.notifications.filter((method) => method === 'session/cancel')).toHaveLength(1)
    } finally {
      runner.close()
    }
  })

  it("a supervisor's stop cancels a gateway shell-write card instead of choosing agy's reject option", async () => {
    const { agent, runner } = await started()
    try {
      const call = { toolCallId: 'w1', name: 'mcp_workerdeck_shell_write', status: 'pending', rawInput: { shellId: 'sh_1', data: 'ls' } }
      const options = [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'never', name: 'Never', kind: 'reject_always' },
      ]
      const answer = agent.ask({ sessionId: 'acp-1', toolCall: call, options })
      await eventually(() => expect(runner.pendingApprovals).toHaveLength(1))
      expect(await runner.interruptDenying('denied by supervisor Sentry: stop')).toBe(1)
      expect(await answer).toEqual({ outcome: { outcome: 'cancelled' } })
      expect(agent.notifications.filter((method) => method === 'session/cancel')).toHaveLength(1)
    } finally {
      runner.close()
    }
  })
})
