import { describe, expect, it, vi } from 'vitest'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { SessionEvent } from '@workerdeck/protocol'
import { SessionRunner, withPeerContext, type SessionRunnerConfig } from '../src/index.ts'
import { fakeHarness, tick, type HarnessCapabilities } from './helpers/claude-harness.ts'

const initMessage = {
  type: 'system',
  subtype: 'init',
  session_id: 'sdk-session-1',
  model: 'claude-test-1',
  cwd: '/tmp/project',
  tools: ['Bash', 'Read'],
  skills: ['verify-content'],
  slash_commands: ['/verify-content'],
  permissionMode: 'default',
  claude_code_version: '2.0.0',
  mcp_servers: [],
  apiKeySource: 'user',
  output_style: 'default',
  plugins: [],
  uuid: 'uuid-init',
} as unknown as SDKMessage

const assistantMessage = {
  type: 'assistant',
  message: {
    role: 'assistant',
    content: [{ type: 'text', text: 'hello from claude' }],
    model: 'claude-test-1',
    stop_reason: 'end_turn',
  },
  parent_tool_use_id: null,
  uuid: 'uuid-a1',
  session_id: 'sdk-session-1',
} as unknown as SDKMessage

const resultMessage = {
  type: 'result',
  subtype: 'success',
  duration_ms: 1200,
  duration_api_ms: 900,
  is_error: false,
  num_turns: 1,
  result: 'done',
  stop_reason: 'end_turn',
  total_cost_usd: 0.01,
  usage: {},
  modelUsage: {},
  permission_denials: [],
  uuid: 'uuid-r1',
  session_id: 'sdk-session-1',
} as unknown as SDKMessage

function makeRunner(overrides: Partial<SessionRunnerConfig> = {}, capabilities?: HarnessCapabilities) {
  const harness = fakeHarness(capabilities)
  const runner = new SessionRunner({
    cwd: '/tmp/project',
    queryFn: harness.queryFn,
    ...overrides,
  })
  const events: SessionEvent[] = []
  runner.subscribe((e) => events.push(e))
  return { harness, runner, events }
}

