import { headingSpeaker, messageSpeaker, speakerKey, speakerLabel, turnSpeaker, type MessageAuthor, type RowSpeech } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'
import { describe, expect, it } from 'vitest'
import type { TranscriptRow } from '../src/components/agent/transcript-rows.ts'
import { rowSpeech } from '../src/lib/speakers.ts'

const ANA: MessageAuthor = { name: 'Ana', login: 'ana@example.com' }
const BEN: MessageAuthor = { name: 'Ben' }

function user(id: string, extra: Partial<Extract<TranscriptItem, { kind: 'user' }>> = {}): TranscriptRow {
  return { key: id, item: { kind: 'user', id, text: 'hi', ...extra } as TranscriptItem, index: 0 }
}

function text(id: string): TranscriptRow {
  return { key: id, item: { kind: 'assistant_text', id, text: 'ok' } as TranscriptItem, index: 0 }
}

function call(id: string, name = 'Bash'): TranscriptRow {
  return { key: id, item: { kind: 'tool_call', id, name, input: {} } as TranscriptItem, index: 0 }
}

function lane(rows: TranscriptRow[], you?: MessageAuthor) {
  const speech: RowSpeech[] = rows.map((row) => rowSpeech(row, you))
  return rows.map((row, index) => ({
    key: row.key,
    face: speakerKey(turnSpeaker(speech[index - 1], speech[index])) ?? null,
    heading: speakerKey(headingSpeaker(speech[index - 1], speech[index])) ?? null,
  }))
}

describe('messageSpeaker', () => {
  it('names the peer a message came from, with a fallback name', () => {
    expect(messageSpeaker({ origin: { kind: 'peer', sessionId: 's1', name: 'Neon' } })).toEqual({ kind: 'agent', name: 'Neon', sessionId: 's1' })
    expect(messageSpeaker({ origin: { kind: 'peer', sessionId: 's1' }, author: ANA })).toEqual({ kind: 'agent', name: 'peer', sessionId: 's1' })
  })

  it('falls back from the author to the reader', () => {
    expect(messageSpeaker({ author: ANA }, BEN)).toEqual({ kind: 'person', author: ANA })
    expect(messageSpeaker({}, BEN)).toEqual({ kind: 'person', author: BEN })
    expect(messageSpeaker({})).toEqual({ kind: 'person', author: undefined })
  })
})

describe('speakerKey and speakerLabel', () => {
  it('keys a person by login, then name', () => {
    expect(speakerKey({ kind: 'person', author: ANA })).toBe('person:ana@example.com')
    expect(speakerKey({ kind: 'person', author: BEN })).toBe('person:Ben')
    expect(speakerKey({ kind: 'person' })).toBe('person:')
    expect(speakerKey({ kind: 'agent', name: 'Neon' })).toBe('agent:Neon')
    expect(speakerKey({ kind: 'self' })).toBe('self')
    expect(speakerKey(undefined)).toBeUndefined()
  })

  it('calls the reader You and everyone else by name', () => {
    expect(speakerLabel({ kind: 'person', author: ANA }, 'Mythos', ANA)).toBe('You')
    expect(speakerLabel({ kind: 'person', author: ANA }, 'Mythos', BEN)).toBe('Ana')
    expect(speakerLabel({ kind: 'person', author: ANA }, 'Mythos')).toBe('Ana')
    expect(speakerLabel({ kind: 'person' }, 'Mythos')).toBe('You')
    expect(speakerLabel({ kind: 'self' }, 'Mythos')).toBe('Mythos')
    expect(speakerLabel({ kind: 'agent', name: 'Neon' }, 'Mythos')).toBe('Neon')
  })
})

describe('rowSpeech', () => {
  it('gives prose rows no speaker and folded rows the agent', () => {
    expect(rowSpeech({ key: 'recap', line: 'so far' })).toEqual({})
    expect(rowSpeech({ key: 'brief', text: 'brief' })).toEqual({})
    expect(rowSpeech(undefined)).toEqual({})
    expect(rowSpeech({ key: 'run:a', run: [], indices: [], index: 0 })).toEqual({ speaker: { kind: 'self' } })
  })

  it('marks a peer send under either tool name', () => {
    expect(rowSpeech(call('a', 'peers_send')).peerSend).toBe(true)
    expect(rowSpeech(call('a', 'mcp__workerdeck__peers_send')).peerSend).toBe(true)
    expect(rowSpeech(call('a'))).toEqual({ speaker: { kind: 'self' } })
  })
})

describe('the lane', () => {
  it('opens a turn where the speaker changes', () => {
    expect(lane([user('u1', { author: ANA }), text('a1'), call('c1'), user('u2', { author: BEN }), user('u3', { author: BEN })])).toEqual([
      { key: 'u1', face: 'person:ana@example.com', heading: 'person:ana@example.com' },
      { key: 'a1', face: 'self', heading: 'self' },
      { key: 'c1', face: null, heading: null },
      { key: 'u2', face: 'person:Ben', heading: 'person:Ben' },
      { key: 'u3', face: null, heading: null },
    ])
  })

  it('treats an unsigned message as the reader, so it joins their own turn', () => {
    expect(lane([user('u1', { author: ANA }), user('u2')], ANA).map((row) => row.face)).toEqual(['person:ana@example.com', null])
    expect(lane([user('u1', { author: ANA }), user('u2')]).map((row) => row.face)).toEqual(['person:ana@example.com', 'person:'])
  })

  it('leaves a peer send without a heading and gives the next row the name back', () => {
    expect(lane([user('u1'), call('p1', 'peers_send'), text('a1'), call('p2', 'peers_send'), call('p3', 'peers_send'), text('a2')])).toEqual([
      { key: 'u1', face: 'person:', heading: 'person:' },
      { key: 'p1', face: 'self', heading: null },
      { key: 'a1', face: null, heading: 'self' },
      { key: 'p2', face: null, heading: null },
      { key: 'p3', face: null, heading: null },
      { key: 'a2', face: null, heading: 'self' },
    ])
  })

  it('restarts the turn after a row that is not speech', () => {
    expect(lane([text('a1'), { key: 'recap', line: 'so far' }, text('a2')]).map((row) => row.face)).toEqual(['self', null, 'self'])
  })

  it('heads a peer message with the peer', () => {
    const rows = [text('a1'), user('u1', { origin: { kind: 'peer', sessionId: 's1', name: 'Neon' } })]
    expect(lane(rows)[1]).toEqual({ key: 'u1', face: 'agent:Neon', heading: 'agent:Neon' })
  })
})
