import { describe, expect, it } from 'vitest'
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { SessionEvent } from '@workerdeck/protocol'
import { SessionRunner, type SessionRunnerConfig } from '../src/engines/claude/runner.ts'
import { CodexRunner } from '../src/engines/codex/runner.ts'
import { JsonRpcError } from '../src/engines/codex/jsonrpc.ts'
import { AcpRunner } from '../src/engines/acp/runner.ts'
import { GEMINI_DIALECT } from '../src/engines/gemini/dialect.ts'
import type { ContextNoticeSource } from '../src/lib/context-notices.ts'
import { fakeHarness, tick } from './helpers/claude-harness.ts'
import { ofType, scriptedPeer } from './helpers/codex-peer.ts'
import { eventually } from './helpers/wait.ts'

const contextNotices: ContextNoticeSource = () => ({ kind: 'member', lead: 'Atlas' })

function usageEvent(totalTokens: number) {
  return { categories: [], totalTokens, maxTokens: 1_000_000, percentage: totalTokens / 10_000 }
}

function watch(runner: { subscribe: (listener: (event: SessionEvent) => void) => unknown }): SessionEvent[] {
  const events: SessionEvent[] = []
  runner.subscribe((event) => events.push(event))
  return events
}

function levels(events: SessionEvent[]): string[] {
  return ofType(events, 'context_notice').map((event) => event.level)
}

function typed(events: SessionEvent[]): unknown[] {
  return ofType(events, 'user_message').map((event) => event.message.content)
}

