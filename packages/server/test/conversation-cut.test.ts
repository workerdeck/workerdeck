import { mkdirSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { EngineAdapter, SessionRunnerConfig } from '@workerdeck/core'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import {
  CONVERSATION_ENDED_CLOSE_CODE,
  ENGINE_CAPABILITIES,
  type ProfileEngine,
  type ProfileInfo,
  type SessionInfo,
} from '@workerdeck/protocol'
import {
  createFileSessionRecordStore,
  createWorkerServer,
  StaleConversationError,
  type SessionRecordStore,
  type WorkerServer,
  type WorkerServerOptions,
} from '../src/index.ts'
import type { ConversationCuts } from '../src/services/conversation-cuts.ts'
import type { DormantSessionRecord } from '../src/services/session-store.ts'
import { EngineRunner } from './engine-runner.ts'
import { deferred, eventually, fakeHarness, frameCollector, gatewayFixture, manualStall, settled, until } from './helpers.ts'

const PROFILES: ProfileInfo[] = [
  { name: 'engine', engine: 'provider', provider: { id: 'test', model: 'test-model' } },
  { name: 'claude-a', engine: 'claude', configDir: '/tmp/wd-cut-claude-a' },
  { name: 'codex-b', engine: 'codex', codexHome: '/tmp/wd-cut-codex-b' },
]

const PRINCIPALS: Record<string, unknown> = {
  'tenant-a': { scope: { tenant: 'a' }, allowedProfiles: ['claude-a'] },
  'tenant-b': { scope: { tenant: 'b' }, allowedProfiles: ['claude-a'] },
}

const fixture = gatewayFixture('wd-cut-')
beforeAll(() => {
  mkdirSync('/tmp/wd-cut-claude-a', { recursive: true })
  mkdirSync('/tmp/wd-cut-codex-b', { recursive: true })
})
afterEach(fixture.cleanup)

class Engine extends EngineRunner {
  constructor(
    id: string,
    config: SessionRunnerConfig,
    readonly engine: ProfileEngine,
  ) {
    super(id, config)
  }

  // Sends the engine took and never confirmed answering, as a CLI that does not name a folded send leaves them.
  unconfirmed = 0

  pendingInput(): number {
    return this.unconfirmed
  }

  override info(): SessionInfo {
    const info = super.info()
    return {
      ...info,
      engine: this.engine,
      capabilities: { ...ENGINE_CAPABILITIES[this.engine], resume: true },
      ...(this.config.scope ? { scope: this.config.scope } : {}),
      ...(this.config.meta ? { meta: this.config.meta } : {}),
    }
  }
}

type Hooks = { building?: (runner: Engine) => void; options?: Partial<WorkerServerOptions>; scoped?: boolean; store?: SessionRecordStore }

async function gateway(dir: string, hooks: Hooks = {}) {
  const built: Engine[] = []
  let n = 0
  const make = (engine: ProfileEngine, config: SessionRunnerConfig, id: string | undefined): Engine => {
    const runner = new Engine(id ?? `s${++n}-${dir.slice(-6)}`, config, engine)
    built.push(runner)
    hooks.building?.(runner)
    return runner
  }
  const adapter = (engine: ProfileEngine): EngineAdapter => ({
    engine,
    capabilities: ENGINE_CAPABILITIES[engine],
    catalog: { models: [], provenance: 'test' },
    checkAvailability: async () => ({ available: true }),
    createRunner: ({ config, id }) => make(engine, config, id),
  })
  const server: WorkerServer = createWorkerServer({
    ...(hooks.scoped
      ? {
          authenticate: (req) => {
            const token = (req.headers.authorization ?? '').replace(/^Bearer /, '')
            return token === 'operator' ? { operator: true } : (PRINCIPALS[token] ?? null)
          },
        }
      : { allowUnauthenticated: true }),
    allowedCwdRoots: ['/tmp'],
    profiles: PROFILES,
    engines: { claude: adapter('claude'), codex: adapter('codex') },
    sessions: { store: hooks.store ?? createFileSessionRecordStore({ dir: join(dir, 'sessions') }) },
    historyReader: {
      read: async (target) => ({ kind: 'ok', events: [{ type: 'user_message', text: `from ${target.engineSessionId}` }] as never }),
    },
    createEngineRunner: async ({ config, id }) => make('provider', config, id),
    ...hooks.options,
  })
  fixture.servers.push(server)
  const { port } = await server.listen(0, '127.0.0.1')
  return { server, built, base: `http://127.0.0.1:${port}/v1`, wsBase: `ws://127.0.0.1:${port}/v1` }
}

async function call(base: string, path: string, method = 'GET', body?: unknown, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}

function deleteSession(base: string, id: string, conversation: number) {
  return fetch(`${base}/sessions/${id}`, { method: 'DELETE', headers: { 'x-workerdeck-generation': String(conversation) } })
}

async function create(base: string, extra: Record<string, unknown> = {}, token?: string): Promise<string> {
  const res = await call(base, '/sessions', 'POST', { cwd: '/tmp/project', profile: 'claude-a', prompt: 'work', ...extra }, token)
  expect(res.status).toBe(201)
  return (res.body.session as SessionInfo).id
}

async function stop(server: WorkerServer): Promise<void> {
  await server.parking.flush()
  await server.close()
  fixture.servers.splice(fixture.servers.indexOf(server), 1)
}

function cutsOf(server: WorkerServer): ConversationCuts {
  return server.cuts
}

describe('conversation cut under a stable id', () => {
  it('keeps the id, bumps conversation and epoch, starts a fresh engine conversation, and sends the prompt once', async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const before = server.registry.get(id)!.info()

    const res = await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1, prompt: 'next' })
    expect(res.status).toBe(200)
    expect(res.body.conversation).toBe(2)
    expect(res.body.session.id).toBe(id)
    const fresh = built.at(-1)!
    expect(fresh).not.toBe(built[0])
    expect(fresh.config.resume).toBeUndefined()
    expect(fresh.config.forkSession).toBeUndefined()
    expect(fresh.config.epoch).toBe((before.epoch ?? 0) + 1)
    expect(fresh.config.engineHome).toEqual({ claudeConfigDir: '/tmp/wd-cut-claude-a' })
    await settled(server, id)
    expect(fresh.sent).toEqual(['next'])
    expect(built[0]!.info().status).toBe('closed')

    const list = await call(base, `/sessions/${id}/conversations`)
    expect(list.body).toMatchObject({ conversation: 2, history: [{ n: 1, engine: 'claude', engineSessionId: before.sdkSessionId }] })
    expect(list.body.pendingPrompt).toBeUndefined()
    const stored = await server.parking.get(id)
    expect(stored).toMatchObject({ kind: 'dormant', sdkSessionId: `engine-${id}` })
    const old = await call(base, `/sessions/${id}/conversations/1`)
    expect(old.body.events).toEqual([expect.objectContaining({ type: 'user_message', text: `from ${before.sdkSessionId}` })])
  })

  it('refuses a stale generation and a busy session, and changes nothing', async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 2 })).status).toBe(409)
    built[0]!.busy()
    const busy = await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    expect(busy.status).toBe(409)
    expect(busy.body.error).toContain('busy')
    expect(built).toHaveLength(1)
    expect((await call(base, `/sessions/${id}/conversations`)).body).toMatchObject({ conversation: 1, history: [] })
  })

  it('rolls a refused commit write back: same n, and the old engine conversation resumes on the next wake', async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    cutsOf(server).faults.add('commit')
    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })).status).toBe(500)
    cutsOf(server).faults.clear()
    expect((await call(base, `/sessions/${id}/conversations`)).body).toMatchObject({ conversation: 1, history: [] })
    await server.parking.ensureLive(id)
    expect(built.at(-1)!.config.resume).toBe(`engine-${id}`)
  })

  it('records a failed start durably, refuses a second cut, and retries the same n', async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    cutsOf(server).faults.add('start')
    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 2 })).status).toBe(409)
    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1, prompt: 'p' })).status).toBe(502)
    expect((await call(base, `/sessions/${id}/conversations`)).body).toMatchObject({ conversation: 2, startFailed: { n: 2 } })
    const failed = { failure: { message: expect.stringContaining('start'), conversation: 2, start: true } }
    expect(((await call(base, '/sessions')).body.sessions as SessionInfo[]).find((info) => info.id === id)).toMatchObject(failed)
    expect((await call(base, `/sessions/${id}`)).body.session).toMatchObject(failed)
    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 2 })).status).toBe(409)
    cutsOf(server).faults.clear()
    const retried = await call(base, `/sessions/${id}/conversations/retry`, 'POST', { expectedGeneration: 2 })
    expect(retried.body.conversation).toBe(2)
    await eventually(() => expect(built.at(-1)!.sent).toEqual(['p']))
    await eventually(async () => expect((await server.records.get(id))?.failure).toBeUndefined())
    expect(((await call(base, '/sessions')).body.sessions as SessionInfo[]).find((info) => info.id === id)?.failure).toBeUndefined()
  })

  it('announces the new conversation only once the cut has lifted its gate', async () => {
    const dir = await fixture.stateDir()
    const { server, base } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const announced = deferred<{ conversation: number; gated: boolean }>()
    server.cuts.socket(id, {
      conversation: 1,
      detach: () => {},
      announce: (conversation) => announced.resolve({ conversation, gated: server.locks.gated(id) }),
      drop: () => {},
    })
    await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    expect(await announced.promise).toEqual({ conversation: 2, gated: false })
  })

  it('binds a socket to its conversation: announced and closed at the cut, a stale generation refused after', async () => {
    const dir = await fixture.stateDir()
    const { server, base, wsBase, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)))

    await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    const started = (await frames.waitFor((frame) => (frame.type as string) === 'conversation_started')) as unknown as Record<
      string,
      number
    >
    expect(started).toMatchObject({ conversation: 2 })
    expect(await closed).toBe(CONVERSATION_ENDED_CLOSE_CODE)
    expect(frames.frames.some((frame) => frame.type === 'event' && frame.event.type === 'session_closed')).toBe(false)

    const again = new WebSocket(`${wsBase}/sessions/${id}/ws?afterSeq=99`)
    const next = frameCollector(again)
    const attached = (await next.waitFor((frame) => frame.type === 'attached')) as Extract<
      (typeof frames.frames)[number],
      { type: 'attached' }
    >
    expect(attached.session.epoch).toBe(started.epoch)
    again.send(JSON.stringify({ type: 'user_message', text: 'late', generation: 1 }))
    const refused = await next.waitFor((frame) => frame.type === 'protocol_error')
    expect(refused).toMatchObject({ message: expect.stringContaining('ended') })
    expect(built.at(-1)!.sent).toEqual([])
    again.close()

    const permission = await fetch(`${base}/sessions/${id}/sleep`, { method: 'POST', headers: { 'x-workerdeck-generation': '1' } })
    expect(permission.status).toBe(409)
  })

  it('turns a typed /clear into a cut, never sending it to the engine', async () => {
    const dir = await fixture.stateDir()
    const { server, base, wsBase, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: ' /clear ' }))
    await until(async () => (await server.records.get(id))?.conversation === 2, 'the typed /clear to commit n+1')
    await settled(server, id)
    expect((await call(base, `/sessions/${id}/conversations`)).body.conversation).toBe(2)
    expect(built[0]!.sent).toEqual(['work'])
  })

  it('queues a clear_context frame while busy and cuts at the next idle', async () => {
    const dir = await fixture.stateDir()
    const { server, base, wsBase, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    built[0]!.busy()
    ws.send(JSON.stringify({ generation: 1, type: 'clear_context' }))
    await until(() => server.cuts.queued(id), 'the clear to queue behind the turn')
    expect((await call(base, `/sessions/${id}/conversations`)).body.conversation).toBe(1)
    built[0]!.settle()
    await until(async () => (await server.records.get(id))?.conversation === 2, 'the queued clear to commit n+1')
    await settled(server, id)
    expect(frames.frames.filter((frame) => frame.type === 'protocol_error')).toEqual([])
    expect(built).toHaveLength(2)
  })

  it('drops a typed /clear that waits on input the engine never confirmed, with an error, never silently', async () => {
    const dir = await fixture.stateDir()
    const { server, base, wsBase, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const stall = manualStall(cutsOf(server))
    built[0]!.unconfirmed = 1
    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: '/clear', clientId: 'c1' }))
    await until(() => stall.armed() === 1, 'the stall bound of the idle session')
    stall.expire()
    const error = await frames.waitFor((frame) => frame.type === 'protocol_error')
    expect((error as { message: string }).message).toContain('never confirmed answering')
    await frames.waitFor((frame) => frame.type === 'ack' && frame.clientId === 'c1' && frame.notDelivered === true)

    built[0]!.busy()
    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: '/clear', clientId: 'c2' }))
    await until(() => cutsOf(server).queued(id), 'the /clear to queue behind the turn')
    expect(stall.armed()).toBe(0)
    expect(frames.frames.some((frame) => frame.type === 'ack' && frame.clientId === 'c2')).toBe(false)
    built[0]!.settle()
    expect(stall.armed()).toBe(1)
    stall.expire()
    await frames.waitFor((frame) => frame.type === 'ack' && frame.clientId === 'c2' && frame.notDelivered === true)
    expect((await call(base, `/sessions/${id}/conversations`)).body.conversation).toBe(1)

    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: '/clear', clientId: 'c3' }))
    await until(() => cutsOf(server).queued(id), 'the /clear to queue on unanswered input')
    expect(stall.armed()).toBe(1)
    expect((await call(base, `/sessions/${id}/conversations`)).body.conversation).toBe(1)
    built[0]!.unconfirmed = 0
    built[0]!.say('a late reply confirms it while the session is already idle')
    await frames.waitFor((frame) => frame.type === 'ack' && frame.clientId === 'c3' && !frame.notDelivered)
    expect(stall.armed()).toBe(0)
    await settled(server, id)
    expect((await call(base, `/sessions/${id}/conversations`)).body.conversation).toBe(2)
  })

  it('authorizes history by its frozen projection across a scope change', async () => {
    const dir = await fixture.stateDir()
    const { server, base } = await gateway(dir, { scoped: true })
    const id = await create(base, { profile: 'claude-a' }, 'tenant-a')
    await settled(server, id)
    const moved = await call(
      base,
      `/sessions/${id}/conversations`,
      'POST',
      { expectedGeneration: 1, target: { scope: { tenant: 'b' } } },
      'operator',
    )
    expect(moved.status).toBe(200)
    await settled(server, id)

    expect((await call(base, `/sessions/${id}`, 'GET', undefined, 'tenant-a')).status).toBe(404)
    const forA = await call(base, `/sessions/${id}/conversations`, 'GET', undefined, 'tenant-a')
    expect(forA.body).toEqual({ history: [expect.objectContaining({ n: 1 })] })
    expect((await call(base, `/sessions/${id}/conversations/1`, 'GET', undefined, 'tenant-a')).status).toBe(200)

    const forB = await call(base, `/sessions/${id}/conversations`, 'GET', undefined, 'tenant-b')
    expect(forB.body).toEqual({ conversation: 2, history: [], settings: expect.any(Object) })
    expect((await call(base, `/sessions/${id}/conversations/1`, 'GET', undefined, 'tenant-b')).status).toBe(404)
    const scoped = await call(
      base,
      `/sessions/${id}/conversations`,
      'POST',
      { expectedGeneration: 2, target: { scope: { tenant: 'a' } } },
      'tenant-b',
    )
    expect(scoped.status).toBe(403)
  })

  it.each([
    ['claude-a', 'codex-b', { codexHome: '/tmp/wd-cut-codex-b' }],
    ['codex-b', 'claude-a', { claudeConfigDir: '/tmp/wd-cut-claude-a' }],
    ['claude-a', 'engine', undefined],
  ])('switches %s -> %s with each conversation pinned to its own engine home', async (from, to, home) => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base, { profile: from })
    await settled(server, id)
    const res = await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1, target: { profile: to } })
    expect(res.status).toBe(200)
    const fresh = built.at(-1)!
    expect(fresh.info().engine).toBe(PROFILES.find((profile) => profile.name === to)!.engine)
    expect(fresh.config.engineHome).toEqual(home)
    expect(fresh.config.resume).toBeUndefined()
    const [entry] = (await call(base, `/sessions/${id}/conversations`)).body.history
    expect(entry).toMatchObject({ n: 1, profile: from, engine: PROFILES.find((profile) => profile.name === from)!.engine })
    expect(entry.engineHome).toBeUndefined()
    expect((await server.records.get(id))?.conversations[0]?.engineHome).toEqual(
      from === 'claude-a' ? { claudeConfigDir: '/tmp/wd-cut-claude-a' } : { codexHome: '/tmp/wd-cut-codex-b' },
    )
  })

  it('keeps history readable on a closed unnamed session, current conversation included', async () => {
    const dir = await fixture.stateDir()
    const { server, base } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    await settled(server, id)
    expect((await deleteSession(base, id, 2)).status).toBe(200)
    expect((await call(base, `/sessions/${id}`)).status).toBe(404)
    const list = await call(base, `/sessions/${id}/conversations`)
    expect(list.body).toEqual({ closed: true, history: [expect.objectContaining({ n: 1 }), expect.objectContaining({ n: 2 })] })
    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 2 })).status).toBe(404)
  })
})