describe('SessionRunner', () => {
  it('never hands the gateway key to the Claude child, with or without a config env', async () => {
    const withEnv = makeRunner({ env: { PATH: '/usr/bin', WORKERDECK_AUTH_KEY: 'gateway-secret', WORKERDECK_TOKEN: 't' } })
    void withEnv.runner.start()
    await tick()
    expect(withEnv.harness.captured.options!.env).toEqual({ PATH: '/usr/bin' })
    vi.stubEnv('WORKERDECK_AUTH_KEY', 'gateway-secret')
    try {
      const inherited = makeRunner()
      void inherited.runner.start()
      await tick()
      expect(inherited.harness.captured.options!.env).not.toHaveProperty('WORKERDECK_AUTH_KEY')
      expect(inherited.harness.captured.options!.env!.PATH).toBe(process.env.PATH)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('emits system_init, transcript events, and status transitions', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    harness.emit(assistantMessage)
    harness.emit(resultMessage)
    await tick()

    const types = events.map((e) => e.type)
    expect(types).toEqual([
      'status_changed', // idle - no initial prompt, accepting input
      'system_init',
      'status_changed', // running
      'assistant_message',
      'turn_result',
      'status_changed', // idle
    ])
    expect(runner.status).toBe('idle')
    expect(runner.sdkSessionId).toBe('sdk-session-1')
    expect(runner.info().model).toBe('claude-test-1')
    expect(runner.apiKeySource).toBe('user')
    expect(runner.info().engineVersion).toBe('2.0.0')
    expect(events.every((e, i) => e.seq === i + 1)).toBe(true)
  })

  it('emits user_message events for sent input (the SDK does not echo them)', async () => {
    const { runner, events } = makeRunner({ prompt: 'first' })
    void runner.start()
    runner.sendMessage('second')
    await tick()

    const userEvents = events.filter((e): e is Extract<SessionEvent, { type: 'user_message' }> => e.type === 'user_message')
    expect(userEvents.map((e) => e.message.content)).toEqual(['first', 'second'])
    expect(userEvents.every((e) => typeof e.uuid === 'string' && e.uuid.length > 0)).toBe(true)
    expect(userEvents.every((e) => !e.synthetic && !e.replay)).toBe(true)
  })

  it('sends the initial prompt and queued user messages into the SDK input stream', async () => {
    const { harness, runner } = makeRunner({ prompt: '/verify-content 42' })
    void runner.start()
    runner.sendMessage('follow-up')
    await tick()

    expect(harness.captured.inputs.map((m) => m.message.content)).toEqual(['/verify-content 42', 'follow-up'])
  })

  it('promotes canUseTool into a pending approval and resolves an allow decision', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const resultPromise = harness.captured.options!.canUseTool!(
      'Bash',
      { command: 'ls' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-1', title: 'Run ls' },
    )
    expect(runner.status).toBe('awaiting_approval')
    const request = runner.pendingApprovals[0]!
    expect(request.toolName).toBe('Bash')
    expect(request.title).toBe('Run ls')

    const ok = runner.resolvePermission(request.id, {
      behavior: 'allow',
      updatedInput: { command: 'ls -la' },
    })
    expect(ok).toBe(true)
    await expect(resultPromise).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'ls -la' },
      toolUseID: 'tool-1',
    })
    expect(runner.status).toBe('running')

    const resolved = events.find((e) => e.type === 'permission_resolved')
    expect(resolved).toMatchObject({ requestId: request.id, behavior: 'allow', resolvedBy: 'client' })
  })

  it('allow without updatedInput echoes the original input (SDK requires a record)', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const resultPromise = harness.captured.options!.canUseTool!(
      'Write',
      { file_path: '/tmp/x.txt', content: 'hi' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-2' },
    )
    await tick()
    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'allow' })
    await expect(resultPromise).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { file_path: '/tmp/x.txt', content: 'hi' },
      toolUseID: 'tool-2',
    })
  })

  it('leaves an approval pending forever when no timeout is configured', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    let settled = false
    void harness.captured.options!.canUseTool!(
      'Write',
      { file_path: '/tmp/x' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-2' },
    ).then(() => {
      settled = true
    })
    await tick()
    expect(runner.pendingApprovals[0]!.expiresAt).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(settled).toBe(false)
    expect(events.find((e) => e.type === 'permission_resolved')).toBeUndefined()
  })

  it("a session's approvalTimeoutMs of null opts out of the gateway default", async () => {
    const { harness, runner } = makeRunner({ approvalTimeoutMs: null, defaultApprovalTimeoutMs: 20 })
    void runner.start()
    harness.emit(initMessage)
    await tick()

    void harness.captured.options!.canUseTool!(
      'Write',
      { file_path: '/tmp/x' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-2' },
    )
    await tick()
    expect(runner.pendingApprovals[0]!.expiresAt).toBeUndefined()
  })

  it("denies on timeout, on the gateway's default when the session names none", async () => {
    const { harness, runner, events } = makeRunner({ defaultApprovalTimeoutMs: 20 })
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const resultPromise = harness.captured.options!.canUseTool!(
      'Write',
      { file_path: '/tmp/x' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-2' },
    )
    const result = await resultPromise
    expect(result?.behavior).toBe('deny')
    const resolved = events.find((e) => e.type === 'permission_resolved')
    expect(resolved).toMatchObject({ behavior: 'deny', resolvedBy: 'timeout' })
    expect(runner.resolvePermission('unknown', { behavior: 'allow' })).toBe(false)
  })

  const questionInput = {
    questions: [
      {
        question: 'Which library should we use?',
        header: 'Library',
        multiSelect: false,
        options: [
          { label: 'Zod (Recommended)', description: 'battle-tested' },
          { label: 'Valibot', description: 'smaller bundle' },
        ],
      },
      {
        question: 'Which features do you want?',
        header: 'Features',
        multiSelect: true,
        options: [
          { label: 'Parsing', description: '' },
          { label: 'Codegen', description: '' },
        ],
      },
    ],
  }

  it("questionBehavior 'auto' answers AskUserQuestion with each question's first option", async () => {
    const { harness, runner, events } = makeRunner({ questionBehavior: 'auto' })
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const result = await harness.captured.options!.canUseTool!('AskUserQuestion', questionInput, {
      signal: new AbortController().signal,
      requestId: 'creq-1',
      toolUseID: 'q-1',
    })
    expect(result).toEqual({
      behavior: 'allow',
      updatedInput: {
        ...questionInput,
        answers: {
          'Which library should we use?': 'Zod (Recommended)',
          'Which features do you want?': 'Parsing',
        },
      },
      toolUseID: 'q-1',
    })
    expect(runner.pendingApprovals).toHaveLength(0)
    expect(runner.status).not.toBe('awaiting_approval')
    expect(events.find((e) => e.type === 'permission_requested')).toMatchObject({
      request: { toolName: 'AskUserQuestion' },
    })
    expect(events.find((e) => e.type === 'permission_resolved')).toMatchObject({
      behavior: 'allow',
      resolvedBy: 'policy',
    })
  })

  it("questionBehavior 'deny' refuses AskUserQuestion but still promotes other tools", async () => {
    const { harness, runner, events } = makeRunner({ questionBehavior: 'deny' })
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const result = await harness.captured.options!.canUseTool!('AskUserQuestion', questionInput, {
      signal: new AbortController().signal,
      requestId: 'creq-1',
      toolUseID: 'q-2',
    })
    expect(result).toMatchObject({ behavior: 'deny', toolUseID: 'q-2' })
    expect((result as { message: string }).message).toMatch(/questions are disabled/)
    expect(events.find((e) => e.type === 'permission_resolved')).toMatchObject({
      behavior: 'deny',
      resolvedBy: 'policy',
    })

    void harness.captured.options!.canUseTool!(
      'Bash',
      { command: 'ls' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-3' },
    )
    await tick()
    expect(runner.pendingApprovals).toHaveLength(1)
  })

  it("questionBehavior 'ask' (default) leaves AskUserQuestion pending for the client", async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const resultPromise = harness.captured.options!.canUseTool!('AskUserQuestion', questionInput, {
      signal: new AbortController().signal,
      requestId: 'creq-1',
      toolUseID: 'q-3',
    })
    await tick()
    expect(runner.pendingApprovals).toHaveLength(1)

    expect(runner.info()).toMatchObject({ pendingPermissionCount: 1, pendingQuestionCount: 1 })
    const answers = { 'Which library should we use?': 'Valibot' }
    runner.resolvePermission(runner.pendingApprovals[0]!.id, {
      behavior: 'allow',
      updatedInput: { ...questionInput, answers },
    })
    await expect(resultPromise).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { ...questionInput, answers },
      toolUseID: 'q-3',
    })
    expect(runner.info().pendingQuestionCount).toBeUndefined()
  })

  it('setModel switches the model and emits model_changed', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    await runner.setModel('claude-opus-4-8')
    expect(harness.setModel).toHaveBeenCalledWith('claude-opus-4-8')
    expect(runner.info().model).toBe('claude-opus-4-8')
    expect(events.at(-1)).toMatchObject({ type: 'model_changed', model: 'claude-opus-4-8' })
  })

  it('setPermissionMode switches the mode and emits permission_mode_changed', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    await runner.setPermissionMode('acceptEdits')
    expect(harness.setPermissionMode).toHaveBeenCalledWith('acceptEdits')
    expect(runner.info().permissionMode).toBe('acceptEdits')
    expect(events.at(-1)).toMatchObject({ type: 'permission_mode_changed', mode: 'acceptEdits' })
  })

  it('polls context usage after each turn and emits context_usage', async () => {
    const { harness, runner, events } = makeRunner(
      {},
      {
        contextUsage: {
          categories: [
            { name: 'System prompt', tokens: 3000, color: '#888', isDeferred: false },
            { name: 'Messages', tokens: 39_000, color: '#0aa' },
          ],
          totalTokens: 42_000,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          percentage: 21,
          gridRows: [],
          model: 'claude-test-1',
          memoryFiles: [],
          mcpTools: [],
          agents: [],
        },
      },
    )
    void runner.start()
    harness.emit(initMessage)
    harness.emit(resultMessage)
    await tick()
    await tick()

    const usage = events.find((e) => e.type === 'context_usage')
    expect(usage).toMatchObject({
      usage: {
        categories: [
          { name: 'System prompt', tokens: 3000, color: '#888' },
          { name: 'Messages', tokens: 39_000, color: '#0aa' },
        ],
        totalTokens: 42_000,
        maxTokens: 200_000,
        percentage: 21,
        model: 'claude-test-1',
      },
    })
    expect((usage as { usage: Record<string, unknown> }).usage.gridRows).toBeUndefined()
    expect((usage as { usage: { categories: Array<Record<string, unknown>> } }).usage.categories[0]!.isDeferred).toBeUndefined()
  })

  it('estimates context from each top-level assistant message mid-turn, and the turn-end reading replaces it', async () => {
    const exact = {
      categories: [{ name: 'Messages', tokens: 60_500, color: '#0aa' }],
      totalTokens: 60_500,
      maxTokens: 200_000,
      percentage: 30.25,
      model: 'claude-test-1',
    }
    const opening = {
      ...exact,
      categories: [
        { id: 'system_prompt', name: 'System prompt', tokens: 3000, color: '#888' },
        { id: 'messages', name: 'Messages', tokens: 39_000, color: '#0aa' },
        { id: 'free_space', name: 'Free space', tokens: 158_000, color: '#ccc' },
      ],
      totalTokens: 42_000,
      percentage: 21,
    }
    const capabilities: HarnessCapabilities = { contextUsage: opening }
    const { harness, runner, events } = makeRunner({}, capabilities)
    void runner.start()
    harness.emit(initMessage)
    await tick()
    await tick()

    const withUsage = (uuid: string, usage: Record<string, number>, parent: string | null = null) =>
      ({
        ...(assistantMessage as object),
        uuid,
        parent_tool_use_id: parent,
        message: { ...(assistantMessage as { message: object }).message, id: uuid, usage },
      }) as unknown as SDKMessage
    harness.emit(
      withUsage('a1', { input_tokens: 10, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 2000, output_tokens: 500 }),
    )
    harness.emit(withUsage('a2', { input_tokens: 1, cache_read_input_tokens: 90_000, output_tokens: 10 }, 'task-1'))
    await tick()

    const readings = () => events.filter((e) => e.type === 'context_usage').map((e) => (e as { usage: { totalTokens: number } }).usage)
    expect(readings().at(-1)).toEqual({
      categories: [
        { name: 'System prompt', tokens: 3000, color: '#888' },
        { name: 'Messages', tokens: 49_510, color: '#0aa' },
        { name: 'Free space', tokens: 147_490, color: '#ccc' },
      ],
      totalTokens: 52_510,
      maxTokens: 200_000,
      percentage: 26.255,
      model: 'claude-test-1',
    })

    capabilities.contextUsage = exact
    harness.emit(resultMessage)
    await tick()
    await tick()

    expect(readings().at(-1)).toMatchObject({ totalTokens: 60_500, categories: [{ name: 'Messages', tokens: 60_500 }] })
  })

  it('promotes rate_limit_event messages to first-class rate_limit events', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    harness.emit({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed',
        rateLimitType: 'five_hour',
        utilization: 0.3,
        resetsAt: 1_800_000_000,
        isUsingOverage: false,
        overageStatus: 'allowed',
      },
      uuid: 'uuid-rl1',
      session_id: 'sdk-session-1',
    } as unknown as SDKMessage)
    await tick()

    const rateLimit = events.find((e) => e.type === 'rate_limit')
    expect(rateLimit).toMatchObject({
      info: {
        status: 'allowed',
        rateLimitType: 'five_hour',
        utilization: 30,
        resetsAt: 1_800_000_000,
        isUsingOverage: false,
      },
    })
    expect((rateLimit as { info: Record<string, unknown> }).info.overageStatus).toBeUndefined()
    expect(events.some((e) => e.type === 'sdk_event')).toBe(false)
  })

  it('reports every pushed window as a percent, naming the overage-included bucket Fable', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    harness.emit({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed_warning',
        resetsAt: 1_797_739_200,
        rateLimitType: 'seven_day',
        utilization: 0.93,
        isUsingOverage: false,
        unifiedWindows: {
          seven_day: { utilization: 0.93, resetsAt: 1_797_739_200, status: 'allowed_warning' },
          seven_day_overage_included: { utilization: 0.76, resetsAt: 1_797_739_200, status: 'allowed_warning' },
        },
      },
      uuid: 'uuid-rl-fable',
      session_id: 'sdk-session-1',
    } as unknown as SDKMessage)
    await tick()
    expect(events.filter((e) => e.type === 'rate_limit').map((e) => e.info)).toEqual([
      { status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 93, resetsAt: 1_797_739_200, isUsingOverage: false },
      { status: 'allowed_warning', rateLimitType: 'seven_day_fable', utilization: 76, resetsAt: 1_797_739_200 },
    ])
  })

  it('keeps a weekly push without utilization when the profile cannot poll usage', async () => {
    const { harness, runner, events } = makeRunner({}, { usage: { rate_limits_available: false, rate_limits: null } })
    void runner.start()
    harness.emit(initMessage)
    harness.emit({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', resetsAt: 1_800_000_000 },
      uuid: 'uuid-weekly',
      session_id: 'sdk-session-1',
    } as unknown as SDKMessage)
    await tick()
    await runner.refreshUsage(0)
    const limits = events.filter((event) => event.type === 'rate_limit')
    expect(limits).toMatchObject([{ info: { status: 'allowed', rateLimitType: 'seven_day', resetsAt: 1_800_000_000 } }])
    expect(limits[0]!.info.utilization).toBeUndefined()
  })

  it('keeps a pushed rejection when a poll returns only the same weekly reset', async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600
    const seven_day = { utilization: null, resets_at: new Date(resetsAt * 1000).toISOString() }
    const { harness, runner, events } = makeRunner({}, { usage: { rate_limits_available: true, rate_limits: { seven_day } } })
    void runner.start()
    harness.emit(initMessage)
    await tick()
    harness.emit({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt },
      uuid: 'uuid-blocked',
      session_id: 'sdk-session-1',
    } as unknown as SDKMessage)
    await tick()
    await runner.refreshUsage(0)
    const latest = () => events.filter((event) => event.type === 'rate_limit').at(-1)?.info
    expect(latest()).toMatchObject({ status: 'rejected', resetsAt })
    seven_day.resets_at = new Date((resetsAt + 604800) * 1000).toISOString()
    await runner.refreshUsage(0)
    expect(latest()).toMatchObject({ status: 'unknown', resetsAt: resetsAt + 604800 })
  })

  it('polls the plan usage, naming the plan once and re-reporting the windows', async () => {
    const { harness, runner, events } = makeRunner(
      {},
      {
        usage: {
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 6, resets_at: '2026-08-05T11:00:00Z' } },
        },
      },
    )
    void runner.start()
    harness.emit(initMessage)
    harness.emit(resultMessage)
    await tick()
    harness.emit(resultMessage)
    await tick()

    expect(events.filter((e) => e.type === 'plan_info')).toEqual([expect.objectContaining({ type: 'plan_info', subscriptionType: 'max' })])
    expect(events.filter((e) => e.type === 'rate_limit').length).toBeGreaterThan(1)
    expect(events.find((e) => e.type === 'rate_limit')).toMatchObject({
      info: { rateLimitType: 'five_hour', utilization: 6, status: 'allowed' },
    })
  })

  it('refreshes the rate-limit windows on demand, and not twice within the throttle', async () => {
    const { harness, runner, events } = makeRunner(
      {},
      {
        usage: {
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: { seven_day: { utilization: 92, resets_at: '2026-09-20T12:00:00Z' } },
        },
      },
    )
    void runner.start()
    harness.emit(initMessage)
    await tick()
    const afterInit = events.filter((e) => e.type === 'rate_limit').length
    expect(afterInit).toBeGreaterThan(0)

    // The init poll is recent, so an attach arriving behind it must not ask the CLI again.
    await runner.refreshUsage()
    await tick()
    expect(events.filter((e) => e.type === 'rate_limit').length).toBe(afterInit)

    // A reading old enough to be worth replacing is exactly what an attach is for: an idle session's last one can
    // be days old, and before this there was no way to ask for a newer one.
    await runner.refreshUsage(0)
    await tick()
    expect(events.filter((e) => e.type === 'rate_limit').length).toBeGreaterThan(afterInit)
  })

  it('emits capabilities after init when the query reports models/commands', async () => {
    const { harness, runner, events } = makeRunner(
      { prompt: 'hi' },
      {
        models: [{ value: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'Most capable' }],
        commands: [{ name: 'compact', description: 'Compact the conversation', argumentHint: '' }],
      },
    )
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const capabilities = events.find((e) => e.type === 'capabilities')
    expect(capabilities).toMatchObject({
      models: [{ value: 'claude-opus-4-8', displayName: 'Opus 4.8' }],
      commands: [{ name: 'compact' }],
    })
  })

  it('fetches capabilities eagerly for promptless sessions, emitting only once', async () => {
    const { harness, runner, events } = makeRunner(
      {},
      {
        models: [{ value: 'default', displayName: 'Default (recommended)', description: 'Opus' }],
        commands: [{ name: 'compact', description: '', argumentHint: '' }],
      },
    )
    void runner.start()
    await tick()

    expect(events.some((e) => e.type === 'capabilities')).toBe(true)
    expect(events.some((e) => e.type === 'system_init')).toBe(false)

    harness.emit(initMessage)
    await tick()
    expect(events.filter((e) => e.type === 'capabilities')).toHaveLength(1)
  })

  it('re-emits capabilities on a commands_changed push, keeping the fetched models', async () => {
    const { harness, runner, events } = makeRunner(
      { prompt: 'hi' },
      {
        models: [{ value: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'Most capable' }],
        commands: [{ name: 'compact', description: 'Compact the conversation', argumentHint: '' }],
      },
    )
    void runner.start()
    harness.emit(initMessage)
    await tick()

    harness.emit({
      type: 'system',
      subtype: 'commands_changed',
      session_id: 'sdk-session-1',
      uuid: 'uuid-cc',
      commands: [
        { name: 'compact', description: 'Compact the conversation', argumentHint: '' },
        { name: 'pdf', description: 'Inspect a PDF', argumentHint: '<file>' },
      ],
    } as unknown as SDKMessage)
    await tick()

    const emitted = events.filter((e) => e.type === 'capabilities')
    expect(emitted).toHaveLength(2)
    expect(emitted.at(-1)).toMatchObject({
      commands: [{ name: 'compact' }, { name: 'pdf', argumentHint: '<file>' }],
      models: [{ value: 'claude-opus-4-8' }],
    })
  })

  it('ignores a commands_changed push that arrives before the first fetch resolves', async () => {
    const { harness, runner, events } = makeRunner({ prompt: 'hi' })
    void runner.start()
    harness.emit({
      type: 'system',
      subtype: 'commands_changed',
      session_id: 'sdk-session-1',
      uuid: 'uuid-cc',
      commands: [{ name: 'pdf', description: 'Inspect a PDF', argumentHint: '' }],
    } as unknown as SDKMessage)
    await tick()

    // supportedCommands() tracks the latest push, so the fetch returns this list anyway; re-emitting
    // here would ship an empty model list to every client.
    expect(events.filter((e) => e.type === 'capabilities')).toHaveLength(0)
  })

  it('replays events from a given seq on subscribe', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    harness.emit(assistantMessage)
    await tick()

    const replayed: SessionEvent[] = []
    runner.subscribe((e) => replayed.push(e), 3)
    expect(replayed.map((e) => e.seq)).toEqual([4])

    harness.emit(resultMessage)
    await tick()
    expect(replayed.map((e) => e.type)).toEqual(['assistant_message', 'turn_result', 'status_changed'])
  })

  it('a coalesced replay drops the stream deltas the reducer discards, and the ones a complete message repeats', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    const partial = (delta: Record<string, unknown>) =>
      ({
        type: 'stream_event',
        uuid: 'u',
        session_id: 's',
        parent_tool_use_id: null,
        event: delta,
      }) as never
    harness.emit(partial({ type: 'message_start' }))
    harness.emit(partial({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hm' } }))
    harness.emit(partial({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"a":1}' } }))
    harness.emit(partial({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } }))
    harness.emit(partial({ type: 'content_block_stop' }))
    await tick()

    const deltas = (list: SessionEvent[]) => list.filter((e) => e.type === 'stream_delta')
    const midStream: SessionEvent[] = []
    runner.subscribe((e) => midStream.push(e), 0, { coalesceReplay: true })
    expect(deltas(midStream).map((e) => e.type === 'stream_delta' && (e.event as { delta?: { type?: string } }).delta?.type)).toEqual([
      'thinking_delta',
      'text_delta',
      undefined,
    ])

    harness.emit(assistantMessage)
    await tick()
    const full: SessionEvent[] = []
    runner.subscribe((e) => full.push(e))
    const thin: SessionEvent[] = []
    runner.subscribe((e) => thin.push(e), 0, { coalesceReplay: true })
    expect(deltas(full)).toHaveLength(5)
    expect(deltas(thin)).toHaveLength(0)
    expect(thin.at(-1)?.seq).toBe(full.at(-1)?.seq)
  })

  it('close() denies pending approvals, closes the query, and goes terminal', async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    const resultPromise = harness.captured.options!.canUseTool!(
      'Bash',
      { command: 'rm -rf /' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-3' },
    )
    runner.close()
    const result = await resultPromise
    expect(result?.behavior).toBe('deny')
    expect(runner.status).toBe('closed')
    expect(events.at(-1)!.type).toBe('status_changed')
    expect(events.some((e) => e.type === 'session_closed')).toBe(true)
    expect(() => runner.sendMessage('nope')).toThrow()
  })

  it('surfaces query failures as session_error + failed status', async () => {
    const runner = new SessionRunner({
      cwd: '/tmp/project',
      queryFn: () => {
        throw new Error('spawn failed')
      },
    })
    const events: SessionEvent[] = []
    runner.subscribe((e) => events.push(e))
    await runner.start()
    expect(events.some((e) => e.type === 'session_error')).toBe(true)
    expect(runner.status).toBe('failed')
  })

  it('tracks cost/turn rollups and title on info()', async () => {
    const { harness, runner } = makeRunner({ prompt: 'do the thing' })
    void runner.start()
    harness.emit(initMessage)
    harness.emit(resultMessage)
    await tick()

    const info = runner.info()
    expect(info.title).toBe('do the thing')
    expect(info.totalCostUsd).toBe(0.01)
    expect(info.numTurns).toBe(1)
    expect(info.lastActivityAt).toBeGreaterThan(0)

    const { runner: named } = makeRunner({ prompt: 'p', meta: { title: 'My session' } })
    expect(named.info().title).toBe('My session')
  })

  describe("the CLI's own session title", () => {
    const sessionInfo = (info: Record<string, unknown>) =>
      vi.fn(async () => ({ sessionId: 'sdk-session-1', lastModified: 0, ...info }) as never)

    it('adopts the generated summary, and prefers a /rename over it', async () => {
      const sessionInfoFn = sessionInfo({
        summary: 'Fixing the scrubber lane',
        firstPrompt: 'the right lane mark never grows, have a look',
      })
      const { harness, runner } = makeRunner({
        prompt: 'the right lane mark never grows, have a look',
        sessionInfoFn,
      })
      void runner.start()
      harness.emit(initMessage)
      await tick()
      expect(runner.info().title).toBe('Fixing the scrubber lane')
      expect(sessionInfoFn).toHaveBeenCalledWith('sdk-session-1', { dir: '/tmp/project' })

      const renamed = makeRunner({
        prompt: 'p',
        sessionInfoFn: sessionInfo({ summary: 'Generated', customTitle: 'What I called it' }),
      })
      void renamed.runner.start()
      renamed.harness.emit(initMessage)
      await tick()
      expect(renamed.runner.info().title).toBe('What I called it')
    })

    it('leaves a summary that is just the first prompt to the prompt fallback', async () => {
      const { harness, runner } = makeRunner({
        prompt: 'do the thing',
        sessionInfoFn: sessionInfo({ summary: 'do the thing', firstPrompt: 'do the thing' }),
      })
      void runner.start()
      harness.emit(initMessage)
      await tick()
      expect(runner.info().title).toBe('do the thing')
    })

    it('never reads it while the host has named the session', async () => {
      const sessionInfoFn = sessionInfo({ summary: 'Generated', firstPrompt: 'p' })
      const { harness, runner } = makeRunner({
        prompt: 'p',
        meta: { title: 'My session' },
        sessionInfoFn,
      })
      void runner.start()
      harness.emit(initMessage)
      harness.emit(resultMessage)
      await tick()
      expect(sessionInfoFn).not.toHaveBeenCalled()
      expect(runner.info().title).toBe('My session')

      runner.setTitle(undefined)
      harness.emit(resultMessage)
      await tick()
      expect(runner.info().title).toBe('Generated')
    })

    it('shows a woken session under its last title until the engine names it, before any turn', async () => {
      const sessionInfoFn = sessionInfo({ summary: 'Fixing the scrubber lane' })
      const { runner } = makeRunner({
        resume: 'sdk-session-1',
        backfillHistory: false,
        fallbackTitle: 'the right lane mark never grows…',
        sessionInfoFn,
      })
      expect(runner.info().title).toBe('the right lane mark never grows…')
      void runner.start()
      await tick()
      expect(sessionInfoFn).toHaveBeenCalledWith('sdk-session-1', { dir: '/tmp/project' })
      expect(runner.info().title).toBe('Fixing the scrubber lane')
    })
  })

  it('backfills resumed-session history as replay events before live events', async () => {
    const history = [
      {
        type: 'user' as const,
        uuid: 'uuid-h1',
        session_id: 'sdk-session-1',
        message: { role: 'user', content: 'earlier prompt' },
        parent_tool_use_id: null,
        parent_agent_id: null,
      },
      {
        type: 'assistant' as const,
        uuid: 'uuid-h2',
        session_id: 'sdk-session-1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'earlier reply' }] },
        parent_tool_use_id: null,
        parent_agent_id: null,
      },
      {
        type: 'system' as const,
        uuid: 'uuid-h3',
        session_id: 'sdk-session-1',
        message: {},
        parent_tool_use_id: null,
        parent_agent_id: null,
      },
    ]
    const historyFn = vi.fn(async () => history)
    const { harness, runner, events } = makeRunner({ resume: 'sdk-session-1', historyFn })
    void runner.start()
    await tick()
    harness.emit(initMessage)
    await tick()

    expect(historyFn).toHaveBeenCalledWith('sdk-session-1', { dir: '/tmp/project' })
    const types = events.map((e) => e.type)
    expect(types.slice(0, 2)).toEqual(['user_message', 'assistant_message'])
    expect(types).toContain('system_init')
    const replayUser = events[0] as Extract<SessionEvent, { type: 'user_message' }>
    expect(replayUser.replay).toBe(true)
    expect(replayUser.uuid).toBe('uuid-h1')
    const replayAssistant = events[1] as Extract<SessionEvent, { type: 'assistant_message' }>
    expect(replayAssistant.replay).toBe(true)
    expect(events).toHaveLength(events.filter((e) => e.type !== 'sdk_event').length)
  })

  it('backfilled() settles once the history is in the log, without waiting for the CLI', async () => {
    const history = [
      {
        type: 'user' as const,
        uuid: 'uuid-h1',
        session_id: 'sdk-session-1',
        message: { role: 'user', content: 'earlier question' },
        parent_tool_use_id: null,
        parent_agent_id: null,
      },
    ]
    const { runner, events } = makeRunner({ resume: 'sdk-session-1', historyFn: vi.fn(async () => history) })
    void runner.start()
    await runner.backfilled()

    expect(events[0]?.type).toBe('user_message')
    expect(events.some((e) => e.type === 'system_init')).toBe(false)
  })

  it("stamps the harness's own wrapper messages synthetic on backfill", async () => {
    const entry = (uuid: string, content: unknown) => ({
      type: 'user' as const,
      uuid,
      session_id: 'sdk-session-1',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      parent_agent_id: null,
    })
    const history = [
      entry('h-task', '<task-notification>\n<task-id>abc</task-id>\n</task-notification>'),
      entry('h-caveat', '<local-command-caveat>Caveat: the messages below…</local-command-caveat>'),
      // Not synthetic: rendered as the command line a person ran.
      entry('h-command', '<command-name>/wrapup</command-name><command-args>ship it</command-args>'),
      // Not synthetic either: rendered as a notice row.
      entry('h-stdout', '<local-command-stdout>Set model to Fable 5</local-command-stdout>'),
      entry('h-typed', [{ type: 'text', text: 'a real prompt' }]),
    ]
    const { harness, runner, events } = makeRunner({
      resume: 'sdk-session-1',
      historyFn: vi.fn(async () => history),
    })
    void runner.start()
    await tick()
    harness.emit(initMessage)
    await tick()

    const byUuid = new Map(
      events
        .filter((e): e is Extract<SessionEvent, { type: 'user_message' }> => e.type === 'user_message')
        .map((e) => [e.uuid, e.synthetic]),
    )
    expect(byUuid.get('h-task')).toBe(true)
    expect(byUuid.get('h-caveat')).toBe(true)
    expect(byUuid.get('h-command')).toBeUndefined()
    expect(byUuid.get('h-stdout')).toBeUndefined()
    expect(byUuid.get('h-typed')).toBeUndefined()
  })

  it("restores a peer's origin on backfill and drops a person's mentions block", async () => {
    const origin = { kind: 'peer' as const, sessionId: 'peer-1', hostId: 'mini', name: 'Astra', engine: 'codex' as const }
    const mention = { typed: 'Astra', id: 'peer-1', status: 'idle' as const, cwd: '/work' }
    const entry = (uuid: string, content: unknown) => ({
      type: 'user' as const,
      uuid,
      session_id: 'sdk-session-1',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      parent_agent_id: null,
    })
    const history = [
      entry('h-peer', withPeerContext('please review', { origin })),
      entry('h-mention', [
        { type: 'text', text: withPeerContext('ask #Astra', { mentions: [mention] }) },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } },
      ]),
    ]
    const { harness, runner, events } = makeRunner({ resume: 'sdk-session-1', historyFn: vi.fn(async () => history) })
    void runner.start()
    await tick()
    harness.emit(initMessage)
    await tick()

    const users = events.filter((e): e is Extract<SessionEvent, { type: 'user_message' }> => e.type === 'user_message')
    expect(users[0]!.message.content).toBe('please review')
    expect(users[0]!.origin).toEqual(origin)
    expect((users[1]!.message.content as Array<{ type: string; text?: string }>)[0]).toEqual({ type: 'text', text: 'ask #Astra' })
    expect(users[1]!.origin).toBeUndefined()
  })

  it("restores a person's author on backfill and gives unwrapped prompts the first author", async () => {
    const toby = { name: 'Toby', login: 'toby@example.com' }
    const ruli = { name: 'Ruli', login: 'ruli@example.com' }
    const entry = (uuid: string, content: unknown) => ({
      type: 'user' as const,
      uuid,
      session_id: 'sdk-session-1',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      parent_agent_id: null,
    })
    const history = [
      entry('h-first', 'start here'),
      entry('h-result', [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
      entry('h-command', '/compact'),
      entry('h-ruli', withPeerContext('my turn', { author: ruli, attribution: { framing: 'Toby' } })),
    ]
    const { harness, runner, events } = makeRunner({ resume: 'sdk-session-1', firstAuthor: toby, historyFn: vi.fn(async () => history) })
    void runner.start()
    await tick()
    harness.emit(initMessage)
    await tick()

    const authors = new Map(
      events.filter((e): e is Extract<SessionEvent, { type: 'user_message' }> => e.type === 'user_message').map((e) => [e.uuid, e.author]),
    )
    expect(authors.get('h-first')).toEqual(toby)
    expect(authors.get('h-result')).toBeUndefined()
    expect(authors.get('h-command')).toBeUndefined()
    expect(authors.get('h-ruli')).toEqual(ruli)
    const ruliRow = events.find((e) => e.type === 'user_message' && e.uuid === 'h-ruli') as Extract<SessionEvent, { type: 'user_message' }>
    expect(ruliRow.message.content).toBe('my turn')
  })

  it("sends a person's envelope to the model and echoes the bare text with its author", async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()
    const ruli = { name: 'Ruli' }
    runner.sendMessage('hello all', undefined, { author: ruli, attribution: { framing: 'Toby' } })
    runner.sendMessage('/compact', undefined, { author: ruli })
    await tick()

    const inputs = harness.captured.inputs.map((m) => m.message.content as string)
    expect(inputs[0]).toMatch(/^<from name="Ruli">\nhello all\n<\/from>\n\nAnother person/)
    expect(inputs[1]).toBe('/compact')
    const echoes = events.filter((e): e is Extract<SessionEvent, { type: 'user_message' }> => e.type === 'user_message')
    expect(echoes.map((e) => [e.message.content, e.author])).toEqual([
      ['hello all', ruli],
      ['/compact', ruli],
    ])
  })

  it("names a person's approval on permission_resolved and keeps the author away from the engine", async () => {
    const { harness, runner, events } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()
    const resultPromise = harness.captured.options!.canUseTool!(
      'Bash',
      { command: 'ls' },
      { signal: new AbortController().signal, requestId: 'creq-1', toolUseID: 'tool-1' },
    )
    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'allow', author: { name: 'Ruli' } })
    await expect(resultPromise).resolves.toEqual({ behavior: 'allow', updatedInput: { command: 'ls' }, toolUseID: 'tool-1' })
    expect(events.find((e) => e.type === 'permission_resolved')).toMatchObject({ resolvedBy: 'client', author: { name: 'Ruli' } })
  })

  it('resume without history and historyFn failures are non-fatal', async () => {
    const historyFn = vi.fn(async () => {
      throw new Error('no transcript')
    })
    const { harness, runner, events } = makeRunner({ resume: 'sdk-session-x', historyFn })
    void runner.start()
    await tick()
    harness.emit(initMessage)
    await tick()
    expect(events.map((e) => e.type)).toContain('system_init')
    expect(runner.status).toBe('running')
  })

  describe('conversation_reset (/clear, plan-mode exit)', () => {
    const resetMessage = {
      type: 'conversation_reset',
      new_conversation_id: 'sdk-session-2',
      uuid: 'uuid-reset',
      session_id: 'sdk-session-1',
    } as unknown as SDKMessage

    it('emits the event, adopts the new conversation id, and keeps activityCount monotonic', async () => {
      const { harness, runner, events } = makeRunner()
      void runner.start()
      harness.emit(initMessage)
      harness.emit(assistantMessage)
      harness.emit(resultMessage)
      await tick()
      const activityBefore = runner.info().activityCount

      harness.emit(resetMessage)
      await tick()

      const reset = events.find((e): e is Extract<SessionEvent, { type: 'conversation_reset' }> => e.type === 'conversation_reset')
      expect(reset?.sdkSessionId).toBe('sdk-session-2')
      expect(runner.sdkSessionId).toBe('sdk-session-2')
      expect(runner.info().activityCount).toBe(activityBefore)
    })

    it('counts on top of the base a later conversation of the same session is built with', async () => {
      const { harness, runner } = makeRunner({ counterBase: { activity: 400, prose: 100 } })
      expect(runner.info()).toMatchObject({ activityCount: 400, proseCount: 100 })
      void runner.start()
      harness.emit(initMessage)
      harness.emit(assistantMessage)
      harness.emit(resultMessage)
      await tick()
      const info = runner.info()
      expect(info.activityCount).toBeGreaterThan(400)
      expect(info.proseCount).toBe(101)
    })

    it('replays no pre-reset content to a fresh attach, but every state-bearing event', async () => {
      const { harness, runner } = makeRunner({}, { models: [{ value: 'opus', displayName: 'Opus', description: '' }], commands: [] })
      void runner.start()
      await tick() // promptless: capabilities fetched eagerly
      harness.emit(initMessage)
      harness.emit(assistantMessage)
      harness.emit(resultMessage)
      harness.emit(resetMessage)
      harness.emit({ ...assistantMessage, uuid: 'uuid-a2' } as unknown as SDKMessage)
      await tick()

      const replayed: SessionEvent[] = []
      runner.subscribe((e) => replayed.push(e))
      const types = replayed.map((e) => e.type)
      expect(types.filter((t) => t === 'assistant_message')).toHaveLength(1)
      expect(types).not.toContain('turn_result')
      expect(types).toContain('system_init')
      expect(types).toContain('capabilities')
      expect(types).toContain('status_changed')
      expect(types).toContain('conversation_reset')
      const assistant = replayed.find((e): e is Extract<SessionEvent, { type: 'assistant_message' }> => e.type === 'assistant_message')
      expect(assistant?.uuid).toBe('uuid-a2')
    })

    it('still replays the reset to a reconnecting client holding pre-reset rows', async () => {
      const { harness, runner } = makeRunner()
      void runner.start()
      harness.emit(initMessage)
      harness.emit(assistantMessage)
      await tick()
      const detachedAt = runner.lastSeq // client saw the assistant row, then dropped

      harness.emit(resetMessage)
      await tick()

      const replayed: SessionEvent[] = []
      runner.subscribe((e) => replayed.push(e), detachedAt)
      expect(replayed.map((e) => e.type)).toContain('conversation_reset')
    })

    it('a second reset supersedes the first: only the latest replays, with only its aftermath', async () => {
      const { harness, runner } = makeRunner()
      void runner.start()
      harness.emit(initMessage)
      harness.emit(assistantMessage)
      harness.emit(resetMessage)
      harness.emit({ ...assistantMessage, uuid: 'uuid-between' } as unknown as SDKMessage)
      harness.emit({
        ...resetMessage,
        new_conversation_id: 'sdk-session-3',
        uuid: 'uuid-reset-2',
      } as unknown as SDKMessage)
      harness.emit({ ...assistantMessage, uuid: 'uuid-after' } as unknown as SDKMessage)
      await tick()

      const replayed: SessionEvent[] = []
      runner.subscribe((e) => replayed.push(e))
      const resets = replayed.filter((e): e is Extract<SessionEvent, { type: 'conversation_reset' }> => e.type === 'conversation_reset')
      expect(resets).toHaveLength(1)
      expect(resets[0]!.sdkSessionId).toBe('sdk-session-3')
      const assistants = replayed.filter((e): e is Extract<SessionEvent, { type: 'assistant_message' }> => e.type === 'assistant_message')
      expect(assistants.map((e) => e.uuid)).toEqual(['uuid-after'])
      expect(runner.sdkSessionId).toBe('sdk-session-3')
    })
  })
})

