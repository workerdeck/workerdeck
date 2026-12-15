import { afterEach, describe, expect, it } from 'vitest'
import type { SessionRunnerConfig } from '@workerdeck/core'
import type { ProfileInfo, RateLimitInfo, SessionInfo } from '@workerdeck/protocol'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'
import { ScriptedRunner } from './helpers.ts'

class ReportingRunner extends ScriptedRunner {
  constructor(id: string, config: SessionRunnerConfig) {
    super(id, config, { engine: 'provider', model: 'test-model' })
  }

  emitRateLimit(info: RateLimitInfo, ts = Date.now()): void {
    this.emitAt({ type: 'rate_limit', info }, ts)
  }

  override close(): void {
    this.emitAt({ type: 'session_closed', reason: 'server' })
  }
}

function profile(name: string): ProfileInfo {
  return {
    name,
    engine: 'provider',
    provider: { id: 'test', model: 'test-model' },
  }
}

type Gateway = { server: WorkerServer; base: string; built: ReportingRunner[] }

const servers: WorkerServer[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.close()
  }
})

async function startGateway(): Promise<Gateway> {
  const built: ReportingRunner[] = []
  const server = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: ['/tmp'],
    profiles: [profile('plan-a'), profile('plan-b')],
    createEngineRunner: ({ config }) => {
      const runner = new ReportingRunner(`session-${built.length + 1}`, config)
      built.push(runner)
      return runner
    },
  })
  servers.push(server)
  const { port } = await server.listen(0, '127.0.0.1')
  return { server, base: `http://127.0.0.1:${port}/v1`, built }
}