describe('conversation cut on the one session record', () => {
  it('refuses a parking write queued behind the commit: the record keeps n+1 and no stale engine id', async () => {
    const dir = await fixture.stateDir()
    const inner = createFileSessionRecordStore({ dir: join(dir, 'sessions') })
    let release: (() => void) | undefined
    let committing: (() => void) | undefined
    const reached = new Promise<void>((resolve) => {
      committing = resolve
    })
    const store: SessionRecordStore = {
      ...inner,
      save: async (record) => {
        if (record.cut?.phase === 'committed' && record.cut.from > 0 && release === undefined) {
          committing!()
          await new Promise<void>((resolve) => {
            release = resolve
          })
        }
        await inner.save(record)
      },
    }
    const { server, base } = await gateway(dir, { store })
    const id = await create(base)
    await settled(server, id)
    const stale = (await server.parking.get(id)) as DormantSessionRecord
    expect(stale.info.conversation).toBe(1)

    const cut = call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    await reached
    const write = server.records.runtimeStore().save({ ...stale, sdkSessionId: 'stale-engine' })
    const clear = server.records.runtimeStore().delete(id, 1)
    release!()
    await expect(write).rejects.toBeInstanceOf(StaleConversationError)
    await expect(clear).rejects.toBeInstanceOf(StaleConversationError)
    expect((await cut).status).toBe(200)
    await settled(server, id)
    await server.parking.flush()

    const record = await server.records.get(id)
    expect(record).toMatchObject({ conversation: 2, conversations: [{ n: 1, engineSessionId: `engine-${id}` }] })
    expect(record?.cut).toBeUndefined()
    const runtime = record?.runtime as DormantSessionRecord
    expect(runtime.kind).toBe('dormant')
    expect(runtime.sdkSessionId).not.toBe('stale-engine')
    expect(record?.runtime?.info.conversation).toBe(2)
  })

  it('commits a dormant runtime with no engine id, so a crash before the start wakes into a fresh n+1', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const id = await create(first.base)
    await settled(first.server, id)
    first.server.cuts.faults.add('after-commit')
    await call(first.base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    const runtime = (await first.server.records.get(id))?.runtime as DormantSessionRecord
    expect(runtime).toMatchObject({ kind: 'dormant', info: { conversation: 2, epoch: 1 } })
    expect(runtime.sdkSessionId).toBeUndefined()
    expect(await first.server.records.runtimeStore().delete(id, 2)).toBe(true)
  })

  it('turns a crash while sending the pending prompt into uncertain, then sends or dismisses it on request', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const id = await create(first.base)
    await settled(first.server, id)
    await first.server.records.transact(id, (current) => ({ ...current!, pendingPrompt: { text: 'again?', n: 1, state: 'sending' } }))
    await stop(first.server)

    const second = await gateway(dir)
    const listed = await call(second.base, `/sessions/${id}/conversations`)
    expect(listed.body.pendingPrompt).toEqual({ text: 'again?', n: 1, state: 'uncertain' })
    expect(second.built).toHaveLength(0)
    expect((await call(second.base, `/sessions/${id}/conversations/pending`, 'POST', { expectedGeneration: 1, send: true })).status).toBe(
      200,
    )
    expect(second.built.at(-1)!.sent).toEqual(['again?'])
    expect((await call(second.base, `/sessions/${id}/conversations`)).body.pendingPrompt).toBeUndefined()

    await second.server.records.transact(id, (current) => ({ ...current!, pendingPrompt: { text: 'drop me', n: 1, state: 'uncertain' } }))
    expect((await call(second.base, `/sessions/${id}/conversations/pending`, 'POST', { expectedGeneration: 1, send: false })).status).toBe(
      200,
    )
    expect(second.built.at(-1)!.sent).toEqual(['again?'])
    expect((await call(second.base, `/sessions/${id}/conversations/pending`, 'POST', { expectedGeneration: 1, send: false })).status).toBe(
      404,
    )
  })

  it('invalidates permission decisions and prompt acks at the cut', async () => {
    const dir = await fixture.stateDir()
    const { server, base, wsBase, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: 'once', clientId: 'c-1' }))
    await frames.waitFor((frame) => frame.type === 'ack')
    expect(built[0]!.sent).toEqual(['work', 'once'])
    await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    await settled(server, id)

    const stalePermission = await fetch(`${base}/sessions/${id}/permissions/p-1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workerdeck-generation': '1' },
      body: JSON.stringify({ behavior: 'allow' }),
    })
    expect(stalePermission.status).toBe(409)
    const again = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const next = frameCollector(again)
    await next.waitFor((frame) => frame.type === 'attached')
    again.send(JSON.stringify({ type: 'user_message', text: 'once', clientId: 'c-1', generation: 2 }))
    await next.waitFor((frame) => frame.type === 'ack')
    expect(built.at(-1)!.sent).toEqual(['once'])
    again.close()
  })

  it('persists and reads back the record before the session is published, and refuses a create whose record does not hold', async () => {
    const dir = await fixture.stateDir()
    const inner = createFileSessionRecordStore({ dir: join(dir, 'sessions') })
    let lying = false
    const store: SessionRecordStore = { ...inner, get: async (id) => (lying ? null : inner.get(id)) }
    const { server, base, built } = await gateway(dir, { store })
    const id = await create(base)
    const record = await inner.get(id)
    expect(record).toMatchObject({ id, conversation: 1, requested: { cwd: '/tmp/project', profile: 'claude-a' } })
    expect(record?.requested?.prompt).toBeUndefined()

    lying = true
    const refused = await call(base, '/sessions', 'POST', { cwd: '/tmp/project', profile: 'claude-a', prompt: 'work' })
    expect(refused.status).toBe(500)
    expect(built).toHaveLength(2)
    expect(built[1]!.info().status).toBe('closed')
    expect(server.registry.list().map((info) => info.id)).toEqual([id])
  })

  it('names the conversation on every session the gateway hands out', async () => {
    const dir = await fixture.stateDir()
    const { server, base } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    expect((await call(base, `/sessions/${id}`)).body.session.conversation).toBe(1)
    await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    expect((await call(base, '/sessions')).body.sessions[0]).toMatchObject({ id, conversation: 2 })
  })
})

describe('the successor is durable before the intent goes', () => {
  it('keeps the intent and the prompt while the successor is still starting, and settles once it named its conversation', async () => {
    const dir = await fixture.stateDir()
    let release: (() => void) | undefined
    const { server, base, built } = await gateway(dir, {
      options: { agentStartupTimeoutMs: 50 },
      building: (runner) => {
        if (built.length > 1) {
          runner.hold = new Promise((resolve) => {
            release = resolve
          })
        }
      },
    })
    const id = await create(base)
    await settled(server, id)
    const res = await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1, prompt: 'next' })
    expect(res.status).toBe(200)
    expect(server.registry.get(id)?.info().status).toBe('starting')
    expect(await server.records.get(id)).toMatchObject({ cut: { phase: 'committed' }, pendingPrompt: { state: 'sending' } })

    release!()
    await eventually(async () => expect((await server.records.get(id))?.cut).toBeUndefined())
    const record = await server.records.get(id)
    expect(record?.pendingPrompt).toBeUndefined()
    expect(record?.runtime).toMatchObject({ kind: 'dormant', sdkSessionId: `engine-${id}`, info: { conversation: 2 } })
    expect(built.at(-1)!.sent).toEqual(['next'])
  })

  it('never resends a prompt whose successor died unnamed: the restart starts n+1 again and leaves it uncertain', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir, {
      options: { agentStartupTimeoutMs: 20 },
      building: (runner) => {
        if ((first?.built.length ?? 0) > 1) {
          runner.hold = new Promise(() => {})
        }
      },
    })
    const id = await create(first.base)
    await settled(first.server, id)
    expect((await call(first.base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1, prompt: 'next' })).status).toBe(200)
    await stop(first.server)

    const second = await gateway(dir)
    expect(second.built).toHaveLength(1)
    expect(second.built[0]!.config.resume).toBeUndefined()
    await settled(second.server, id)
    expect(second.built[0]!.sent).toEqual([])
    const listed = (await call(second.base, `/sessions/${id}/conversations`)).body
    expect(listed).toMatchObject({ conversation: 2, pendingPrompt: { text: 'next', state: 'uncertain' } })
    expect((await second.server.records.get(id))?.cut).toBeUndefined()
  })

  it('records a start that fails after it was accepted as startFailed, and Retry start brings up the same n', async () => {
    const dir = await fixture.stateDir()
    let release: (() => void) | undefined
    const { server, base, built } = await gateway(dir, {
      options: { agentStartupTimeoutMs: 20 },
      building: (runner) => {
        if (built.length === 2) {
          runner.failStart = 'engine fell over'
          runner.hold = new Promise((resolve) => {
            release = resolve
          })
        }
        if (built.length === 3) {
          runner.hold = new Promise((resolve) => {
            release = resolve
          })
        }
      },
    })
    const id = await create(base)
    await settled(server, id)
    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })).status).toBe(200)
    release!()
    await eventually(async () => expect((await server.records.get(id))?.startFailed).toEqual({ n: 2, error: 'engine fell over' }))
    expect((await server.records.get(id))?.cut?.phase).toBe('committed')
    const shown = (await server.records.get(id))!.failure!.at

    const stale = await call(base, `/sessions/${id}/conversations/retry`, 'POST', { expectedGeneration: 2, failureAt: shown - 1 })
    expect(stale.status).toBe(409)
    expect(built).toHaveLength(2)

    const retried = await call(base, `/sessions/${id}/conversations/retry`, 'POST', { expectedGeneration: 2, failureAt: shown })
    expect(retried.status).toBe(200)
    expect(built).toHaveLength(3)
    expect(await server.records.get(id)).toMatchObject({ conversation: 2 })
    release!()
    await eventually(async () => expect((await server.records.get(id))?.cut).toBeUndefined())
    expect((await server.records.get(id))?.startFailed).toBeUndefined()
  })

  it('resumes a successor that already exists on recovery instead of replacing it', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const id = await create(first.base)
    await settled(first.server, id)
    await call(first.base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1, prompt: 'next' })
    await settled(first.server, id)
    const cut = { from: 1, to: 2, phase: 'committed' as const, epoch: 1, target: { cwd: '/tmp/project', profile: 'claude-a' } }
    await first.server.records.transact(id, (current) => ({ ...current!, cut, pendingPrompt: { text: 'next', n: 2, state: 'sending' } }))
    await stop(first.server)

    const second = await gateway(dir)
    expect(second.built).toHaveLength(0)
    expect(await second.server.records.get(id)).toMatchObject({ conversation: 2, pendingPrompt: { state: 'uncertain' } })
    expect((await second.server.records.get(id))?.cut).toBeUndefined()
    await second.server.parking.ensureLive(id)
    expect(second.built[0]!.config.resume).toBe(`engine-${id}`)
    expect(second.built[0]!.sent).toEqual([])
  })

  it('clears a failed start on a kept successor when recovery confirms it, in the record and on every view', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const id = await create(first.base)
    await settled(first.server, id)
    await call(first.base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    await settled(first.server, id)
    const cut = { from: 1, to: 2, phase: 'committed' as const, epoch: 1, target: { cwd: '/tmp/project', profile: 'claude-a' } }
    const failure = { message: 'the new conversation could not be saved', at: 1, conversation: 2 }
    await first.server.records.transact(id, (current) => ({ ...current!, cut, startFailed: { n: 2, error: failure.message }, failure }))
    expect(((await call(first.base, '/sessions')).body.sessions as SessionInfo[]).find((info) => info.id === id)?.failure).toEqual(failure)
    expect((await call(first.base, `/sessions/${id}`)).body.session.failure).toEqual(failure)
    await stop(first.server)

    const second = await gateway(dir)
    const record = await second.server.records.get(id)
    expect(record?.cut).toBeUndefined()
    expect(record?.failure).toBeUndefined()
    expect(record?.runtime?.info.failure).toBeUndefined()
    expect(((await call(second.base, '/sessions')).body.sessions as SessionInfo[]).find((info) => info.id === id)?.failure).toBeUndefined()
    expect((await call(second.base, `/sessions/${id}`)).body.session.failure).toBeUndefined()
  })

  it("never pairs a failure with another conversation's info", async () => {
    const dir = await fixture.stateDir()
    const { server, base } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    await server.records.transact(id, (current) => ({ ...current!, failure: { message: 'old', at: 1, conversation: 7 } }))
    expect((await call(base, `/sessions/${id}`)).body.session.failure).toBeUndefined()
  })
})

describe('a mutation names its conversation and is re-checked under the lock', () => {
  function blockingStore(dir: string) {
    const inner = createFileSessionRecordStore({ dir: join(dir, 'sessions') })
    // The cut's own read under the lock is the second one: the route reads the record once before it.
    const gate: { armed: number; release?: () => void; reached?: Promise<void>; hit?: () => void } = { armed: 0 }
    const store: SessionRecordStore = {
      ...inner,
      get: async (id) => {
        if (gate.armed > 0 && --gate.armed === 0) {
          gate.hit!()
          await new Promise<void>((resolve) => {
            gate.release = resolve
          })
        }
        return inner.get(id)
      },
    }
    const arm = (): void => {
      gate.armed = 2
      gate.reached = new Promise((resolve) => {
        gate.hit = resolve
      })
    }
    return { store, gate, arm }
  }

  it.each([
    ['DELETE', undefined, { 'x-workerdeck-generation': '1' }],
    ['PATCH', { title: 'late' }, { 'x-workerdeck-generation': '1' }],
  ])('refuses a %s queued behind a cut instead of applying it to n+1', async (method, body, headers) => {
    const dir = await fixture.stateDir()
    const { store, gate, arm } = blockingStore(dir)
    const { server, base } = await gateway(dir, { store })
    const id = await create(base)
    await settled(server, id)
    arm()
    const cut = call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    await gate.reached
    const queued = deferred()
    const run = server.locks.run.bind(server.locks)
    vi.spyOn(server.locks, 'run').mockImplementation((ids, step) => {
      queued.resolve()
      return run(ids, step)
    })
    const late = fetch(`${base}/sessions/${id}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    await queued.promise
    gate.release!()
    expect((await cut).status).toBe(200)
    const refused = await late
    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { error: string }).error).toContain('conversation 2')
    await settled(server, id)
    expect((await call(base, `/sessions/${id}`)).body.session).toMatchObject({ id, conversation: 2 })
    expect((await server.records.get(id))?.closedAt).toBeUndefined()
  })

  it('refuses an untokened or stale command, and answers a lost-ack resend across the cut with what became of it in n', async () => {
    const dir = await fixture.stateDir()
    const { server, base, wsBase, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    const missing = await fetch(`${base}/sessions/${id}/sleep`, { method: 'POST' })
    expect(missing.status).toBe(409)
    expect(((await missing.json()) as { error: string }).error).toContain('must name its conversation')

    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    ws.send(JSON.stringify({ type: 'user_message', text: 'untokened', clientId: 'u-1' }))
    expect(await frames.waitFor((frame) => frame.type === 'ack')).toEqual({ type: 'ack', clientId: 'u-1', notDelivered: true })
    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: 'ran', clientId: 'u-2' }))
    await frames.waitFor((frame) => frame.type === 'ack' && frame.clientId === 'u-2')
    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: 'refused', clientId: 'u-3', attachmentIds: ['nope'] }))
    expect(await frames.waitFor((frame) => frame.type === 'ack' && frame.clientId === 'u-3')).toMatchObject({ notDelivered: true })
    await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    await settled(server, id)

    const again = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const next = frameCollector(again)
    await next.waitFor((frame) => frame.type === 'attached')
    const resend = async (clientId: string, text: string) => {
      again.send(JSON.stringify({ generation: 1, type: 'user_message', text, clientId }))
      return await next.waitFor((frame) => frame.type === 'ack' && frame.clientId === clientId)
    }
    expect(await resend('u-2', 'ran')).toEqual({ type: 'ack', clientId: 'u-2' })
    expect(await resend('u-3', 'refused')).toEqual({ type: 'ack', clientId: 'u-3', notDelivered: true })
    expect(await resend('u-4', 'forgotten')).toEqual({ type: 'ack', clientId: 'u-4', uncertain: true })
    again.close()
    expect(built[0]!.sent).toEqual(['work', 'ran'])
    expect(built.at(-1)!.sent).toEqual([])
  })

  it('acks a prompt that reached the handler while a cut was gated as not delivered, and never runs it', async () => {
    const dir = await fixture.stateDir()
    const inner = createFileSessionRecordStore({ dir: join(dir, 'sessions') })
    let release: (() => void) | undefined
    let reached: (() => void) | undefined
    const gated = new Promise<void>((resolve) => {
      reached = resolve
    })
    const store: SessionRecordStore = {
      ...inner,
      save: async (record) => {
        if (record.cut?.phase === 'prepared' && release === undefined) {
          reached!()
          await new Promise<void>((resolve) => {
            release = resolve
          })
        }
        await inner.save(record)
      },
    }
    const { server, base, wsBase, built } = await gateway(dir, { store })
    const id = await create(base)
    await settled(server, id)
    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    const cut = call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    await gated
    ws.send(JSON.stringify({ generation: 1, type: 'user_message', text: 'mid-cut', clientId: 'g-1' }))
    expect(await frames.waitFor((frame) => frame.type === 'ack')).toEqual({ type: 'ack', clientId: 'g-1', notDelivered: true })
    release!()
    expect((await cut).status).toBe(200)
    expect(built.flatMap((runner) => runner.sent)).not.toContain('mid-cut')
  })

  it('re-authorizes a pending-prompt send under the lock: a body that arrives after a scope change cannot send for the new tenant', async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir, { scoped: true })
    const id = await create(base, { profile: 'claude-a' }, 'tenant-a')
    await settled(server, id)
    const payload = JSON.stringify({ expectedGeneration: 2, send: true })
    const url = new URL(`${base}/sessions/${id}/conversations/pending`)
    const arrived = new Promise<void>((resolve) => server.server.once('request', () => setImmediate(resolve)))
    const answer = new Promise<number>((resolve, reject) => {
      const req = request(
        url,
        {
          method: 'POST',
          headers: { authorization: 'Bearer tenant-a', 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        },
      )
      req.on('error', reject)
      req.flushHeaders()
      void arrived.then(() => {
        void (async () => {
          const moved = await call(
            base,
            `/sessions/${id}/conversations`,
            'POST',
            { expectedGeneration: 1, target: { scope: { tenant: 'b' } } },
            'operator',
          )
          expect(moved.status).toBe(200)
          await settled(server, id)
          await server.records.transact(id, (current) => ({
            ...current!,
            pendingPrompt: { text: 'private to b', n: 2, state: 'uncertain' },
          }))
          req.end(payload)
        })().catch(reject)
      })
    })
    expect(await answer).toBe(404)
    expect(built.at(-1)!.sent).toEqual([])
    expect((await server.records.get(id))?.pendingPrompt).toMatchObject({ state: 'uncertain' })
  })

  it('keeps the lifetime counts monotonic across cuts, a dormant cut, restarts and a wake', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const id = await create(first.base, { prompt: undefined })
    await settled(first.server, id)
    first.built[0]!.say('one')
    first.built[0]!.say('two')
    expect((await call(first.base, `/sessions/${id}`)).body.session).toMatchObject({ activityCount: 2, proseCount: 2 })

    expect((await call(first.base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })).status).toBe(200)
    await settled(first.server, id)
    expect((await first.server.records.get(id))?.counters).toEqual({ activity: 2, prose: 2 })
    const second = first.built.at(-1)!
    expect(second.config.counterBase).toEqual({ activity: 2, prose: 2 })
    expect((await call(first.base, `/sessions/${id}`)).body.session).toMatchObject({ conversation: 2, proseCount: 2 })
    second.say('three')
    second.settle()
    expect((await call(first.base, `/sessions/${id}`)).body.session).toMatchObject({ conversation: 2, activityCount: 3, proseCount: 3 })
    await stop(first.server)

    const restarted = await gateway(dir)
    expect(restarted.server.registry.get(id)).toBeUndefined()
    expect((await call(restarted.base, `/sessions/${id}`)).body.session).toMatchObject({ conversation: 2, proseCount: 3 })
    expect((await call(restarted.base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 2 })).status).toBe(200)
    await settled(restarted.server, id)
    expect((await restarted.server.records.get(id))?.counters).toEqual({ activity: 3, prose: 3 })
    expect((await call(restarted.base, `/sessions/${id}`)).body.session).toMatchObject({ conversation: 3, proseCount: 3 })
    await stop(restarted.server)

    const third = await gateway(dir)
    const woken = await third.server.parking.ensureLive(id)
    expect(woken?.info()).toMatchObject({ activityCount: 3, proseCount: 3 })
    expect(third.built.at(-1)!.config.counterBase).toEqual({ activity: 3, prose: 3 })
  })

  it('moves the canonical scope with a scope-changing cut, and keeps it across a restart', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir, { scoped: true })
    const id = await create(first.base, { profile: 'claude-a' }, 'tenant-a')
    await settled(first.server, id)
    const moved = await call(
      first.base,
      `/sessions/${id}/conversations`,
      'POST',
      { expectedGeneration: 1, target: { scope: { tenant: 'b' } } },
      'operator',
    )
    expect(moved.status).toBe(200)
    await settled(first.server, id)
    expect((await first.server.records.get(id))?.scope).toEqual({ tenant: 'b' })
    await stop(first.server)

    const second = await gateway(dir, { scoped: true })
    expect((await second.server.records.get(id))?.scope).toEqual({ tenant: 'b' })
    expect((await call(second.base, `/sessions/${id}`, 'GET', undefined, 'tenant-b')).status).toBe(200)
    expect((await call(second.base, `/sessions/${id}`, 'GET', undefined, 'tenant-a')).status).toBe(404)
  })

  it('tells a transcript the engine no longer has from a read that failed', async () => {
    const dir = await fixture.stateDir()
    let answer: 'missing' | 'failed' = 'missing'
    const { server, base } = await gateway(dir, {
      options: {
        historyReader: { read: async () => (answer === 'missing' ? { kind: 'missing' } : { kind: 'failed', error: 'timed out' }) },
      },
    })
    const id = await create(base)
    await settled(server, id)
    await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })
    const gone = await call(base, `/sessions/${id}/conversations/1`)
    expect(gone.status).toBe(200)
    expect(gone.body).toMatchObject({ info: { transcript: 'unavailable' }, events: [] })
    answer = 'failed'
    expect((await call(base, `/sessions/${id}/conversations/1`)).status).toBe(502)
  })
})

