import type { IncomingMessage } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { SessionRunnerConfig } from '@workerdeck/core'
import type { ProfileInfo, ServerFrame, SessionInfo } from '@workerdeck/protocol'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'
import { decodeEncodedWords, resolvePerson } from '../src/lib/person.ts'
import type { PeopleOptions } from '../src/options.ts'
import { SnapshotRunner } from './snapshot-runner.ts'
import { eventually, frameCollector, listenOn } from './helpers.ts'

const TOBY = { name: 'Toby', login: 'toby@example.com' }

let running: WorkerServer | undefined

afterEach(async () => {
  await running?.close()
  running = undefined
})

function profile(): ProfileInfo {
  return { name: 'kimi', engine: 'provider', provider: { id: 'moonshotai', model: 'kimi-k3' } }
}

async function startServer(people: PeopleOptions | null = { default: TOBY }) {
  const runners: SnapshotRunner[] = []
  const configs: SessionRunnerConfig[] = []
  running = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: ['/tmp'],
    profiles: [profile()],
    people: people ?? undefined,
    createEngineRunner: ({ config, restore }) => {
      configs.push(config)
      const runner = new SnapshotRunner(`session-${runners.length + 1}`, config, restore)
      runners.push(runner)
      return runner
    },
  })
  const { base, wsBase } = await listenOn(running)
  return { base, wsBase, runners, configs }
}

