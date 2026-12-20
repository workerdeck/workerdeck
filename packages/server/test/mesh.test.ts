import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { claudeAdapter, type QuestionDirectory } from '@workerdeck/core'
import { MESH_PROTOCOL } from '../src/mesh/service.ts'
import type { AgentInfo, AgentResponse, MeshPairsResponse, MeshRowsResponse, PeerSessionSummary, SessionEvent } from '@workerdeck/protocol'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'
import { createMemoryMeshPairStore, type MeshPairStore } from '../src/mesh/pairs.ts'
import { AgentService } from '../src/services/agents.ts'
import { deferred, eventually, fakeHarness, gatewayFixture, listenOn, until } from './helpers.ts'

const KEY = 'operator-key-123'
const { servers, cleanup } = gatewayFixture('wd-mesh-')
afterEach(cleanup)

const HOME = mkdtempSync(join(tmpdir(), 'wd-mesh-home-'))
const CLAUDE_CONFIG = join(HOME, '.claude')
beforeAll(() => {
  mkdirSync(CLAUDE_CONFIG)
  vi.stubEnv('HOME', HOME)
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(HOME, { recursive: true, force: true })
})

type Gateway = { id: string; server: WorkerServer; base: string; root: string; pairs: MeshPairStore; questions: () => QuestionDirectory }

async function gateway(id: string, open = false): Promise<Gateway> {
  let questions: QuestionDirectory | undefined
  const pairs = createMemoryMeshPairStore()
  const server = createWorkerServer({
    authenticate: (req) => (open || req.headers.authorization === `Bearer ${KEY}` ? { operator: true } : null),
    allowedCwdRoots: ['/tmp'],
    engines: {
      claude: {
        ...claudeAdapter,
        createRunner: (input) => {
          questions = input.config.questions
          return claudeAdapter.createRunner(input)
        },
      },
    },
    profiles: [{ name: 'default', configDir: CLAUDE_CONFIG }],
    buildRunnerConfig: (req) => ({ ...req, queryFn: (params) => fakeHarness().queryFn(params) }),
    mesh: {
      identity: { gatewayId: id, name: id.toUpperCase() },
      pairs,
      allowInsecure: true,
      backoffMinMs: 20,
      backoffMaxMs: 40,
      requestTimeoutMs: 2_000,
      log: () => {},
    },
  })
  servers.push(server)
  const { base } = await listenOn(server)
  return { id, server, base, questions: () => questions!, root: base.replace(/\/v1$/, ''), pairs }
}