describe('a fresh conversation', () => {
  function input(runner: Engine, content = 'continue'): void {
    runner.emit({ type: 'user_message', parentToolUseId: null, message: { role: 'user', content } })
  }

  async function freshOf(base: string, id: string): Promise<boolean> {
    return (await call(base, `/sessions/${id}`)).body.session.fresh === true
  }

  async function turn(server: WorkerServer, runner: Engine, id: string): Promise<void> {
    runner.busy()
    runner.settle()
    await server.records.flush()
    await settled(server, id)
  }

  it('is fresh until the first turn of a session created without a prompt', async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base, { prompt: undefined })
    await settled(server, id)
    expect(await freshOf(base, id)).toBe(true)
    await turn(server, built[0]!, id)
    expect(await freshOf(base, id)).toBe(false)
  })

  it("is fresh again after a clear, and a person's prompt on the cut counts as its first turn", async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    await turn(server, built[0]!, id)
    expect(await freshOf(base, id)).toBe(false)

    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })).status).toBe(200)
    await settled(server, id)
    expect(await freshOf(base, id)).toBe(true)

    expect((await call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 2, prompt: 'next' })).status).toBe(200)
    await settled(server, id)
    expect(await freshOf(base, id)).toBe(true)
    await turn(server, built.at(-1)!, id)
    expect(await freshOf(base, id)).toBe(false)
  })

  it("stays fresh through a reset's kickoff turn, approvals included, and ends at the next input", async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    await server.cuts.clearOnIdle(built[0]!, 'peer_reset', 'read your notes')
    await settled(server, id)
    expect(await freshOf(base, id)).toBe(true)

    const runner = built.at(-1)!
    input(runner, 'read your notes')
    runner.busy()
    runner.emit({ type: 'status_changed', status: 'awaiting_approval' })
    runner.emit({ type: 'status_changed', status: 'running' })
    runner.settle()
    await server.records.flush()
    expect(await freshOf(base, id)).toBe(true)

    input(runner)
    await server.records.flush()
    expect(await freshOf(base, id)).toBe(false)
  })

  it("disarms only the kickoff of the conversation a lost hand-over was for, never a newer cut's", async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    await server.cuts.clearOnIdle(built[0]!, 'context_reset', 'first')
    await settled(server, id)
    await server.cuts.clearOnIdle(built.at(-1)!, 'peer_reset', undefined, undefined, undefined, undefined, true)
    await settled(server, id)
    expect((await server.records.get(id))?.fresh).toEqual({ n: 3, kickoff: true, handOver: true })
    await server.cuts.dropKickoff(id, 2)
    expect((await server.records.get(id))?.fresh).toEqual({ n: 3, kickoff: true, handOver: true })
    await server.cuts.dropKickoff(id, 3)
    expect((await server.records.get(id))?.fresh).toEqual({ n: 3 })
  })

  it('does not rearm a hand-over when a follow-up lands while delivery is being confirmed', async () => {
    const { server, base, built } = await gateway(await fixture.stateDir())
    const id = await create(base)
    await settled(server, id)
    await server.cuts.clearOnIdle(built[0]!, 'peer_reset', undefined, undefined, undefined, undefined, true)
    await settled(server, id)
    const runner = built.at(-1)!
    const transact = server.records.transactDurable.bind(server.records)
    vi.spyOn(server.records, 'transactDurable').mockImplementationOnce((key, merge) => {
      input(runner, 'one more thing')
      return transact(key, merge)
    })
    await server.cuts.keepKickoff(id, 2)
    expect((await server.records.get(id))?.fresh).toBeUndefined()
  })

  it("never drops a reset's own carried prompt as a lost hand-over", async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base)
    await settled(server, id)
    await server.cuts.clearOnIdle(built[0]!, 'context_reset', 'first')
    await settled(server, id)
    await server.cuts.dropKickoff(id, 2)
    expect((await server.records.get(id))?.fresh).toEqual({ n: 2, kickoff: true })
  })

  it('drops freshness when a person sends input before a failed hand-over settles', async () => {
    const { server, base, built } = await gateway(await fixture.stateDir())
    const id = await create(base)
    await settled(server, id)
    await server.cuts.clearOnIdle(built[0]!, 'peer_reset', undefined, undefined, undefined, undefined, true)
    await settled(server, id)
    input(built.at(-1)!)
    await server.cuts.dropKickoff(id, 2)
    expect((await server.records.get(id))?.fresh).toBeUndefined()
  })

  it('keeps fresh when the engine starts another run without a prompt', async () => {
    const dir = await fixture.stateDir()
    const { server, base, built } = await gateway(dir)
    const id = await create(base, { prompt: undefined })
    await settled(server, id)
    const runner = built[0]!
    await server.cuts.clearOnIdle(runner, 'context_reset', 'continue')
    await settled(server, id)
    const next = built.at(-1)!
    input(next)
    next.busy()
    next.emit({ type: 'status_changed', status: 'running', fresh: true })
    await server.records.flush()
    expect(await freshOf(base, id)).toBe(true)
    input(next)
    next.settle()
    await server.records.flush()
    expect(await freshOf(base, id)).toBe(false)
  })

  it('keeps the kickoff across a restart, whether its turn had started or not', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const id = await create(first.base)
    await settled(first.server, id)
    await first.server.cuts.clearOnIdle(first.built[0]!, 'context_reset', 'continue')
    await settled(first.server, id)
    input(first.built.at(-1)!)
    await first.server.records.flush()
    await stop(first.server)

    const second = await gateway(dir)
    expect(await freshOf(second.base, id)).toBe(true)
    const woken = (await second.server.parking.ensureLive(id)) as Engine
    woken.busy()
    await second.server.records.flush()
    await stop(second.server)

    const third = await gateway(dir)
    expect(await freshOf(third.base, id)).toBe(true)
    const again = (await third.server.parking.ensureLive(id)) as Engine
    input(again)
    await third.server.records.flush()
    expect(await freshOf(third.base, id)).toBe(false)
  })

  async function uncertainKickoff(dir: string) {
    const first = await gateway(dir)
    const id = await create(first.base)
    await settled(first.server, id)
    await first.server.cuts.clearOnIdle(first.built[0]!, 'context_reset', 'read your notes')
    await settled(first.server, id)
    await first.server.records.transact(id, (current) => ({
      ...current!,
      pendingPrompt: { text: 'read your notes', n: 2, state: 'sending' },
      fresh: { n: 2, kickoff: true },
    }))
    await stop(first.server)
    const second = await gateway(dir)
    expect((await call(second.base, `/sessions/${id}/conversations`)).body.pendingPrompt).toMatchObject({ state: 'uncertain' })
    return { ...second, id }
  }

  it('lets the next turn end a fresh conversation once its uncertain reset prompt is dismissed', async () => {
    const { server, base, id } = await uncertainKickoff(await fixture.stateDir())
    expect((await call(base, `/sessions/${id}/conversations/pending`, 'POST', { expectedGeneration: 2, send: false })).status).toBe(200)
    expect(await freshOf(base, id)).toBe(true)
    const runner = (await server.parking.ensureLive(id)) as Engine
    await turn(server, runner, id)
    expect(await freshOf(base, id)).toBe(false)
  })

  it('keeps the kickoff for an uncertain reset prompt sent again', async () => {
    const { server, base, built, id } = await uncertainKickoff(await fixture.stateDir())
    expect((await call(base, `/sessions/${id}/conversations/pending`, 'POST', { expectedGeneration: 2, send: true })).status).toBe(200)
    const runner = built.at(-1)!
    expect(runner.sent).toEqual(['read your notes'])
    input(runner, 'read your notes')
    await turn(server, runner, id)
    expect(await freshOf(base, id)).toBe(true)
    input(runner)
    await server.records.flush()
    expect(await freshOf(base, id)).toBe(false)
  })

  it('reports the prose count the conversation began at, live and dormant', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const id = await create(first.base, { prompt: undefined })
    await settled(first.server, id)
    first.built[0]!.say('one')
    expect((await call(first.base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1 })).status).toBe(200)
    await settled(first.server, id)
    first.built.at(-1)!.say('two')
    first.built.at(-1)!.settle()
    expect((await call(first.base, `/sessions/${id}`)).body.session).toMatchObject({ proseCount: 2, proseBase: 1 })
    await stop(first.server)

    const second = await gateway(dir)
    expect((await call(second.base, `/sessions/${id}`)).body.session).toMatchObject({ proseCount: 2, proseBase: 1 })
  })
})