describe('claude', () => {
  const root = { parent_tool_use_id: null, session_id: 'sdk-1' }

  function assistant(id: string, content: unknown[], over: Record<string, unknown> = {}): SDKMessage {
    return { type: 'assistant', uuid: `a-${id}`, message: { id, role: 'assistant', content }, ...root, ...over } as unknown as SDKMessage
  }

  function call(id: string, ...tools: string[]): SDKMessage {
    return assistant(
      id,
      tools.map((tool) => ({ type: 'tool_use', id: tool, name: 'Bash', input: {} })),
    )
  }

  function answer(tool: string, isError = false): SDKMessage {
    const content = [{ type: 'tool_result', tool_use_id: tool, content: 'ok', is_error: isError }]
    return { type: 'user', uuid: `r-${tool}`, message: { role: 'user', content }, ...root } as unknown as SDKMessage
  }

  function result(over: Record<string, unknown> = {}): SDKMessage {
    return { type: 'result', subtype: 'success', uuid: 'res', num_turns: 1, total_cost_usd: 0, usage: {}, ...over } as unknown as SDKMessage
  }

  function status(state: 'running' | 'idle'): SDKMessage {
    return { type: 'system', subtype: 'session_state_changed', state, uuid: 's', session_id: 'sdk-1' } as unknown as SDKMessage
  }

  function setup(config: Partial<SessionRunnerConfig> = {}, tokens = 310_000) {
    const harness = fakeHarness()
    const runner = new SessionRunner({ cwd: '/tmp/project', queryFn: harness.queryFn, contextNotices, ...config })
    const events = watch(runner)
    runner.carryContext(usageEvent(tokens))
    void runner.start()
    const after = async (tool: string, agentId?: string) => {
      const hooks = harness.captured.options!.hooks!.PostToolUse!.flatMap((matcher) => matcher.hooks)
      const input = { hook_event_name: 'PostToolUse', tool_use_id: tool, tool_name: 'Bash', ...(agentId ? { agent_id: agentId } : {}) }
      const outputs = await Promise.all(hooks.map((hook) => hook(input as never, tool, { signal: new AbortController().signal })))
      return outputs.flatMap((output) => {
        const specific = (output as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput
        return specific?.additionalContext ? [specific.additionalContext] : []
      })
    }
    const play = async (...messages: SDKMessage[]) => {
      for (const message of messages) {
        harness.emit(message)
        await tick()
      }
    }
    return { harness, runner, events, after, play }
  }

  it('rides the first tool result of a turn once, and counts when the next request answers', async () => {
    const { runner, events, after, play } = setup()
    await play(status('running'), call('m1', 't1', 't2'))
    const both = await Promise.all([after('t1'), after('t2')])
    expect(both.flat()).toHaveLength(1)
    expect(both.flat()[0]).toMatch(/^<context-notice from="workerdeck" level="caution">\n.*31%.*Atlas/)
    await play(answer('t1'), answer('t2'), assistant('m1', [{ type: 'text', text: 'same message' }]))
    expect(levels(events)).toEqual([])
    await play(assistant('m2', [{ type: 'text', text: 'next request' }]))
    expect(levels(events)).toEqual(['caution'])
    expect(runner.contextNoticeState()).toBe('caution')
    expect(events.findIndex((e) => e.type === 'context_notice')).toBe(
      events.findIndex((e) => e.type === 'assistant_message' && e.uuid === 'a-m2') - 1,
    )
    expect(await after('t3')).toEqual([])
  })

  it('knows its own message even when the hook is asked before the frame that made the call', async () => {
    const { events, after, play } = setup()
    await play(status('running'), call('m0', 't0'), answer('t0'))
    expect(await after('t1')).toHaveLength(1)
    await play(call('m1', 't1'), answer('t1'))
    expect(levels(events)).toEqual([])
    await play(call('m2', 't2'))
    expect(levels(events)).toEqual(['caution'])
  })

  it('never answers a sub-agent’s tool call', async () => {
    const { after, play } = setup()
    await play(status('running'), call('m1', 't1'))
    expect(await after('t1', 'agent-1')).toEqual([])
    expect(await after('t1')).toHaveLength(1)
  })

  it('an interrupted turn keeps a notice whose tool result is in the conversation, and frees any other', async () => {
    const kept = setup()
    await kept.play(status('running'), call('m1', 't1'))
    await kept.after('t1')
    await kept.play(answer('t1'), result({ subtype: 'error_during_execution', is_error: true }))
    expect(levels(kept.events)).toEqual(['caution'])

    const lost = setup()
    await lost.play(status('running'), call('m1', 't1'))
    await lost.after('t1')
    await lost.play(answer('t1', true), result({ subtype: 'error_during_execution', is_error: true }))
    expect(levels(lost.events)).toEqual([])
    expect(await lost.after('t2')).toHaveLength(1)
  })

  it('keeps the host’s own hooks, and adds none without an agent', async () => {
    const own = async () => ({})
    const hooks: Options['hooks'] = { PostToolUse: [{ matcher: 'Bash', hooks: [own] }] }
    const agent = setup({ extraOptions: { hooks } })
    const plain = setup({ contextNotices: undefined })
    await tick()
    expect(agent.harness.captured.options!.hooks!.PostToolUse).toHaveLength(2)
    expect(agent.harness.captured.options!.hooks!.PostToolUse![0]).toEqual({ matcher: 'Bash', hooks: [own] })
    expect(plain.harness.captured.options!.hooks?.PostToolUse).toBeUndefined()
  })

  it('rides an idle session’s next message, which stays as typed, and counts when the CLI names it', async () => {
    const { harness, runner, events, play } = setup()
    runner.sendMessage('/context')
    runner.sendMessage('go on')
    runner.sendMessage('and this')
    await tick()
    const contents = harness.captured.inputs.map((input) => input.message.content)
    expect(contents).toEqual([
      '/context',
      expect.stringMatching(/^go on\n\n<context-notice from="workerdeck" level="caution">/),
      'and this',
    ])
    expect(typed(events)).toEqual(['/context', 'go on', 'and this'])
    expect(levels(events)).toEqual([])
    await play(assistant('m1', [{ type: 'text', text: 'ok' }], { user_message_uuid: harness.captured.inputs[1]!.uuid }))
    expect(levels(events)).toEqual(['caution'])
  })

  it('frees the notice of a send the CLI passed over', async () => {
    const { harness, runner, events, play } = setup()
    runner.sendMessage('one')
    runner.sendMessage('two')
    await tick()
    await play(assistant('m1', [{ type: 'text', text: 'ok' }], { user_message_uuid: harness.captured.inputs[1]!.uuid }))
    expect(levels(events)).toEqual([])
    runner.sendMessage('three')
    await tick()
    expect(JSON.stringify(harness.captured.inputs[2]!.message.content)).toContain('context-notice')
  })

  it('shares the last text block with the typed text beside an image, where the CLI expands a path', async () => {
    const { harness, runner } = setup()
    runner.sendMessage('@a.txt and this', [{ id: 'f1', bytes: 2, name: 'a.png', mediaType: 'image/png', data: 'aGk=' }])
    await tick()
    expect(harness.captured.inputs[0]!.message.content).toEqual([
      expect.objectContaining({ type: 'image' }),
      { type: 'text', text: expect.stringMatching(/^@a\.txt and this\n\n<context-notice /) },
    ])
  })

  it('counts a message interrupted before its first reply, and frees one that failed delivery', async () => {
    const interrupted = { subtype: 'error_during_execution', is_error: true }
    const turn = async (over: (uuid: string) => Record<string, unknown>) => {
      const { harness, runner, events, play } = setup()
      runner.sendMessage('zero')
      await tick()
      await play(assistant('m0', [], { user_message_uuid: 'another-send' }), status('running'))
      const uuid = harness.captured.inputs[0]!.uuid as string
      await play(result({ ...interrupted, ...over(uuid) }), status('idle'))
      runner.sendMessage('next')
      await tick()
      return { levels: levels(events), again: JSON.stringify(harness.captured.inputs[1]!.message.content).includes('context-notice') }
    }
    expect(await turn(() => ({}))).toEqual({ levels: ['caution'], again: false })
    expect(await turn((uuid) => ({ user_message_uuid: uuid, user_message_uuids: [uuid] }))).toEqual({ levels: ['caution'], again: false })
    expect(await turn((uuid) => ({ user_message_uuid: uuid }))).toEqual({ levels: [], again: true })
  })

  it('starts over on a compaction’s boundary only, and hands out no old reading until a new one arrives', async () => {
    const compacting = { type: 'system', subtype: 'status', status: 'compacting', uuid: 'c', session_id: 'sdk-1' } as unknown as SDKMessage
    const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'b', compact_metadata: { trigger: 'auto', pre_tokens: 1 } }
    const { runner, play } = setup()
    runner.carryContextNotice('caution')
    await play(compacting, result(), result())
    expect(runner.contextNoticeState()).toBe('caution')
    expect(runner.contextState()?.totalTokens).toBe(310_000)
    await play(compacting, { ...boundary, session_id: 'sdk-1' } as unknown as SDKMessage)
    expect(runner.contextNoticeState()).toBeUndefined()
    expect(runner.contextState()).toBeUndefined()
    expect(runner.info().contextUsage?.totalTokens).toBe(310_000)
  })

  it('drops a context reading asked for before a clear', async () => {
    const harness = fakeHarness({ contextUsage: {} })
    const answers: ((value: unknown) => void)[] = []
    const queryFn: SessionRunnerConfig['queryFn'] = (params) =>
      Object.assign(harness.queryFn(params), { getContextUsage: () => new Promise((resolve) => answers.push(resolve)) })
    const runner = new SessionRunner({ cwd: '/tmp/project', queryFn, contextNotices })
    void runner.start()
    await tick()
    harness.emit({ type: 'conversation_reset', new_conversation_id: 'sdk-2', uuid: 'x', session_id: 'sdk-1' } as unknown as SDKMessage)
    await tick()
    expect(answers).toHaveLength(2)
    answers[0]!({ categories: [], totalTokens: 600_000, maxTokens: 1_000_000, percentage: 60, model: 'm' })
    await tick()
    expect(runner.info().contextUsage).toBeUndefined()
  })
})

