import { describe, expect, it } from 'vitest'
import type { WorktreeArchivePreflight } from '@workerdeck/protocol'
import { WorkerDeckClient, WorkerDeckError } from '../src/index.ts'

type Seen = { url: string; method?: string; body?: unknown }

function clientAnswering(status: number, payload: unknown): { client: WorkerDeckClient; seen: Seen[] } {
  const seen: Seen[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    seen.push({ url, method: init?.method, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) })
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { client: new WorkerDeckClient({ baseUrl: 'http://host/v1', fetchImpl }), seen }
}

const PREFLIGHT: WorktreeArchivePreflight = { path: '/w/side', refusals: ['dirty'], ignored: [] }

describe('worktree client', () => {
  it('reads the inventory and the preflight from their routes', async () => {
    const { client, seen } = clientAnswering(200, PREFLIGHT)
    await client.worktrees('/w/repo')
    await client.worktreeArchivePreflight('/w/repo', '/w/side')
    expect(seen.map((s) => s.url)).toEqual([
      'http://host/v1/worktrees?project=%2Fw%2Frepo',
      'http://host/v1/worktrees/archive?project=%2Fw%2Frepo&path=%2Fw%2Fside',
    ])
  })

  it('resolves undefined once removed and the fresh preflight on a refusal', async () => {
    const removed = clientAnswering(200, {})
    expect(await removed.client.archiveWorktree('/w/repo', '/w/side')).toBeUndefined()
    expect(removed.seen[0]).toMatchObject({ method: 'POST', body: { project: '/w/repo', path: '/w/side' } })
    const refused = clientAnswering(409, { error: 'the worktree cannot be archived: dirty', preflight: PREFLIGHT })
    expect(await refused.client.archiveWorktree('/w/repo', '/w/side')).toEqual(PREFLIGHT)
  })

  it('throws git failures and every other error', async () => {
    const failed = clientAnswering(409, { error: "fatal: '/w/side' contains modified or untracked files" })
    await expect(failed.client.archiveWorktree('/w/repo', '/w/side')).rejects.toThrow(/contains modified/)
    const missing = clientAnswering(404, { error: 'git lists no such worktree for that project' })
    await expect(missing.client.archiveWorktree('/w/repo', '/w/side')).rejects.toBeInstanceOf(WorkerDeckError)
  })
})
