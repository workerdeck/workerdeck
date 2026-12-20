import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chunkShellInput, SHELL_INPUT_MAX } from '@workerdeck/protocol'
import { WorkerDeckClient, WorkerDeckError, unconfirmedInputOf } from '../src/index.ts'

// A socket the test drives by hand. The handles only ever touch onopen/onmessage/onclose/onerror,
// readyState and send/close, so this stands in for the whole WebSocket surface they depend on.
class FakeSocket {
  static opened: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readyState = 0
  readonly sent: string[] = []
  closed = false

  constructor(readonly url: string) {
    FakeSocket.opened.push(this)
  }

  send(payload: string): void {
    this.sent.push(payload)
  }

  close(): void {
    this.closed = true
  }

  accept(): void {
    this.readyState = 1
    this.onopen?.()
  }

  deliver(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }

  drop(): void {
    this.readyState = 3
    this.onclose?.()
  }
}

const SocketImpl = FakeSocket as unknown as typeof WebSocket

function makeClient(fetchImpl?: typeof fetch) {
  return new WorkerDeckClient({ baseUrl: 'http://host/v1', WebSocketImpl: SocketImpl, fetchImpl })
}

function latest() {
  return FakeSocket.opened.at(-1)!
}

// The handles defer their first connect a tick, so nothing exists until timers run.
function settle() {
  return vi.advanceTimersByTime(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.opened = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('handle listener registry', () => {
  it('unsubscribes only the listener that was returned for', () => {
    const handle = makeClient().attach('s1')
    settle()
    const seen: string[] = []
    const off = handle.on('connectionChange', () => seen.push('a'))
    handle.on('connectionChange', () => seen.push('b'))

    latest().accept()
    expect(seen).toEqual(['a', 'b'])

    off()
    latest().drop()
    expect(seen).toEqual(['a', 'b', 'b'])
    handle.detach()
  })

  it('delivers to every listener even when one throws', () => {
    const handle = makeClient().attach('s1')
    settle()
    const seen: string[] = []
    handle.on('connectionChange', () => {
      throw new Error('listener exploded')
    })
    handle.on('connectionChange', () => seen.push('after'))

    expect(() => latest().accept()).not.toThrow()
    expect(seen).toEqual(['after'])
    handle.detach()
  })
})

describe('SessionHandle reconnect', () => {
  it('backs off 500ms doubling to a 10s ceiling, and counts each attempt', () => {
    const handle = makeClient().attach('s1')
    settle()
    const attempts: number[] = []
    handle.on('reconnectAttempt', (n) => attempts.push(n))

    // Each drop schedules the next connect; the delay is what we are pinning.
    const delays = [500, 1000, 2000, 4000, 8000, 10_000, 10_000]
    for (const [index, delay] of delays.entries()) {
      const before = FakeSocket.opened.length
      latest().drop()
      // One tick short of the delay must not have reconnected yet.
      vi.advanceTimersByTime(delay - 1)
      expect(FakeSocket.opened.length, `attempt ${index + 1} fired early`).toBe(before)
      vi.advanceTimersByTime(1)
      expect(FakeSocket.opened.length, `attempt ${index + 1} did not fire`).toBe(before + 1)
    }
    expect(attempts).toEqual([1, 2, 3, 4, 5, 6, 7])
    handle.detach()
  })

  it('resets the backoff once a connection opens', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().drop()
    vi.advanceTimersByTime(500)
    latest().drop()
    vi.advanceTimersByTime(1000)

    latest().accept()
    const before = FakeSocket.opened.length
    latest().drop()
    vi.advanceTimersByTime(500)
    expect(FakeSocket.opened.length).toBe(before + 1)
    handle.detach()
  })

  it('does not reconnect when reconnect is off, nor after detach', () => {
    const noReconnect = makeClient().attach('s1', { reconnect: false })
    settle()
    const afterOpen = FakeSocket.opened.length
    latest().drop()
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.opened.length).toBe(afterOpen)
    noReconnect.detach()

    const handle = makeClient().attach('s2')
    settle()
    const socket = latest()
    handle.detach()
    expect(socket.closed).toBe(true)
    socket.drop()
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.opened.at(-1)).toBe(socket)
  })

  it('reconnectNow cancels the pending backoff and restarts it from 500ms', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().drop()
    vi.advanceTimersByTime(500)
    latest().drop()

    const before = FakeSocket.opened.length
    handle.reconnectNow()
    expect(FakeSocket.opened.length).toBe(before + 1)

    // The pending 1000ms timer must have been cleared, not merely raced.
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.opened.length).toBe(before + 1)

    latest().drop()
    vi.advanceTimersByTime(500)
    expect(FakeSocket.opened.length).toBe(before + 2)
    handle.detach()
  })

  it('never opens a second socket while one is still in its handshake', () => {
    const handle = makeClient().attach('s1')
    settle()
    const attempts: number[] = []
    handle.on('reconnectAttempt', (n) => attempts.push(n))
    const before = FakeSocket.opened.length
    handle.reconnectNow()
    expect(FakeSocket.opened.length).toBe(before)
    expect(attempts).toEqual([0])
    handle.detach()
  })

  it('reports a disconnect only for a socket that opened, and remembers having connected', () => {
    const handle = makeClient().attach('s1')
    settle()
    const changes: boolean[] = []
    handle.on('connectionChange', (open) => changes.push(open))
    latest().drop()
    expect(changes).toEqual([])
    expect(handle.everConnected).toBe(false)
    vi.advanceTimersByTime(500)
    latest().accept()
    latest().drop()
    expect(changes).toEqual([true, false])
    expect(handle.everConnected).toBe(true)
    handle.detach()
  })

  it('is a no-op when reconnectNow is called on a live socket', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    const before = FakeSocket.opened.length
    handle.reconnectNow()
    expect(FakeSocket.opened.length).toBe(before)
    handle.detach()
  })
})

