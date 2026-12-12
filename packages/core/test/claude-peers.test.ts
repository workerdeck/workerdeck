import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@workerdeck/protocol'
import { SessionRunner, type PeerDirectory } from '../src/index.ts'
import { fakeHarness } from './helpers/claude-harness.ts'
import { eventually } from './helpers/wait.ts'

function directory(): PeerDirectory & { sent: Array<{ from: string; to: string; text: string }> } {
  const sent: Array<{ from: string; to: string; text: string }> = []
  return {
    sent,
    list: async () => [],
    peek: async () => undefined,
    send: async (from, to, text) => {
      sent.push({ from, to, text })
      return { delivered: true, sessionId: to, queued: false }
    },
  }
}

describe('SessionRunner: peer tools', () => {
  it('offers peers_interrupt and peers_deny only to a session the gateway marked a supervisor, and runs them against the directory', async () => {
    const registered = async (peerSupervisor: boolean, peers: PeerDirectory) => {
      const harness = fakeHarness()
      const runner = new SessionRunner({ cwd: '/tmp/p', queryFn: harness.queryFn, peers, ...(peerSupervisor ? { peerSupervisor } : {}) })
      void runner.start()
      await eventually(() => expect(harness.captured.options).toBeDefined())
      const server = (harness.captured.options!.mcpServers as Record<string, { instance: unknown }>).workerdeck
      return { runner, tools: (server.instance as Record<string, Record<string, { handler: (args: unknown, extra: unknown) => Promise<unknown> }>>)._registeredTools! }
    }
    const plain = await registered(false, directory())
    expect(Object.keys(plain.tools)).toContain('peers_send')
    expect(Object.keys(plain.tools)).not.toContain('peers_interrupt')
    expect(Object.keys(plain.tools)).not.toContain('peers_deny')
    const calls: string[] = []
    const peers: PeerDirectory = {
      ...directory(),
      interrupt: async (from, to, reason) => {
        calls.push(`interrupt:${from}:${to}:${reason}`)
        return { interrupted: true, sessionId: to, told: true }
      },
      deny: async (from, to, options) => {
        calls.push(`deny:${from}:${to}:${options.requestId ?? '*'}:${options.reason}`)
        return { denied: 1, sessionId: to }
      },
    }
    const supervisor = await registered(true, peers)
    await supervisor.tools.peers_interrupt!.handler({ sessionId: 'm1', reason: 'stop' }, {})
    await supervisor.tools.peers_deny!.handler({ sessionId: 'm1', reason: 'no' }, {})
    expect(calls).toEqual([`interrupt:${supervisor.runner.id}:m1:stop`, `deny:${supervisor.runner.id}:m1:*:no`])
  })

  it('declares the in-process workerdeck MCP server beside the declared ones', async () => {
    const harness = fakeHarness()
    const runner = new SessionRunner({
      cwd: '/tmp/p',
      queryFn: harness.queryFn,
      peers: directory(),
      mcpServers: { other: { type: 'http', url: 'http://x' } },
    })
    void runner.start()
    await eventually(() => expect(harness.captured.options).toBeDefined())
    const servers = harness.captured.options?.mcpServers as Record<string, { type?: string; name?: string }>
    expect(Object.keys(servers)).toEqual(['other', 'workerdeck'])
    expect(servers.workerdeck).toMatchObject({ type: 'sdk', name: 'workerdeck' })
  })

  it('the server tools call the directory with this runner as the sender', async () => {
    const harness = fakeHarness()
    const peers = directory()
    const runner = new SessionRunner({ cwd: '/tmp/p', queryFn: harness.queryFn, peers })
    void runner.start()
    await eventually(() => expect(harness.captured.options).toBeDefined())
    const server = (harness.captured.options!.mcpServers as Record<string, { instance: unknown }>).workerdeck
    const instance = server.instance as Record<string, Record<string, { handler: (args: unknown, extra: unknown) => Promise<unknown> }>>
    const tools = instance['_registeredTools'] ?? {}
    expect(Object.keys(tools).sort()).toEqual(['mcp_reconnect', 'mcp_reload', 'peers_list', 'peers_peek', 'peers_reset', 'peers_send', 'session_info', 'set_status'])
    const result = await tools.peers_send!.handler({ sessionId: 'b', text: 'hi' }, {})
    expect(result).toMatchObject({ isError: false, content: [{ type: 'text', text: expect.stringContaining('Delivered to b') }] })
    expect(peers.sent).toEqual([{ from: runner.id, to: 'b', text: 'hi' }])
  })

  it('a message with a peer origin reaches the model wrapped and the transcript bare, stamped with the origin', async () => {
    const harness = fakeHarness()
    const runner = new SessionRunner({ cwd: '/tmp/p', queryFn: harness.queryFn })
    const events: SessionEvent[] = []
    runner.subscribe((event) => events.push(event))
    void runner.start()
    runner.sendMessage('please look at auth.ts', undefined, {
      origin: { kind: 'peer', sessionId: 'src-1', name: 'Auth fix', engine: 'codex' },
    })
    await eventually(() => expect(harness.captured.inputs).toHaveLength(1))
    const content = harness.captured.inputs[0]!.message.content as string
    expect(content).toContain('<peer-message from-session="src-1" from-name="Auth fix" from-engine="codex">')
    expect(content).toContain('please look at auth.ts')
    expect(harness.captured.inputs[0]!.origin).toBeUndefined()
    const user = events.find((event) => event.type === 'user_message')!
    expect(user).toMatchObject({
      type: 'user_message',
      message: { role: 'user', content: 'please look at auth.ts' },
      origin: { kind: 'peer', sessionId: 'src-1', name: 'Auth fix', engine: 'codex' },
    })
    expect((user as { synthetic?: boolean }).synthetic).toBeUndefined()
  })

  it("a person's `#` mention rides the model input only, leaving the transcript exactly as typed", async () => {
    const harness = fakeHarness()
    const runner = new SessionRunner({ cwd: '/tmp/p', queryFn: harness.queryFn })
    const events: SessionEvent[] = []
    runner.subscribe((event) => events.push(event))
    void runner.start()
    runner.sendMessage('commit what #Astra did', undefined, {
      mentions: [{ typed: 'Astra', id: 'peer-1', name: 'Astra', engine: 'codex', status: 'idle', cwd: '/work/astra' }],
    })
    await eventually(() => expect(harness.captured.inputs).toHaveLength(1))
    const content = harness.captured.inputs[0]!.message.content as string
    expect(content.startsWith('commit what #Astra did\n\n<peer-mentions>')).toBe(true)
    expect(content).toContain('session="peer-1"')
    const user = events.find((event) => event.type === 'user_message')!
    expect(user).toMatchObject({ message: { role: 'user', content: 'commit what #Astra did' } })
    expect(JSON.stringify(user)).not.toContain('peer-mentions')
  })

  it('stamps a typed message with the human SDK origin, a gateway wake with none', async () => {
    const harness = fakeHarness()
    const runner = new SessionRunner({ cwd: '/tmp/p', queryFn: harness.queryFn })
    void runner.start()
    runner.sendMessage('hello')
    runner.sendMessage('shell 3 ended', undefined, { synthetic: true })
    await eventually(() => expect(harness.captured.inputs).toHaveLength(2))
    expect(harness.captured.inputs.map((input) => input.origin)).toEqual([{ kind: 'human' }, undefined])
  })
})
