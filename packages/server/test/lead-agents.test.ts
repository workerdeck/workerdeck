import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentToolDirectory, AttachmentInput, EngineAdapter, SendMessageOptions, SessionRunnerConfig } from '@workerdeck/core'
import { ENGINE_CAPABILITIES, type ModelOption, type ProfileEngine, type ProfileInfo, type SessionInfo } from '@workerdeck/protocol'
import {
  createFileSessionRecordStore,
  createWorkerServer,
  type SessionRecordStore,
  type WorkerServer,
  type WorkerServerOptions,
} from '../src/index.ts'
import { EngineRunner } from './engine-runner.ts'
import { deferred, gatewayFixture, settled, until } from './helpers.ts'

const PROFILES: ProfileInfo[] = [
  { name: 'claude-a', engine: 'claude', configDir: '/tmp' },
  { name: 'codex-a', engine: 'codex' },
]

const CODEX_MODELS: ModelOption[] = [
  { value: 'gpt-x', displayName: 'GPT X', reasoningEfforts: ['low', 'high'], primary: true },
  { value: 'gpt-y', displayName: 'GPT Y' },
]

const fixture = gatewayFixture('wd-lead-agents-')
afterEach(fixture.cleanup)

class TeamEngine extends EngineRunner {
  static refusing = new Set<string>()

  constructor(
    id: string,
    config: SessionRunnerConfig,
    readonly engine: ProfileEngine,
  ) {
    super(id, config)
  }

  override sendMessage(text: string, _attachments?: readonly AttachmentInput[], options?: SendMessageOptions): void {
    if (TeamEngine.refusing.has(this.id)) {
      throw new Error('input refused')
    }
    super.sendMessage(text)
    if (options?.origin) {
      this.emit({ type: 'user_message', message: { role: 'user', content: text }, parentToolUseId: null, origin: options.origin })
    }
  }

  override info(): SessionInfo {
    return {
      ...super.info(),
      scope: this.config.scope,
      engine: this.engine,
      profile: this.config.profile,
      capabilities: { ...ENGINE_CAPABILITIES[this.engine], resume: true },
    }
  }
}