describe('SessionHandle framing', () => {
  it('queues sends made before the socket opens and flushes them in order', () => {
    const handle = makeClient().attach('s1')
    settle()
    handle.send('first')
    handle.send('second')
    expect(latest().sent).toEqual([])

    latest().accept()
    expect(latest().sent).toEqual([])
    latest().deliver({ type: 'attached', protocolVersion: 1, session: { conversation: 3 }, replayingFrom: 0 })
    const sent = latest().sent.map((raw) => JSON.parse(raw) as { text: string; generation: number })
    expect(sent.map((frame) => [frame.text, frame.generation])).toEqual([
      ['first', 3],
      ['second', 3],
    ])

    handle.send('third')
    expect(latest().sent).toHaveLength(3)
    handle.detach()
  })

  it('pins reaction writes to the attached generation, orders snapshots and drops stale responses after reconnect', async () => {
    const change = { kind: 'user', id: 'u', emoji: 'heart', present: true } as const
    const hello = { type: 'attached', session: { conversation: 2 }, presence: { selfKey: 'me', reactions: true } }
    const frame = { type: 'reactions', conversation: 2, revision: 3, items: [] }
    const replies: ((value: Response) => void)[] = []
    const fetchImpl = vi.fn((_url: unknown, _init?: RequestInit) => new Promise<Response>((resolve) => replies.push(resolve)))
    const client = makeClient(fetchImpl)
    const handle = client.attach('s1')
    const seen = vi.fn()
    handle.on('reactions', seen)
    settle()
    latest().accept()
    latest().deliver({ ...hello, presence: { selfKey: 'me' } })
    await expect(handle.setReaction(change)).rejects.toThrow('unavailable')
    expect(fetchImpl).not.toHaveBeenCalled()
    latest().deliver(hello)
    client.noteConversation('s1', 3)
    const write = handle.setReaction(change)
    expect(fetchImpl.mock.calls[0]).toMatchObject([
      'http://host/v1/sessions/s1/reactions',
      { method: 'PUT', headers: { 'x-workerdeck-generation': '2' }, body: JSON.stringify({ ...change, expectedSelfKey: 'me' }) },
    ])
    latest().deliver(frame)
    latest().deliver({ ...frame, revision: 2 })
    latest().deliver({ ...frame, conversation: 3, revision: 10 })
    replies[0]!(Response.json({ ...frame, revision: 1 }))
    await write
    expect(seen).toHaveBeenCalledExactlyOnceWith(frame)
    expect(handle.lastSeq).toBe(0)
    const pending = handle.setReaction(change)
    latest().drop()
    expect(handle.reactions).toBeUndefined()
    handle.reconnectNow()
    latest().accept()
    latest().deliver(hello)
    replies[1]!(Response.json({ ...frame, revision: 4 }))
    await pending
    expect(handle.reactions).toBeUndefined()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(latest().sent).toEqual([])
    handle.detach()
  })
  it('shows past reactions without enabling writes', async () => {
    const handle = makeClient().attach('s1', { conversation: 1 })
    settle()
    latest().accept()
    const reactions = { type: 'reactions', conversation: 1, revision: 2, items: [] }
    latest().deliver({ type: 'attached', session: { conversation: 1 }, presence: { selfKey: 'me', reactions: true }, reactions })
    latest().deliver({ type: 'event', event: { type: 'session_closed', seq: 1 } })
    expect(handle.reactions).toEqual(reactions)
    expect(handle.canReact).toBe(false)
    await expect(handle.setReaction({ kind: 'user', id: 'u', emoji: 'laugh', present: true })).rejects.toThrow('unavailable')
    handle.detach()
  })
  it('negotiates presence per attach and never replays focus or typing', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    const hello = { type: 'attached', protocolVersion: 1, session: { conversation: 2 }, replayingFrom: 0 }
    latest().deliver(hello)
    handle.setViewing(true)
    handle.typing(1)
    expect(latest().sent).toEqual([])
    latest().deliver({ ...hello, presence: { selfKey: 'me' } })
    handle.setViewing(true)
    handle.typing('draft' as unknown as number)
    handle.typing(4097)
    handle.typing(-1)
    handle.typing(0.5)
    handle.setViewing(1 as unknown as boolean)
    handle.typing(9)
    expect(latest().sent.map((raw) => JSON.parse(raw))).toEqual([
      { type: 'presence', focused: true, generation: 2 },
      { type: 'typing', length: 9, generation: 2 },
    ])
    const frame = { type: 'presence', conversation: 2, viewers: [], typing: [] }
    const seen = vi.fn()
    handle.on('presence', seen)
    latest().deliver({ ...frame, conversation: 1 })
    latest().deliver(frame)
    expect(seen).toHaveBeenCalledExactlyOnceWith(frame)
    expect(handle.lastSeq).toBe(0)
    latest().drop()
    expect(handle.presenceKey).toBeUndefined()
    expect(handle.presence).toBeUndefined()
    handle.typing(12)
    handle.setViewing(true)
    handle.reconnectNow()
    latest().accept()
    latest().deliver(hello)
    expect(latest().sent).toEqual([])
    handle.detach()
  })

  it.each(['eviction', 'session_closed', 'failed'])('forgets viewers and ignores late frames after %s', (reason) => {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    latest().deliver({ type: 'attached', session: { conversation: 1 }, presence: { selfKey: 'me' } })
    const frame = { type: 'presence', conversation: 1, viewers: [{ key: 'other' }], typing: [] }
    latest().deliver(frame)
    expect(handle.presence).toEqual(frame)
    const ended = vi.fn()
    handle.on('presenceEnded', ended)
    latest().deliver(
      reason === 'eviction'
        ? { ...frame, ended: true, viewers: [] }
        : { type: 'event', event: { type: reason === 'failed' ? 'status_changed' : 'session_closed', status: reason, seq: 1 } },
    )
    latest().deliver(frame)
    expect(handle.presence).toBeUndefined()
    expect(handle.presenceKey).toBeUndefined()
    expect(ended).toHaveBeenCalledOnce()
    handle.detach()
  })

  it('sends the reviewed question revision and the conversation together', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    latest().deliver({ type: 'attached', protocolVersion: 1, session: { conversation: 2 }, replayingFrom: 0 })
    const answer = { updatedAt: 7, items: [{ choices: ['SQLite'], text: 'Local only' }] }
    handle.answerQuestion('q1', answer)
    expect(latest().sent.map((raw) => JSON.parse(raw))).toEqual([{ type: 'answer_question', id: 'q1', answer, generation: 2 }])
    handle.detach()
  })

  it('sends goal commands stamped with the conversation the socket attached to', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    latest().deliver({ type: 'attached', protocolVersion: 1, session: { conversation: 2 }, replayingFrom: 0 })
    handle.setGoal({ text: 'ship it', tokenBudget: 100 })
    handle.pauseGoal(true)
    handle.clearGoal()
    expect(latest().sent.map((raw) => JSON.parse(raw))).toEqual([
      { type: 'set_goal', text: 'ship it', tokenBudget: 100, generation: 2 },
      { type: 'pause_goal', paused: true, generation: 2 },
      { type: 'clear_goal', generation: 2 },
    ])
    handle.detach()
  })

  it('advances lastSeq and drops events that replay at or below it', () => {
    const handle = makeClient().attach('s1', { afterSeq: 5 })
    settle()
    const seqs: number[] = []
    handle.on('event', (event) => seqs.push(event.seq))

    latest().deliver({ type: 'event', event: { seq: 4 } })
    latest().deliver({ type: 'event', event: { seq: 5 } })
    latest().deliver({ type: 'event', event: { seq: 6 } })
    latest().deliver({ type: 'event', event: { seq: 6 } })
    latest().deliver({ type: 'event', event: { seq: 7 } })

    expect(seqs).toEqual([6, 7])
    expect(handle.lastSeq).toBe(7)
    handle.detach()
  })

  it('asks for a batched replay and unpacks an events frame in order, dropping what it already holds', () => {
    const handle = makeClient().attach('s1', { afterSeq: 5, batch: true })
    settle()
    expect(latest().url).toContain('batch=1')
    const seqs: number[] = []
    handle.on('event', (event) => seqs.push(event.seq))

    latest().deliver({ type: 'events', events: [{ seq: 5 }, { seq: 6 }, { seq: 7 }] })
    latest().deliver({ type: 'events', events: [{ seq: 7 }, { seq: 8 }] })
    latest().deliver({ type: 'event', event: { seq: 9 } })

    expect(seqs).toEqual([6, 7, 8, 9])
    expect(handle.lastSeq).toBe(9)
    handle.detach()
  })

  it('reattaches from lastSeq rather than the seq it was constructed with', () => {
    const handle = makeClient().attach('s1', { afterSeq: 5 })
    settle()
    latest().deliver({ type: 'event', event: { seq: 9 } })
    latest().drop()
    vi.advanceTimersByTime(500)
    expect(latest().url).toContain('afterSeq=9')
    handle.detach()
  })

  it('routes each server frame to its own event', () => {
    const handle = makeClient().attach('s1')
    settle()
    const seen: string[] = []
    handle.on('attached', () => seen.push('attached'))
    handle.on('protocolError', (message) => seen.push(`error:${message}`))

    latest().deliver({ type: 'attached' })
    latest().deliver({ type: 'protocol_error', message: 'bad frame' })

    expect(seen).toEqual(['attached', 'error:bad frame'])
    handle.detach()
  })
})