async function createSession(base: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<SessionInfo> {
  const res = await fetch(`${base}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ cwd: '/tmp/project', profile: 'kimi', ...body }),
  })
  return ((await res.json()) as { session: SessionInfo }).session
}

async function attach(wsBase: string, sessionId: string, query = '', headers: Record<string, string> = {}) {
  const ws = new WebSocket(`${wsBase}/sessions/${sessionId}/ws${query}`, { headers })
  const collector = frameCollector(ws)
  const attached = (await collector.waitFor((f) => f.type === 'attached')) as Extract<ServerFrame, { type: 'attached' }>
  return { ws, attached, collector, say: (text: string) => ws.send(JSON.stringify({ generation: 1, type: 'user_message', text })) }
}

function request(headers: Record<string, string>, url = '/'): IncomingMessage {
  return { headers, url } as unknown as IncomingMessage
}

describe('resolvePerson', () => {
  it('prefers serve headers, only when trusted, then the client, then the default', () => {
    const served = { 'tailscale-user-login': 'ruli@example.com', 'tailscale-user-name': 'Ruli' }
    expect(resolvePerson(request(served), { identityHeaders: true, default: TOBY })).toEqual({ name: 'Ruli', login: 'ruli@example.com' })
    expect(resolvePerson(request(served), { default: TOBY })).toEqual(TOBY)
    expect(resolvePerson(request({ 'x-workerdeck-person': 'Dan%20B' }), { default: TOBY })).toEqual({ name: 'Dan B' })
    expect(resolvePerson(request({}, '/v1/sessions/x/ws?person=Dan'), { default: TOBY })).toEqual({ name: 'Dan' })
    expect(resolvePerson(request({}), {})).toEqual({ name: 'local operator' })
  })

  it('decodes an RFC 2047 display name and bounds it', () => {
    expect(decodeEncodedWords('=?utf-8?q?J=C3=BCrgen_M?=')).toBe('Jürgen M')
    expect(decodeEncodedWords('=?UTF-8?B?SsO8cmdlbg==?=')).toBe('Jürgen')
    const long = resolvePerson(request({ 'x-workerdeck-person': 'x'.repeat(500) }), {})
    expect(long.name).toHaveLength(64)
  })
})

describe('authors over the wire', () => {
  it('publishes presence only on opt-in, includes viewers in REST, and clears on send and close', async () => {
    const { base, wsBase, runners } = await startServer()
    const session = await createSession(base)
    const me = await attach(wsBase, session.id)
    const other = await attach(wsBase, session.id, '?person=Dan')
    const silent = await attach(wsBase, session.id)
    const focus = (focused: boolean) => JSON.stringify({ type: 'presence', generation: 1, focused })
    me.ws.send(focus(true))
    other.ws.send(focus(false))
    me.ws.send(JSON.stringify({ type: 'typing', generation: 1, length: 12 }))
    const sample = await other.collector.waitFor((frame) => frame.type === 'presence' && frame.typing.length === 1)
    const key = me.attached.presence!.selfKey
    expect(sample).toMatchObject({ viewers: [{ name: 'Toby', key }], typing: [{ key, length: 12 }] })
    expect(JSON.stringify(sample)).not.toContain(TOBY.login)
    const detail = async () => ((await (await fetch(base + '/sessions/' + session.id)).json()) as { session: SessionInfo }).session
    expect(await detail()).toMatchObject({ viewers: [{ key }], viewerSelfKey: key, lastSeq: session.lastSeq })
    const list = (await (await fetch(base + '/sessions', { headers: { 'x-workerdeck-person': 'Dan' } })).json()) as {
      sessions: SessionInfo[]
    }
    expect(list.sessions[0]!.viewerSelfKey).toBe(other.attached.presence!.selfKey)
    expect(list.sessions[0]!.viewers).toEqual((await detail()).viewers)
    expect(list.sessions[0]).not.toHaveProperty('typing')
    expect(runners[0]!.info()).not.toHaveProperty('viewers')
    expect(runners[0]!.sent).toHaveLength(0)
    other.collector.frames.length = 0
    me.say('hello')
    await other.collector.waitFor((frame) => frame.type === 'presence' && !frame.typing.length)
    me.ws.close()
    await other.collector.waitFor((frame) => frame.type === 'presence' && !frame.viewers.length)
    expect(await detail()).not.toHaveProperty('viewers')
    expect(silent.collector.frames.some((frame) => frame.type === 'presence')).toBe(false)
    other.ws.close()
    silent.ws.close()
  })

  it('answers `you` on attach, and nothing on a gateway without people', async () => {
    const { base, wsBase } = await startServer()
    const session = await createSession(base)
    const mine = await attach(wsBase, session.id)
    expect(mine.attached.you).toEqual(TOBY)
    const ruli = await attach(wsBase, session.id, '?person=Ruli')
    expect(ruli.attached.you).toEqual({ name: 'Ruli' })
    mine.ws.close()
    ruli.ws.close()
    await running!.close()

    const bare = await startServer(null)
    const other = await createSession(bare.base)
    const plain = await attach(bare.wsBase, other.id)
    expect(plain.attached.you).toBeUndefined()
    expect(plain.attached.presence).toBeUndefined()
    plain.say('hello')
    await eventually(() => expect(bare.runners.at(-1)!.sent).toHaveLength(1))
    expect(bare.runners.at(-1)!.sent[0]!.options).toBeUndefined()
    plain.ws.close()
  })

  it('leaves a solo conversation unwrapped, frames the second person once, and never wraps a command', async () => {
    const { base, wsBase, runners } = await startServer()
    const session = await createSession(base)
    const toby = await attach(wsBase, session.id)
    const ruli = await attach(wsBase, session.id, '?person=Ruli')
    const runner = runners.at(-1)!
    const sent = async (n: number) => {
      await eventually(() => expect(runner.sent).toHaveLength(n))
      return runner.sent[n - 1]!.options
    }
    toby.say('one')
    expect(await sent(1)).toEqual({ author: TOBY })
    toby.say('two')
    expect(await sent(2)).toEqual({ author: TOBY })
    ruli.say('/compact')
    expect(await sent(3)).toEqual({ author: { name: 'Ruli' } })
    ruli.say('three')
    expect(await sent(4)).toEqual({ author: { name: 'Ruli' }, attribution: { framing: 'Toby' } })
    toby.say('four')
    expect(await sent(5)).toEqual({ author: TOBY, attribution: {} })
    toby.ws.close()
    ruli.ws.close()
  })

  it("trusts serve's identity headers on the upgrade when told to", async () => {
    const { base, wsBase } = await startServer({ identityHeaders: true, default: TOBY })
    const session = await createSession(base)
    const phone = await attach(wsBase, session.id, '?person=Spoof', {
      'tailscale-user-login': 'toby@example.com',
      'tailscale-user-name': 'T',
    })
    expect(phone.attached.you).toEqual({ name: 'T', login: 'toby@example.com' })
    phone.ws.close()
  })

  it("hands a create's prompt to the runner with the person who wrote it, as the conversation's first author", async () => {
    const { base, wsBase, runners, configs } = await startServer()
    const session = await createSession(base, { prompt: 'start' }, { 'x-workerdeck-person': 'Ruli' })
    expect(configs.at(-1)!.promptAuthor).toEqual({ name: 'Ruli' })
    runners.at(-1)!.reply('ok')
    const toby = await attach(wsBase, session.id)
    toby.say('my turn')
    await eventually(() => expect(runners.at(-1)!.sent).toHaveLength(1))
    expect(runners.at(-1)!.sent[0]!.options).toEqual({ author: TOBY, attribution: { framing: 'Ruli' } })
    toby.ws.close()
  })
})

it('refreshes open presence rooms on picture changes even for an absent author', async () => {
  const { base, wsBase } = await startServer()
  const session = await createSession(base)
  const me = await attach(wsBase, session.id)
  me.ws.send(JSON.stringify({ type: 'presence', generation: 1, focused: true }))
  await me.collector.waitFor((f) => f.type === 'presence' && f.viewers.length === 1)
  const url = base + '/people/picture'
  await fetch(url, { method: 'PUT', body: 'GIF89a' })
  const changed = await me.collector.waitFor((f) => f.type === 'presence' && f.pictureVersion === 1)
  expect(changed).toMatchObject({ viewers: [{ key: me.attached.presence!.selfKey, picture: expect.any(String) }] })
  await fetch(url, { method: 'PUT', body: 'GIF89a', headers: { 'x-workerdeck-person': 'Dan' } })
  await me.collector.waitFor((f) => f.type === 'presence' && f.pictureVersion === 2)
  await fetch(url, { method: 'DELETE' })
  const cleared = await me.collector.waitFor((f) => f.type === 'presence' && f.pictureVersion === 3)
  expect(JSON.stringify(cleared)).not.toContain('"picture"')
  me.ws.close()
})
