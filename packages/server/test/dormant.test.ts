import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { claudeAdapter, type Runner, type SessionRunnerConfig } from '@workerdeck/core'
import { ENGINE_CAPABILITIES } from '@workerdeck/protocol'
import type { ContextLevel, ContextUsage, PermissionMode, ProfileInfo, SessionEvent, SessionEventBody, SessionInfo } from '@workerdeck/protocol'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'
import { eventually, fileRuntimeStore, type RuntimeStore } from './helpers.ts'

// Stands in for claude/codex: no `park()`, but resumable from an engine-owned store keyed by `sdkSessionId`.
class ResumableRunner implements Runner {
  readonly id: string
  readonly createdAt = Date.now()
  readonly pendingApprovals = []
  readonly config: SessionRunnerConfig
  #status: SessionInfo['status'] = 'starting'
  #events: SessionEvent[] = []
  #listeners = new Set<(event: SessionEvent) => void>()
  #seq = 0
  #sdkSessionId: string | undefined
  #meta: Record<string, unknown> | undefined
  #failure: SessionInfo['failure']

  constructor(id: string, config: SessionRunnerConfig) {
    this.id = id
    this.config = config
    this.#meta = config.meta
  }

  readonly sent: string[] = []
  context: ContextUsage | undefined
  carried: ContextUsage | undefined

  contextState(): ContextUsage | undefined {
    return this.context
  }
  carryContext(usage: ContextUsage): void {
    this.carried = usage
  }
  level: ContextLevel | undefined
  contextNoticeState(): ContextLevel | undefined {
    return this.level
  }
  carryContextNotice(level: ContextLevel): void {
    this.level = level
  }
  tellAgent(level: ContextLevel): void {
    this.level = level
    this.#emit({ type: 'context_notice', uuid: 'n1', level, text: 'full' })
  }
  compact(): void {
    this.level = undefined
    this.context = undefined
    this.#emit({ type: 'context_compacted', uuid: 'c1' })
  }
  reportContext(usage: ContextUsage): void {
    this.context = usage
    this.#emit({ type: 'context_usage', usage })
  }

