import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentToolDirectory, EngineAdapter, SessionRunnerConfig } from '@workerdeck/core'
import { ENGINE_CAPABILITIES, type ProfileEngine, type ProfileInfo, type SessionInfo } from '@workerdeck/protocol'
import { createFileSessionRecordStore, createWorkerServer, type WorkerServer } from '../src/index.ts'
import { EngineRunner } from './engine-runner.ts'
import { gatewayFixture, settled, until } from './helpers.ts'

const PROFILES: ProfileInfo[] = [
  { name: 'claude-a', engine: 'claude', configDir: '/tmp' },
  { name: 'codex-a', engine: 'codex' },
]

const fixture = gatewayFixture('wd-lead-agents-')
afterEach(fixture.cleanup)

class TeamEngine extends EngineRunner {
  constructor(
    id: string,
    config: SessionRunnerConfig,
    readonly engine: ProfileEngine,
  ) {
    super(id, config)
  }

  override info(): SessionInfo {
    return {
      ...super.info(),
      engine: this.engine,
      profile: this.config.profile,
      capabilities: { ...ENGINE_CAPABILITIES[this.engine], resume: true },
    }
  }
}

async function gateway(dir: string) {
  const built: TeamEngine[] = []
  const adapter = (engine: ProfileEngine): EngineAdapter => ({
    engine,
    capabilities: ENGINE_CAPABILITIES[engine],
    catalog: { models: [], provenance: 'test' },
    checkAvailability: async () => ({ available: true }),
    createRunner: ({ config, id }: { config: SessionRunnerConfig; id?: string }) => {
      const runner = new TeamEngine(id ?? `${engine}${built.length + 1}`, config, engine)
      built.push(runner)
      return runner
    },
  })
  const server: WorkerServer = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: ['/tmp'],
    profiles: PROFILES,
    engines: { claude: adapter('claude'), codex: adapter('codex') },
    sessions: { store: createFileSessionRecordStore({ dir: join(dir, 'sessions') }) },
    historyReader: { read: async () => ({ kind: 'missing' }) },
  })
  fixture.servers.push(server)
  const { port } = await server.listen(0, '127.0.0.1')
  const runner = (id: string): TeamEngine => server.registry.get(id) as TeamEngine
  return { server, runner, base: `http://127.0.0.1:${port}/v1` }
}

type Call = { status: number; body: Record<string, any> }

async function call(base: string, path: string, method = 'GET', body?: unknown): Promise<Call> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} }
}

async function agent(base: string, name: string, profile = 'claude-a', lead?: string): Promise<string> {
  const res = await call(base, '/agents', 'POST', { name, config: { cwd: '/tmp', profile }, ...(lead ? { lead } : {}) })
  expect(res.status).toBe(201)
  return res.body.agent.id as string
}

type Row = { id: string; name: string; lead?: string; temporary?: true }

async function members(base: string, lead: string): Promise<Row[]> {
  return ((await call(base, '/agents')).body.agents as Row[]).filter((row) => row.lead === lead)
}

async function exists(base: string, id: string): Promise<boolean> {
  return ((await call(base, '/agents')).body.agents as Row[]).some((row) => row.id === id)
}

function tools(runner: EngineRunner): AgentToolDirectory {
  const directory = runner.config.agentTools
  expect(directory).toBeDefined()
  return directory!
}

