import { describe, expect, it } from 'vitest'
import { AiSdkRunner, type RunnerSnapshot } from '@workerdeck/core'
import type { SessionEvent } from '@workerdeck/protocol'
import { FreshTurns, handOverOrigin } from '../src/services/fresh-turns.ts'
import { MemorySessionRecordStore, SessionRecords, freshRecord } from '../src/services/session-records.ts'
import { EngineRunner } from './engine-runner.ts'
import { eventually } from './helpers.ts'

const prompt = { type: 'user_message', message: { role: 'user', content: 'continue' }, parentToolUseId: null } as const

const FAILING_MODEL = {
  specificationVersion: 'v3',
  provider: 'test',
  modelId: 'test-model',
  supportedUrls: {},
  doGenerate: async () => {
    throw new Error('no model here')
  },
  doStream: async () => {
    throw new Error('no model here')
  },
} as never

function status(seq: number, value: 'idle' | 'running'): SessionEvent {
  return { type: 'status_changed', status: value, seq, ts: seq }
}

// The provider snapshot a kickoff turn leaves behind: its status changes are kept and replay on restore.
function kickoffSnapshot(id: string): RunnerSnapshot {
  return {
    engine: 'provider',
    id,
    createdAt: 1,
    seq: 3,
    events: [status(1, 'idle'), status(2, 'running'), status(3, 'idle')],
    state: { messages: [], pendingToolCalls: [], dispatched: [], numTurns: 1, permissionMode: 'default' },
  }
}

async function watch(kickoff = true) {
  const records = new SessionRecords(new MemorySessionRecordStore())
  const runner = new EngineRunner('p1', {})
  await records.transact(runner.id, () => ({ ...freshRecord(runner.id), fresh: { n: 1, ...(kickoff ? { kickoff: true as const } : {}) } }))
  new FreshTurns(records, (error) => {
    throw error
  }).watch(runner)
  return { runner, records }
}

describe('FreshTurns', () => {
  it('keeps the kickoff fresh through tools, history, subagents and synthetic output', async () => {
    const { runner, records } = await watch()
    runner.emit(prompt)
    runner.busy()
    runner.emit({ ...prompt, replay: true })
    runner.emit({ ...prompt, parentToolUseId: 'child' })
    runner.emit({ ...prompt, synthetic: true })
    runner.emit({ ...prompt, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'done' }] } })
    expect((await records.get(runner.id))?.fresh).toEqual({ n: 1, awaitingInput: true })
  })

  it('recognizes a deferred hand-over echo after confirmation and counts another send from the same lead', async () => {
    const { runner, records } = await watch()
    const origin = handOverOrigin({ kind: 'peer', sessionId: 'remote:lead' })
    await records.transact(runner.id, (current) => ({ ...current!, fresh: { n: 1, awaitingInput: true } }))
    runner.emit({ ...prompt, origin })
    await records.flush()
    expect(records.freshOf(runner.id)).toBe(true)
    runner.emit({ ...prompt, origin: { ...origin } })
    await records.flush()
    expect(records.freshOf(runner.id)).toBe(false)
  })

  it('ignores a shell exit that wakes the engine and starts another turn', async () => {
    const { runner, records } = await watch()
    runner.emit(prompt)
    runner.busy()
    runner.settle()
    runner.emit({ ...prompt, synthetic: true })
    runner.busy()
    await records.flush()
    expect(records.freshOf(runner.id)).toBe(true)
    runner.emit(prompt)
    await records.flush()
    expect(records.freshOf(runner.id)).toBe(false)
  })

  it.each([
    ['a person', prompt],
    ['a queued message', { ...prompt, queued: true, uuid: 'queued' }],
    ['a paired peer', { ...prompt, origin: { kind: 'peer', sessionId: 'lead', hostId: 'remote' } }],
  ] as const)('ends fresh on input from %s during the kickoff turn', async (_, input) => {
    const { runner, records } = await watch()
    runner.emit(prompt)
    runner.busy()
    runner.emit(input)
    await records.flush()
    expect(records.freshOf(runner.id)).toBe(false)
  })

  it('counts a follow-up before running only when the first prompt was a kickoff', async () => {
    for (const kickoff of [true, false]) {
      const { runner, records } = await watch(kickoff)
      runner.emit(prompt)
      runner.emit(prompt)
      await records.flush()
      expect(records.freshOf(runner.id)).toBe(!kickoff)
    }
  })

  it('ignores input from the old runner after a cut', async () => {
    const { runner, records } = await watch()
    runner.busy()
    await records.transact(runner.id, (current) => ({ ...current!, conversation: 2, fresh: { n: 2 } }))
    runner.emit(prompt)
    await records.flush()
    expect(records.freshOf(runner.id)).toBe(true)
  })

  it('reads a restored provider log as history, so a wake after the kickoff stays fresh until the next input', async () => {
    const records = new SessionRecords(new MemorySessionRecordStore())
    await records.transact('p1', () => ({ ...freshRecord('p1'), fresh: { n: 1, awaitingInput: true } }))
    const errors: unknown[] = []
    const runner = new AiSdkRunner({ languageModel: FAILING_MODEL, restore: kickoffSnapshot('p1') })
    new FreshTurns(records, (error) => errors.push(error)).watch(runner)
    await runner.start()
    await records.flush()
    expect(records.freshOf('p1')).toBe(true)

    runner.sendMessage('next')
    await eventually(() => expect(records.freshOf('p1')).toBe(false))
    expect(errors).toEqual([])
    runner.close()
  })
})
