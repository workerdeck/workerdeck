import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import type { AttachedFrame, ReactionsFrame, SessionInfo, SetReactionRequest } from '@workerdeck/protocol'
import { createWorkerServer, createFileSessionRecordStore, type SessionRecordStore } from '../src/index.ts'
import { changeReactions, ReactionLimits, supportsReactions, type StoredReactions } from '../src/services/reactions.ts'
import { frameCollector, gatewayFixture, listenOn, settled } from './helpers.ts'
import { SnapshotRunner } from './snapshot-runner.ts'

const fixture = gatewayFixture('wd-reactions-')
const json = { 'content-type': 'application/json' }
const generation = { 'x-workerdeck-generation': '1' }
const actor = { name: 'Ada', login: 'ada@example.test' }
const target = { kind: 'tool_call', id: 'call', emoji: 'heart', present: true } as const
const origin = 'https://app.example.test'

afterEach(fixture.cleanup)

async function gateway(store: SessionRecordStore, people = true) {
  const built: SnapshotRunner[] = []
  const server = createWorkerServer({
    authenticate: (req) => (req.headers.authorization === 'other' ? { scope: { team: 'other' } } : { operator: true }),
    allowedCwdRoots: ['/tmp'],
    cors: { origins: [origin] },
    people: people ? { default: actor } : undefined,
    profiles: [{ name: 'agent', engine: 'provider', provider: { id: 'test', model: 'test-model' } }],
    sessions: { store },
    parking: { persistLive: true },
    createEngineRunner: ({ config, id, restore }) => {
      const runner = new SnapshotRunner(id ?? 's', config, restore)
      built.push(runner)
      return runner
    },
  })
  fixture.servers.push(server)
  const { base, wsBase } = await listenOn(server)
  const url = base + '/sessions/s'
  const attach = async (query = '') => {
    const socket = new WebSocket(wsBase + '/sessions/s/ws' + query)
    const collector = frameCollector(socket)
    const hello = (await collector.waitFor((frame) => frame.type === 'attached')) as AttachedFrame
    const subscribe = async () => {
      socket.send(JSON.stringify({ type: 'presence', generation: hello.session.conversation, focused: false }))
      return (await collector.waitFor((frame) => frame.type === 'reactions')) as ReactionsFrame
    }
    return { socket, collector, hello, subscribe, expectedSelfKey: hello.presence?.selfKey }
  }
  const put = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(url + '/reactions', { method: 'PUT', headers: { ...json, ...generation, ...headers }, body: JSON.stringify(body) })
  return { server, base, url, built, attach, put, store }
}

async function setup(people = true) {
  const g = await gateway(createFileSessionRecordStore({ dir: await fixture.stateDir() }), people)
  const created = await fetch(g.base + '/sessions', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ cwd: '/tmp', profile: 'agent', scope: { team: 'us' } }),
  })
  expect(created.status).toBe(201)
  await settled(g.server, 's')
  const runner = g.built[0]!
  runner.toolResult('call', 'done')
  runner.turn('hello', 'world')
  await g.server.parking.flush()
  const me = await g.attach()
  const request = { ...target, expectedSelfKey: me.expectedSelfKey! }
  return { ...g, me, request, runner }
}

it('commits concurrent actors once, removes only the caller, and updates hidden subscribers without any event', async () => {
  const { attach, runner, put, request, me, store } = await setup()
  const other = await attach('?person=Bob')
  const bob = { ...request, expectedSelfKey: other.expectedSelfKey }
  const asBob = { 'x-workerdeck-person': 'Bob' }
  expect(me.hello.presence?.reactions).toBe(true)
  expect(await me.subscribe()).toEqual({ type: 'reactions', conversation: 1, revision: 0, items: [] })
  const seq = runner.info().lastSeq
  const results = await Promise.all([put(request), put(bob, asBob)])
  expect(results.map((r) => r.status)).toEqual([200, 200])
  const saved = (await me.collector.waitFor((f) => f.type === 'reactions' && f.revision === 2)) as ReactionsFrame
  expect(saved.items.map((item) => item.by.name).sort()).toEqual(['Ada', 'Bob'])
  expect(JSON.stringify(saved)).not.toContain(actor.login)
  expect(other.collector.frames.some((frame) => frame.type === 'reactions')).toBe(false)
  const save = vi.spyOn(store, 'save')
  expect(await (await put(request)).json()).toEqual(saved)
  expect(save).not.toHaveBeenCalled()
  expect(await (await put({ ...request, present: false })).json()).toMatchObject({ revision: 3, items: [{ by: { name: 'Bob' } }] })
  expect(runner.info().lastSeq).toBe(seq)
  expect((await store.get('s'))?.people).toBeUndefined()
  runner.toolResult('late', 'ok')
  expect((await put({ ...request, id: 'late' })).status).toBe(200)
  expect(runner.sent).toEqual([])
})

it('requires exact shape, scope, identity, generation and retained top-level targets', async () => {
  const { put, request, url } = await setup()
  for (const invalid of [{ author: actor }, { emoji: 'fire' }, { kind: 'notice' }, { id: 'x'.repeat(257) }, { present: 1 }]) {
    expect((await put({ ...request, ...invalid })).status).toBe(400)
  }
  expect((await put(request, { authorization: 'other' })).status).toBe(404)
  expect((await put(request, { 'x-workerdeck-generation': '2' })).status).toBe(409)
  expect((await fetch(url + '/reactions', { method: 'PUT', headers: json, body: JSON.stringify(request) })).status).toBe(409)
  expect((await put(request, { 'x-workerdeck-person': 'Bob' })).status).toBe(409)
  expect((await put({ ...request, id: 'absent' })).status).toBe(409)
  expect((await put({ ...request, kind: 'user' })).status).toBe(409)
  expect((await put(request, { 'content-type': 'text/plain' })).status).toBe(415)
  expect((await put({ ...request, id: 'x'.repeat(1025) })).status).toBe(413)
  const preflight = (origin: string) =>
    fetch(url + '/reactions', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'PUT' } })
  expect((await preflight('https://elsewhere.example.test')).status).toBe(403)
  const headers = (await preflight(origin)).headers.get('access-control-allow-headers')
  expect(headers).toContain('x-workerdeck-person')
  expect(headers).toContain('x-workerdeck-generation')
})