describe('SessionHandle prompt acks', () => {
  const prompts = (socket: FakeSocket) =>
    socket.sent.map((raw) => JSON.parse(raw) as { type: string; text: string; clientId?: string }).filter((f) => f.type === 'user_message')

  function connected() {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    latest().deliver({
      type: 'attached',
      protocolVersion: 1,
      session: { conversation: 1 },
      replayingFrom: 0,
    })
    return handle
  }

  it('gives every prompt its own clientId', () => {
    const handle = connected()
    handle.send('one')
    handle.send('two')
    const [one, two] = prompts(latest())
    expect(one!.clientId).toBeTruthy()
    expect(one!.clientId).not.toBe(two!.clientId)
    handle.detach()
  })

  it('resends an unacked prompt after a drop, before anything queued while down, and forgets an acked one', () => {
    const handle = connected()
    handle.send('acked')
    handle.send('lost')
    const [acked, lost] = prompts(latest())
    latest().deliver({ type: 'ack', clientId: acked!.clientId })
    latest().drop()
    handle.send('while down')
    vi.advanceTimersByTime(500)
    latest().accept()
    expect(prompts(latest()).map((f) => [f.text, f.clientId])).toEqual([
      ['lost', lost!.clientId],
      ['while down', expect.any(String)],
    ])
    handle.detach()
  })

  it('keeps the conversation a prompt was written for across a reconnect, and hands a stale refusal back as unsent text', () => {
    const handle = connected()
    const stale: string[] = []
    handle.on('undeliveredPrompt', ({ text }) => stale.push(text))
    handle.send('for one')
    const [written] = prompts(latest())
    latest().drop()
    vi.advanceTimersByTime(500)
    latest().accept()
    latest().deliver({ type: 'attached', protocolVersion: 1, session: { conversation: 2 }, replayingFrom: 0 })
    const [resent] = latest().sent.map((raw) => JSON.parse(raw) as { generation: number; clientId: string })
    expect(resent).toMatchObject({ generation: 1, clientId: written!.clientId })
    latest().deliver({ type: 'ack', clientId: written!.clientId, notDelivered: true })
    expect(stale).toEqual(['for one'])
    const uncertain: boolean[] = []
    handle.on('undeliveredPrompt', (prompt) => uncertain.push(prompt.uncertain === true))
    handle.send('maybe')
    const maybe = JSON.parse(latest().sent.at(-1)!) as { clientId: string }
    latest().deliver({ type: 'ack', clientId: maybe.clientId, uncertain: true })
    expect(uncertain).toEqual([true])
    handle.send('for two')
    expect(JSON.parse(latest().sent.at(-1)!)).toMatchObject({ text: 'for two', generation: 2 })
    handle.detach()
  })

  it('sends nothing before the attach names the conversation, even across a drop', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    handle.send('once')
    latest().drop()
    vi.advanceTimersByTime(500)
    latest().accept()
    expect(prompts(latest())).toEqual([])
    handle.detach()
  })
})

