import { describe, expect, it } from 'vitest'
import { contextLevel, type ContextReading, type MessageOrigin, type SessionEventBody } from '@workerdeck/protocol'
import { claudeHistoryEvents } from '../src/engines/claude/history.ts'
import { codexHistoryEvents } from '../src/engines/codex/history.ts'
import { AcpTranscript } from '../src/engines/acp/updates.ts'
import { ContextNotices, contextNoticeEnvelope, contextNoticeText, type ContextNoticeAudience } from '../src/lib/context-notices.ts'
import { peerContextPreview, withPeerContext, withoutPeerContext } from '../src/lib/peers.ts'

const WINDOW = 1_000_000

function at(totalTokens: number, autoCompactAt?: number): ContextReading {
  return { totalTokens, maxTokens: WINDOW, percentage: (totalTokens / WINDOW) * 100, ...(autoCompactAt ? { autoCompactAt } : {}) }
}

function tracker(audience: () => ContextNoticeAudience | undefined = () => ({ kind: 'person' })) {
  const state: { reading?: ContextReading } = {}
  const events: SessionEventBody[] = []
  const notices = new ContextNotices(
    audience,
    () => state.reading,
    (event) => events.push(event),
  )
  const deliver = () => {
    const notice = notices.claim()
    if (notice) {
      notices.confirm(notice)
    }
    return notice?.level
  }
  return { state, events, notices, deliver }
}

function compacted(over: Partial<Extract<SessionEventBody, { type: 'context_compacted' }>> = {}): SessionEventBody {
  return { type: 'context_compacted', uuid: 'c1', ...over }
}

describe('contextLevel', () => {
  it.each([
    [at(299_999), undefined],
    [at(300_000), 'caution'],
    [at(499_999), 'caution'],
    [at(500_000), 'critical'],
    [at(195_000, 245_000), undefined],
    [at(196_000, 245_000), 'caution'],
    [at(900_000, 967_000), 'caution'],
    [undefined, undefined],
  ] as const)('%j is %s', (reading, level) => {
    expect(contextLevel(reading)).toBe(level)
  })
})

describe('ContextNotices', () => {
  it('sends each level once', () => {
    const { state, deliver, events } = tracker()
    expect(deliver()).toBeUndefined()
    state.reading = at(310_000)
    expect([deliver(), deliver()]).toEqual(['caution', undefined])
    state.reading = at(510_000)
    expect([deliver(), deliver()]).toEqual(['critical', undefined])
    state.reading = at(290_000)
    expect(deliver()).toBeUndefined()
    state.reading = at(600_000)
    expect(deliver()).toBeUndefined()
    expect(events.map((event) => event.type)).toEqual(['context_notice', 'context_notice'])
  })

  it('sends only critical when both levels are crossed at once', () => {
    const { state, deliver } = tracker()
    state.reading = at(700_000)
    expect([deliver(), deliver()]).toEqual(['critical', undefined])
  })

  it('holds one claim at a time, and a released one is claimed again from the newest reading', () => {
    const { state, notices, events } = tracker()
    state.reading = at(310_000)
    const first = notices.claim()!
    expect(notices.claim()).toBeUndefined()
    notices.release(first)
    expect(notices.sent).toBeUndefined()
    state.reading = at(520_000)
    expect(notices.claim()!.level).toBe('critical')
    expect(events).toEqual([])
  })

  it('asks the switch at every claim', () => {
    let on = false
    const { state, deliver } = tracker(() => (on ? { kind: 'person' } : undefined))
    state.reading = at(310_000)
    expect(deliver()).toBeUndefined()
    on = true
    expect(deliver()).toBe('caution')
  })

  it('starts over after a compaction, once a reading of the new context arrives', () => {
    const { state, notices, deliver } = tracker()
    state.reading = at(310_000)
    expect(deliver()).toBe('caution')
    state.reading = at(600_000)
    notices.observe(compacted({ pending: true }))
    expect(deliver()).toBeUndefined()
    notices.observe(compacted())
    expect(deliver()).toBeUndefined()
    expect(notices.sent).toBeUndefined()
    state.reading = at(320_000)
    expect(deliver()).toBe('caution')
  })

  it('keeps the level through a failed compaction and a sub-agent’s own', () => {
    const { state, notices, deliver } = tracker()
    state.reading = at(310_000)
    deliver()
    notices.observe(compacted({ pending: true }))
    notices.observe(compacted({ error: 'refused' }))
    notices.observe(compacted({ parentToolUseId: 'agent-1' }))
    expect(notices.sent).toBe('caution')
    expect(deliver()).toBeUndefined()
  })

  it('claims again once an interrupted compaction never settled', () => {
    const { state, notices, deliver } = tracker()
    state.reading = at(310_000)
    notices.observe(compacted({ pending: true }))
    notices.observe({ type: 'status_changed', status: 'idle' })
    expect(deliver()).toBe('caution')
  })

  it('drops a claim the reset overtook: no row and no level in the new conversation', () => {
    const { state, notices, events } = tracker()
    state.reading = at(310_000)
    const notice = notices.claim()!
    notices.observe({ type: 'conversation_reset' })
    notices.confirm(notice)
    expect(events).toEqual([])
    expect(notices.sent).toBeUndefined()
  })

  it('a carried level is not sent again, the next one is', () => {
    const { state, notices, deliver } = tracker()
    notices.carry('caution')
    state.reading = at(310_000)
    expect(deliver()).toBeUndefined()
    state.reading = at(510_000)
    expect(deliver()).toBe('critical')
  })
})

