import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { personHue, type PresenceFrame, type SessionInfo } from '@workerdeck/protocol'
import { Presence } from '../src/services/presence.ts'

const author = { name: 'Ada', login: 'ADA@example.test' }
const info: SessionInfo = { id: 's', conversation: 1, cwd: '', status: 'idle', createdAt: 0, lastSeq: 0, pendingPermissionCount: 0 }
const focus = { type: 'presence', generation: 1, focused: true } as const
const typing = { type: 'typing', generation: 1, length: 7 } as const

describe('viewers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup() {
    const service = new Presence()
    const ada = service.person(author)!
    const frames: PresenceFrame[] = []
    const socket = service.bind('s', 1, ada, (frame) => frames.push(frame))
    return { service, ada, frames, socket }
  }

  it('deduplicates logins, isolates conversations and forgets the last socket', () => {
    const { service, ada, socket } = setup()
    const second = service.bind('s', 1, service.person({ ...author, login: author.login.toLowerCase() })!, vi.fn())
    expect(service.person(author)).toEqual({ name: 'Ada', hue: personHue(author), key: expect.any(String) })
    expect(new Presence().person(author)?.key).not.toEqual(ada.key)
    expect(service.decorate(info, ada)).toBe(info)
    socket.receive(focus)
    second.receive(focus)
    expect(service.decorate(info, ada)).toEqual({ ...info, viewers: [ada], viewerSelfKey: ada.key })
    expect(service.decorate(info, undefined)).toBe(info)
    expect(service.decorate({ ...info, conversation: 2 }, ada).viewers).toBeUndefined()
    second.leave()
    expect(service.decorate(info, ada).viewers).toEqual([ada])
    socket.leave()
    socket.leave()
    socket.receive(focus)
    expect(service.decorate(info, ada)).toBe(info)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects invalid, stale and hidden typing and expires typing independently of focus renewals', () => {
    const { service, ada, frames, socket } = setup()
    socket.receive(typing)
    socket.receive({ ...focus, generation: 2 })
    expect(frames).toEqual([])
    socket.receive(focus)
    socket.receive({ ...typing, length: 4097 })
    socket.receive({ ...typing, length: 1.2 })
    socket.receive({ ...typing, text: 'secret' } as typeof typing)
    vi.advanceTimersByTime(100)
    expect(frames.at(-1)?.typing).toEqual([])
    socket.receive(typing)
    socket.receive({ ...typing, length: 50 })
    vi.advanceTimersByTime(100)
    expect(frames.at(-1)?.typing).toEqual([{ key: ada.key, length: 7, ttlMs: expect.any(Number) }])
    vi.advanceTimersByTime(3000)
    socket.receive(focus)
    vi.advanceTimersByTime(3000)
    expect(frames.at(-1)?.typing).toEqual([])
    expect(service.decorate(info, ada).viewers).toEqual([ada])
    vi.advanceTimersByTime(42_100)
    expect(frames.at(-1)?.viewers).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the other tab typing through a submit, then clears on blur', () => {
    const { service, ada, frames, socket } = setup()
    const second = service.bind('s', 1, ada, vi.fn())
    socket.receive(focus)
    second.receive(focus)
    second.receive(typing)
    vi.advanceTimersByTime(200)
    socket.receive({ ...typing, length: 20 })
    vi.advanceTimersByTime(200)
    expect(frames.at(-1)?.typing[0]?.length).toBe(20)
    socket.clearTyping()
    vi.advanceTimersByTime(200)
    expect(frames.at(-1)?.typing[0]?.length).toBe(7)
    second.receive({ ...focus, focused: false })
    vi.advanceTimersByTime(200)
    expect(frames.at(-1)?.typing).toEqual([])
    expect(frames.at(-1)?.viewers).toEqual([ada])
    service.clear('s')
    expect(vi.getTimerCount()).toBe(0)
  })
})