const INIT = {
  type: 'system',
  subtype: 'init',
  session_id: 'sdk-1',
  model: 'claude-test-1',
  cwd: '/tmp',
  tools: [],
  skills: [],
  slash_commands: [],
  permissionMode: 'default',
  claude_code_version: '2.0.0',
  mcp_servers: [],
  apiKeySource: 'user',
  uuid: 'u-init',
} as unknown as SDKMessage

const RESULT = {
  type: 'result',
  subtype: 'success',
  duration_ms: 1,
  duration_api_ms: 1,
  is_error: false,
  num_turns: 1,
  result: 'ok',
  stop_reason: 'end_turn',
  total_cost_usd: 0,
  usage: {},
  modelUsage: {},
  permission_denials: [],
  uuid: 'u-r',
  session_id: 'sdk-1',
} as unknown as SDKMessage

const REPLY = {
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], model: 'claude-test-1', stop_reason: 'end_turn' },
  parent_tool_use_id: null,
  uuid: 'u-reply',
  session_id: 'sdk-1',
} as unknown as SDKMessage

describe('conversation cut on the real claude runner', () => {
  it('starts the next conversation as a fresh, persisted engine session in the same config dir', async () => {
    const dir = await fixture.stateDir()
    const harnesses: Array<ReturnType<typeof fakeHarness>> = []
    const server = createWorkerServer({
      allowUnauthenticated: true,
      allowedCwdRoots: ['/tmp'],
      profiles: [{ name: 'claude-a', engine: 'claude', configDir: '/tmp/wd-cut-claude-a' }],
      sessions: { store: createFileSessionRecordStore({ dir: join(dir, 'sessions') }) },
      buildRunnerConfig: (req) => ({
        ...req,
        queryFn: (params) => {
          const harness = fakeHarness()
          harnesses.push(harness)
          return harness.queryFn(params)
        },
      }),
    })
    fixture.servers.push(server)
    const { port } = await server.listen(0, '127.0.0.1')
    const base = `http://127.0.0.1:${port}/v1`
    const id = await create(base)
    await eventually(() => expect(harnesses).toHaveLength(1))
    harnesses[0]!.emit(INIT)
    harnesses[0]!.emit(REPLY)
    harnesses[0]!.emit(RESULT)
    await settled(server, id)

    const pending = call(base, `/sessions/${id}/conversations`, 'POST', { expectedGeneration: 1, prompt: 'next' })
    await eventually(() => expect(harnesses).toHaveLength(2))
    harnesses[1]!.emit({ ...INIT, session_id: 'sdk-2' } as SDKMessage)
    const res = await pending
    expect(res.status).toBe(200)
    expect(res.body.session.sdkSessionId).toBe('sdk-2')
    expect((await server.records.get(id))?.cut).toBeUndefined()
    const [first, second] = harnesses.map((harness) => harness.captured.options!)
    expect(second!.resume).toBeUndefined()
    expect(second!.forkSession).toBeUndefined()
    expect(second!.persistSession).not.toBe(false)
    expect(first!.persistSession).not.toBe(false)
    expect(second!.env?.CLAUDE_CONFIG_DIR).toBe(first!.env?.CLAUDE_CONFIG_DIR)
    expect(second!.env?.CLAUDE_CONFIG_DIR).toBe('/tmp/wd-cut-claude-a')
    expect((await call(base, `/sessions/${id}/conversations`)).body).toMatchObject({ history: [{ n: 1, engineSessionId: 'sdk-1' }] })
  })
})