describe('contextNoticeText', () => {
  it('names the numbers and the audience’s own next step', () => {
    const red = (audience: ContextNoticeAudience) => contextNoticeText('critical', at(500_000), audience)
    expect(red({ kind: 'member', lead: 'Atlas' })).toMatch(/50% \(500k of 1M tokens\).*your lead, Atlas/)
    expect(red({ kind: 'self' })).toContain('context_reset')
    expect(red({ kind: 'person' })).not.toContain('context_reset')
  })

  it('asks for no reset at caution, whoever reads it', () => {
    for (const audience of [{ kind: 'self' }, { kind: 'person' }, { kind: 'member', lead: 'Atlas' }] as const) {
      const text = contextNoticeText('caution', at(310_000), audience)
      expect(text).toMatch(/31% \(310k of 1M tokens\)\. No need to stop, hurry or reset/)
      expect(text).not.toContain('context_reset')
    }
  })

  it('near a compaction point says so and asks for no reset', () => {
    const text = contextNoticeText('caution', at(196_000, 245_000), { kind: 'self' })
    expect(text).toMatch(/196k tokens.*compacts.*245k.*handoff notes now/)
    expect(text).not.toContain('context_reset')
  })
})

describe('a notice in the engine’s own history', () => {
  const text = contextNoticeText('caution', at(310_000), { kind: 'member', lead: 'A <b>\nz' })
  const envelope = contextNoticeEnvelope('caution', text)
  const notice = expect.objectContaining({ type: 'context_notice', level: 'caution', text })
  const origin: MessageOrigin = { kind: 'peer', sessionId: 'abc', name: 'Lead', engine: 'claude' }
  const author = { name: 'Ruli' }
  const sent: [string, string, Record<string, unknown>][] = [
    ['plain', 'ship it', {}],
    ['peer', withPeerContext('ship it', { origin }), { origin }],
    ['person', withPeerContext('ship it', { author, attribution: {} }), { author }],
  ]

  it.each(sent)('comes off a %s message, glued or apart', (_name, body, extra) => {
    for (const gap of ['', '\n', '\n\n']) {
      expect(withoutPeerContext(`${body}${gap}${envelope}`)).toEqual({ text: 'ship it', ...extra, notice })
    }
    expect(peerContextPreview(`${body}\n\n${envelope}`)).toBe('ship it')
    expect(peerContextPreview(`${body}\n\n${envelope.slice(0, 60)}`)).toBe('ship it')
  })

  it('leaves a quoted notice in the middle alone', () => {
    const quoted = `see ${envelope} above`
    expect(withoutPeerContext(quoted)).toEqual({ text: quoted })
    expect(peerContextPreview(quoted)).toBe(quoted)
  })

  it.each(sent)('claude draws the %s message as typed', (_name, body, extra) => {
    const content = [
      { type: 'text', text: body },
      { type: 'text', text: envelope },
    ]
    const events = claudeHistoryEvents([
      { type: 'user', uuid: 'u1', session_id: 's', message: { role: 'user', content }, parent_tool_use_id: null } as never,
    ])
    expect(events).toEqual([expect.objectContaining({ message: expect.objectContaining({ content: 'ship it' }), ...extra }), notice])
  })

  it.each(sent)('codex draws the %s message as typed, and a steered notice as its row alone', (_name, body, extra) => {
    const user = (id: string, ...texts: string[]) => ({
      id,
      type: 'userMessage',
      content: texts.map((part) => ({ type: 'text', text: part })),
    })
    const events = codexHistoryEvents([{ items: [user('a', body, envelope), user('b', envelope)] }] as never)
    expect(events).toEqual([
      expect.objectContaining({ type: 'user_message', message: { role: 'user', content: 'ship it' }, ...extra }),
      notice,
      notice,
    ])
  })

  it.each(sent)('gemini draws the %s message as typed', (_name, body, extra) => {
    const events: SessionEventBody[] = []
    const transcript = new AcpTranscript({
      emit: (event: SessionEventBody) => events.push(event),
      model: () => 'm',
      partials: () => false,
    } as never)
    transcript.setReplaying(true)
    for (const chunk of [body, envelope]) {
      transcript.apply({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: chunk } })
    }
    transcript.flush()
    expect(events).toEqual([expect.objectContaining({ message: { role: 'user', content: 'ship it' }, ...extra }), notice])
  })
})
