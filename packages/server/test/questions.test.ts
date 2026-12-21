import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiSdkRunner } from '@workerdeck/core'
import type { LanguageModel } from 'ai'
import type { AttachmentInput, EngineAdapter, SendMessageOptions } from '@workerdeck/core'
import { ENGINE_CAPABILITIES, type ParkedQuestion, type SessionEvent, type SessionInfo, type StatusLabelInput } from '@workerdeck/protocol'
import { createFileSessionRecordStore, createWorkerServer } from '../src/index.ts'
import { QuestionStore } from '../src/services/question-store.ts'
import { EngineRunner } from './engine-runner.ts'
import { frameCollector, gatewayFixture, listenOn, settled, until } from './helpers.ts'

const fixture = gatewayFixture('wd-questions-')
const item = { header: 'Database', question: 'Which database for the cache?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }
const ask = { kind: 'ask' as const, items: [item] }
const answer = { items: [{ choices: ['Postgres'], text: 'only for the cache' }] }
afterEach(fixture.cleanup)

class QuestionRunner extends EngineRunner {
  open: ParkedQuestion[] = []
  label: SessionInfo['statusLabel']
  delivered: (SendMessageOptions | undefined)[] = []
  reject = false

  override info(): SessionInfo {
    return { ...super.info(), statusLabel: this.label, openQuestions: this.open.length || undefined }
  }

  setQuestions(open: ParkedQuestion[]): void {
    this.open = open
    this.emit({ type: 'questions', open })
  }

  setStatusLabel(label: StatusLabelInput | null) {
    this.label = label ? { ...label, setAt: Date.now() } : undefined
    return this.label ?? null
  }

  override sendMessage(text: string, attachments?: readonly AttachmentInput[], options?: SendMessageOptions): void {
    if (this.reject) {
      throw new Error('Cannot deliver')
    }
    this.delivered.push(options)
    super.sendMessage(text)
  }
}

async function gateway() {
  const dir = await fixture.stateDir()
  const questionDir = join(dir, 'questions')
  const adapter: EngineAdapter = {
    engine: 'claude',
    capabilities: ENGINE_CAPABILITIES.claude,
    catalog: { models: [], provenance: 'test' },
    checkAvailability: async () => ({ available: true }),
    createRunner: ({ id, config }) => new QuestionRunner(id!, config),
  }
  const server = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: ['/tmp'],
    profiles: [{ name: 'test', engine: 'claude', configDir: '/tmp' }],
    engines: { claude: adapter },
    sessions: { store: createFileSessionRecordStore({ dir: join(dir, 'sessions') }), questionDir },
  })
  fixture.servers.push(server)
  const { base, wsBase } = await listenOn(server)
  const call = (path: string, body: unknown, generation = 1, method = 'POST') =>
    fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-workerdeck-generation': String(generation) },
      body: JSON.stringify(body),
    })
  const agent = async (name: string, lead?: string) => {
    const res = await call('/agents', { name, config: { cwd: '/tmp', profile: 'test' }, lead })
    expect(res.status).toBe(201)
    const {
      agent: { id },
    } = (await res.json()) as { agent: { id: string } }
    await settled(server, id)
    return id
  }
  const latest = (id: string) => server.registry.get(id) as QuestionRunner
  const id = await agent('Lead')
  const tools = latest(id).config.questions!
  const submit = (body: unknown, generation = 1) => call(`/sessions/${id}/questions/q1/answer`, body, generation)
  return { server, id, tools, agent, latest, call, submit, questionDir, wsBase }
}

