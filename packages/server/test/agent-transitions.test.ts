import { FACE_ANIMALS, FACE_SWATCHES, type AgentFace } from '@workerdeck/protocol'
import { describe, expect, it } from 'vitest'
import { createMemoryAgentStore, type AgentStore, type StoredAgent } from '../src/services/agent-store.ts'
import { AgentService, isAgentRefusal } from '../src/services/agents.ts'
import { deferred, drained, until } from './helpers.ts'

async function service(store: AgentStore = createMemoryAgentStore()): Promise<AgentService> {
  const agents = new AgentService({ store })
  await agents.hydrate()
  await agents.migrateFaces()
  return agents
}

async function stored(agents: AgentService, name: string, extra: Partial<StoredAgent> = {}): Promise<StoredAgent> {
  const created = await agents.create({ ...(agents.draft({ name }) as StoredAgent), ...extra })
  if (isAgentRefusal(created)) {
    throw new Error(created.error)
  }
  return created
}

describe('agent mutation transitions', () => {
  it('refuses the second of two concurrent moves that would form a cycle', async () => {
    const agents = await service()
    const a = await stored(agents, 'A')
    const b = await stored(agents, 'B')
    const [first, second] = await Promise.all([agents.update(a.id, { lead: b.id }), agents.update(b.id, { lead: a.id })])
    expect(first).toMatchObject({ lead: b.id })
    expect(second).toEqual({ status: 409, error: 'A is a member of a team; teams are one level deep' })
    expect(agents.get(b.id)?.lead).toBeUndefined()
  })

  it('names one session once under concurrent creates of its id', async () => {
    const agents = await service()
    const results = await Promise.all([
      agents.create(agents.draft({ id: 's-1', name: 'One' }) as StoredAgent),
      agents.create(agents.draft({ id: 's-1', name: 'Two' }) as StoredAgent),
    ])
    expect(results.filter(isAgentRefusal)).toEqual([{ status: 409, error: 'agent s-1 already exists' }])
  })

  it('patches the current record, so a write prepared before a move keeps the move', async () => {
    const agents = await service()
    const lead = await stored(agents, 'Lead')
    const member = await stored(agents, 'Member')
    const face = deferred<AgentFace>()
    const avatar = face.promise.then((rolled) => agents.patch(member.id, (current) => ({ ...current, avatarSeed: 'otter', face: rolled })))
    await agents.update(member.id, { lead: lead.id })
    face.resolve({ v: 2, animal: 'fox' })
    expect(await avatar).toMatchObject({ lead: lead.id, avatarSeed: 'otter' })
  })

  it('leaves the graph untouched when the store fails, and keeps serving later writes', async () => {
    const store = createMemoryAgentStore()
    let failing = false
    const flaky: AgentStore = {
      ...store,
      apply: async (changes) => {
        if (failing) {
          throw new Error('disk full')
        }
        await store.apply(changes)
      },
    }
    const agents = await service(flaky)
    const a = await stored(agents, 'A')
    failing = true
    await expect(agents.update(a.id, { name: 'Renamed' })).rejects.toThrow('disk full')
    expect(agents.get(a.id)?.name).toBe('A')
    failing = false
    expect(await agents.update(a.id, { name: 'Renamed' })).toMatchObject({ name: 'Renamed' })
  })

  it('writes a retire with its released members as one store change', async () => {
    const store = createMemoryAgentStore()
    const applied: Array<{ saves: string[]; deletes: string[] }> = []
    const counting: AgentStore = {
      ...store,
      apply: (changes) => {
        applied.push({ saves: changes.saves.map((a) => a.name), deletes: changes.deletes })
        return store.apply!(changes)
      },
    }
    const agents = await service(counting)
    const lead = await stored(agents, 'Lead')
    await agents.update((await stored(agents, 'M1')).id, { lead: lead.id })
    await agents.update((await stored(agents, 'M2')).id, { lead: lead.id })
    applied.length = 0
    await agents.retire(lead.id, 'release')
    expect(applied).toEqual([{ saves: ['Lead', 'M1', 'M2'], deletes: [] }])
    expect((await store.list()).map((a) => [a.name, a.lead, a.retiredAt !== undefined])).toEqual([
      ['Lead', undefined, true],
      ['M1', undefined, false],
      ['M2', undefined, false],
    ])
  })

  it("lets the next generation hydrate only after the old one's active write has landed", async () => {
    const backing = createMemoryAgentStore()
    const gate = deferred<void>()
    let held = false
    let entered = 0
    const store: AgentStore = {
      ...backing,
      apply: async (changes) => {
        if (held) {
          entered++
          await gate.promise
        }
        await backing.apply!(changes)
      },
    }
    const old = await service(store)
    const agent = await stored(old, 'Atlas')
    held = true
    const oldWrite = old.update(agent.id, { name: 'Old write' })
    await until(() => entered === 1, 'the old write to reach the store')
    let closed = false
    const closing = old.close().then(() => (closed = true))
    await drained()
    expect(closed).toBe(false)
    gate.resolve()
    await closing
    expect(await oldWrite).toMatchObject({ name: 'Old write' })
    held = false
    const next = await service(store)
    expect(await next.update(agent.id, { name: 'New generation' })).toMatchObject({ name: 'New generation' })
    expect((await backing.list()).map((a) => a.name)).toEqual(['New generation'])
  })

  it('refuses every write once its generation has closed, including one already queued', async () => {
    const store = createMemoryAgentStore()
    const gate = deferred<void>()
    let writing = 0
    const slow: AgentStore = {
      ...store,
      apply: async (changes) => {
        writing++
        await gate.promise
        await store.apply(changes)
      },
    }
    const agents = await service(slow)
    const first = agents.create(agents.draft({ name: 'First' }) as StoredAgent)
    const queued = agents.create(agents.draft({ name: 'Queued' }) as StoredAgent)
    await until(() => writing === 1, 'the first write to reach the store')
    agents.close()
    gate.resolve()
    expect(await first).toMatchObject({ name: 'First' })
    await expect(queued).rejects.toThrow('agent store is closed')
    expect((await store.list()).map((a) => a.name)).toEqual(['First'])
  })
})

