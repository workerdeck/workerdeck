import type { TranscriptItem } from '@workerdeck/react'
import { describe, expect, it } from 'vitest'
import { answeredCalls, type TranscriptRow } from '../src/components/agent/transcript-rows.ts'

type ToolCall = Extract<TranscriptItem, { kind: 'tool_call' }>

function call(id: string, answered?: 'allow' | 'deny'): ToolCall {
  const answeredBy = answered ? { author: { name: 'Ada' }, behavior: answered } : undefined
  return { kind: 'tool_call', id, name: 'Bash', input: {}, ...(answeredBy ? { answeredBy } : {}) } as ToolCall
}

function ids(row: TranscriptRow): string[] {
  return answeredCalls(row).map((item) => item.id)
}

describe('answeredCalls', () => {
  it('reads a single call and a run', () => {
    expect(ids({ key: 'a', item: call('a', 'allow'), index: 0 })).toEqual(['a'])
    expect(ids({ key: 'b', item: call('b'), index: 0 })).toEqual([])
    expect(ids({ key: 'run:c', run: [call('c'), call('d', 'deny'), call('e', 'allow')], indices: [0, 1, 2], index: 0 })).toEqual(['d', 'e'])
  })

  it('reads a task call and its children', () => {
    const row: TranscriptRow = {
      key: 'task:t',
      task: call('t', 'allow'),
      children: [
        { key: 'x', item: call('x', 'allow'), index: 1 },
        { key: 'run:y', run: [call('y'), call('z', 'deny')], indices: [2, 3], index: 2 },
        { key: 'text', item: { kind: 'assistant_text', id: 'm', text: 'hi' } as TranscriptItem, index: 4 },
      ],
      childIndices: [1, 2, 3, 4],
      index: 0,
    }
    expect(ids(row)).toEqual(['t', 'x', 'z'])
  })

  it('reads nothing from prose rows', () => {
    expect(ids({ key: 'recap', line: 'so far' })).toEqual([])
    expect(ids({ key: 'brief', text: 'brief' })).toEqual([])
    expect(ids({ key: 'u', item: { kind: 'user', id: 'u', text: 'hi' } as TranscriptItem, index: 0 })).toEqual([])
  })
})