describe('lead-created agents', () => {
  it('offers agent_create to a lead only, resolves the card from the lead, and creates a member of its team', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    expect(runner(lead).config).toMatchObject({ agentCreate: true })
    expect(runner(lead).config.agentDone).toBeUndefined()

    const proposal = await tools(runner(lead)).plan(lead, { name: 'Finn', prompt: 'You run finance.' })
    expect(proposal).toEqual({
      name: 'Finn',
      cwd: '/tmp',
      prompt: 'You run finance.',
      profile: 'claude-a',
      engine: 'claude',
      temporary: false,
    })
    const codex = await tools(runner(lead)).plan(lead, { name: 'Rex', prompt: 'review', profile: 'codex-a' })
    expect(codex).toMatchObject({ profile: 'codex-a', engine: 'codex' })

    const text = await tools(runner(lead)).create(lead, proposal)
    expect(text).toContain('created Finn')
    const member = (await members(base, lead))[0]!
    expect(member).toMatchObject({ name: 'Finn', lead })
    expect(member.temporary).toBeUndefined()
    await settled(server, member.id)
    expect(runner(member.id).sent).toEqual(['You run finance.'])
    expect(runner(member.id).config.agentCreate).toBeUndefined()
    expect(runner(member.id).config.agentTools).toBeUndefined()
  })

  it('refuses a member, an unknown profile, a relative cwd, a taken name and a cwd outside the roots before any card', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    const directory = tools(runner(lead))
    await expect(directory.plan(member, { name: 'X', prompt: 'p' })).rejects.toThrow('only a lead')
    await expect(directory.plan(lead, { name: 'X', prompt: 'p', profile: 'nope' })).rejects.toThrow('unknown profile: nope')
    await expect(directory.plan(lead, { name: 'X', prompt: 'p', cwd: 'rel' })).rejects.toThrow('absolute')
    await expect(directory.plan(lead, { name: 'Mia', prompt: 'p' })).rejects.toThrow()
    await expect(directory.plan(lead, { name: 'X', prompt: 'p', cwd: '/etc' })).rejects.toThrow()
  })

  it('a temporary member reports with agent_done: the lead gets the handoff, the agent retires and keeps it', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Spike', prompt: 'try it', temporary: true }))
    const temp = (await members(base, lead))[0]!
    expect(temp.temporary).toBe(true)
    await settled(server, temp.id)
    expect(runner(temp.id).config).toMatchObject({ agentDone: true })
    expect(runner(temp.id).config.agentCreate).toBeUndefined()

    const reply = await tools(runner(temp.id)).done(temp.id, { summary: 'It works.', commits: ['abc123 feat: spike'], open: ['docs'] })
    expect(reply).toContain('Your lead has the handoff')
    await until(() => runner(lead).sent.some((text) => text.includes('Spike is done.')), 'the handoff to reach the lead')
    expect(runner(lead).sent.find((text) => text.includes('Spike is done.'))).toContain('abc123 feat: spike')
    await until(async () => !(await exists(base, temp.id)), 'the temporary member to retire')
    const retired = await call(base, '/agents?retired=1')
    expect(retired.body.retired.find((row: { id: string }) => row.id === temp.id).handoff).toMatchObject({
      summary: 'It works.',
      open: ['docs'],
    })
    expect(retired.body.retired.find((row: { id: string }) => row.id === temp.id).temporary).toBe(true)
    expect(await exists(base, lead)).toBe(true)
  })

  it('agent_done refuses a persistent member; promoting clears temporary; retiring the lead retires temporary members only', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Keep', prompt: 'p' }))
    await directory.create(lead, await directory.plan(lead, { name: 'Temp', prompt: 'p', temporary: true }))
    await directory.create(lead, await directory.plan(lead, { name: 'Promoted', prompt: 'p', temporary: true }))
    const team = await members(base, lead)
    const byName = (name: string): Row => team.find((member) => member.name === name)!
    await expect(directory.done(byName('Keep').id, { summary: 's' })).rejects.toThrow('only a temporary team member')

    const promoted = byName('Promoted').id
    expect((await call(base, `/agents/${promoted}`, 'PATCH', { temporary: true })).status).toBe(400)
    expect((await call(base, `/agents/${promoted}`, 'PATCH', { temporary: false })).status).toBe(200)
    expect((await members(base, lead)).find((row) => row.id === promoted)?.temporary).toBeUndefined()

    const keep = byName('Keep').id
    const temp = byName('Temp').id
    for (const id of [keep, temp, promoted]) {
      await settled(server, id)
    }
    const gone = await call(base, `/agents/${lead}`, 'DELETE', { members: 'release', expectedGeneration: 1 })
    expect(gone.status).toBe(200)
    expect(gone.body.retired.sort()).toEqual([lead, temp].sort())
    expect(gone.body.released.sort()).toEqual([keep, promoted].sort())
  })
})