async function gateway(
  dir: string,
  wrap: (store: SessionRecordStore) => SessionRecordStore = (store) => store,
  extra: Partial<WorkerServerOptions> = {},
  beforeListen: (server: WorkerServer) => void = () => {},
) {
  const built: TeamEngine[] = []
  const adapter = (engine: ProfileEngine): EngineAdapter => ({
    engine,
    capabilities: ENGINE_CAPABILITIES[engine],
    catalog: { models: engine === 'codex' ? CODEX_MODELS : [], provenance: 'test' },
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
    sessions: { store: wrap(createFileSessionRecordStore({ dir: join(dir, 'sessions') })) },
    historyReader: { read: async () => ({ kind: 'missing' }) },
    ...extra,
  })
  fixture.servers.push(server)
  beforeListen(server)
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
  it('carries a scoped lead’s scope into the member even when the host omits it for the child', async () => {
    const scope = { tenant: 'alpha' }
    const { server, runner, base } = await gateway(await fixture.stateDir(), undefined, {
      buildRunnerConfig: (request) => ({ ...request, scope: request.prompt ? undefined : scope }),
    })
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Finn', prompt: 'review' }))
    const member = (await members(base, lead))[0]!
    expect(runner(member.id).info().scope).toEqual(scope)
    expect(runner(member.id).config.panels).toBeUndefined()
  })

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

  it('profiles_list names every profile with its engine and model ids, and a model the profile lacks is refused', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    const directory = tools(runner(lead))
    await expect(directory.profiles(member)).rejects.toThrow('only a lead')
    const rows = JSON.parse(await directory.profiles(lead)) as Record<string, unknown>[]
    expect(rows).toEqual([
      expect.objectContaining({ name: 'claude-a', engine: 'claude', yours: true, models: [] }),
      expect.objectContaining({
        name: 'codex-a',
        engine: 'codex',
        defaultModel: 'gpt-x',
        models: [
          { id: 'gpt-x', name: 'GPT X', efforts: ['low', 'high'] },
          { id: 'gpt-y', name: 'GPT Y' },
        ],
      }),
    ])

    await expect(directory.plan(lead, { name: 'X', prompt: 'p', profile: 'codex-a', model: 'gpt-z' })).rejects.toThrow(
      'profile codex-a (codex) does not offer model gpt-z; it offers gpt-x, gpt-y',
    )
    await expect(directory.plan(lead, { name: 'X', prompt: 'p', profile: 'nope' })).rejects.toThrow('this gateway has claude-a, codex-a')
    expect(await directory.plan(lead, { name: 'X', prompt: 'p', profile: 'codex-a', model: 'gpt-y' })).toMatchObject({ model: 'gpt-y' })
    expect(await directory.plan(lead, { name: 'X', prompt: 'p', model: 'anything' })).toMatchObject({ model: 'anything' })
    await expect(directory.planUpdate(lead, { profile: 'codex-a', model: 'gpt-z' })).rejects.toThrow('does not offer model gpt-z')
    expect((await directory.planUpdate(lead, { profile: 'codex-a', model: 'gpt-y' })).changes).toContainEqual({
      setting: 'model',
      after: 'gpt-y',
    })
  })

  it('offers agent_update and agent_remove to a lead only, beside agent_create', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    await settled(server, member)
    expect(runner(lead).config).toMatchObject({ agentCreate: true })
    expect(runner(member).config.agentCreate).toBeUndefined()
    const directory = tools(runner(lead))
    await expect(directory.planUpdate(member, { name: 'Mo' })).rejects.toThrow('only a lead')
    await expect(directory.remove(member, { agent: 'Nova', mode: 'release' })).rejects.toThrow('only a lead')
  })

  it('refuses another lead, its members, an agent of no team, an unknown agent and removing yourself', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const other = await agent(base, 'Orion')
    const theirs = await agent(base, 'Tess', 'claude-a', other)
    await settled(server, lead)
    const directory = tools(runner(lead))
    await expect(directory.planUpdate(lead, { agent: 'Orion', name: 'O' })).rejects.toThrow('Orion is not on your team')
    await expect(directory.planUpdate(lead, { agent: theirs, name: 'T' })).rejects.toThrow('Tess is not on your team')
    await expect(directory.planUpdate(lead, { agent: 'ghost', name: 'G' })).rejects.toThrow('no agent named ghost')
    await expect(directory.remove(lead, { agent: 'tess', mode: 'retire' })).rejects.toThrow('not on your team')
    await expect(directory.remove(lead, { agent: other, mode: 'release' })).rejects.toThrow('not on your team')
    await expect(directory.remove(lead, { agent: 'Nova', mode: 'retire' })).rejects.toThrow('never yourself')
    await expect(directory.planUpdate(lead, { keep: true })).rejects.toThrow('not a temporary member')
    await expect(directory.planUpdate(lead, {})).rejects.toThrow('nothing to change')
    await expect(directory.planUpdate(lead, { profile: 'nope' })).rejects.toThrow('unknown profile: nope')
    await expect(directory.planUpdate(lead, { cwd: '/etc' })).rejects.toThrow()
    await expect(directory.planUpdate(lead, { name: 'Orion' })).rejects.toThrow('already exists')
    expect(await exists(base, theirs)).toBe(true)
  })

  it('applies a name, an avatar and keep at once, with no engine setting on the proposal', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Spike', prompt: 'p', temporary: true }))
    const temp = (await members(base, lead))[0]!
    const proposal = await directory.planUpdate(lead, {
      agent: 'spike',
      name: 'Spark',
      avatar: { animal: 'hare', color: 'rose' },
      keep: true,
    })
    expect(proposal).toEqual({
      id: temp.id,
      agent: 'Spike',
      self: false,
      changes: [],
      name: 'Spark',
      avatar: { animal: 'hare', color: 'rose' },
      keep: true,
    })
    expect(await directory.update(lead, proposal)).toContain('renamed Spike to Spark')
    const after = (await call(base, `/agents/${temp.id}`)).body.agent
    expect(after).toMatchObject({ name: 'Spark', lead })
    expect(after.temporary).toBeUndefined()
    expect(after.face).toEqual({ v: 2, animal: 'hare', color: 'rose' })

    const self = await directory.planUpdate(lead, { name: 'Nova Prime' })
    expect(self).toMatchObject({ id: lead, self: true, changes: [] })
    expect(await directory.update(lead, self)).toContain('renamed you to Nova Prime')
    expect((await call(base, `/agents/${lead}`)).body.agent.name).toBe('Nova Prime')
  })

  it('shows engine settings before and after, changes nothing until applied, and applies them at the next conversation', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Finn', prompt: 'p', model: 'm1' }))
    const finn = (await members(base, lead))[0]!.id
    await settled(server, finn)

    const proposal = await directory.planUpdate(lead, { agent: finn, name: 'Fin', model: 'm2', permissionMode: 'acceptEdits' })
    expect(proposal).toMatchObject({
      id: finn,
      agent: 'Finn',
      name: 'Fin',
      changes: [
        { setting: 'model', before: 'm1', after: 'm2' },
        { setting: 'permissionMode', after: 'acceptEdits' },
      ],
    })
    expect((await call(base, `/agents/${finn}`)).body.agent).toMatchObject({ name: 'Finn', config: { model: 'm1' } })

    const text = await directory.update(lead, proposal)
    expect(text).toContain("It applies at Fin's next conversation; peers_reset on Fin starts that now.")
    expect((await call(base, `/agents/${finn}`)).body.agent).toMatchObject({
      name: 'Fin',
      config: { model: 'm2', permissionMode: 'acceptEdits' },
    })
    expect(runner(finn).config.model).toBe('m1')
    expect((await call(base, `/sessions/${finn}/conversations`, 'POST', { expectedGeneration: 1 })).status).toBe(200)
    await settled(server, finn)
    expect(runner(finn).config).toMatchObject({ model: 'm2', permissionMode: 'acceptEdits' })

    const own = await directory.planUpdate(lead, { model: 'm3' })
    expect(own.changes).toEqual([{ setting: 'model', after: 'm3' }])
    expect(await directory.update(lead, own)).toContain('context_reset starts that now')
  })

  it('a profile change without a model shows the model going back to the profile default', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Finn', prompt: 'p', model: 'm1' }))
    const finn = (await members(base, lead))[0]!.id
    const proposal = await directory.planUpdate(lead, { agent: 'Finn', profile: 'codex-a' })
    expect(proposal.changes).toEqual([
      { setting: 'profile', before: 'claude-a', after: 'codex-a' },
      { setting: 'model', before: 'm1', after: 'gpt-x' },
    ])
    await directory.update(lead, proposal)
    const config = (await call(base, `/agents/${finn}`)).body.agent.config
    expect(config.profile).toBe('codex-a')
    expect(config.model).toBe('gpt-x')
  })

  it('agent_remove releases a member to stand alone, or retires it', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Free', prompt: 'p', temporary: true }))
    await directory.create(lead, await directory.plan(lead, { name: 'Gone', prompt: 'p' }))
    const team = await members(base, lead)
    const free = team.find((row) => row.name === 'Free')!.id
    const gone = team.find((row) => row.name === 'Gone')!.id
    await settled(server, free)
    await settled(server, gone)

    expect(await directory.remove(lead, { agent: 'Free', mode: 'release' })).toContain('Free left your team')
    const released = (await call(base, `/agents/${free}`)).body.agent
    expect(released.lead).toBeUndefined()
    expect(released.temporary).toBeUndefined()

    expect(await directory.remove(lead, { agent: gone, mode: 'retire' })).toContain('Gone is retired')
    expect(await exists(base, gone)).toBe(false)
    expect((await call(base, '/agents?retired=1')).body.retired.some((row: { id: string }) => row.id === gone)).toBe(true)
    expect(await members(base, lead)).toEqual([])
    expect(await exists(base, free)).toBe(true)
  })

  it('resolves by id before name, so a name equal to a member id never redirects a change or a removal', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const mia = await agent(base, 'Mia', 'claude-a', lead)
    const max = await agent(base, 'Max', 'claude-a', lead)
    await settled(server, lead)
    const directory = tools(runner(lead))
    await expect(directory.planUpdate(lead, { name: mia })).rejects.toThrow('reads as an agent id')
    await expect(directory.planUpdate(lead, { name: '0b6f4c1e-2a3d-4e5f-8a9b-0c1d2e3f4a5b' })).rejects.toThrow('reads as an agent id')
    expect((await call(base, `/agents/${lead}`, 'PATCH', { name: mia })).status).toBe(200)
    expect((await call(base, `/agents/${max}`, 'PATCH', { name: mia.toUpperCase() })).status).toBe(409)

    const proposal = await directory.planUpdate(lead, { agent: 'Mia', permissionMode: 'acceptEdits' })
    expect(proposal.id).toBe(mia)
    await directory.update(lead, proposal)
    expect((await call(base, `/agents/${mia}`)).body.agent.config.permissionMode).toBe('acceptEdits')
    expect((await call(base, `/agents/${lead}`)).body.agent.config.permissionMode).toBeUndefined()

    expect(await directory.remove(lead, { agent: mia, mode: 'release' })).toContain('Mia left your team')
    expect((await call(base, `/agents/${mia}`)).body.agent.lead).toBeUndefined()
    expect(await exists(base, lead)).toBe(true)
  })

  it('a kept or released temporary member is not retired by its earlier agent_done', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    for (const name of ['Kept', 'Promoted', 'Freed', 'Retired']) {
      await directory.create(lead, await directory.plan(lead, { name, prompt: 'p', temporary: true }))
    }
    const byName = async (name: string): Promise<string> => (await members(base, lead)).find((row) => row.name === name)!.id
    const ids = {
      kept: await byName('Kept'),
      promoted: await byName('Promoted'),
      freed: await byName('Freed'),
      retired: await byName('Retired'),
    }
    for (const id of Object.values(ids)) {
      await settled(server, id)
      runner(id).busy()
      await tools(runner(id)).done(id, { summary: 'done' })
    }
    await directory.update(lead, await directory.planUpdate(lead, { agent: 'Kept', keep: true }))
    expect((await call(base, `/agents/${ids.promoted}`, 'PATCH', { temporary: false })).status).toBe(200)
    await directory.remove(lead, { agent: 'Freed', mode: 'release' })
    await directory.remove(lead, { agent: 'Retired', mode: 'retire' })
    for (const id of [ids.kept, ids.promoted, ids.freed]) {
      runner(id).settle()
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await exists(base, ids.kept)).toBe(true)
    expect(await exists(base, ids.promoted)).toBe(true)
    expect(await exists(base, ids.freed)).toBe(true)
    expect(await exists(base, ids.retired)).toBe(false)
    await directory.create(lead, await directory.plan(lead, { name: 'Again', prompt: 'p', temporary: true }))
    const again = await byName('Again')
    await settled(server, again)
    await tools(runner(again)).done(again, { summary: 'done' })
    await until(async () => !(await exists(base, again)), 'a temporary member that stays temporary to retire')
  })

  it('refuses to apply a card whose settings, name or temporary flag moved since it was shown', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Finn', prompt: 'p', model: 'm1', temporary: true }))
    const finn = (await members(base, lead))[0]!.id

    const stale = await directory.planUpdate(lead, { agent: finn, model: 'm2', name: 'Fin' })
    expect((await call(base, `/agents/${finn}`, 'PATCH', { config: { model: 'm5' } })).status).toBe(200)
    await expect(directory.update(lead, stale)).rejects.toThrow('changed since the card was shown (model moved)')
    expect((await call(base, `/agents/${finn}`)).body.agent).toMatchObject({ name: 'Finn', config: { model: 'm5' } })

    const renamed = await directory.planUpdate(lead, { agent: finn, keep: true })
    expect((await call(base, `/agents/${finn}`, 'PATCH', { name: 'Fenn' })).status).toBe(200)
    await expect(directory.update(lead, renamed)).rejects.toThrow('it is now named Fenn')
    const badFace = { ...(await directory.planUpdate(lead, { agent: finn, name: 'Fyn' })), avatar: { animal: 'laser' } }
    await expect(directory.update(lead, badFace as never)).rejects.toThrow()
    expect((await call(base, `/agents/${finn}`)).body.agent.name).toBe('Fenn')
    const kept = await directory.planUpdate(lead, { agent: finn, keep: true })
    expect((await call(base, `/agents/${finn}`, 'PATCH', { temporary: false })).status).toBe(200)
    await expect(directory.update(lead, kept)).rejects.toThrow('it is no longer temporary')
  })

  it('a rename that loses its name after the settings were written leaves the settings as they were', async () => {
    let hold: { reached: () => void; release: Promise<void> } | undefined
    const wrap = (store: SessionRecordStore): SessionRecordStore => ({
      get: (id) => store.get(id),
      list: () => store.list(),
      delete: (id) => store.delete(id),
      save: async (record) => {
        const held = hold
        if (held && record.requested?.model === 'm2') {
          hold = undefined
          held.reached()
          await held.release
        }
        return store.save(record)
      },
    })
    const { server, base } = await gateway(await fixture.stateDir(), wrap)
    const finn = await agent(base, 'Finn')
    expect((await call(base, `/agents/${finn}`, 'PATCH', { config: { model: 'm1' } })).status).toBe(200)
    await settled(server, finn)
    let release!: () => void
    const reached = new Promise<void>((resolve) => {
      hold = { reached: resolve, release: new Promise<void>((done) => (release = done)) }
    })
    const editing = call(base, `/agents/${finn}`, 'PATCH', { name: 'Taken', config: { model: 'm2' } })
    await reached
    await agent(base, 'Taken')
    release()
    expect((await editing).status).toBe(409)
    expect((await call(base, `/agents/${finn}`)).body.agent).toMatchObject({ name: 'Finn', config: { model: 'm1' } })
    expect((await server.records.get(finn))?.requested?.model).toBe('m1')
  })

  it('refuses a card whose untouched setting moved, or whose target left the team while the apply waited', async () => {
    let hold: { reached: () => void; release: Promise<void> } | undefined
    const wrap = (store: SessionRecordStore): SessionRecordStore => ({
      get: (id) => store.get(id),
      list: () => store.list(),
      delete: (id) => store.delete(id),
      save: async (record) => {
        const held = hold
        if (held && record.requested?.model === 'm9') {
          hold = undefined
          held.reached()
          await held.release
        }
        return store.save(record)
      },
    })
    const { server, runner, base } = await gateway(await fixture.stateDir(), wrap)
    const lead = await agent(base, 'Nova')
    await settled(server, lead)
    const directory = tools(runner(lead))
    await directory.create(lead, await directory.plan(lead, { name: 'Finn', prompt: 'p', model: 'm1' }))
    const finn = (await members(base, lead))[0]!.id
    await settled(server, finn)

    const moved = join('/tmp', `wd-lead-edit-${process.pid}`)
    mkdirSync(moved, { recursive: true })
    const modeCard = await directory.planUpdate(lead, { agent: finn, permissionMode: 'acceptEdits' })
    expect((await call(base, `/agents/${finn}`, 'PATCH', { config: { cwd: moved } })).status).toBe(200)
    await expect(directory.update(lead, modeCard)).rejects.toThrow('changed since the card was shown (cwd moved)')
    expect((await call(base, `/agents/${finn}`)).body.agent.config.permissionMode).toBeUndefined()

    const card = await directory.planUpdate(lead, { agent: finn, model: 'm2' })
    let release!: () => void
    const reached = new Promise<void>((resolve) => {
      hold = { reached: resolve, release: new Promise<void>((done) => (release = done)) }
    })
    const leaving = call(base, `/agents/${finn}`, 'PATCH', { lead: null, config: { model: 'm9' } })
    await reached
    const applying = directory.update(lead, card).catch((error: Error) => error.message)
    release()
    expect((await leaving).status).toBe(200)
    expect(await applying).toContain('Finn is no longer on your team')
    expect((await call(base, `/agents/${finn}`)).body.agent.config.model).toBe('m9')
  })

  it('grants a supervisor by agent id from gateway config only, and lets it reach and reset the supervised lead and its member', async () => {
    const agentSupervisors: Record<string, string[]> = {}
    const { server, runner, base } = await gateway(await fixture.stateDir(), undefined, { agentSupervisors })
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    const other = await agent(base, 'Orbit')
    const otherMember = await agent(base, 'Fern', 'claude-a', other)
    const sentry = await agent(base, 'Sentry')
    const forged = await call(base, '/agents', 'POST', {
      name: 'Rogue',
      config: { cwd: '/tmp', profile: 'claude-a', peerSupervisor: true },
    })
    expect(forged.status).toBe(201)
    const rogue = forged.body.agent.id as string
    for (const id of [lead, member, other, otherMember, sentry, rogue]) {
      await settled(server, id)
    }
    expect(runner(sentry).config.peerSupervisor).toBeUndefined()
    agentSupervisors[sentry] = [lead]
    const generation = runner(sentry).info().conversation ?? 1
    expect((await call(base, `/sessions/${sentry}/conversations`, 'POST', { expectedGeneration: generation })).status).toBeLessThan(300)
    await until(() => runner(sentry)?.config.peerSupervisor === true, 'the rebuilt supervisor')
    for (const id of [lead, member, other, rogue]) {
      expect(runner(id).config.peerSupervisor).toBeUndefined()
    }
    const peers = runner(sentry).config.peers!
    const ids = (await peers.list(sentry)).map((row) => row.id)
    expect(ids).toEqual(expect.arrayContaining([lead, member, other]))
    expect(ids).not.toContain(otherMember)
    expect(await peers.reset!(sentry, lead)).toMatchObject({ scheduled: true, sessionId: lead, name: 'Nova' })
    expect(await peers.reset!(sentry, otherMember)).toEqual({ scheduled: false, reason: `no such session: ${otherMember}` })
    expect(await runner(rogue).config.peers!.reset!(rogue, member)).toMatchObject({ scheduled: false })
  })

  async function freshOf(base: string, id: string): Promise<boolean> {
    return (await call(base, `/sessions/${id}`)).body.session.fresh === true
  }

  async function turn(server: WorkerServer, runner: TeamEngine, id: string): Promise<void> {
    runner.busy()
    runner.settle()
    await server.records.flush()
    await settled(server, id)
  }

  it("a lead's hand-over stays fresh until the next peer message", async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    await settled(server, member)
    await turn(server, runner(member), member)
    expect(await freshOf(base, member)).toBe(false)

    const before = runner(member)
    expect(await runner(lead).config.peers!.reset!(lead, member, { prompt: 'read your notes' })).toMatchObject({ scheduled: true })
    await until(
      () => runner(member) !== undefined && runner(member) !== before && runner(member).sent.includes('read your notes'),
      'the handed-over kickoff',
    )
    await settled(server, member)
    await until(async () => (await server.records.get(member))?.fresh?.handOver === undefined, 'the delivery kept')
    expect((await server.records.get(member))?.fresh).toEqual({ n: 2, awaitingInput: true })
    runner(member).busy()
    await server.records.flush()
    expect(await freshOf(base, member)).toBe(true)

    expect(await runner(lead).config.peers!.send(lead, member, 'a follow-up')).toMatchObject({ delivered: true, queued: true })
    await server.records.flush()
    expect(await freshOf(base, member)).toBe(false)
  })

  it('a kickoff that is never delivered leaves no armed kickoff: the next turn ends the fresh conversation', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    await settled(server, member)
    await turn(server, runner(member), member)

    TeamEngine.refusing.add(member)
    try {
      const before = runner(member)
      expect(await runner(lead).config.peers!.reset!(lead, member, { prompt: 'read your notes' })).toMatchObject({ scheduled: true })
      await until(() => runner(member) !== undefined && runner(member) !== before, 'the cut')
      await settled(server, member)
      await until(async () => (await server.records.get(member))?.fresh?.kickoff === undefined, 'the kickoff disarmed')
    } finally {
      TeamEngine.refusing.delete(member)
    }
    expect(await freshOf(base, member)).toBe(true)
    await turn(server, runner(member), member)
    expect(await freshOf(base, member)).toBe(false)
  })

  it('a kickoff whose hand-over a restart lost is not armed after it: the first ordinary turn ends the fresh conversation', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const lead = await agent(first.base, 'Nova')
    const member = await agent(first.base, 'Mia', 'claude-a', lead)
    await settled(first.server, lead)
    await settled(first.server, member)
    await turn(first.server, first.runner(member), member)
    first.server.cuts.faults.add('after-commit')
    expect(await first.runner(lead).config.peers!.reset!(lead, member, { prompt: 'read your notes' })).toMatchObject({ scheduled: true })
    await until(async () => (await first.server.records.get(member))?.conversation === 2, 'the committed cut')
    await first.server.parking.flush()
    await first.server.close()
    fixture.servers.splice(fixture.servers.indexOf(first.server), 1)

    const second = await gateway(dir)
    const woken = (await second.server.parking.ensureLive(member)) as TeamEngine
    await settled(second.server, member)
    expect(woken.sent).not.toContain('read your notes')
    expect(await freshOf(second.base, member)).toBe(true)
    await turn(second.server, woken, member)
    expect(await freshOf(second.base, member)).toBe(false)
  })

  it("a hand-over that arrives after the member moved on is lost: the old reset's prompt never reaches the newer conversation", async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    await settled(server, member)
    await turn(server, runner(member), member)

    const parking = server.parking
    const ensureLive = parking.ensureLive.bind(parking)
    const held = deferred()
    let holding = true
    parking.ensureLive = async (id) => {
      if (holding && id === member && server.records.conversationOf(member) === 2) {
        holding = false
        await held.promise
      }
      return ensureLive(id)
    }
    expect(await runner(lead).config.peers!.reset!(lead, member, { prompt: 'read your notes' })).toMatchObject({ scheduled: true })
    await until(() => !holding, 'the hand-over held')
    await settled(server, member)
    expect((await call(base, `/sessions/${member}/conversations`, 'POST', { expectedGeneration: 2, prompt: 'own' })).status).toBe(200)
    await settled(server, member)
    held.resolve()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(runner(member).sent).toEqual(['own'])
  })

  it('a kickoff whose cut failed to start is not armed after a retry: the first ordinary turn ends the fresh conversation', async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    await settled(server, member)
    await turn(server, runner(member), member)
    server.cuts.faults.add('start')
    expect(await runner(lead).config.peers!.reset!(lead, member, { prompt: 'read your notes' })).toMatchObject({ scheduled: true })
    await until(async () => (await server.records.get(member))?.startFailed?.n === 2, 'the failed start')
    server.cuts.faults.clear()
    expect((await call(base, `/sessions/${member}/conversations/retry`, 'POST', { expectedGeneration: 2 })).status).toBe(200)
    await settled(server, member)
    expect(runner(member).sent).not.toContain('read your notes')
    await turn(server, runner(member), member)
    expect(await freshOf(base, member)).toBe(false)
  })

  it("a second reset that fails before its commit leaves the first reset's kickoff, still being handed over, alone", async () => {
    const { server, runner, base } = await gateway(await fixture.stateDir())
    const lead = await agent(base, 'Nova')
    const member = await agent(base, 'Mia', 'claude-a', lead)
    await settled(server, lead)
    await settled(server, member)
    await turn(server, runner(member), member)

    const parking = server.parking
    const ensureLive = parking.ensureLive.bind(parking)
    const held = deferred()
    let holding = true
    parking.ensureLive = async (id) => {
      if (holding && id === member && server.records.conversationOf(member) === 2) {
        holding = false
        await held.promise
      }
      return ensureLive(id)
    }
    expect(await runner(lead).config.peers!.reset!(lead, member, { prompt: 'read your notes' })).toMatchObject({ scheduled: true })
    await until(() => !holding, 'the hand-over held')
    await settled(server, member)
    server.cuts.faults.add('commit')
    expect(await runner(lead).config.peers!.reset!(lead, member, { prompt: 'again' })).toMatchObject({ scheduled: true })
    await until(
      async () => (await server.records.get(member))?.cut === undefined && server.records.conversationOf(member) === 2,
      'the failed cut',
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    server.cuts.faults.clear()
    held.resolve()
    await until(() => runner(member)?.sent.includes('read your notes') === true, 'the first hand-over')
    await until(async () => (await server.records.get(member))?.fresh?.handOver === undefined, 'the delivery kept')
    expect((await server.records.get(member))?.fresh).toEqual({ n: 2, awaitingInput: true })
  })

  it('a kickoff lost to a crash after its commit is disarmed even when the recovery start fails and is retried', async () => {
    const dir = await fixture.stateDir()
    const first = await gateway(dir)
    const lead = await agent(first.base, 'Nova')
    const member = await agent(first.base, 'Mia', 'claude-a', lead)
    await settled(first.server, lead)
    await settled(first.server, member)
    await turn(first.server, first.runner(member), member)
    first.server.cuts.faults.add('after-commit')
    expect(await first.runner(lead).config.peers!.reset!(lead, member, { prompt: 'read your notes' })).toMatchObject({ scheduled: true })
    await until(async () => (await first.server.records.get(member))?.conversation === 2, 'the committed cut')
    await first.server.records.flush()
    // A crash right after the commit: the process never got to disarm the kickoff it was handing over.
    await first.server.records.transactDurable(member, (current) => ({ ...current!, fresh: { n: 2, kickoff: true, handOver: true } }))
    await first.server.parking.flush()
    await first.server.close()
    fixture.servers.splice(fixture.servers.indexOf(first.server), 1)

    const second = await gateway(dir, undefined, {}, (server) => server.cuts.faults.add('start'))
    await until(async () => (await second.server.records.get(member))?.startFailed?.n === 2, 'the failed recovery start')
    second.server.cuts.faults.clear()
    expect((await call(second.base, `/sessions/${member}/conversations/retry`, 'POST', { expectedGeneration: 2 })).status).toBe(200)
    await settled(second.server, member)
    await turn(second.server, second.runner(member), member)
    expect(await freshOf(second.base, member)).toBe(false)
  })
})