  // Both real engines name their session and send `prompt` unconditionally on start - the behaviour under test.
  async start(): Promise<void> {
    this.#sdkSessionId = this.config.resume ?? 'engine-session-1'
    if (this.config.prompt) {
      this.sendMessage(this.config.prompt)
    }
    this.#emit({
      type: 'system_init',
      sdkSessionId: this.#sdkSessionId,
      model: 'test-model',
      cwd: this.config.cwd ?? '',
      apiKeySource: 'user',
      tools: [],
      skills: [],
      slashCommands: [],
      permissionMode: 'default',
      claudeCodeVersion: 'test',
      mcpServers: [],
    })
    this.#status = 'idle'
    this.#emit({ type: 'status_changed', status: 'idle' })
  }

  info(): SessionInfo {
    return {
      id: this.id,
      sdkSessionId: this.#sdkSessionId,
      status: this.#status,
      cwd: this.config.cwd ?? '',
      profile: this.config.profile,
      engine: 'provider',
      capabilities: { ...ENGINE_CAPABILITIES.provider, resume: true },
      model: 'test-model',
      createdAt: this.createdAt,
      epoch: this.config.epoch,
      lastSeq: this.#seq,
      pendingPermissionCount: this.#status === 'awaiting_approval' ? 1 : 0,
      ...(this.#status === 'awaiting_approval' ? { pendingQuestionCount: 1, openQuestions: 2 } : {}),
      meta: this.#meta,
      title: typeof this.#meta?.title === 'string' ? this.#meta.title : this.config.prompt || this.config.fallbackTitle || undefined,
      ...(this.#failure ? { failure: this.#failure } : {}),
    }
  }

  subscribe(listener: (event: SessionEvent) => void, afterSeq = 0): () => void {
    for (const event of this.#events) {
      if (event.seq > afterSeq) {
        listener(event)
      }
    }
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
  sendMessage(text: string): void {
    this.sent.push(text)
  }
  setTitle(title: string | undefined): void {
    const meta = { ...this.#meta }
    if (title) {
      meta.title = title
    } else {
      delete meta.title
    }
    this.#meta = meta
  }
  resolvePermission(): boolean {
    return false
  }
  async interrupt(): Promise<void> {}
  async clearContext(): Promise<void> {
    this.adoptReset(undefined)
  }
  adoptReset(adopt: string | undefined): void {
    this.#sdkSessionId = adopt
    this.#emit({ type: 'conversation_reset', sdkSessionId: adopt })
  }
  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.#emit({ type: 'permission_mode_changed', mode })
  }
  async setModel(): Promise<void> {}
  fail(): void {}
  close(): void {
    if (this.#status === 'closed') {
      return
    }
    this.#emit({ type: 'session_closed', reason: 'server' })
  }
  completeTurn(): void {
    this.#emit({ type: 'turn_result', subtype: 'success', isError: false, numTurns: 1, durationMs: 1, totalCostUsd: 0 } as never)
  }
  askQuestion(): void {
    this.#status = 'awaiting_approval'
    this.#emit({ type: 'status_changed', status: this.#status })
  }
  die(message?: string): void {
    if (message) {
      this.#failure = { message, at: 7 }
    }
    this.#status = 'failed'
    this.#emit({ type: 'status_changed', status: 'failed' })
    this.#emit({ type: 'session_closed', reason: 'error' })
    this.#status = 'closed'
    this.#emit({ type: 'status_changed', status: 'closed' })
  }

  #emit(body: SessionEventBody): void {
    const event = { ...body, seq: ++this.#seq, ts: Date.now() } as SessionEvent
    this.#events.push(event)
    for (const listener of this.#listeners) {
      listener(event)
    }
  }
}

class UnresumableRunner extends ResumableRunner {
  override info(): SessionInfo {
    return { ...super.info(), capabilities: ENGINE_CAPABILITIES.provider }
  }
}

class SlowBackfillRunner extends ResumableRunner {
  #backfill: Promise<void> | undefined

  override start(): Promise<void> {
    const read = this.config.resume ? new Promise((resolve) => setTimeout(resolve, 80)) : Promise.resolve()
    this.#backfill = read.then(() => super.start())
    return this.#backfill
  }

  backfilled(): Promise<void> {
    return this.#backfill ?? Promise.resolve()
  }
}

function profile(name: string): ProfileInfo {
  return {
    name,
    engine: 'provider',
    provider: { id: 'test', model: 'test-model' },
  }
}

type Gateway = {
  server: WorkerServer
  base: string
  built: ResumableRunner[]
}

const servers: WorkerServer[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.close()
  }
  // Retried: a wake-up's own save can still be in flight as the server closes.
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

async function startGateway(store: RuntimeStore, historyCacheDir?: string): Promise<Gateway> {
  const built: ResumableRunner[] = []
  const server = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: ['/tmp'],
    profiles: [profile('resumable'), profile('plain'), profile('slow'), { name: 'claude', configDir: tmpdir() }],
    sessions: { store: store.records, ...(historyCacheDir ? { historyCacheDir } : {}) },
    engines: {
      claude: {
        ...claudeAdapter,
        createRunner: ({ config, id }) => {
          const runner = new ResumableRunner(id ?? `session-${built.length + 1}`, config)
          built.push(runner)
          return runner
        },
      },
    },
    createEngineRunner: ({ config, profile: p, id }) => {
      const runnerId = id ?? `session-${built.length + 1}`
      const runner =
        p.name === 'plain'
          ? new UnresumableRunner(runnerId, config)
          : p.name === 'slow'
            ? new SlowBackfillRunner(runnerId, config)
            : new ResumableRunner(runnerId, config)
      built.push(runner)
      return runner
    },
  })
  servers.push(server)
  const { port } = await server.listen(0, '127.0.0.1')
  return { server, base: `http://127.0.0.1:${port}/v1`, built }
}