async function create(base: string, profileName: string): Promise<SessionInfo> {
  const res = await fetch(`${base}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd: '/tmp/project', profile: profileName }),
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { session: SessionInfo }).session
}

async function getProfile(base: string, name: string): Promise<ProfileInfo> {
  const res = await fetch(`${base}/profiles`)
  expect(res.status).toBe(200)
  const { profiles } = (await res.json()) as { profiles: ProfileInfo[] }
  const found = profiles.find((p) => p.name === name)
  expect(found).toBeDefined()
  return found!
}

// Epoch seconds (the protocol's `resetsAt` unit), offset from now in ms.
function resetsAtIn(offsetMs: number): number {
  return (Date.now() + offsetMs) / 1000
}

describe('per-profile plan usage on GET /profiles', () => {
  it("serves the newest reading per window, last-write-wins across the profile's sessions", async () => {
    const gateway = await startGateway()
    await create(gateway.base, 'plan-a')

    expect((await getProfile(gateway.base, 'plan-a')).usage).toBeUndefined()

    const first = gateway.built[0]!
    const t1 = Date.now() - 5_000
    const fiveHourResets = resetsAtIn(60 * 60_000)
    first.emitRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 42, resetsAt: fiveHourResets }, t1)
    first.emitRateLimit({ status: 'allowed', rateLimitType: 'seven_day', utilization: 10, resetsAt: resetsAtIn(3 * 86_400_000) }, t1)

    let usage = (await getProfile(gateway.base, 'plan-a')).usage
    expect(usage?.five_hour).toEqual({
      info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 42, resetsAt: fiveHourResets },
      updatedAt: t1,
    })
    expect(usage?.seven_day?.info.utilization).toBe(10)

    const t2 = t1 + 2_000
    first.emitRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 63, resetsAt: fiveHourResets }, t2)
    usage = (await getProfile(gateway.base, 'plan-a')).usage
    expect(usage?.five_hour?.info.utilization).toBe(63)
    expect(usage?.five_hour?.updatedAt).toBe(t2)
    expect(usage?.seven_day?.info.utilization).toBe(10)

    await create(gateway.base, 'plan-a')
    const second = gateway.built[1]!
    const t3 = t2 + 2_000
    second.emitRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 70, resetsAt: fiveHourResets }, t3)
    usage = (await getProfile(gateway.base, 'plan-a')).usage
    expect(usage?.five_hour?.info.utilization).toBe(70)

    first.emitRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 55, resetsAt: fiveHourResets }, t1)
    usage = (await getProfile(gateway.base, 'plan-a')).usage
    expect(usage?.five_hour?.info.utilization).toBe(70)
    expect(usage?.five_hour?.updatedAt).toBe(t3)
  })

  it('preserves the pushed status and timestamp across reset-only polls from a sibling session', async () => {
    const gateway = await startGateway()
    await create(gateway.base, 'plan-a')
    await create(gateway.base, 'plan-a')
    const updatedAt = Date.now() - 2_000
    const resetsAt = resetsAtIn(3_600_000)
    const info = { status: 'rejected', rateLimitType: 'seven_day', resetsAt }
    gateway.built[0]!.emitRateLimit(info, updatedAt)
    gateway.built[1]!.emitRateLimit({ ...info, status: 'unknown' }, updatedAt + 1_000)
    expect((await getProfile(gateway.base, 'plan-a')).usage?.seven_day).toEqual({ info, updatedAt })
    const sibling = { ...info, rateLimitType: 'seven_day_fable', status: 'allowed_warning', isUsingOverage: true }
    gateway.built[1]!.emitRateLimit({ ...info, rateLimitType: 'seven_day_fable', status: 'unknown' }, updatedAt + 1_000)
    gateway.built[0]!.emitRateLimit(sibling, updatedAt)
    expect((await getProfile(gateway.base, 'plan-a')).usage?.seven_day_fable).toEqual({ info: sibling, updatedAt })
    gateway.built[1]!.emitRateLimit({ ...info, status: 'allowed' })
    expect((await getProfile(gateway.base, 'plan-a')).usage?.seven_day?.info.status).toBe('allowed')
  })

  it('keeps profiles apart - a reading on one account says nothing about another', async () => {
    const gateway = await startGateway()
    await create(gateway.base, 'plan-a')
    await create(gateway.base, 'plan-b')
    gateway.built[1]!.emitRateLimit({
      status: 'allowed',
      rateLimitType: 'five_hour',
      utilization: 5,
      resetsAt: resetsAtIn(60 * 60_000),
    })

    expect((await getProfile(gateway.base, 'plan-a')).usage).toBeUndefined()
    expect((await getProfile(gateway.base, 'plan-b')).usage?.five_hour?.info.utilization).toBe(5)
  })

  it('zeroes a window whose reset has passed, and labels the inference', async () => {
    const gateway = await startGateway()
    await create(gateway.base, 'plan-a')
    const runner = gateway.built[0]!
    const reportedAt = Date.now() - 10 * 60_000

    runner.emitRateLimit(
      {
        status: 'allowed_warning',
        rateLimitType: 'five_hour',
        utilization: 91,
        resetsAt: resetsAtIn(-60_000),
        isUsingOverage: true,
      },
      reportedAt,
    )
    runner.emitRateLimit({ status: 'allowed', rateLimitType: 'seven_day', utilization: 0, resetsAt: resetsAtIn(86_400_000) }, reportedAt)

    const usage = (await getProfile(gateway.base, 'plan-a')).usage
    expect(usage?.five_hour).toEqual({
      info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0 },
      updatedAt: reportedAt,
      inferredReset: true,
    })
    expect(usage?.seven_day?.info.utilization).toBe(0)
    expect(usage?.seven_day?.inferredReset).toBeUndefined()

    runner.emitRateLimit({ status: 'rejected', rateLimitType: 'seven_day_fable', resetsAt: resetsAtIn(-60_000) }, reportedAt)
    expect((await getProfile(gateway.base, 'plan-a')).usage?.seven_day_fable).toEqual({
      info: { status: 'allowed', rateLimitType: 'seven_day_fable' },
      updatedAt: reportedAt,
      inferredReset: true,
    })

    runner.emitRateLimit({
      status: 'allowed',
      rateLimitType: 'five_hour',
      utilization: 3,
      resetsAt: resetsAtIn(5 * 60 * 60_000),
    })
    const after = (await getProfile(gateway.base, 'plan-a')).usage
    expect(after?.five_hour?.info.utilization).toBe(3)
    expect(after?.five_hour?.inferredReset).toBeUndefined()
  })

  it('leaves a reading without a reset time alone - there is nothing to infer from', async () => {
    const gateway = await startGateway()
    await create(gateway.base, 'plan-a')
    const reportedAt = Date.now() - 3 * 86_400_000
    gateway.built[0]!.emitRateLimit({ status: 'allowed', rateLimitType: 'seven_day_opus', utilization: 44 }, reportedAt)

    const usage = (await getProfile(gateway.base, 'plan-a')).usage
    expect(usage?.seven_day_opus).toEqual({
      info: { status: 'allowed', rateLimitType: 'seven_day_opus', utilization: 44 },
      updatedAt: reportedAt,
    })
  })

  it('answers the same on the detail route as in the list', async () => {
    const gateway = await startGateway()
    await create(gateway.base, 'plan-a')
    gateway.built[0]!.emitRateLimit({
      status: 'allowed',
      rateLimitType: 'five_hour',
      utilization: 61,
      resetsAt: resetsAtIn(60 * 60_000),
    })

    const res = await fetch(`${gateway.base}/profiles/plan-a`)
    expect(res.status).toBe(200)
    const { profile } = (await res.json()) as { profile: ProfileInfo }
    expect(profile.usage?.five_hour?.info.utilization).toBe(61)
    expect(profile.capabilities).toBeDefined()
  })
})
