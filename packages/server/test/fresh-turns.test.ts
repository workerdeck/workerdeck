import { describe, expect, it } from 'vitest'
import { AiSdkRunner, type RunnerSnapshot } from '@workerdeck/core'
import type { SessionEvent } from '@workerdeck/protocol'
import { FreshTurns } from '../src/services/fresh-turns.ts'
import { MemorySessionRecordStore, SessionRecords, freshRecord } from '../src/services/session-records.ts'
import { eventually } from './helpers.ts'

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

describe('FreshTurns', () => {
  it('reads a restored provider log as history, so a wake after the kickoff stays fresh until the next turn', async () => {
    const records = new SessionRecords(new MemorySessionRecordStore())
    await records.transact('p1', () => ({ ...freshRecord('p1'), fresh: { n: 1 } }))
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