async function call<T>(
  gw: Gateway,
  path: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${gw.base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${KEY}`,
      'x-workerdeck-generation': '1',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: (await res.json()) as T }
}

async function agent(gw: Gateway, name: string, exposure?: 'peek' | 'full'): Promise<AgentInfo> {
  const created = await call<AgentResponse>(gw, '/agents', 'POST', { name, config: { cwd: '/tmp/project' } })
  expect(created.status).toBe(201)
  if (exposure) {
    expect((await call(gw, `/agents/${created.body.agent.id}`, 'PATCH', { exposure })).status).toBe(200)
  }
  return created.body.agent
}

async function paired(): Promise<[Gateway, Gateway]> {
  const a = await gateway('aaaa')
  const b = await gateway('bbbb')
  const answer = await call<{ pair: { gatewayId: string } }>(a, '/mesh/pair', 'POST', { link: `${b.root}/#pair=${KEY}` })
  expect(answer.status).toBe(200)
  await until(() => a.server.mesh!.online('bbbb') && b.server.mesh!.online('aaaa'), 'the link')
  return [a, b]
}

async function peers(gw: Gateway, id: string): Promise<PeerSessionSummary[]> {
  gw.server.mesh!.invalidate()
  return (await call<{ peers: PeerSessionSummary[] }>(gw, `/sessions/${id}/peers`)).body.peers
}

function received(gw: Gateway, id: string): SessionEvent[] {
  const events: SessionEvent[] = []
  gw.server.registry.get(id)?.subscribe((event) => events.push(event), 0)()
  return events.filter((event) => event.type === 'user_message' && event.origin !== undefined)
}

async function agentInfo(gw: Gateway, id: string): Promise<AgentInfo> {
  return (await call<AgentResponse>(gw, `/agents/${id}`)).body.agent
}

describe('mesh: pairing', () => {
  it('pairs, reports identity and pairs, and unpairs both sides', async () => {
    const [a, b] = await paired()
    const meta = await call<{ gatewayId: string; name: string }>(a, '/meta')
    expect(meta.body).toMatchObject({ gatewayId: 'aaaa', name: 'AAAA' })
    const listed = await call<MeshPairsResponse>(a, '/mesh/pairs')
    expect(listed.body).toMatchObject({ gatewayId: 'aaaa', pairs: [{ gatewayId: 'bbbb', name: 'BBBB', link: 'online' }] })
    expect(JSON.stringify(listed.body)).not.toContain(a.pairs.get('bbbb')!.secret)
    expect((await call(a, '/gateway', 'PATCH', { name: 'Laptop' })).body).toEqual({ gatewayId: 'aaaa', name: 'Laptop' })
    expect((await call(a, '/mesh/pairs/bbbb', 'DELETE')).status).toBe(200)
    await until(() => b.pairs.list().length === 0, 'the far side to unpair')
  })

  it('tells a linked pair its new name at once, and an invalid one changes nothing', async () => {
    const [a, b] = await paired()
    expect((await call(a, '/gateway', 'PATCH', { name: 'Laptop' })).status).toBe(200)
    await eventually(async () =>
      expect((await call<MeshPairsResponse>(b, '/mesh/pairs')).body.pairs).toMatchObject([{ gatewayId: 'aaaa', name: 'Laptop', link: 'online' }]),
    )
    expect(b.server.mesh!.online('aaaa')).toBe(true)
    expect((await call(a, '/gateway', 'PATCH', { name: '' })).status).toBe(400)
    expect(b.pairs.get('aaaa')!.name).toBe('Laptop')
  })

  it('takes a pair secret on /v1/mesh only', async () => {
    const [a, b] = await paired()
    const secret = b.pairs.get('aaaa')!.secret
    const res = await call<{ error: string }>(b, '/sessions', 'GET', undefined, {
      authorization: `Bearer ${secret}`,
      'x-workerdeck-gateway': 'aaaa',
    })
    expect(res.status).toBe(403)
    expect((await call(b, '/mesh/pairs', 'GET', undefined, { authorization: `Bearer ${secret}` })).status).toBe(401)
    expect(a.pairs.get('bbbb')!.secret).toBe(secret)
  })
})

describe('mesh: peers', () => {
  it('lists only exposed agents, and needs an exposed sender', async () => {
    const [a, b] = await paired()
    const ace = await agent(a, 'Ace', 'peek')
    const hidden = await agent(a, 'Hidden')
    const bee = await agent(b, 'Bee', 'peek')
    await agent(b, 'Quiet')
    const rows = await peers(a, ace.id)
    const remote = rows.filter((row) => row.gateway !== undefined)
    expect(remote.map((row) => [row.id, row.agent, row.allow])).toEqual([[`bbbb:${bee.id}`, 'Bee', ['peek']]])
    expect((await peers(a, hidden.id)).filter((row) => row.gateway !== undefined)).toEqual([])
    const peek = await a.server.peers!.peek(ace.id, `bbbb:${bee.id}`)
    expect(peek).toMatchObject({ id: `bbbb:${bee.id}`, gateway: 'BBBB', live: true })
    expect(await a.server.peers!.peek(hidden.id, `bbbb:${bee.id}`)).toBeUndefined()
  })

  it('sends only between two full agents, with the sender stamped from the link', async () => {
    const [a, b] = await paired()
    const ace = await agent(a, 'Ace', 'full')
    const bee = await agent(b, 'Bee', 'peek')
    const cid = await agent(b, 'Cid', 'full')
    expect(await a.server.peers!.send(ace.id, `bbbb:${bee.id}`, 'hi')).toMatchObject({ delivered: false })
    expect(await a.server.peers!.send(ace.id, `bbbb:${cid.id}`, 'hello')).toMatchObject({ delivered: true, sessionId: `bbbb:${cid.id}` })
    const origin = (await eventually(() => {
      const got = received(b, cid.id)
      expect(got).toHaveLength(1)
      return got[0]
    })) as Extract<SessionEvent, { type: 'user_message' }>
    expect(origin.origin).toMatchObject({
      kind: 'peer',
      sessionId: `aaaa:${ace.id}`,
      name: 'Ace',
      hostId: 'AAAA',
    })
    expect(received(b, bee.id)).toEqual([])
    expect(await a.server.peers!.send(ace.id, `bbbb:${cid.id}`, 'x'.repeat(16_001))).toMatchObject({ delivered: false })
  })
})

describe('mesh: teams', () => {
  it('joins a lead on a paired gateway; teammates reach each other whatever their exposure', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    const joined = await call<AgentResponse>(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    expect(joined.status).toBe(200)
    expect(joined.body.agent.lead).toBe(`bbbb:${lead.id}`)
    expect((await agentInfo(b, lead.id)).remoteMembers).toMatchObject([{ gatewayId: 'aaaa', agentId: member.id, name: 'Member' }])

    expect((await peers(a, member.id)).map((row) => row.id)).toEqual([`bbbb:${lead.id}`])
    expect((await peers(b, lead.id)).map((row) => row.id)).toContain(`aaaa:${member.id}`)
    expect(await b.server.peers!.send(lead.id, `aaaa:${member.id}`, 'do the thing')).toMatchObject({ delivered: true })
    expect(await a.server.peers!.send(member.id, `bbbb:${lead.id}`, 'done')).toMatchObject({ delivered: true })

    b.server.mesh!.invalidate()
    const rows = (await call<MeshRowsResponse>(b, '/mesh/rows')).body.rows
    expect(rows).toMatchObject([
      { gatewayId: 'aaaa', online: true, session: { id: `aaaa:${member.id}` }, agent: { id: `aaaa:${member.id}`, lead: lead.id } },
    ])

    const left = await call<AgentResponse>(a, `/agents/${member.id}`, 'PATCH', { lead: null })
    expect(left.body.agent.lead).toBeUndefined()
    await eventually(async () => expect((await agentInfo(b, lead.id)).remoteMembers).toBeUndefined())
  })

  it('restricts remote question changes to a shared team and rechecks after leaving', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead', 'full')
    const member = await agent(a, 'Member', 'full')
    const tools = a.questions()
    const target = `bbbb:${lead.id}`
    await expect(tools.perform(member.id, { kind: 'list', target })).rejects.toThrow(/teammate/)
    expect((await call(a, `/agents/${member.id}`, 'PATCH', { lead: target })).status).toBe(200)
    await peers(a, member.id)
    await b.questions().perform(lead.id, { kind: 'ask', items: [{ header: 'Test', question: 'Which?', options: [] }] })
    await tools.perform(member.id, { kind: 'update', target, id: 'q1', context: 'remote' })
    expect(await tools.perform(member.id, { kind: 'list', target })).toContain('remote')
    await tools.perform(member.id, { kind: 'withdraw', target, id: 'q1', reason: 'settled' })
    expect(received(b, lead.id).at(-1)).toMatchObject({ origin: { kind: 'peer', sessionId: `aaaa:${member.id}` } })
    expect((await call(a, `/agents/${member.id}`, 'PATCH', { lead: null })).status).toBe(200)
    await expect(tools.perform(member.id, { kind: 'list', target })).rejects.toThrow(/teammate/)
  })

  it('refuses a lead that is a member, and a mover that leads', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(b, 'Member')
    expect((await call(b, `/agents/${member.id}`, 'PATCH', { lead: lead.id })).status).toBe(200)
    const mover = await agent(a, 'Mover')
    const refused = await call<{ error: string }>(a, `/agents/${mover.id}`, 'PATCH', { lead: `bbbb:${member.id}` })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatch(/one level deep/)
    expect((await agentInfo(a, mover.id)).lead).toBeUndefined()

    expect((await call(a, `/agents/${mover.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })).status).toBe(200)
    const remoteLed = await call<{ error: string }>(b, `/agents/${lead.id}`, 'PATCH', { lead: `aaaa:${mover.id}` })
    expect(remoteLed.status).toBe(409)
  })

  it('refuses both sides of a simultaneous mutual join', async () => {
    const [a, b] = await paired()
    const x = await agent(a, 'X')
    const y = await agent(b, 'Y')
    const [first, second] = await Promise.all([
      call<{ error?: string }>(a, `/agents/${x.id}`, 'PATCH', { lead: `bbbb:${y.id}` }),
      call<{ error?: string }>(b, `/agents/${y.id}`, 'PATCH', { lead: `aaaa:${x.id}` }),
    ])
    const statuses = [first.status, second.status]
    expect(statuses).not.toEqual([200, 200])
    const xInfo = await agentInfo(a, x.id)
    const yInfo = await agentInfo(b, y.id)
    expect(xInfo.lead !== undefined && yInfo.lead !== undefined).toBe(false)
  })

  it('reconcile clears an edge only on an authoritative no, never on silence', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    expect((await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })).status).toBe(200)

    await a.server.mesh!.request('bbbb', 'leave', {
      lead: lead.id,
      member: member.id,
      op: (await agentInfo(b, lead.id)).remoteMembers?.[0]?.op,
    })
    expect((await agentInfo(b, lead.id)).remoteMembers).toBeUndefined()
    expect((await agentInfo(a, member.id)).lead).toBe(`bbbb:${lead.id}`)

    servers.splice(servers.indexOf(b.server), 1)
    await b.server.close()
    await until(() => !a.server.mesh!.online('bbbb'), 'the link to drop')
    await a.server.mesh!.reconcile('bbbb')
    expect((await agentInfo(a, member.id)).lead).toBe(`bbbb:${lead.id}`)
  })

  it('reconcile leaves an edge alone while either side is joining', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    expect((await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })).status).toBe(200)
    await a.server.mesh!.request('bbbb', 'leave', {
      lead: lead.id,
      member: member.id,
      op: (await agentInfo(b, lead.id)).remoteMembers?.[0]?.op,
    })
    const joining = vi.spyOn(AgentService.prototype, 'joining').mockImplementation((id) => id === lead.id)
    await a.server.mesh!.reconcile('bbbb')
    joining.mockRestore()
    expect((await agentInfo(a, member.id)).lead).toBe(`bbbb:${lead.id}`)
  })

  it('reconcile clears a member whose remote lead no longer has it', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    expect((await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })).status).toBe(200)
    await a.server.mesh!.request('bbbb', 'leave', {
      lead: lead.id,
      member: member.id,
      op: (await agentInfo(b, lead.id)).remoteMembers?.[0]?.op,
    })
    await a.server.mesh!.reconcile('bbbb')
    expect((await agentInfo(a, member.id)).lead).toBeUndefined()
  })
})

describe('mesh: review regressions', () => {
  it('closes a pending hello when its pair secret is replaced', async () => {
    const b = await gateway('bbbb')
    const first = b.server.mesh!.join({ gatewayId: 'aaaa', name: 'A' })
    const ws = new WebSocket(`${b.root.replace('http', 'ws')}/v1/mesh`, {
      headers: { authorization: `Bearer ${first.secret}`, 'x-workerdeck-gateway': 'aaaa' },
    })
    const frames: string[] = []
    ws.on('message', (raw) => frames.push(raw.toString()))
    await new Promise<void>((resolve) => ws.once('open', resolve))
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()))
    b.server.mesh!.join({ gatewayId: 'aaaa', name: 'A' })
    ws.send(JSON.stringify({ t: 'hello', gatewayId: 'aaaa', name: 'A', protocol: MESH_PROTOCOL }))
    await closed
    expect(frames).toEqual([])
    expect(b.server.mesh!.online('aaaa')).toBe(false)
  })

  it('rejects a pair principal on non-mesh upgrades before a permissive authenticator', async () => {
    const b = await gateway('bbbb', true)
    const pair = b.server.mesh!.join({ gatewayId: 'aaaa', name: 'A' })
    for (const path of ['/queue/ws', '/sessions/missing/ws']) {
      const ws = new WebSocket(`${b.root.replace('http', 'ws')}/v1${path}`, {
        headers: { authorization: `Bearer ${pair.secret}`, 'x-workerdeck-gateway': 'aaaa' },
      })
      const status = await new Promise<number | undefined>((resolve, reject) => {
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode)
          res.resume()
          ws.terminate()
        })
        ws.on('open', () => reject(new Error('unexpected upgrade')))
        ws.on('error', () => {})
      })
      expect(status).toBe(403)
    }
  })

  it('refuses a remote lead on create instead of recording an unaccepted edge', async () => {
    const a = await gateway('aaaa')
    const result = await call<{ error: string }>(a, '/agents', 'POST', {
      name: 'Member',
      lead: 'unpaired:missing',
      config: { cwd: '/tmp/project' },
    })
    expect(result.status).toBe(409)
    expect(result.body.error).toMatch(/create the agent first/)
  })

  it('preserves a rejoined edge when an old reconcile or leave arrives', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    const oldOp = (await agentInfo(b, lead.id)).remoteMembers![0]!.op
    const answer = deferred<unknown>()
    const requested = deferred()
    const original = b.server.mesh!.request.bind(b.server.mesh!)
    const spy = vi
      .spyOn(b.server.mesh!, 'request')
      .mockImplementation(async <T>(gatewayId: string, method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'isMember') {
          requested.resolve()
          return (await answer.promise) as T
        }
        return await original<T>(gatewayId, method, params)
      })
    const reconcile = b.server.mesh!.reconcile('aaaa')
    await requested.promise
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: null })
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    const newOp = (await agentInfo(b, lead.id)).remoteMembers![0]!.op
    expect(newOp).not.toBe(oldOp)
    answer.resolve('no')
    await reconcile
    spy.mockRestore()
    await a.server.mesh!.request('bbbb', 'leave', { lead: lead.id, member: member.id, op: oldOp })
    await b.server.mesh!.request('aaaa', 'leave', { lead: lead.id, member: member.id, op: oldOp })
    expect((await agentInfo(b, lead.id)).remoteMembers![0]!.op).toBe(newOp)
    expect((await agentInfo(a, member.id)).lead).toBe(`bbbb:${lead.id}`)
  })

  it('publishes local and third-gateway siblings to their teammates', async () => {
    const [a, b] = await paired()
    const c = await gateway('cccc')
    for (const gw of [a, b]) {
      expect((await call(gw, '/mesh/pair', 'POST', { link: `${c.root}/#pair=${KEY}` })).status).toBe(200)
      await until(() => gw.server.mesh!.online('cccc') && c.server.mesh!.online(gw.id), 'the third gateway link')
    }
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    const local = await agent(b, 'Local sibling')
    const remote = await agent(c, 'Remote sibling')
    await call(b, `/agents/${local.id}`, 'PATCH', { lead: lead.id })
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    await call(c, `/agents/${remote.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    const listed = (await peers(a, member.id)).map((row) => row.id)
    expect(listed).toContain(`bbbb:${local.id}`)
    expect(listed).toContain(`cccc:${remote.id}`)
    expect(await a.server.peers!.send(member.id, `bbbb:${local.id}`, 'hello local')).toMatchObject({ delivered: true })
    expect(await a.server.peers!.send(member.id, `cccc:${remote.id}`, 'hello remote')).toMatchObject({ delivered: true })
  })

  it('refreshes sender exposure after the remote directory answers', async () => {
    const [a, b] = await paired()
    const ace = await agent(a, 'Ace', 'full')
    const bee = await agent(b, 'Bee', 'full')
    const rows = await a.server.mesh!.rows()
    const gate = deferred<typeof rows>()
    const spy = vi.spyOn(a.server.mesh!, 'rows').mockReturnValue(gate.promise)
    const sending = a.server.peers!.send(ace.id, `bbbb:${bee.id}`, 'revoked')
    await until(() => spy.mock.calls.length > 0, 'the directory request')
    await call(a, `/agents/${ace.id}`, 'PATCH', { exposure: 'off' })
    gate.resolve(rows)
    expect(await sending).toMatchObject({ delivered: false })
    expect(received(b, bee.id)).toEqual([])
    spy.mockRestore()
  })

  it('does not deliver an accepted send after unpairing during the wake', async () => {
    const [a, b] = await paired()
    const ace = await agent(a, 'Ace', 'full')
    const bee = await agent(b, 'Bee', 'full')
    const runner = b.server.registry.get(bee.id)!
    const gate = deferred<typeof runner>()
    const spy = vi.spyOn(b.server.parking, 'ensureLive').mockReturnValue(gate.promise)
    const sending = a.server.peers!.send(ace.id, `bbbb:${bee.id}`, 'revoked')
    await until(() => spy.mock.calls.length > 0, 'the target wake')
    b.server.mesh!.unpair('aaaa')
    gate.resolve(runner)
    expect(await sending).toMatchObject({ delivered: false })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(received(b, bee.id)).toEqual([])
    spy.mockRestore()
  })

  it('keeps both gateway names on a team edge after the pair is gone, and drops them with the edge', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    const joined = await call<AgentResponse>(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    expect(joined.body.agent.remoteLead).toEqual({ gateway: 'BBBB', name: 'Lead' })
    expect((await agentInfo(b, lead.id)).remoteMembers).toMatchObject([{ gatewayId: 'aaaa', gateway: 'AAAA' }])

    expect((await call(a, '/mesh/pairs/bbbb', 'DELETE')).status).toBe(200)
    await until(() => b.pairs.list().length === 0, 'the far side to unpair')
    const rows = (await call<MeshRowsResponse>(b, '/mesh/rows')).body.rows
    expect(rows).toMatchObject([{ gatewayId: 'aaaa', gateway: 'AAAA', online: false, unpaired: true, session: { gateway: 'AAAA' } }])
    const listed = (await call<{ sessions: Array<{ id: string; agent?: AgentInfo & { team?: string; leadGateway?: string } }> }>(a, '/sessions')).body
    expect(listed.sessions.find((s) => s.id === member.id)?.agent).toMatchObject({ lead: `bbbb:${lead.id}`, team: 'Lead', leadGateway: 'BBBB' })

    const left = await call<AgentResponse>(a, `/agents/${member.id}`, 'PATCH', { lead: null })
    expect(left.body.agent.remoteLead).toBeUndefined()
  })

  it('offers no lead tools to a member of a remote lead once its session is rebuilt', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    const config = () => (a.server.registry.get(member.id) as unknown as { config: { agentCreate?: boolean } }).config
    await eventually(() => expect(config().agentCreate).toBe(true))
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    expect((await call(a, `/sessions/${member.id}/conversations`, 'POST', { expectedGeneration: 1 })).status).toBe(200)
    await eventually(() => expect(config().agentCreate).toBeUndefined())
  })

  it('follows a rename on both halves of a team edge, so an unpair shows the latest names', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    expect((await call(a, '/gateway', 'PATCH', { name: 'Laptop' })).status).toBe(200)
    expect((await call(b, '/gateway', 'PATCH', { name: 'Studio' })).status).toBe(200)
    await eventually(async () => {
      expect((await agentInfo(b, lead.id)).remoteMembers).toMatchObject([{ gatewayId: 'aaaa', gateway: 'Laptop', name: 'Member' }])
      expect((await agentInfo(a, member.id)).remoteLead).toEqual({ gateway: 'Studio', name: 'Lead' })
    })
    expect((await call(a, '/mesh/pairs/bbbb', 'DELETE')).status).toBe(200)
    await until(() => b.pairs.list().length === 0, 'the far side to unpair')
    expect((await call<MeshRowsResponse>(b, '/mesh/rows')).body.rows).toMatchObject([{ gateway: 'Laptop', online: false, unpaired: true }])
  })

  it('draws a paired gateway that is only offline without the unpaired mark', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    const spy = vi.spyOn(b.server.mesh!, 'rows').mockResolvedValue([])
    const rows = (await call<MeshRowsResponse>(b, '/mesh/rows')).body.rows
    expect(rows).toMatchObject([{ gatewayId: 'aaaa', gateway: 'AAAA', online: false }])
    expect(rows[0]).not.toHaveProperty('unpaired')
    spy.mockRestore()
  })

  it('deduplicates online and unavailable member rows by agent id', async () => {
    const [a, b] = await paired()
    const lead = await agent(b, 'Lead')
    const member = await agent(a, 'Member')
    await call(a, `/agents/${member.id}`, 'PATCH', { lead: `bbbb:${lead.id}` })
    const original = await b.server.mesh!.rows()
    const rows = original.map((peer) => ({
      ...peer,
      rows: peer.rows.map((row) => ({ ...row, session: { ...row.session, id: 'different-session' } })),
    }))
    const spy = vi.spyOn(b.server.mesh!, 'rows').mockResolvedValue(rows)
    const result = await call<MeshRowsResponse>(b, '/mesh/rows')
    expect(result.body.rows).toHaveLength(1)
    expect(result.body.rows[0]).toMatchObject({
      online: true,
      session: { id: 'aaaa:different-session' },
      agent: { id: `aaaa:${member.id}` },
    })
    spy.mockRestore()
  })
})