describe('shell input chunking', () => {
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'
  const utf8 = (text: string) => Buffer.byteLength(text, 'utf8')

  it('keeps input within the limit as one chunk', () => {
    expect(chunkShellInput('ls -la\r')).toEqual(['ls -la\r'])
    expect(chunkShellInput('')).toEqual([''])
  })

  it('splits a 10k paste into chunks that stay under the limit and rejoin exactly', () => {
    const paste = 'abcdefghij'.repeat(1000)
    const chunks = chunkShellInput(paste)
    expect(chunks.length).toBe(3)
    expect(chunks.join('')).toBe(paste)
    expect(chunks.every((chunk) => utf8(chunk) <= SHELL_INPUT_MAX && chunk.length <= SHELL_INPUT_MAX)).toBe(true)
  })

  it('never splits a grapheme at the boundary', () => {
    const paste = 'a'.repeat(SHELL_INPUT_MAX - 3) + family + 'b'.repeat(100)
    const chunks = chunkShellInput(paste)
    expect(chunks).toEqual(['a'.repeat(SHELL_INPUT_MAX - 3), family + 'b'.repeat(100)])
  })

  it('counts multibyte text in UTF-8 bytes', () => {
    const paste = '\u00e9'.repeat(SHELL_INPUT_MAX)
    const chunks = chunkShellInput(paste)
    expect(chunks.map(utf8)).toEqual([SHELL_INPUT_MAX, SHELL_INPUT_MAX])
    expect(chunks.join('')).toBe(paste)
  })

  it('sends a grapheme larger than the limit alone', () => {
    expect(chunkShellInput('ab' + family + 'cd', 4)).toEqual(['ab', family, 'cd'])
  })

  it('writeShell sends one frame per chunk, in order', () => {
    const handle = makeClient().attach('s1')
    settle()
    latest().accept()
    latest().deliver({ type: 'attached', protocolVersion: 1, session: { conversation: 1 }, replayingFrom: 0 })
    const paste = 'x'.repeat(SHELL_INPUT_MAX * 2 + 10)
    handle.writeShell('sh1', paste)
    const frames = latest().sent.map((raw) => JSON.parse(raw) as { type: string; shellId: string; data: string })
    expect(frames.map((frame) => frame.data.length)).toEqual([SHELL_INPUT_MAX, SHELL_INPUT_MAX, 10])
    expect(frames.every((frame) => frame.type === 'shell_input' && frame.shellId === 'sh1')).toBe(true)
    handle.detach()
  })
})

