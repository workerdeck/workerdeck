import { describe, expect, it, vi } from 'vitest'
import { MockLanguageModelV3 } from 'ai/test'
import { CodexRunner, createEngineSession, SessionRunner } from '../src/index.ts'
import { EventLog } from '../src/lib/event-log.ts'
import { questionDirectoryHandle, questionGuidance, type QuestionDirectory } from '../src/lib/question-tool.ts'
import { runSessionTool, sessionToolSpecs, sessionTools } from '../src/lib/session-tools.ts'
import { fakeHarness } from './helpers/claude-harness.ts'
import { collect, ofType, scriptTurn, scriptedPeer } from './helpers/codex-peer.ts'
import { streamCall, streamText } from './helpers/ai-sdk-mocks.ts'
import { eventually } from './helpers/wait.ts'

const names = ['question_ask', 'question_list', 'question_update', 'question_withdraw']
const item = { header: 'Database', question: 'Which database?', options: [{ label: 'Postgres' }] }

describe('question tools', () => {
  it('offers all four via both dispatch paths, pins asks to self and forwards targets for edits', async () => {
    const perform = vi.fn(async () => 'ok')
    const sources = { write: false, questions: { perform } }
    expect(sessionToolSpecs(sources).map((spec) => spec.name)).toEqual(names)
    const tools = sessionTools(sources, () => 'me')
    await tools[0]!.run({ items: [item], target: 'other' })
    await tools[1]!.run({ target: 'other' })
    await runSessionTool(sources, 'me', 'question_update', { id: 'q1', target: 'other', context: 'changed' })
    await runSessionTool(sources, 'me', 'question_withdraw', { id: 'q1', target: 'other', reason: 'done' })
    expect(perform.mock.calls).toEqual([
      ['me', { kind: 'ask', items: [item] }],
      ['me', { kind: 'list', target: 'other' }],
      ['me', { kind: 'update', id: 'q1', target: 'other', context: 'changed' }],
      ['me', { kind: 'withdraw', id: 'q1', target: 'other', reason: 'done' }],
    ])
  })

  it.each(['acceptEdits', 'dontAsk'] as const)('pre-allows only WorkerDeck questions in Claude %s', async (permissionMode) => {
    const { queryFn, captured } = fakeHarness()
    const runner = new SessionRunner({ cwd: '/tmp', queryFn, permissionMode, questions: { perform: async () => 'ok' } })
    void runner.start()
    await eventually(() => expect(captured.options).toBeDefined())
    const hook = captured.options!.hooks!.PreToolUse![0]!
    const matcher = new RegExp(hook.matcher!)
    const signal = new AbortController().signal
    expect(await hook.hooks[0]!({} as never, undefined, { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } })
    const check = (name: string, input: Record<string, unknown>) =>
      captured.options!.canUseTool!(name, input, { signal, requestId: 'r', toolUseID: 't' })
    for (const name of names) {
      const full = 'mcp__workerdeck__' + name
      expect(matcher.test(full)).toBe(true)
      for (const tool of [name, full]) {
        const input = { id: 'q1' }
        const result = check(tool, input)
        expect(runner.pendingApprovals).toHaveLength(0)
        expect(await result).toMatchObject({ behavior: 'allow', updatedInput: input })
      }
    }
    const foreign = 'mcp__other__question_ask'
    expect(matcher.test(foreign)).toBe(false)
    void check(foreign, {})
    expect(runner.pendingApprovals).toHaveLength(1)
    runner.close()
  })

  it('dispatches a Codex dynamic question without a card', async () => {
    const peer = scriptedPeer()
    scriptTurn(peer, () => {})
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'hi', connectFn: peer.connectFn, questions: { perform: async () => 'ok' } })
    const events = collect(runner)
    void runner.start()
    await eventually(() => expect(peer.requests.some((r) => r.method === 'thread/start')).toBe(true))
    const result = await peer.serverRequest('item/tool/call', {
      callId: 'call-1',
      threadId: 'thread-1',
      turnId: 'turn-1',
      tool: 'question_ask',
      arguments: { items: [item] },
    })
    expect(result).toMatchObject({ success: true, contentItems: [{ text: 'ok' }] })
    expect(ofType(events, 'permission_requested')).toEqual([])
    runner.close()
  })

  it('dispatches provider questions outside sandbox approvals', async () => {
    const model = new MockLanguageModelV3({
      modelId: 'mock',
      doStream: [streamCall('c1', 'question_ask', { items: [item] }), streamText('done')],
    })
    const perform = vi.fn(async () => 'ok')
    const shouldApprove = vi.fn(() => true)
    const runner = createEngineSession({
      config: { cwd: '/tmp', languageModel: model, questions: { perform } },
      resolveModel: () => model,
      selectExecutor: () => ({ dispatch: vi.fn() }),
      shouldApprove,
    })
    void runner.start()
    runner.sendMessage('ask')
    await eventually(() => expect(perform).toHaveBeenCalledOnce())
    expect(shouldApprove).not.toHaveBeenCalled()
    expect(runner.pendingApprovals).toHaveLength(0)
    runner.close()
  })

  it('rejects malformed packs, ambiguous options and empty edits before reaching the gateway', async () => {
    const perform = vi.fn(async () => 'ok')
    const sources = { write: false, questions: { perform } }
    for (const items of [
      [],
      Array.from({ length: 5 }, () => ({ ...item })),
      [{ ...item, options: [...item.options, ...item.options] }],
      [{ ...item, header: ' ' }],
    ]) {
      expect(await runSessionTool(sources, 'me', 'question_ask', { items })).toMatchObject({ isError: true })
    }
    expect(await runSessionTool(sources, 'me', 'question_update', { id: 'q2' })).toMatchObject({ isError: true })
    expect(await runSessionTool(sources, 'me', 'question_withdraw', { id: 'q2', reason: ' ' })).toMatchObject({ isError: true })
    expect(perform).not.toHaveBeenCalled()
  })

  it('refuses stale directory handles', async () => {
    let own: QuestionDirectory | undefined = { perform: async () => 'ok' }
    const sources = { write: false, questions: questionDirectoryHandle(() => own) }
    own = undefined
    expect(await runSessionTool(sources, 'me', 'question_list', {})).toMatchObject({ isError: true })
  })

  it('coalesces the open set for replay and reports the ids in session_info', async () => {
    const runner = new SessionRunner({ cwd: '/tmp', questions: { perform: async () => 'ok' } })
    const log = new EventLog()
    runner.subscribe((event) => log.append(event))
    runner.setQuestions([])
    runner.setQuestions([
      { id: 'q7', state: 'open', items: [item], askedBy: { sessionId: runner.id, name: 'Asker' }, askedAt: 1, updatedAt: 1 },
    ])
    expect(runner.info().openQuestions).toBe(1)
    expect((await runner.sessionReport()).openQuestions).toEqual(['q7'])
    expect(log.events.filter((event) => event.type === 'questions')).toHaveLength(1)
    runner.setQuestions([])
    expect(runner.info().openQuestions).toBeUndefined()
    runner.close()
  })
})

describe('questionGuidance', () => {
  it('names the blocking question tool each engine actually has', () => {
    expect(questionGuidance('claude')).toContain('Use AskUserQuestion only when')
    expect(questionGuidance('codex')).toContain('Use request_user_input only when')
    expect(questionGuidance('codex')).not.toContain('AskUserQuestion')
    expect(questionGuidance('gemini')).not.toMatch(/AskUserQuestion|request_user_input/)
    expect(questionGuidance('gemini')).toContain('question_ask')
    expect(questionGuidance('provider')).not.toMatch(/AskUserQuestion|request_user_input/)
  })
})
