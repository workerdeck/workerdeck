import { describe, expect, it } from 'vitest'
import type { MeshPairInfo } from '@workerdeck/protocol'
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

const PAIR: MeshPairInfo = { gatewayId: 'abc123defg', name: 'mini', url: 'https://mini.example', pairedAt: 1, link: 'online' }

describe('mesh client', () => {
  it('pairs with the link in the body and resolves the pair', async () => {
    const { client, seen } = clientAnswering(200, { pair: PAIR })
    expect(await client.pairGateway('https://mini.example/#pair=k')).toEqual(PAIR)
    expect(seen[0]).toEqual({ url: 'http://host/v1/mesh/pair', method: 'POST', body: { link: 'https://mini.example/#pair=k' } })
  })

  it('lists pairs and rows from their routes', async () => {
    const { client, seen } = clientAnswering(200, { gatewayId: 'me', name: 'mac', pairs: [PAIR], rows: [] })
    expect((await client.meshPairs()).pairs).toEqual([PAIR])
    expect((await client.meshRows()).rows).toEqual([])
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ['GET', 'http://host/v1/mesh/pairs'],
      ['GET', 'http://host/v1/mesh/rows'],
    ])
  })

  it('unpairs by gateway id and renames the gateway', async () => {
    const { client, seen } = clientAnswering(200, { gatewayId: 'me', name: 'studio' })
    await client.unpairGateway('a/b')
    expect(await client.renameGateway('studio')).toEqual({ gatewayId: 'me', name: 'studio' })
    expect(seen).toEqual([
      { url: 'http://host/v1/mesh/pairs/a%2Fb', method: 'DELETE' },
      { url: 'http://host/v1/gateway', method: 'PATCH', body: { name: 'studio' } },
    ])
  })

  it('throws the gateway refusal with its status', async () => {
    const { client } = clientAnswering(400, { error: 'cannot pair a gateway with itself' })
    const failure = await client.pairGateway('x').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(WorkerDeckError)
    expect((failure as WorkerDeckError).status).toBe(400)
    expect((failure as Error).message).toMatch(/itself/)
  })
})
