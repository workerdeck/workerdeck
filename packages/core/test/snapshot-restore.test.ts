import { describe, expect, it } from 'vitest'
import { tool } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'
import { createVfs } from '@workerdeck/sandbox'
import type { SessionEvent } from '@workerdeck/protocol'
import { AiSdkRunner, type AiSdkRunnerConfig, type RunnerSnapshot } from '../src/index.ts'
import { streamCalls, streamText } from './helpers/ai-sdk-mocks.ts'
import { waitFor } from './helpers/wait.ts'

// A turn genuinely in flight. The fake stream has to *watch* the signal: one that merely
// never closes hangs the turn, since the runner's abort cannot cancel an unwired stream.
function streamStalls(text: string) {
  return async ({ abortSignal }: { abortSignal?: AbortSignal }) => ({
    stream: new ReadableStream({
      start(controller) {
        controller.enqueue({ type: 'stream-start' as const, warnings: [] })
        controller.enqueue({ type: 'text-start' as const, id: 't1' })
        controller.enqueue({ type: 'text-delta' as const, id: 't1', delta: text })
        abortSignal?.addEventListener('abort', () => controller.error(new Error('interrupted')))
      },
    }),
  })
}

const TOOLS = { remote_task: tool({ inputSchema: z.object({ task: z.string() }) }) }

function harness(config: AiSdkRunnerConfig) {
  const runner = new AiSdkRunner({ tools: TOOLS, executableTools: ['remote_task'], ...config })
  const events: SessionEvent[] = []
  runner.subscribe((e) => events.push(e))
  void runner.start()
  const eventsOf = (type: string) => events.filter((e) => e.type === type)
  return { runner, events, eventsOf }
}

describe('provider snapshot and restore', () => {
  it('snapshots an idle session without ending it', async () => {
    const model = new MockLanguageModelV3({
      modelId: 'mock-1',
      doStream: [streamText('hi there'), streamText('and again')],
    })
    const vfs = createVfs({ '/notes.txt': 'keep me' })
    const h = harness({ languageModel: model, vfs })
    h.runner.sendMessage('hello')
    await waitFor(() => h.eventsOf('turn_result').length === 1)

    const snapshot = h.runner.snapshot()!
    expect(snapshot).toBeDefined()
    expect(snapshot.vfs).toEqual({ '/notes.txt': 'keep me' })

    expect(h.runner.info().status).toBe('idle')
    expect(h.eventsOf('session_closed')).toHaveLength(0)
    const before = h.events.length
    h.runner.sendMessage('again')
    await waitFor(() => h.eventsOf('turn_result').length === 2)
    expect(h.events.length).toBeGreaterThan(before)
  })

  it('drops stream deltas from the snapshot and nothing else', async () => {
    const model = new MockLanguageModelV3({ modelId: 'mock-1', doStream: [streamText('hi there')] })
    const h = harness({ languageModel: model })
    h.runner.sendMessage('hello')
    await waitFor(() => h.eventsOf('turn_result').length === 1)

    const snapshot = h.runner.snapshot()!
    expect(h.eventsOf('stream_delta').length).toBeGreaterThan(0)
    expect(snapshot.events.some((e) => e.type === 'stream_delta')).toBe(false)
    expect(snapshot.events.map((e) => e.type)).toEqual(h.events.filter((e) => e.type !== 'stream_delta').map((e) => e.type))
    expect(snapshot.events.at(-1)?.seq).toBe(snapshot.seq)
    const message = snapshot.events.find((e) => e.type === 'assistant_message')
    expect(JSON.stringify(message)).toContain('hi there')
  })

  it('refuses to snapshot a turn in flight', async () => {
    const model = new MockLanguageModelV3({
      modelId: 'mock-1',
      doStream: [streamCalls([{ id: 'call-fast', tool: 'remote_task', input: { task: 'fast' } }])],
    })
    const h = harness({
      languageModel: model,
      executor: {
        describe: () => ({}),
        dispatch: () => new Promise(() => {}),
      },
    })
    h.runner.sendMessage('go')
    await waitFor(() => h.eventsOf('execution_dispatched').length === 1)
    expect(h.runner.snapshot()).toBeUndefined()
  })

  it('does not re-run an interrupted turn when restored', async () => {
    const stall = streamStalls('a long half-writ')
    let leg = 0
    const model = new MockLanguageModelV3({
      modelId: 'mock-1',
      // Leg 0 stalls until interrupted; a second leg - which must not happen - answers
      // immediately and is unmissable.
      doStream: (options) => (leg++ === 0 ? stall(options) : Promise.resolve(streamText('SHOULD NOT HAPPEN'))),
    })
    const h = harness({ languageModel: model })
    h.runner.sendMessage('write me an essay')
    // Interrupted mid-flight: a turn that already finished leaves the history ending on the
    // assistant, where `#runTurn`'s own guard would cover for a wrongly scheduled restore.
    await waitFor(() => h.eventsOf('stream_delta').length > 0)
    await h.runner.interrupt()
    await waitFor(() => h.eventsOf('turn_result').length === 1)
    expect(h.eventsOf('turn_result')[0]).toMatchObject({ isError: true })
    expect(h.runner.messages.at(-1)?.role).toBe('user')

    const snapshot = h.runner.snapshot()!

    const resumed = new AiSdkRunner({
      languageModel: model,
      tools: TOOLS,
      executableTools: ['remote_task'],
      prompt: 'write me an essay',
      restore: snapshot,
    })
    const after: SessionEvent[] = []
    resumed.subscribe((e) => after.push(e), snapshot.seq)
    void resumed.start()
    // Long enough for a wrongly scheduled turn to have started and emitted something.
    await new Promise((r) => setTimeout(r, 50))

    expect(after.filter((e) => e.type === 'turn_result')).toHaveLength(0)
    expect(after.some((e) => e.type === 'status_changed' && 'status' in e && e.status === 'running')).toBe(false)
    expect(resumed.info().status).not.toBe('running')
  })

  it('rejects a snapshot from another engine', () => {
    const model = new MockLanguageModelV3({ modelId: 'mock-1', doStream: [streamText('x')] })
    const alien: RunnerSnapshot = {
      engine: 'claude',
      id: 'x',
      createdAt: Date.now(),
      seq: 1,
      events: [],
      state: {},
    }
    expect(() => new AiSdkRunner({ languageModel: model, restore: alien })).toThrow(/claude/)
  })
})