describe('codex', () => {
  const thread = { threadId: 'thread-1', turnId: 'turn-1' }

  async function setup(steer: () => unknown = () => ({ turnId: 'turn-1' })) {
    const peer = scriptedPeer()
    let index = 0
    peer.respond('turn/start', () => {
      const id = `turn-${++index}`
      peer.emit('turn/started', { threadId: 'thread-1', turn: { id, status: 'inProgress' } })
      return { turn: { id, status: 'inProgress' } }
    })
    peer.respond('turn/steer', steer)
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'first', connectFn: peer.connectFn, contextNotices })
    const events = watch(runner)
    void runner.start()
    const sent = (method: string) => peer.requests.filter((request) => request.method === method)
    await eventually(() => expect(sent('turn/start')).toHaveLength(1))
    const item = (phase: 'started' | 'completed' | 'updated', type: string, over = {}) =>
      peer.emit(`item/${phase}`, { ...thread, item: { id: `${type}-1`, type, command: 'ls', ...over } })
    const usage = (totalTokens: number) =>
      peer.emit('thread/tokenUsage/updated', { ...thread, tokenUsage: { last: { totalTokens }, modelContextWindow: 258_400 } })
    const complete = async (id = 'turn-1', status = 'completed') => {
      peer.emit('turn/completed', { threadId: 'thread-1', turn: { id, status } })
      await tick()
    }
    return { peer, runner, events, sent, item, usage, complete }
  }

  it('steers after a model step that called a tool, and counts when codex shows the input', async () => {
    const { peer, events, sent, item, usage, complete } = await setup()
    item('started', 'commandExecution')
    usage(230_000)
    usage(231_000)
    expect(sent('turn/steer')).toHaveLength(1)
    const input = (sent('turn/steer')[0]!.params as { input: { text: string }[] }).input
    expect(input).toEqual([{ type: 'text', text: expect.stringContaining('compacts this conversation by itself') }])
    await tick()
    expect(levels(events)).toEqual([])
    peer.emit('item/started', { ...thread, item: { id: 'u', type: 'userMessage', content: input } })
    peer.emit('item/completed', { ...thread, item: { id: 'u', type: 'userMessage', content: input } })
    expect(levels(events)).toEqual(['caution'])
    await complete()
    expect(levels(events)).toEqual(['caution'])
    expect(typed(events)).toEqual(['first'])
  })

  it('never steers after the turn’s last answer, not even with a command left running', async () => {
    const { runner, sent, item, usage, complete, events } = await setup()
    usage(100_000)
    item('started', 'commandExecution')
    item('started', 'agentMessage')
    item('updated', 'commandExecution')
    usage(230_000)
    await complete()
    expect(sent('turn/steer')).toHaveLength(0)
    expect(sent('turn/start')).toHaveLength(1)
    runner.sendMessage('next')
    await eventually(() => expect(sent('turn/start')).toHaveLength(2))
    expect(sent('turn/start')[1]!.params).toMatchObject({
      input: [
        { type: 'text', text: 'next' },
        { type: 'text', text: expect.stringContaining('<context-notice') },
      ],
    })
    await complete('turn-2')
    expect(levels(events)).toEqual(['caution'])
    expect(typed(events)).toEqual(['first', 'next'])
  })

  it('a refused steer starts no turn, is not tried again in that turn and waits for the next message', async () => {
    const { runner, sent, item, usage, complete, events } = await setup(() => {
      throw new JsonRpcError(-32600, 'not the active turn')
    })
    item('started', 'commandExecution')
    usage(230_000)
    await tick()
    item('started', 'mcpToolCall')
    usage(235_000)
    await complete()
    expect(sent('turn/steer')).toHaveLength(1)
    expect(sent('turn/start')).toHaveLength(1)
    expect(levels(events)).toEqual([])
    runner.sendMessage('next')
    await eventually(() => expect(sent('turn/start')).toHaveLength(2))
    expect(JSON.stringify(sent('turn/start')[1]!.params)).toContain('<context-notice')
  })

  it('an interrupted turn frees a steer codex never showed', async () => {
    const { runner, sent, item, usage, complete, events } = await setup()
    item('started', 'commandExecution')
    usage(230_000)
    await tick()
    await complete('turn-1', 'interrupted')
    expect(levels(events)).toEqual([])
    runner.sendMessage('next')
    await eventually(() => expect(JSON.stringify(sent('turn/start')[1]?.params)).toContain('<context-notice'))
  })

  it('a compaction in replayed history leaves a carried level alone', async () => {
    const peer = scriptedPeer()
    peer.respond('thread/read', () => ({ thread: { turns: [{ items: [{ id: 'c', type: 'contextCompaction' }] }] } }))
    const runner = new CodexRunner({ cwd: '/tmp', resume: 'thread-1', connectFn: peer.connectFn, contextNotices })
    const events = watch(runner)
    runner.carryContextNotice('caution')
    await runner.start()
    expect(ofType(events, 'context_compacted')).toHaveLength(1)
    expect(runner.contextNoticeState()).toBe('caution')
  })
})

