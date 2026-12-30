import { describe, expect, it, vi } from 'vitest'
import type { Query } from '@anthropic-ai/claude-agent-sdk'
import { claudeWindow, learnModelWindows, withAutoCompact } from '../src/engines/claude/auto-compact.ts'
import { SessionRunner } from '../src/engines/claude/runner.ts'
import { CodexRunner } from '../src/engines/codex/runner.ts'
import { codexWindow } from '../src/engines/codex/context-window.ts'
import { USAGE_A, collect, ofType, scriptTurn, scriptedPeer } from './helpers/codex-peer.ts'
import { fakeHarness, tick } from './helpers/claude-harness.ts'
import { eventually } from './helpers/wait.ts'

describe('Claude auto-compact', () => {
  it('measures against the model window once a result named it, not the compaction window', () => {
    const raw = { maxTokens: 200_000, model: 'claude-window-test', autoCompactThreshold: 167_000, isAutoCompactEnabled: true }
    expect(claudeWindow(raw)).toEqual({ maxTokens: 200_000, autoCompactAt: 167_000, model: raw.model })
    learnModelWindows({ [raw.model]: { contextWindow: 1_000_000 } })
    expect(claudeWindow(raw)).toEqual({ maxTokens: 1_000_000, autoCompactAt: 167_000, model: raw.model })
    expect(claudeWindow({ ...raw, isAutoCompactEnabled: false })).toEqual({ maxTokens: 1_000_000, model: raw.model })
  })

  it('sends nothing for the profile default and merges otherwise', () => {
    expect(withAutoCompact({ model: 'x' }, undefined)).toEqual({ model: 'x' })
    expect(withAutoCompact({ model: 'x' }, 'off')).toEqual({ model: 'x', autoCompactEnabled: false })
    expect(() => withAutoCompact('/etc/settings.json', 'on')).toThrow(/settings file path/)
  })

  it('changes a running conversation', async () => {
    const harness = fakeHarness()
    const applyFlagSettings = vi.fn(async () => {})
    const queryFn = (params: Parameters<typeof harness.queryFn>[0]) =>
      Object.assign(harness.queryFn(params) as Query, { applyFlagSettings })
    const runner = new SessionRunner({ cwd: '/tmp', queryFn, autoCompact: 'off' })
    void runner.start()
    await tick()
    expect(harness.captured.options?.settings).toMatchObject({ autoCompactEnabled: false })
    await runner.setAutoCompact('on')
    expect(applyFlagSettings).toHaveBeenLastCalledWith({ autoCompactEnabled: true })
    await runner.setAutoCompact(undefined)
    expect(applyFlagSettings).toHaveBeenLastCalledWith({ autoCompactEnabled: null })
  })
})

