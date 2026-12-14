import type { Person, Reaction } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'
import { describe, expect, it } from 'vitest'
import {
  hasCompany,
  liveBarViewers,
  reactionGroups,
  reactionIndex,
  reactionKey,
  rowReactionTargets,
  typingBarCh,
  viewersLabel,
  typists,
} from '../src/components/agent/presence-view.ts'
import type { TranscriptRow } from '../src/components/agent/transcript-rows.ts'

function person(key: string): Person {
  return { key, name: key.toUpperCase(), hue: 200 }
}

const [me, ada, bob] = [person('me'), person('ada'), person('bob')]

function item(patch: Record<string, unknown>): TranscriptItem {
  return { parentToolUseId: null, ...patch } as TranscriptItem
}

function leaf(patch: Record<string, unknown>): TranscriptRow {
  return { key: String(patch.id), item: item(patch), index: 0 }
}

describe('live bar viewers', () => {
  it('draws nothing for a viewer alone, or for nobody', () => {
    expect(hasCompany([], 'me')).toBe(false)
    expect(hasCompany([me], 'me')).toBe(false)
    expect(hasCompany([me, ada], 'me')).toBe(true)
    expect(hasCompany([ada], undefined)).toBe(true)
  })

  it('counts everyone, self included, and caps the faces', () => {
    const crowd = ['a', 'b', 'c', 'd', 'e', 'f'].map(person)
    expect(liveBarViewers([me, ada])).toEqual({ faces: [me, ada], more: 0, count: 2 })
    expect(liveBarViewers(crowd)).toMatchObject({ more: 2, count: 6 })
    expect(liveBarViewers(crowd).faces).toHaveLength(4)
  })

  it('names everyone for a screen reader, not their initials', () => {
    expect(viewersLabel([me, ada])).toBe('2 here: ME, ADA')
  })
})

describe('typing', () => {
  it('never draws the own draft, a cleared one, or a sample without a face', () => {
    const typing = [
      { key: 'me', length: 40, ttlMs: 5000 },
      { key: 'ada', length: 12, ttlMs: 5000 },
      { key: 'bob', length: 0, ttlMs: 5000 },
      { key: 'gone', length: 9, ttlMs: 5000 },
    ]
    expect(typists([me, ada, bob], typing, 'me')).toEqual([{ person: ada, length: 12 }])
  })

  it('draws one bar that grows with the length and stops', () => {
    expect(typingBarCh(1)).toBe(3)
    expect(typingBarCh(120)).toBe(13)
    expect(typingBarCh(4096)).toBe(24)
    expect(typingBarCh(-5)).toBe(3)
  })
})

describe('rowReactionTargets', () => {
  it('names a user prompt, a finished text and a tool call by their row ids', () => {
    expect(rowReactionTargets(leaf({ kind: 'user', id: 'u-uuid', text: 'hi' }))).toEqual([{ kind: 'user', id: 'u-uuid' }])
    expect(rowReactionTargets(leaf({ kind: 'assistant_text', id: 'a-uuid-0', text: 'yo', streaming: false }))).toEqual([
      { kind: 'assistant_text', id: 'a-uuid-0' },
    ])
    expect(rowReactionTargets(leaf({ kind: 'tool_call', id: 'toolu_1', name: 'Bash' }))).toEqual([{ kind: 'tool_call', id: 'toolu_1' }])
  })

  it('skips streaming, queued, nested and fallback rows, and the kinds nobody reacts to', () => {
    expect(rowReactionTargets(leaf({ kind: 'assistant_text', id: 'a-uuid-0', streaming: true }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'user', id: 'u-uuid', queued: true }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'tool_call', id: 'toolu_2', parentToolUseId: 'toolu_1' }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'user', id: 'user-41' }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'assistant_text', id: 'text-52', streaming: false }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'tool_call', id: 'x'.repeat(257), name: 'Bash' }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'tool_call', id: '', name: 'Bash' }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'thinking', id: 't' }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'notice', id: 'n' }))).toEqual([])
    expect(rowReactionTargets(leaf({ kind: 'shell', id: 's' }))).toEqual([])
    expect(rowReactionTargets({ key: 'recap', line: 'so far' })).toEqual([])
  })

  it('keeps a real id that only looks like a fallback of another kind', () => {
    expect(rowReactionTargets(leaf({ kind: 'user', id: 'user-41-b7c2' }))).toEqual([{ kind: 'user', id: 'user-41-b7c2' }])
    expect(rowReactionTargets(leaf({ kind: 'user', id: 'text-52' }))).toEqual([{ kind: 'user', id: 'text-52' }])
    expect(rowReactionTargets(leaf({ kind: 'tool_call', id: 'user-41', name: 'Bash' }))).toEqual([{ kind: 'tool_call', id: 'user-41' }])
  })

  it('names the real children of a run and only the call of a task', () => {
    const calls = ['c1', 'c2'].map((id) => item({ kind: 'tool_call', id, name: 'Read' }))
    expect(rowReactionTargets({ key: 'run:c1', run: calls, indices: [0, 1], index: 0 } as TranscriptRow)).toEqual([
      { kind: 'tool_call', id: 'c1' },
      { kind: 'tool_call', id: 'c2' },
    ])
    const task = {
      key: 'task:t',
      task: item({ kind: 'tool_call', id: 't', name: 'Task' }),
      children: [{ key: 'c1', item: calls[0], index: 1 }],
      childIndices: [1],
      index: 0,
    }
    expect(rowReactionTargets(task as TranscriptRow)).toEqual([{ kind: 'tool_call', id: 't' }])
  })
})

describe('reactions', () => {
  const marks: Reaction[] = [
    { kind: 'tool_call', id: 't', emoji: 'celebrate', by: ada },
    { kind: 'tool_call', id: 't', emoji: 'heart', by: ada },
    { kind: 'tool_call', id: 't', emoji: 'heart', by: me },
    { kind: 'user', id: 't', emoji: 'laugh', by: bob },
  ]

  it('indexes by kind and id together', () => {
    const index = reactionIndex(marks)
    expect(index.get(reactionKey({ kind: 'tool_call', id: 't' }))).toHaveLength(3)
    expect(index.get(reactionKey({ kind: 'user', id: 't' }))).toEqual([marks[3]])
    expect(index.get(reactionKey({ kind: 'assistant_text', id: 't' }))).toBeUndefined()
  })

  it('groups in the fixed emoji order and knows which are mine', () => {
    expect(reactionGroups(marks.slice(0, 3), 'me')).toEqual([
      { emoji: 'heart', people: [ada, me], mine: true },
      { emoji: 'celebrate', people: [ada], mine: false },
    ])
    expect(reactionGroups(marks.slice(0, 3), undefined).every((group) => !group.mine)).toBe(true)
    expect(reactionGroups([], 'me')).toEqual([])
  })
})