describe('gemini', () => {
  async function setup() {
    const peer = scriptedPeer()
    const prompts: { text: string[]; finish: (response?: unknown) => void; fail: (error: Error) => void }[] = []
    peer.respond('session/new', () => ({ sessionId: 's1' }))
    peer.respond('session/prompt', (params) => {
      const text = (params as { prompt: { text: string }[] }).prompt.map((block) => block.text)
      return new Promise((resolve, reject) => {
        prompts.push({ text, finish: (response = { stopReason: 'end_turn' }) => resolve(response), fail: reject })
      })
    })
    const runner = new AcpRunner({
      cwd: '/tmp',
      dialect: GEMINI_DIALECT,
      childEnv: {},
      connectFn: peer.connectFn as never,
      contextNotices,
    })
    const events = watch(runner)
    runner.carryContext(usageEvent(510_000))
    await runner.start()
    const update = (body: Record<string, unknown>) => peer.emit('session/update', { sessionId: 's1', update: body })
    const say = () => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } })
    return { runner, events, prompts, say }
  }

  it('rides the next message and counts at the model’s first output', async () => {
    const { runner, events, prompts, say } = await setup()
    runner.sendMessage('go on')
    await eventually(() => expect(prompts).toHaveLength(1))
    expect(prompts[0]!.text).toEqual(['go on', expect.stringMatching(/^<context-notice from="workerdeck" level="critical">/)])
    expect(levels(events)).toEqual([])
    say()
    expect(levels(events)).toEqual(['critical'])
    prompts[0]!.finish()
    await eventually(() => expect(runner.status).toBe('idle'))
    expect(typed(events)).toEqual(['go on'])
    runner.close()
  })

  it('a failed prompt frees the notice for the next one', async () => {
    const { runner, events, prompts, say } = await setup()
    runner.sendMessage('one')
    await eventually(() => expect(prompts).toHaveLength(1))
    prompts[0]!.fail(new Error('boom'))
    await eventually(() => expect(runner.status).toBe('idle'))
    expect(levels(events)).toEqual([])
    runner.sendMessage('two')
    await eventually(() => expect(prompts).toHaveLength(2))
    expect(prompts[1]!.text).toHaveLength(2)
    say()
    expect(levels(events)).toEqual(['critical'])
    runner.close()
  })
})