describe('QueueHandle', () => {
  it('backs off on the same ladder as SessionHandle', () => {
    const handle = makeClient().attachQueue()
    settle()
    for (const delay of [500, 1000, 2000, 4000, 8000, 10_000, 10_000]) {
      const before = FakeSocket.opened.length
      latest().drop()
      vi.advanceTimersByTime(delay - 1)
      expect(FakeSocket.opened.length).toBe(before)
      vi.advanceTimersByTime(1)
      expect(FakeSocket.opened.length).toBe(before + 1)
    }
    handle.detach()
  })

  it('emits stats alongside attached, and honours reconnect: false', () => {
    const handle = makeClient().attachQueue()
    settle()
    const seen: string[] = []
    handle.on('attached', () => seen.push('attached'))
    handle.on('stats', () => seen.push('stats'))
    handle.on('event', () => seen.push('event'))

    latest().deliver({ type: 'queue_attached', stats: { pending: 0 } })
    latest().deliver({ type: 'job_event', event: {} })
    latest().deliver({ type: 'queue_stats', stats: { pending: 1 } })
    expect(seen).toEqual(['attached', 'stats', 'event', 'stats'])
    handle.detach()

    const once = makeClient().attachQueue({ reconnect: false })
    settle()
    const before = FakeSocket.opened.length
    latest().drop()
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.opened.length).toBe(before)
    once.detach()
  })
})