describe('Codex auto-compact', () => {
  it('takes the full window from the model and the compaction point from the reported one', () => {
    expect(codexWindow('gpt-6.3-astra', 258_400)).toEqual({ maxTokens: 872_000, autoCompactAt: 244_800 })
    expect(codexWindow('gpt-6.3-astra', 828_400)).toEqual({ maxTokens: 872_000, autoCompactAt: 784_800 })
    expect(codexWindow('gpt-6.3-astra', 258_400, 100_000).autoCompactAt).toBe(100_000)
    expect(codexWindow('someone-elses-model', 95_000)).toEqual({ maxTokens: 95_000, autoCompactAt: 90_000 })
  })

  it('reopens a loaded thread with the new window before the next turn', async () => {
    const peer = scriptedPeer()
    scriptTurn(peer, (emit, turnId) => {
      emit('thread/tokenUsage/updated', {
        threadId: 'thread-1',
        turnId,
        tokenUsage: { last: USAGE_A, total: USAGE_A, modelContextWindow: 258_400 },
      })
      emit('turn/completed', { threadId: 'thread-1', turn: { id: turnId, status: 'completed' } })
    })
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'hi', model: 'gpt-6.3-astra', connectFn: peer.connectFn })
    const events = collect(runner)
    await runner.start()
    expect(ofType(events, 'context_usage').at(-1)!.usage).toMatchObject({ maxTokens: 872_000, autoCompactAt: 244_800 })
    const opened = () => peer.requests.filter((r) => r.method === 'thread/start' || r.method === 'thread/resume')
    expect((opened()[0]!.params as { config?: object }).config).toBeUndefined()
    await runner.setAutoCompact('off')
    expect(opened()).toHaveLength(1)
    runner.sendMessage('again')
    await eventually(() => expect(ofType(events, 'turn_result')).toHaveLength(2))
    expect(opened().map((r) => r.method)).toEqual(['thread/start', 'thread/resume'])
    expect((opened()[1]!.params as { config?: object }).config).toEqual({
      model_context_window: 872_000,
      model_auto_compact_token_limit: 872_000,
    })
    runner.sendMessage('and again')
    await eventually(() => expect(ofType(events, 'turn_result')).toHaveLength(3))
    expect(opened()).toHaveLength(2)
  })
  const usageTurn = (peer: ReturnType<typeof scriptedPeer>, window: () => number) =>
    scriptTurn(peer, (emit, turnId) => {
      const tokenUsage = { last: USAGE_A, total: USAGE_A, modelContextWindow: window() }
      emit('thread/tokenUsage/updated', { threadId: 'thread-1', turnId, tokenUsage })
      emit('turn/completed', { threadId: 'thread-1', turn: { id: turnId, status: 'completed' } })
    })
  const opens = (peer: ReturnType<typeof scriptedPeer>) =>
    peer.requests.filter((r) => r.method === 'thread/start' || r.method === 'thread/resume').length

  it('reopens for a change that landed while the thread was opening', async () => {
    const peer = scriptedPeer()
    usageTurn(peer, () => 258_400)
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'hi', connectFn: peer.connectFn })
    const events = collect(runner)
    peer.respond('thread/start', () => {
      void runner.setAutoCompact('off')
      return { thread: { id: 'thread-1' }, model: 'gpt-6.3-astra' }
    })
    await runner.start()
    expect(opens(peer)).toBe(1)
    runner.sendMessage('again')
    await eventually(() => expect(ofType(events, 'turn_result')).toHaveLength(2))
    expect(opens(peer)).toBe(2)
  })

  it('keeps the thread while a goal change is on its way, and reports the limit the open thread really has', async () => {
    const peer = scriptedPeer()
    peer.respond('config/read', () => ({ config: { model_auto_compact_token_limit: 100_000 } }))
    usageTurn(peer, () => 258_400)
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'hi', model: 'gpt-6.3-astra', connectFn: peer.connectFn })
    const events = collect(runner)
    await runner.start()
    let answer: (value: unknown) => void = () => {}
    peer.respond('thread/goal/set', () => new Promise((resolve) => (answer = resolve)))
    await runner.setAutoCompact('off')
    const goal = runner.setGoal({ text: 'ship it' }, 'user' as never).catch(() => undefined)
    await eventually(() => expect(peer.requests.some((r) => r.method === 'thread/goal/set')).toBe(true))
    runner.sendMessage('again')
    await eventually(() => expect(ofType(events, 'context_usage').length).toBeGreaterThanOrEqual(2))
    expect(opens(peer)).toBe(1)
    expect(ofType(events, 'context_usage').at(-1)!.usage.autoCompactAt).toBe(100_000)
    answer(undefined)
    await goal
    runner.close()
  })
  it('goes back to the thread default model after a reopen with an explicit one', async () => {
    const peer = scriptedPeer()
    usageTurn(peer, () => 258_400)
    const opened = (params: unknown) => ({
      thread: { id: 'thread-1' },
      model: (params as { model?: string }).model ?? 'gpt-5.6-terra',
    })
    peer.respond('thread/start', opened)
    peer.respond('thread/resume', opened)
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'hi', connectFn: peer.connectFn })
    const events = collect(runner)
    await runner.start()
    await runner.setModel('gpt-5.5')
    await runner.setAutoCompact('off')
    runner.sendMessage('again')
    await eventually(() => expect(ofType(events, 'turn_result')).toHaveLength(2))
    expect(ofType(events, 'context_usage').at(-1)!.usage.maxTokens).toBe(272_000)
    await runner.setModel(undefined)
    runner.sendMessage('back')
    await eventually(() => expect(ofType(events, 'turn_result')).toHaveLength(3))
    expect(peer.requests.filter((r) => r.method === 'turn/start').at(-1)!.params).toMatchObject({ model: 'gpt-5.6-terra' })
  })
  it('answers a late request from a stopped child with a rejection, never a throw', async () => {
    const peer = scriptedPeer()
    usageTurn(peer, () => 258_400)
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'hi', connectFn: peer.connectFn })
    await runner.start()
    runner.close()
    const late = peer.serverRequest('item/commandExecution/requestApproval', { threadId: 'thread-1' })
    await expect(late).rejects.toThrow(/was closed/)
  })
})