it('does not offer or accept reactions without people', async () => {
  const { me, put, request } = await setup(false)
  expect(me.hello.presence).toBeUndefined()
  expect((await put(request)).status).toBe(403)
})

it('withholds reactions for jobs, Codex and ACP', () => {
  const info = { id: 's', cwd: '', status: 'idle', createdAt: 0, lastSeq: 0, pendingPermissionCount: 0 } as SessionInfo
  expect(supportsReactions({ ...info, engine: 'claude' })).toBe(true)
  expect(supportsReactions({ ...info, engine: 'gemini' })).toBe(false)
  expect(supportsReactions({ ...info, engine: 'codex' })).toBe(false)
  expect(supportsReactions({ ...info, engine: 'provider', meta: { jobId: 'j' } })).toBe(false)
})

it('does not publish a failed write or advance its revision', async () => {
  const { me, store, put, request, attach } = await setup()
  await me.subscribe()
  vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('disk full'))
  expect((await put(request)).status).toBe(500)
  expect(await (await attach()).subscribe()).toMatchObject({ revision: 0, items: [] })
  expect(await (await put(request)).json()).toMatchObject({ revision: 1 })
})

it('restores from a file, replaces process keys, freezes history and erases the marks', async () => {
  const { server, store, put, request, me } = await setup()
  expect((await put(request)).status).toBe(200)
  me.socket.close()
  await server.close()
  fixture.servers.pop()
  const next = await gateway(store)
  const live = await next.attach('?afterSeq=7')
  expect(live.expectedSelfKey).not.toEqual(me.expectedSelfKey)
  const saved = await live.subscribe()
  expect(saved).toMatchObject({ revision: 1, items: [{ by: { key: live.expectedSelfKey } }] })
  expect((await next.put(request)).status).toBe(409)
  const history = next.url + '/conversations'
  const cut = await fetch(history, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ expectedGeneration: 1, target: { scope: { team: 'other' } } }),
  })
  expect(cut.status).toBe(200)
  await settled(next.server, 's')
  expect(await (await next.attach()).subscribe()).toMatchObject({ conversation: 2, revision: 0, items: [] })
  expect((await next.put({ ...request, expectedSelfKey: live.expectedSelfKey })).status).toBe(409)
  expect(await (await fetch(history + '/1')).json()).toMatchObject({ reactions: saved })
  expect((await fetch(history + '/1', { headers: { authorization: 'other' } })).status).toBe(404)
  expect(await (await fetch(history)).text()).not.toContain('reactions')
  const past = await next.attach('?conversation=1')
  expect(past.hello.reactions).toEqual(saved)
  expect(past.hello.presence).toBeUndefined()
  expect((await fetch(history + '/1', { method: 'DELETE' })).status).toBe(200)
  expect((await store.get('s'))?.conversations[0]?.reactions).toBeUndefined()
})

it('retains the current reactions when a cut rolls back', async () => {
  const { store, server, url, put, request, attach } = await setup()
  expect((await put(request)).status).toBe(200)
  server.cuts.faults.add('commit')
  expect(
    (await fetch(url + '/conversations', { method: 'POST', headers: json, body: JSON.stringify({ expectedGeneration: 1 }) })).status,
  ).toBe(500)
  server.cuts.faults.clear()
  expect((await store.get('s'))?.reactions).toMatchObject({ n: 1, revision: 1 })
  expect(await (await attach()).subscribe()).toMatchObject({ revision: 1, items: [{ id: 'call' }] })
})
it('archives on close', async () => {
  const { store, url, put, request } = await setup()
  expect((await put(request)).status).toBe(200)
  expect((await fetch(url, { method: 'DELETE', headers: generation })).status).toBe(200)
  const record = await store.get('s')
  expect(record?.reactions).toBeUndefined()
  expect(record?.conversations[0]?.reactions).toMatchObject({ n: 1, revision: 1 })
})

it('bounds bursts before queuing and allows recovery', async () => {
  const { put, request } = await setup()
  const results = await Promise.all(Array.from({ length: 6 }, () => put(request)))
  expect(results.filter((res) => res.status === 429).map((res) => res.headers.get('retry-after'))).toEqual(['1'])
  const limits = new ReactionLimits()
  vi.useFakeTimers()
  try {
    for (let i = 0; i < 20; i++) {
      expect(limits.take(String(i))).toBe(true)
    }
    expect(limits.take('new')).toBe(false)
    vi.advanceTimersByTime(100)
    expect(limits.take('new')).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

it.each([1, 256])('caps reaction count and bytes with id length %i while allowing removals', (length) => {
  let state: StoredReactions = { n: 1, revision: 0, items: [] }
  const request: SetReactionRequest = { ...target, expectedSelfKey: 'key', id: 'x'.repeat(length) }
  const add = () => changeReactions(state, request, { name: String(state.revision) })
  expect(() => {
    for (let i = 0; i < 257; i++) {
      state = add()
    }
  }).toThrow('limit reached')
  if (length === 1) {
    expect(state.items.length).toBe(256)
  } else {
    expect(state.items.length).toBeLessThan(256)
  }
  expect(changeReactions(state, { ...request, present: false }, { name: '0' }).items).toHaveLength(state.items.length - 1)
})