describe('error mapping', () => {
  const respond = (status: number, body: unknown, ok = status < 400) =>
    ({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(''),
      blob: () => Promise.resolve({}),
    }) as unknown as Response

  it('raises the server error text and status from a JSON route', async () => {
    const client = makeClient(() => Promise.resolve(respond(403, { error: 'scope refused' })))
    await expect(client.listSessions()).rejects.toMatchObject({ name: 'WorkerDeckError', message: 'scope refused', status: 403 })
  })

  it('falls back to a method-and-path message when the body carries no error', async () => {
    const client = makeClient(() => Promise.resolve(respond(500, {})))
    await expect(client.listSessions()).rejects.toThrow('GET /sessions failed with 500')
  })

  it('survives a body that is not JSON at all', async () => {
    const client = makeClient(() =>
      Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new Error('not json')) } as unknown as Response),
    )
    await expect(client.listSessions()).rejects.toBeInstanceOf(WorkerDeckError)
  })

  it('maps byte routes onto the same error type with their own message', async () => {
    const client = makeClient(() => Promise.resolve(respond(404, {})))
    await expect(client.projectIcon('s1')).rejects.toMatchObject({ name: 'WorkerDeckError', status: 404 })
    await expect(client.projectIcon('s1')).rejects.toThrow('project icon request failed with 404')
    await expect(client.readProducedFile('s1', 'f1')).rejects.toThrow('produced file request failed with 404')
    await expect(client.fetchSessionFile('s1', 'a.txt')).rejects.toThrow('GET file failed with 404')
    await expect(client.toolResultImage('s1', 1, 't1', 0)).rejects.toThrow('image part request failed with 404')
    await expect(client.readAttachment('s1', 'a1')).rejects.toThrow('attachment request failed with 404')
  })
})

