import { afterEach, expect, it, vi } from 'vitest'
import type { SessionEventBody } from '@workerdeck/protocol'
import { Reactions, historyReactions, type StoredReactions } from '../src/services/reactions.ts'
import { Presence } from '../src/services/presence.ts'
import { MemorySessionRecordStore, SessionRecords, freshRecord, type ConversationEntry } from '../src/services/session-records.ts'
import { ScriptedRunner } from './helpers.ts'

const user: SessionEventBody = {
  type: 'user_message',
  uuid: 'stable',
  message: { role: 'user', content: 'hi' },
  parentToolUseId: null,
  origin: { kind: 'peer', sessionId: 'other' },
}
const mark = { kind: 'user', id: 'stable', emoji: 'heart' } as const
const author = { name: 'Ada', login: 'a@example.test' }
const reactions: StoredReactions = { n: 1, revision: 1, items: [{ ...mark, author }] }
const entry: ConversationEntry = { n: 1, engine: 'claude', auth: {}, cwd: '/tmp', startedAt: 0, endedAt: 1, reactions }

afterEach(() => vi.useRealTimers())

it('withholds changed ids, resets and malformed entries on frozen Claude history', () => {
  const presence = new Presence()
  expect(historyReactions(presence, entry, [{ ...user, uuid: 'replaced' }])).toBeUndefined()
  expect(historyReactions(presence, entry, [user, { type: 'conversation_reset' }])).toBeUndefined()
  const corrupt = {
    ...reactions,
    items: [null, {}, ...reactions.items, { ...mark, author: null }, { ...mark, author, emoji: 'unknown' }],
  } as unknown as StoredReactions
  expect(historyReactions(presence, { ...entry, reactions: corrupt }, [user, user])?.items).toEqual([
    { ...mark, by: presence.person(author) },
  ])
})

it('republishes late Claude backfill without incrementing revision and rejects cleared targets', async () => {
  vi.useFakeTimers()
  const records = new SessionRecords(new MemorySessionRecordStore())
  await records.transact('s', () => ({ ...freshRecord('s'), reactions }))
  const runner = new ScriptedRunner('s', { cwd: '/tmp' }, { engine: 'claude' })
  const presence = new Presence()
  const channel = new Reactions(records, presence).channel(runner, 1)
  const send = vi.fn()
  channel.subscribe(send, vi.fn())
  await vi.advanceTimersByTimeAsync(1)
  expect(send).toHaveBeenLastCalledWith({ type: 'reactions', conversation: 1, revision: 1, items: [] })
  runner.emitAt(user)
  await vi.advanceTimersByTimeAsync(100)
  expect(send).toHaveBeenLastCalledWith({
    type: 'reactions',
    conversation: 1,
    revision: 1,
    items: [{ ...mark, by: presence.person(author) }],
  })
  const request = { ...mark, present: true, expectedSelfKey: presence.person(author)!.key }
  expect((await channel.set(request, { name: 'Another', login: author.login.toUpperCase() }, () => {})).revision).toBe(1)
  const full = Array.from({ length: 256 }, (_, i) => ({ ...mark, author: { name: String(i) } }))
  await records.transact('s', (current) => ({ ...current!, reactions: { n: 1, revision: 256, items: full } }))
  runner.emitAt({ type: 'conversation_reset' })
  await vi.advanceTimersByTimeAsync(100)
  expect((await records.get('s'))?.reactions).toEqual({ n: 1, revision: 257, items: [] })
  expect(send).toHaveBeenLastCalledWith({ type: 'reactions', conversation: 1, revision: 257, items: [] })
  await expect(channel.set(request, author, () => {})).rejects.toThrow('target unavailable')
  runner.emitAt({ ...user, uuid: 'fresh' })
  expect(await channel.set({ ...request, id: 'fresh' }, author, () => {})).toMatchObject({ revision: 258, items: [{ id: 'fresh' }] })
  channel.dispose()
})

it('cleans up even without subscribers but preserves post-reset marks on a restored log', async () => {
  const records = new SessionRecords(new MemorySessionRecordStore())
  await records.transact('s', () => ({ ...freshRecord('s'), reactions }))
  const runner = new ScriptedRunner('s', { cwd: '/tmp' }, { engine: 'provider' })
  runner.emitAt({ type: 'conversation_reset' })
  runner.emitAt(user)
  const service = new Reactions(records, new Presence())
  const stop = service.watch(runner)!
  expect((await records.get('s'))?.reactions).toEqual(reactions)
  runner.emitAt({ type: 'conversation_reset' })
  expect((await records.get('s'))?.reactions).toEqual({ n: 1, revision: 2, items: [] })
  stop()
})
