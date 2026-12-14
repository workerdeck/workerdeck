import { PERSON_HEADER } from '@workerdeck/protocol'
import { describe, expect, it } from 'vitest'
import { WorkerDeckClient } from '../src/index.ts'

describe('person', () => {
  it('sends the current name on every request and keeps it out of the identity key', async () => {
    const sent: Array<string | null> = []
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get(PERSON_HEADER))
      return new Response(JSON.stringify({ sessions: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const client = new WorkerDeckClient({ baseUrl: 'http://host/v1', fetchImpl, person: ' Ana ' })
    const key = client.identityKey
    await client.listSessions()
    client.person = 'Zoë'
    await client.listSessions()
    client.person = '  '
    await client.listSessions()
    expect(sent).toEqual(['Ana', encodeURIComponent('Zoë'), null])
    expect(client.identityKey).toBe(key)
    expect(client.person).toBeUndefined()
  })
})
