import { expect, it } from 'vitest'
import { WorkerDeckClient } from '../src/index.ts'

it('sends pictures through the authenticated client with the current person', async () => {
  const calls: Request[] = []
  const ref = { key: 'opaque', picture: 'rev' }
  const client = new WorkerDeckClient({
    baseUrl: 'https://test/v1',
    headers: { authorization: 'Bearer k' },
    person: 'Dan B',
    fetchImpl: async (input, init) => {
      const req = new Request(input, init)
      calls.push(req)
      return req.method === 'GET' ? new Response('GIF89a') : Response.json({ authors: { 'name:Dan B': ref }, keys: {} })
    },
  })
  await client.setPersonPicture(new Blob(['GIF89a']))
  const result = await client.personPictures({ authors: ['name:Dan B'], keys: [] })
  expect(result.authors['name:Dan B']).toEqual(ref)
  expect(await (await client.readPersonPicture(ref)).text()).toBe('GIF89a')
  await client.clearPersonPicture()
  expect(calls.map((req) => req.method + ' ' + req.url)).toEqual([
    'PUT https://test/v1/people/picture',
    'POST https://test/v1/people/pictures',
    'GET https://test/v1/people/picture?key=opaque&picture=rev',
    'DELETE https://test/v1/people/picture',
  ])
  expect(await calls[0]!.text()).toBe('GIF89a')
  for (const req of calls) {
    expect(req.headers.get('authorization')).toBe('Bearer k')
    expect(req.headers.get('x-workerdeck-person')).toBe('Dan%20B')
  }
})