describe('attachment bytes', () => {
  it('reads a sent attachment through fetchImpl with the gateway key header', async () => {
    const calls: { url: string; headers: unknown }[] = []
    const bytes = new Blob(['png'], { type: 'image/png' })
    const client = new WorkerDeckClient({
      baseUrl: 'http://host/v1',
      WebSocketImpl: SocketImpl,
      headers: { authorization: 'Bearer k' },
      fetchImpl: (url, init) => {
        calls.push({ url: String(url), headers: init?.headers })
        return Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve(bytes) } as unknown as Response)
      },
    })
    await expect(client.readAttachment('s1', 'att 1')).resolves.toBe(bytes)
    expect(calls).toEqual([{ url: 'http://host/v1/sessions/s1/attachments/att%201', headers: { authorization: 'Bearer k' } }])
  })
})

describe('agent conversations', () => {
  it('lists deleted agents from the retired view', async () => {
    const calls: string[] = []
    const retired = [{ id: 'ag', name: 'WD-Test', retiredAt: 5, conversations: [{ n: 1 }] }]
    const client = makeClient((url, init) => {
      calls.push(`${init?.method} ${String(url)}`)
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ retired }) } as unknown as Response)
    })
    await expect(client.retiredAgents()).resolves.toEqual(retired)
    expect(calls).toEqual(['GET http://host/v1/agents?retired=1'])
  })
})