describe('question service', () => {
  it('refuses stale edits, malformed packs and repeated answers, delivers once and drops waitingOn', async () => {
    const { id, tools, latest, submit, agent } = await gateway()
    const member = await agent('Reviewer', id)
    const runner = latest(id)
    runner.setStatusLabel({ text: 'Needs Input', waitingOn: 'human' })
    await tools.perform(id, { kind: 'ask', items: [item, { ...item, multiSelect: true }] })
    const first = runner.open[0]!
    await tools.perform(member, { kind: 'update', id: 'q1', target: 'Lead', context: 'use the cache' })
    expect(runner.open[0]?.updatedBy?.name).toBe('Reviewer')
    const pack = { items: [...answer.items, { choices: [], skipped: true }] }
    expect((await submit({ ...pack, updatedAt: first.updatedAt })).status).toBe(409)
    expect((await submit(answer)).status).toBe(400)
    expect((await submit({ items: [{ choices: ['unknown'] }, pack.items[1]] })).status).toBe(400)
    expect((await submit({ items: [{ choices: ['Postgres', 'SQLite'] }, pack.items[1]] })).status).toBe(400)
    expect(runner.sent).toEqual([])
    runner.busy()
    const responses = await Promise.all([submit(pack), submit(pack)])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
    expect(runner.sent).toEqual([
      'Answer to q1 (Database): "Which database for the cache?" -> Postgres. Note: only for the cache\nAnswer to q1 (Database): "Which database for the cache?" -> Skipped.',
    ])
    expect(runner.delivered[0]?.origin).toBeUndefined()
    expect(runner.label?.waitingOn).toBeUndefined()
    expect(runner.info().openQuestions).toBeUndefined()
    runner.settle()
    expect(await tools.perform(member, { kind: 'withdraw', target: id, id: 'q1', reason: 'late' })).toBe('q1 is already answered; nothing to withdraw.')
    await expect(tools.perform(member, { kind: 'withdraw', target: id, id: 'q9', reason: 'late' })).rejects.toThrow(/no longer open/)
  })

  it('allows siblings to edit and withdraw but excludes outsiders and sends only teammate notices', async () => {
    const { id, tools, latest, agent } = await gateway()
    const asker = await agent('Asker', id)
    const sibling = await agent('Review', id)
    const outsider = await agent('Other')
    await tools.perform(asker, ask)
    await expect(tools.perform(outsider, { kind: 'list', target: asker })).rejects.toThrow(/teammate/)
    await expect(tools.perform(outsider, { kind: 'update', target: asker, id: 'q1', context: 'no' })).rejects.toThrow(/teammate/)
    await tools.perform(sibling, { kind: 'update', target: asker, id: 'q1', context: 'changed' })
    expect(await tools.perform(id, { kind: 'list', target: 'Asker' })).toContain('changed')
    await tools.perform(sibling, { kind: 'withdraw', target: 'Asker', id: 'q1', reason: 'decided' })
    await tools.perform(asker, ask)
    await tools.perform(asker, { kind: 'withdraw', id: 'q2', reason: 'done' })
    expect(latest(asker).sent).toEqual(['q1 withdrawn by Review: decided'])
    expect(latest(asker).delivered[0]?.origin).toMatchObject({ kind: 'peer', sessionId: sibling })
  })

  it('keeps the queue across reset, cut and dormancy, then wakes for a human answer', async () => {
    const { server, id, tools, latest, agent, call, submit, questionDir } = await gateway()
    const sibling = await agent('Reviewer', id)
    await tools.perform(id, ask)
    const events: SessionEvent[] = []
    latest(id).subscribe((e) => events.push(e))
    latest(id).emit({ type: 'conversation_reset' })
    await until(() => events.at(-1)?.type === 'questions', 'reset replay')
    expect((await call(`/sessions/${id}/conversations`, { expectedGeneration: 1 })).status).toBe(200)
    await settled(server, id)
    expect(latest(id).open[0]?.id).toBe('q1')
    expect((await submit(answer)).status).toBe(409)
    await tools.perform(id, ask)
    await server.parking.flush(id)
    server.registry.evict(id)
    await tools.perform(sibling, { kind: 'withdraw', id: 'q2', target: id, reason: 'settled' })
    expect(server.registry.get(id)).toBeUndefined()
    expect((await server.parking.get(id))?.info.openQuestions).toBe(1)
    expect(new QuestionStore(questionDir).get(id).open).toHaveLength(1)
    expect((await submit(answer, 2)).status).toBe(200)
    await until(() => latest(id).sent.length === 2, 'notice and answer')
    expect(latest(id).sent.some((message) => message.includes('Postgres'))).toBe(true)
    expect(latest(id).open).toHaveLength(0)
  })

  it('preserves a dormant failure and delivers a peer notice on a silent provider restore', async () => {
    const { id, server, agent, tools } = await gateway()
    const reviewer = await agent('Reviewer', id)
    await tools.perform(id, ask)
    await server.parking.flush(id)
    server.registry.evict(id)
    const failure = { message: 'start failed', start: true as const, conversation: 1, at: 1 }
    await server.records.transact(id, (current) => ({ ...current!, failure }))
    await tools.perform(reviewer, { kind: 'withdraw', target: id, id: 'q1', reason: 'settled' })
    expect((await server.records.get(id))?.failure).toEqual(failure)
    const languageModel = { modelId: 'test' } as LanguageModel
    const source = new AiSdkRunner({ languageModel }, id)
    const runner = new AiSdkRunner({ languageModel, restore: source.snapshot()! })
    const sent = vi.spyOn(runner, 'sendMessage').mockImplementation(() => {})
    server.registry.register(runner)
    await runner.start()
    await until(() => sent.mock.calls.length === 1, 'notice without any user input')
    expect(sent.mock.calls[0]?.[0]).toBe('q1 withdrawn by Reviewer: settled')
    source.close()
  })

  it('recovers the first open question after a crash before the count was persisted', async () => {
    const { id, server, tools, questionDir } = await gateway()
    await server.parking.flush(id)
    const store = createFileSessionRecordStore({ dir: await fixture.stateDir() })
    await store.save((await server.records.get(id))!)
    expect((await store.get(id))?.runtime?.info.openQuestions).toBeUndefined()
    await tools.perform(id, ask)
    const fresh = createWorkerServer({ allowUnauthenticated: true, sessions: { store, questionDir } })
    fixture.servers.push(fresh)
    await listenOn(fresh)
    expect((await fresh.parking.get(id))?.info.openQuestions).toBe(1)
    expect(fresh.registry.get(id)).toBeUndefined()
  })

  it('clears the stored count and stale provider cards when the question store was memory only', async () => {
    const { id, server, tools, latest } = await gateway()
    await tools.perform(id, ask)
    await server.parking.flush(id)
    const languageModel = { modelId: 'test' } as LanguageModel
    const source = new AiSdkRunner({ languageModel }, id)
    source.setQuestions(latest(id).open)
    const restore = source.snapshot()!
    const store = createFileSessionRecordStore({ dir: await fixture.stateDir() })
    await store.save((await server.records.get(id))!)
    const fresh = createWorkerServer({ allowUnauthenticated: true, sessions: { store } })
    fixture.servers.push(fresh)
    await listenOn(fresh)
    expect((await fresh.parking.get(id))?.info.openQuestions).toBeUndefined()
    const runner = new AiSdkRunner({ languageModel, restore })
    fresh.registry.register(runner)
    await runner.start()
    const events: SessionEvent[] = []
    runner.subscribe((event) => events.push(event))()
    expect(events.filter((event) => event.type === 'questions')).toMatchObject([{ open: [] }])
    expect(runner.info().openQuestions).toBeUndefined()
    source.close()
  })

  it('refuses stale socket generations and leaves a failed delivery open for retry', async () => {
    const { id, tools, latest, wsBase } = await gateway()
    await tools.perform(id, ask)
    const ws = new WebSocket(`${wsBase}/sessions/${id}/ws`)
    const frames = frameCollector(ws)
    await frames.waitFor((frame) => frame.type === 'attached')
    const send = (generation: number) => ws.send(JSON.stringify({ type: 'answer_question', generation, id: 'q1', answer }))
    send(2)
    await frames.waitFor((frame) => frame.type === 'protocol_error')
    latest(id).reject = true
    send(1)
    await until(() => frames.frames.filter((frame) => frame.type === 'protocol_error').length === 2, 'delivery refusal')
    expect(latest(id).open).toHaveLength(1)
    latest(id).reject = false
    send(1)
    await until(() => latest(id).sent.length === 1, 'answer')
    ws.close()
  })

  it('keeps every open question, the last twenty resolutions and the next id until retirement', async () => {
    const { id, tools, questionDir, call } = await gateway()
    for (let n = 1; n <= 23; n++) {
      await tools.perform(id, ask)
    }
    expect(new QuestionStore(questionDir).get(id).open).toHaveLength(23)
    for (let n = 1; n <= 23; n++) {
      await tools.perform(id, { kind: 'withdraw', id: `q${n}`, reason: 'done' })
    }
    const saved = new QuestionStore(questionDir).get(id)
    expect(saved.resolved).toHaveLength(20)
    expect(saved.resolved.at(-1)?.id).toBe('q4')
    expect(saved.next).toBe(24)
    const file = join(questionDir, `${id}.json`)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await call(`/sessions/${id}`, undefined, 1, 'DELETE')).status).toBe(200)
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
