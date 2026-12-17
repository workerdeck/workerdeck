import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@workerdeck/protocol'
import { SubscriberSet } from '../src/lib/subscribers.ts'
import { replaySlice, slimMessage } from '../src/lib/replay.ts'

const usage = { input_tokens: 2, output_tokens: 108, cache_read_input_tokens: 13_402 }

function assistant(seq: number, content: unknown[], extra: Record<string, unknown> = { usage }): SessionEvent {
  return {
    seq,
    ts: seq,
    type: 'assistant_message',
    message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', content, ...extra },
  } as unknown as SessionEvent
}

function messageOf(event: SessionEvent): Record<string, unknown> {
  return (event as unknown as { message: Record<string, unknown> }).message
}

describe('slimMessage', () => {
  it('drops usage and thinking signatures, keeping everything a renderer reads', () => {
    const event = slimMessage(
      assistant(1, [
        { type: 'thinking', thinking: 'plan', signature: 'c2lnbmF0dXJl' },
        { type: 'text', text: 'hello' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
      ]),
    )
    expect(messageOf(event)).toEqual({
      role: 'assistant',
      model: 'claude-opus-5-5',
      stop_reason: 'tool_use',
      content: [
        { type: 'thinking', thinking: 'plan' },
        { type: 'text', text: 'hello' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
      ],
    })
    expect(event.seq).toBe(1)
  })

  it('returns the same event when there is nothing to drop', () => {
    const event = assistant(1, [{ type: 'text', text: 'hi' }], {})
    expect(slimMessage(event)).toBe(event)
  })

  it('leaves other event types alone', () => {
    const event = { seq: 1, ts: 1, type: 'user_message', message: { role: 'user', content: 'hi', usage } } as unknown as SessionEvent
    expect(slimMessage(event)).toBe(event)
  })

  it('never mutates the stored event', () => {
    const stored = assistant(1, [{ type: 'thinking', thinking: 'plan', signature: 'sig' }])
    const before = structuredClone(stored)
    slimMessage(stored)
    expect(stored).toEqual(before)
  })
})

describe('the slim filter', () => {
  const log = [assistant(1, [{ type: 'thinking', thinking: 'plan', signature: 'sig' }])]

  it('applies to the replay only when asked', () => {
    expect(messageOf(replaySlice(log, { afterSeq: 0, slim: true })[0]!).usage).toBeUndefined()
    expect(messageOf(replaySlice(log, { afterSeq: 0 })[0]!).usage).toEqual(usage)
  })

  it('applies to live events only for the listener that asked', () => {
    const set = new SubscriberSet()
    const slim: SessionEvent[] = []
    const full: SessionEvent[] = []
    set.subscribe([], (event) => slim.push(event), 0, { slim: true })
    set.subscribe([], (event) => full.push(event))
    set.emit(log[0]!)
    expect(messageOf(slim[0]!).usage).toBeUndefined()
    expect(messageOf(full[0]!).usage).toEqual(usage)
  })
})