describe('stable session address', () => {
  function recording(calls: { method?: string; url: string; body?: unknown; generation?: string }[], answer: unknown = {}) {
    return makeClient((url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({
        method: init?.method,
        url: String(url),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        ...(headers['x-workerdeck-generation'] ? { generation: headers['x-workerdeck-generation'] } : {}),
      })
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) } as unknown as Response)
    })
  }

  it('posts a parked answer under the session conversation header', async () => {
    const calls: { method?: string; url: string; body?: unknown; generation?: string }[] = []
    const client = recording(calls, { ok: true })
    client.noteConversation('s1', 2)
    const answer = { updatedAt: 7, items: [{ choices: ['SQLite'] }] }
    await client.answerQuestion('s1', 'q/1', answer)
    expect(calls).toEqual([{ method: 'POST', url: 'http://host/v1/sessions/s1/questions/q%2F1/answer', body: answer, generation: '2' }])
  })

  it('sets, pauses and clears a goal under the session conversation header', async () => {
    const calls: { method?: string; url: string; body?: unknown; generation?: string }[] = []
    const client = recording(calls, { session: { id: 's1', conversation: 2 }, goal: null })
    client.noteConversation('s1', 2)
    await client.setGoal('s1', { text: 'tests pass' })
    await client.pauseGoal('s1', false)
    expect(await client.clearGoal('s1')).toMatchObject({ goal: null })
    expect(calls).toEqual([
      { method: 'POST', url: 'http://host/v1/sessions/s1/goal', body: { text: 'tests pass' }, generation: '2' },
      { method: 'POST', url: 'http://host/v1/sessions/s1/goal/pause', body: { paused: false }, generation: '2' },
      { method: 'DELETE', url: 'http://host/v1/sessions/s1/goal', generation: '2' },
    ])
  })

  it('pins a goal change to the conversation the caller names, not the one cached since', async () => {
    const calls: { method?: string; url: string; body?: unknown; generation?: string }[] = []
    const client = recording(calls, { goal: null })
    client.noteConversation('s1', 2)
    await client.setGoal('s1', { text: 'old task' }, 1)
    await client.pauseGoal('s1', true, 1)
    await client.clearGoal('s1', 1)
    expect(calls.map((call) => call.generation)).toEqual(['1', '1', '1'])
  })

  it('cuts with the conversation in the body, never the header, and reads the history by n', async () => {
    const calls: { method?: string; url: string; body?: unknown; generation?: string }[] = []
    const client = recording(calls, { session: { id: 's1', conversation: 3 }, conversation: 3 })
    client.noteConversation('s1', 2)
    await client.newConversation('s1', { expectedGeneration: 2, prompt: 'next' })
    await client.retryConversationStart('s1', 3)
    await client.settlePendingPrompt('s1', false, 3)
    await client.conversations('s1')
    await client.conversationHistory('s1', 1)
    expect(calls).toEqual([
      { method: 'POST', url: 'http://host/v1/sessions/s1/conversations', body: { expectedGeneration: 2, prompt: 'next' } },
      { method: 'POST', url: 'http://host/v1/sessions/s1/conversations/retry', body: { expectedGeneration: 3 } },
      { method: 'POST', url: 'http://host/v1/sessions/s1/conversations/pending', body: { expectedGeneration: 3, send: false } },
      { method: 'GET', url: 'http://host/v1/sessions/s1/conversations' },
      { method: 'GET', url: 'http://host/v1/sessions/s1/conversations/1' },
    ])
    expect(client.conversationOf('s1')).toBe(3)
  })

  it('edits the next conversation settings by PATCH and erases a past conversation by DELETE, both under the one id', async () => {
    const calls: { method?: string; url: string; body?: unknown; generation?: string }[] = []
    const client = recording(calls, { session: { id: 's1', conversation: 2 }, settings: { model: 'm2' } })
    client.noteConversation('s1', 2)
    expect((await client.updateSessionSettings('s1', { model: 'm2', permissionMode: null })).settings).toEqual({ model: 'm2' })
    await client.eraseConversation('s1', 1)
    expect(calls).toEqual([
      { method: 'PATCH', url: 'http://host/v1/sessions/s1', body: { config: { model: 'm2', permissionMode: null } }, generation: '2' },
      { method: 'DELETE', url: 'http://host/v1/sessions/s1/conversations/1' },
    ])
  })

  it('attaches a past conversation read-only without moving the current token', () => {
    const client = makeClient()
    client.noteConversation('s1', 3)
    const handle = client.attach('s1', { conversation: 1 })
    settle()
    expect(latest().url).toBe('ws://host/v1/sessions/s1/ws?afterSeq=0&conversation=1')
    latest().accept()
    latest().deliver({ type: 'attached', session: { id: 's1', conversation: 1, lastSeq: 0 }, replayingFrom: 0, protocolVersion: 1 })
    expect(handle.conversation).toBe(1)
    expect(client.conversationOf('s1')).toBe(3)
    handle.detach()
  })

  it('reads an unconfirmed-input refusal into what a discard binds, then confirms it bound to that revision', async () => {
    const refusal = {
      error: 'the engine cannot confirm queued input was consumed',
      code: 'unconfirmed_input',
      conversation: 2,
      inputRevision: 'r.3',
      pendingInput: 1,
      mayIncludePeer: true,
    }
    const calls: { method?: string; url: string; body?: unknown }[] = []
    let refuse = true
    const client = makeClient((url, init) => {
      calls.push({ method: init?.method, url: String(url), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
      const status = refuse ? 409 : 200
      refuse = false
      return Promise.resolve({
        ok: status < 400,
        status,
        json: () => Promise.resolve(status === 409 ? refusal : { session: { id: 's1', conversation: 3 }, conversation: 3 }),
      } as unknown as Response)
    })
    const error = await client.newConversation('s1', { expectedGeneration: 2 }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkerDeckError)
    expect((error as WorkerDeckError).code).toBe('unconfirmed_input')
    const found = unconfirmedInputOf(error)
    expect(found).toEqual(refusal)
    await client.discardAndCut('s1', { expectedGeneration: found!.conversation, inputRevision: found!.inputRevision })
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      url: 'http://host/v1/sessions/s1/conversations/discard',
      body: { expectedGeneration: 2, inputRevision: 'r.3' },
    })
    expect(unconfirmedInputOf(new WorkerDeckError('busy', 409, { error: 'busy' }))).toBeUndefined()
    expect(unconfirmedInputOf(new Error('x'))).toBeUndefined()
  })
})
