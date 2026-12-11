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
  return { ws, attached, say: (text: string) => ws.send(JSON.stringify({ generation: 1, type: 'user_message', text })) }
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
    const phone = await attach(wsBase, session.id, '?person=Spoof', { 'tailscale-user-login': 'toby@example.com', 'tailscale-user-name': 'T' })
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