async function create(base: string, profileName = 'resumable', prompt?: string): Promise<SessionInfo> {
  const res = await fetch(`${base}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd: '/tmp/project', profile: profileName, prompt }),
  })
  return ((await res.json()) as { session: SessionInfo }).session
}

async function rename(base: string, id: string, title: string): Promise<SessionInfo> {
  const res = await fetch(`${base}/sessions/${id}`, {
    method: 'PATCH',
    headers: { 'x-workerdeck-generation': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ title }),
  })
  return ((await res.json()) as { session: SessionInfo }).session
}

async function list(base: string): Promise<SessionInfo[]> {
  return ((await (await fetch(`${base}/sessions`)).json()) as { sessions: SessionInfo[] }).sessions
}

async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wd-dormant-'))
  dirs.push(dir)
  return dir
}

async function attachOnce(gateway: Gateway, id: string): Promise<SessionInfo> {
  const ws = new WebSocket(`${gateway.base.replace('http', 'ws')}/sessions/${id}/ws`)
  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
  ws.close()
  return (await list(gateway.base)).find((row) => row.id === id)!
}

describe('sessions that survive a restart', () => {
  it('lists only parked questions after losing a runner waiting for an answer', async () => {
    const gateway = await startGateway(fileRuntimeStore(await stateDir()))
    const session = await create(gateway.base)
    gateway.built[0]!.askQuestion()
    expect(gateway.server.registry.evict(session.id)).toBe(true)

    const [row] = await list(gateway.base)
    expect(row).toMatchObject({ id: session.id, status: 'idle', engineAsleep: true, pendingPermissionCount: 0, openQuestions: 2 })
    expect(row?.pendingQuestionCount).toBeUndefined()
  })

  it('remembers a live session once the engine names it, without double-listing it', async () => {
    const store = await stateDir().then((dir) => fileRuntimeStore(dir))
    const gateway = await startGateway(store)
    const session = await create(gateway.base)

    await eventually(async () => {
      expect((await store.get(session.id))?.kind).toBe('dormant')
    })
    const rows = await list(gateway.base)
    expect(rows.filter((row) => row.id === session.id)).toHaveLength(1)
    expect(rows[0]!.status).not.toBe('idle-duplicate')
  })

  // A stop signal sent to the whole process group (VS Code Host Mode's npx launch, ctrl-c in a terminal) kills the
  // engine child while the gateway is still draining, before `close()` fences parking.
  it('keeps the record when the engine dies during the shutdown drain', async () => {
    const store = fileRuntimeStore(await stateDir())
    const gateway = await startGateway(store)
    const session = await create(gateway.base)
    await eventually(async () => {
      expect((await store.get(session.id))?.kind).toBe('dormant')
    })

    await gateway.server.drain({ timeoutMs: 50, pollMs: 10 })
    gateway.built[0]!.die()
    await gateway.server.close()
    servers.splice(servers.indexOf(gateway.server), 1)
    // The discard this guards against lands behind `close()`: parking's store queue is not part of its flush.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await store.get(session.id)).toMatchObject({ kind: 'dormant', sdkSessionId: 'engine-session-1' })
  })

  it('keeps a crashed session resumable once it completed a turn, and wakes it on the next open', async () => {
    const store = fileRuntimeStore(await stateDir())
    const gateway = await startGateway(store)
    const session = await create(gateway.base)
    await eventually(async () => {
      expect((await store.get(session.id))?.kind).toBe('dormant')
    })

    gateway.built[0]!.completeTurn()
    gateway.built[0]!.die()
    await eventually(async () => {
      expect((await list(gateway.base)).map((row) => [row.id, row.status])).toEqual([[session.id, 'idle']])
    })
    expect(await store.get(session.id)).toMatchObject({ kind: 'dormant', sdkSessionId: 'engine-session-1' })

    await attachOnce(gateway, session.id)
    expect(gateway.built).toHaveLength(2)
    expect(gateway.built[1]!.config.resume).toBe('engine-session-1')
  })

  it('keeps why a session failed before any turn, across a restart, until a new conversation runs it', async () => {
    const dir = await stateDir()
    const gateway = await startGateway(fileRuntimeStore(dir))
    const session = await create(gateway.base)
    await eventually(async () => {
      const record = await gateway.server.records.get(session.id)
      expect(record?.runtime?.kind).toBe('dormant')
      expect(record?.cut).toBeUndefined()
    })

    gateway.built[0]!.die('the engine exploded')
    await eventually(async () => {
      expect((await gateway.server.records.get(session.id))?.failure).toEqual({ message: 'the engine exploded', at: 7, conversation: 1 })
    })
    expect((await list(gateway.base)).find((row) => row.id === session.id)?.failure).toMatchObject({ message: 'the engine exploded' })
    await gateway.server.close()
    servers.splice(servers.indexOf(gateway.server), 1)

    const restarted = await startGateway(fileRuntimeStore(dir))
    expect((await list(restarted.base)).find((row) => row.id === session.id)).toMatchObject({
      status: 'failed',
      failure: { message: 'the engine exploded', conversation: 1 },
    })

    const res = await fetch(`${restarted.base}/sessions/${session.id}/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedGeneration: 1 }),
    })
    expect(res.status).toBe(200)
    await eventually(async () => {
      expect((await restarted.server.records.get(session.id))?.failure).toBeUndefined()
    })
    expect((await list(restarted.base)).find((row) => row.id === session.id)?.failure).toBeUndefined()
  })

  it('keeps a woken session resumable when its engine dies before the first turn, failed until the next wake', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    await eventually(async () => {
      expect((await first.server.records.get(session.id))?.runtime?.kind).toBe('dormant')
    })
    first.built[0]!.completeTurn()
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    await attachOnce(second, session.id)
    second.built[0]!.die('Native CLI binary not found')
    await eventually(async () => {
      expect((await second.server.records.get(session.id))?.failure).toMatchObject({ message: 'Native CLI binary not found', conversation: 1 })
    })
    expect((await second.server.records.get(session.id))?.runtime).toMatchObject({ kind: 'dormant', sdkSessionId: 'engine-session-1' })
    expect((await list(second.base)).find((row) => row.id === session.id)?.failure).toMatchObject({ message: 'Native CLI binary not found' })

    await attachOnce(second, session.id)
    expect(second.built).toHaveLength(2)
    expect(second.built[1]!.config.resume).toBe('engine-session-1')
    await eventually(async () => {
      expect((await second.server.records.get(session.id))?.failure).toBeUndefined()
    })
  })

  it('records no failure for a crash it keeps resumable, nor for a clean end', async () => {
    const gateway = await startGateway(fileRuntimeStore(await stateDir()))
    const crashed = await create(gateway.base)
    await eventually(async () => {
      expect((await gateway.server.records.get(crashed.id))?.runtime?.kind).toBe('dormant')
    })
    gateway.built[0]!.completeTurn()
    gateway.built[0]!.die('the engine exploded')
    await eventually(async () => {
      expect((await list(gateway.base)).find((row) => row.id === crashed.id)?.status).toBe('idle')
    })
    expect((await gateway.server.records.get(crashed.id))?.failure).toBeUndefined()
    expect((await gateway.server.records.get(crashed.id))?.runtime?.info.failure).toBeUndefined()
    expect((await list(gateway.base)).find((row) => row.id === crashed.id)?.failure).toBeUndefined()
  })

  it('lists the session after a restart and resumes it on attach, under the same id', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })

    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    const rows = await list(second.base)
    expect(rows.map((row) => row.id)).toEqual([session.id])
    expect(rows[0]!.status).toBe('idle')
    expect(rows[0]!.cwd).toBe('/tmp/project')
    expect(second.built).toHaveLength(0)

    const ws = new WebSocket(`${second.base.replace('http', 'ws')}/sessions/${session.id}/ws`)
    await new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    ws.close()

    expect(second.built).toHaveLength(1)
    const rebuilt = second.built[0]!
    expect(rebuilt.id).toBe(session.id)
    expect(rebuilt.config.resume).toBe('engine-session-1')
  })

  it('reads a woken Claude session through the history cache when the gateway has one, and only on resume', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir), join(dir, 'history-cache'))
    const provider = await create(first.base)
    const session = await create(first.base, 'claude')
    expect(first.built[1]!.config.historyFn).toBeUndefined()
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
      expect(await fileRuntimeStore(dir).get(provider.id)).not.toBeNull()
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir), join(dir, 'history-cache'))
    await attachOnce(second, provider.id)
    await attachOnce(second, session.id)
    expect(second.built[0]!.config.historyFn).toBeUndefined()
    expect(second.built[1]!.config.historyFn).toBeTypeOf('function')
    expect(second.built[1]!.config.goalStatusFn).toBeTypeOf('function')
    await second.server.close()
    servers.splice(servers.indexOf(second.server), 1)

    const third = await startGateway(fileRuntimeStore(dir))
    await attachOnce(third, session.id)
    expect(third.built[0]!.config.goalStatusFn).toBeUndefined()
  })

  it('hands the last context reading back to the woken runner, so the meter shows before the first turn', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    const usage: ContextUsage = { categories: [], totalTokens: 150_000, maxTokens: 200_000, percentage: 75 }
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })
    first.built[0]!.reportContext(usage)
    await eventually(async () => {
      expect((await fileRuntimeStore(dir).get(session.id))?.context).toEqual(usage)
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    await attachOnce(second, session.id)
    expect(second.built[0]!.carried).toEqual(usage)
  })

  it('hands the last context level back too, so a woken agent is not told again', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })
    first.built[0]!.tellAgent('caution')
    await eventually(async () => {
      expect((await fileRuntimeStore(dir).get(session.id))?.contextNotice).toBe('caution')
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    await attachOnce(second, session.id)
    expect(second.built[0]!.level).toBe('caution')
  })

  it('saves a compaction at once, so a kill later in that turn brings back neither the old level nor the old reading', async () => {
    const dir = await stateDir()
    const gateway = await startGateway(fileRuntimeStore(dir))
    const session = await create(gateway.base)
    const stored = () => fileRuntimeStore(dir).get(session.id)
    const runner = gateway.built[0]!
    runner.context = { categories: [], totalTokens: 310_000, maxTokens: 1_000_000, percentage: 31 }
    runner.tellAgent('caution')
    await eventually(async () => expect(await stored()).toMatchObject({ contextNotice: 'caution', context: { totalTokens: 310_000 } }))
    runner.compact()
    await eventually(async () => {
      const record = await stored()
      expect([record?.contextNotice, record?.context]).toEqual([undefined, undefined])
    })
  })

  it('announces a woken session only once its backfill is in the log, so the first attach has a replay target', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base, 'slow')
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    const ws = new WebSocket(`${second.base.replace('http', 'ws')}/sessions/${session.id}/ws`)
    const frame = await new Promise<{ type: string; session: SessionInfo }>((resolve, reject) => {
      ws.once('message', (data: Buffer) => resolve(JSON.parse(data.toString('utf8'))))
      ws.once('error', reject)
    })
    ws.close()

    expect(frame.type).toBe('attached')
    expect(frame.session.status).toBe('idle')
    expect(frame.session.lastSeq).toBe(2)
  })

  it("dates a woken session's seqs with a fresh epoch, so a push that outlived the wake is knowable", async () => {
    // The wake starts the log again from zero (`this.watch(runner, isDormant(record) ? 0 : …)`),
    // so every seq a client is holding from before it now points into a log that is gone.
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    expect(session.epoch).toBeUndefined()
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    const woken = await attachOnce(second, session.id)
    expect(woken.epoch).toBe(1)

    await second.server.close()
    servers.splice(servers.indexOf(second.server), 1)
    const third = await startGateway(fileRuntimeStore(dir))
    expect((await attachOnce(third, session.id)).epoch).toBe(2)
  })

  it('wakes under the name it was renamed to, not the one it was built with', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })

    const renamed = await rename(first.base, session.id, 'The one I named')
    expect(renamed.title).toBe('The one I named')
    await eventually(async () => {
      const record = await fileRuntimeStore(dir).get(session.id)
      expect((record as { config: SessionRunnerConfig }).config.meta?.title).toBe('The one I named')
    })

    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    expect((await list(second.base))[0]!.title).toBe('The one I named')

    const ws = new WebSocket(`${second.base.replace('http', 'ws')}/sessions/${session.id}/ws`)
    await new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    ws.close()

    expect(second.built[0]!.config.meta?.title).toBe('The one I named')
    expect(second.built[0]!.info().title).toBe('The one I named')
  })

  it('wakes in the permission mode it was switched to, not the one it was created with', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })

    await first.built[0]!.setPermissionMode('auto')
    await eventually(async () => {
      const record = await fileRuntimeStore(dir).get(session.id)
      expect((record as { config: SessionRunnerConfig }).config.permissionMode).toBe('auto')
    })

    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    await attachOnce(second, session.id)
    expect(second.built[0]!.config.permissionMode).toBe('auto')
  })

  it('renames a stored session in place, without waking it', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    const renamed = await rename(second.base, session.id, 'Renamed while asleep')
    expect(renamed.title).toBe('Renamed while asleep')
    expect(second.built).toHaveLength(0)
    expect((await list(second.base))[0]!.title).toBe('Renamed while asleep')

    await attachOnce(second, session.id)
    expect(second.built[0]!.config.meta?.title).toBe('Renamed while asleep')
  })

  it('wakes an unrenamed session with its last title as a fallback, never as a rename', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base, 'resumable', 'Fix the flaky queue test')
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    await attachOnce(second, session.id)
    const config = second.built[0]!.config
    expect(config.meta?.title).toBeUndefined()
    expect(session.title).toBe('Fix the flaky queue test')
    expect(config.fallbackTitle).toBe('Fix the flaky queue test')
  })

  it('does not re-run the opening prompt on a wake, and keeps the name it derived from it', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base, 'resumable', 'Summarize the repo')
    expect(first.built[0]!.sent).toEqual(['Summarize the repo'])
    expect(session.title).toBe('Summarize the repo')
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })

    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    const ws = new WebSocket(`${second.base.replace('http', 'ws')}/sessions/${session.id}/ws`)
    await new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    ws.close()

    const woken = second.built[0]!
    expect(woken.config.resume).toBe('engine-session-1')
    expect(woken.sent).toEqual([])
    expect(woken.config.prompt).toBeUndefined()
    expect(woken.info().title).toBe('Summarize the repo')
  })

  it('writes nothing for an engine that cannot resume - it would come back empty', async () => {
    const store = await stateDir().then((dir) => fileRuntimeStore(dir))
    const gateway = await startGateway(store)
    const session = await create(gateway.base, 'plain')
    await eventually(async () => {
      expect((await list(gateway.base)).find((row) => row.id === session.id)?.status).toBe('idle')
    })
    await gateway.server.parking.flush()
    expect(await store.get(session.id)).toBeNull()
  })

  it('forgets a session that ends, so a restart does not resurrect it', async () => {
    const dir = await stateDir()
    const store = fileRuntimeStore(dir)
    const gateway = await startGateway(store)
    const session = await create(gateway.base)
    await eventually(async () => {
      expect(await store.get(session.id)).not.toBeNull()
    })

    const res = await fetch(`${gateway.base}/sessions/${session.id}`, { method: 'DELETE', headers: { 'x-workerdeck-generation': '1' } })
    expect(res.status).toBe(200)
    await eventually(async () => {
      expect(await store.get(session.id)).toBeNull()
    })
    expect(await store.records.get(session.id)).toMatchObject({ closedAt: expect.any(Number), conversations: [{ n: 1 }] })
    const restarted = await startGateway(fileRuntimeStore(dir))
    expect(((await (await fetch(`${restarted.base}/sessions`)).json()) as { sessions: unknown[] }).sessions).toEqual([])
  })

  it('keeps the record when a resumed session is woken, so the next restart still finds it', async () => {
    const dir = await stateDir()
    const first = await startGateway(fileRuntimeStore(dir))
    const session = await create(first.base)
    await eventually(async () => {
      expect(await fileRuntimeStore(dir).get(session.id)).not.toBeNull()
    })
    await first.server.close()
    servers.splice(servers.indexOf(first.server), 1)

    const second = await startGateway(fileRuntimeStore(dir))
    const ws = new WebSocket(`${second.base.replace('http', 'ws')}/sessions/${session.id}/ws`)
    await new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    ws.close()
    await second.server.close()
    servers.splice(servers.indexOf(second.server), 1)

    const third = await startGateway(fileRuntimeStore(dir))
    expect((await list(third.base)).map((row) => row.id)).toEqual([session.id])
  })

  it('keeps the session but drops the old engine id when a clear leaves nothing to come back to', async () => {
    const store = await stateDir().then((dir) => fileRuntimeStore(dir))
    const gateway = await startGateway(store)
    const session = await create(gateway.base)
    await eventually(async () => {
      expect((await store.get(session.id))?.kind).toBe('dormant')
    })

    await gateway.built[0]!.clearContext()

    await eventually(async () => {
      const record = await store.get(session.id)
      expect(record?.kind).toBe('dormant')
      expect(record && record.kind === 'dormant' ? record.sdkSessionId : 'stale').toBeUndefined()
    })
    expect((await list(gateway.base)).map((row) => row.id)).toEqual([session.id])
  })

  it('re-saves under the new engine session when a clear adopts one', async () => {
    const store = await stateDir().then((dir) => fileRuntimeStore(dir))
    const gateway = await startGateway(store)
    const session = await create(gateway.base)
    await eventually(async () => {
      expect((await store.get(session.id))?.kind).toBe('dormant')
    })

    gateway.built[0]!.adoptReset('engine-session-2')

    await eventually(async () => {
      const record = await store.get(session.id)
      expect(record && record.kind === 'dormant' ? record.sdkSessionId : undefined).toBe('engine-session-2')
    })
  })
})
