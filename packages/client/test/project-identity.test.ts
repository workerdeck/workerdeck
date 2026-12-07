import { describe, expect, it } from 'vitest'
import { WorkerDeckClient } from '../src/index.ts'

type Seen = { url: string; method?: string; body?: unknown }

function clientAnswering(status: number, payload: unknown): { client: WorkerDeckClient; seen: Seen[] } {
  const seen: Seen[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    seen.push({ url, method: init?.method, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) })
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { client: new WorkerDeckClient({ baseUrl: 'http://host/v1', fetchImpl }), seen }
}

describe('project identity client', () => {
  it('reads the identity on its route', async () => {
    const { client, seen } = clientAnswering(200, { dir: '/w/app', marker: false })
    expect(await client.projectIdentity('/w/app')).toEqual({ dir: '/w/app', marker: false })
    expect(seen).toEqual([{ url: 'http://host/v1/projects/identity?dir=%2Fw%2Fapp', method: 'GET' }])
  })
})