describe('stored records', () => {
  it('persists migration in id order, skips existing faces and keeps projects separate', async () => {
    const legacy = (id: string, cwd = '/a'): StoredAgent => ({
      id,
      name: id,
      createdAt: 1,
      updatedAt: 2,
      avatarSeed: 'same',
      config: { cwd },
    })
    const existing = { ...legacy('z'), face: { v: 2, animal: 'fox', color: 'blue' } as const }
    const rows = [existing, legacy('c', '/b'), { ...legacy('b'), face: { v: 1 } as unknown as AgentFace }, legacy('a')]
    const store = createMemoryAgentStore(rows)
    const first = await service(store)
    const reverse = await service(createMemoryAgentStore([...rows].sort((a, b) => a.id.localeCompare(b.id))))
    const reloaded = await service(store)
    for (const { id } of rows) {
      expect(first.get(id)?.face).toMatchObject({ v: 2 })
      expect(reverse.get(id)).toEqual(first.get(id))
      expect(reloaded.get(id)).toEqual(first.get(id))
    }
    expect((await store.list()).find((row) => row.id === 'a')).toEqual(first.get('a'))
    expect(first.get('z')).toEqual(existing)
    expect(first.get('a')?.face?.animal).not.toBe(first.get('b')?.face?.animal)
    expect(first.get('a')?.face?.color).not.toBe(first.get('b')?.face?.color)
    const alone = await service(createMemoryAgentStore([legacy('c', '/b')]))
    expect(first.get('c')?.face).toEqual(alone.get('c')?.face)
  })

  it('migrates retired faces while leaving newer schemas untouched', async () => {
    const agent = { id: 'a', name: 'A', createdAt: 1, updatedAt: 1, avatarSeed: 'a', config: {} }
    const newer = { ...agent, id: 'b', name: 'B', schema: 999 }
    const store = createMemoryAgentStore([{ ...agent, retiredAt: 3 }, newer])
    const agents = await service(store)
    expect(agents.tombstone('a')?.face).toMatchObject({ v: 2 })
    expect(await store.list()).toEqual([agents.tombstone('a'), newer])
  })

  it('uses all animals and colors before repeating during concurrent creates', async () => {
    const agents = await service()
    const rows = await Promise.all(
      Array.from({ length: FACE_ANIMALS.length + 1 }, (_, i) => stored(agents, 'Agent ' + i, { avatarSeed: 'same' })),
    )
    expect(new Set(rows.slice(0, FACE_ANIMALS.length).map((row) => row.face!.animal)).size).toBe(FACE_ANIMALS.length)
    expect(new Set(rows.slice(0, FACE_SWATCHES.length).map((row) => row.face!.color)).size).toBe(FACE_SWATCHES.length)
    expect(rows.at(-1)?.face).toEqual(rows[0]?.face)
  })

  it('loads a record that still carries fields of the removed relay teams', async () => {
    const legacy = { id: 'L', name: 'Legacy', createdAt: 1, updatedAt: 1, avatarSeed: 'L', config: {}, remoteMembers: [], pendingJoin: { op: 'o' } }
    const agents = await service(createMemoryAgentStore([legacy as StoredAgent]))
    expect(agents.get('L')?.name).toBe('Legacy')
    expect(await agents.update('L', { name: 'Renamed' })).toMatchObject({ name: 'Renamed' })
  })
})
