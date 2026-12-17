import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { EngineAdapter } from '@workerdeck/core'
import { ENGINE_CAPABILITIES, type ProfileInfo, type ServerFrame, type SessionInfo } from '@workerdeck/protocol'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'
import { REPLAY_BATCH_CHARS } from '../src/routes/ws.ts'
import { ScriptedRunner } from './helpers.ts'

let running: WorkerServer | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

let configDir: string
beforeAll(() => {
  configDir = mkdtempSync(join(tmpdir(), 'wd-batch-'))
})
afterAll(() => {
  rmSync(configDir, { recursive: true, force: true })
})

async function start(): Promise<{ port: number; runner: () => ScriptedRunner; id: string }> {
  const runners: ScriptedRunner[] = []
  const adapter: EngineAdapter = {
    engine: 'claude',
    capabilities: ENGINE_CAPABILITIES.claude,
    catalog: { models: [], provenance: 'test' },
    checkAvailability: async () => ({ available: true }),
    createRunner: ({ config, id }) => {
      const runner = new ScriptedRunner(id ?? `session-${runners.length + 1}`, config, {
        engine: 'claude',
        capabilities: ENGINE_CAPABILITIES.claude,
      })
      runners.push(runner)
      return runner
    },
  }
  running = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: ['/tmp'],
    profiles: [{ name: 'claude', engine: 'claude', configDir } satisfies ProfileInfo],
    engines: { claude: adapter },
  })
  const { port } = await running.listen(0, '127.0.0.1')
  const created = (await (
    await fetch(`http://127.0.0.1:${port}/v1/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: '/tmp', profile: 'claude' }),
    })
  ).json()) as { session: SessionInfo }
  return { port, runner: () => runners[0]!, id: created.session.id }
}

async function collect(url: string, until: (frames: ServerFrame[]) => boolean): Promise<{ ws: WebSocket; frames: ServerFrame[] }> {
  const ws = new WebSocket(url)
  const frames: ServerFrame[] = []
  await new Promise<void>((resolve, reject) => {
    ws.on('message', (data) => {
      frames.push(JSON.parse(String(data)) as ServerFrame)
      if (until(frames)) {
        resolve()
      }
    })
    ws.once('error', reject)
  })
  return { ws, frames }
}

function seqs(frames: ServerFrame[]): number[] {
  return frames.flatMap((frame) =>
    frame.type === 'event' ? [frame.event.seq] : frame.type === 'events' ? frame.events.map((event) => event.seq) : [],
  )
}

describe('batched replay', () => {
  it('sends the replay in few ordered events frames, then live events one per frame', async () => {
    const { port, runner, id } = await start()
    const text = 'x'.repeat(4096)
    for (let i = 0; i < 200; i++) {
      runner().emitAt({ type: 'session_error', message: `${i} ${text}` })
    }
    const { ws, frames } = await collect(`ws://127.0.0.1:${port}/v1/sessions/${id}/ws?afterSeq=0&batch=1`, (got) => seqs(got).length >= 200)
    const batches = frames.filter((frame) => frame.type === 'events')
    expect(frames.some((frame) => frame.type === 'event')).toBe(false)
    expect(batches.length).toBeGreaterThan(1)
    expect(batches.length).toBeLessThanOrEqual(Math.ceil((200 * 4200) / REPLAY_BATCH_CHARS) + 1)
    const replayed = seqs(frames)
    expect(replayed).toEqual([...replayed].sort((a, b) => a - b))
    expect(new Set(replayed).size).toBe(replayed.length)

    const live = new Promise<ServerFrame>((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)) as ServerFrame)))
    runner().emitAt({ type: 'session_error', message: 'live' })
    const frame = await live
    expect(frame.type).toBe('event')
    expect(frame.type === 'event' && frame.event.seq).toBeGreaterThan(Math.max(...replayed))
    ws.close()
  })

  it('keeps one event per frame for a socket that did not ask', async () => {
    const { port, runner, id } = await start()
    for (let i = 0; i < 5; i++) {
      runner().emitAt({ type: 'session_error', message: String(i) })
    }
    const { ws, frames } = await collect(`ws://127.0.0.1:${port}/v1/sessions/${id}/ws?afterSeq=0`, (got) => seqs(got).length >= 5)
    expect(frames.some((frame) => frame.type === 'events')).toBe(false)
    ws.close()
  })
})