describe('status after a turn ends under a standing approval', () => {
  const askApproval = (harness: ReturnType<typeof makeRunner>['harness'], id: string): void =>
    void harness.captured.options!.canUseTool!(
      'Bash',
      { command: 'ls' },
      { signal: new AbortController().signal, requestId: id, toolUseID: `tool-${id}` },
    )

  const stateChanged = (state: 'idle' | 'running') => ({ type: 'system', subtype: 'session_state_changed', state }) as unknown as SDKMessage

  it('settles to idle when turn_result arrived while the approval was pending', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    askApproval(harness, 'creq-a')
    expect(runner.status).toBe('awaiting_approval')

    // The turn ends while the approval stands - what an interrupt does.
    harness.emit(resultMessage)
    await tick()
    expect(runner.status).toBe('awaiting_approval')

    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'deny', message: 'no' })
    await tick()
    expect(runner.status).toBe('idle')
  })

  it('settles to idle when the SDK reported idle while the approval was pending', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    askApproval(harness, 'creq-b')
    harness.emit(stateChanged('idle'))
    await tick()
    expect(runner.status).toBe('awaiting_approval')

    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'allow' })
    await tick()
    expect(runner.status).toBe('idle')
  })

  it('settles back to idle when the CLI asked between turns', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    harness.emit(resultMessage)
    await tick()
    expect(runner.status).toBe('idle')

    askApproval(harness, 'creq-idle')
    expect(runner.status).toBe('awaiting_approval')
    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'allow' })
    await tick()
    expect(runner.status).toBe('idle')
  })

  it('still resumes to running when the turn did not end - the common case', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    askApproval(harness, 'creq-c')
    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'allow' })
    await tick()
    expect(runner.status).toBe('running')
  })

  it('does not let a stale turn-over settle a NEW turn as idle', async () => {
    const { harness, runner } = makeRunner()
    void runner.start()
    harness.emit(initMessage)
    await tick()

    askApproval(harness, 'creq-d')
    harness.emit(resultMessage)
    await tick()
    // Work resumes before the approval is answered: the recorded turn-over belongs to a turn
    // that is gone.
    harness.emit(stateChanged('running'))
    await tick()

    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'allow' })
    await tick()
    expect(runner.status).toBe('running')
  })
})
