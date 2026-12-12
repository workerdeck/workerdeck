import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PERSON_PICTURE_MAX, type PictureLookupResponse } from '@workerdeck/protocol'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'
import { PersonPictures } from '../src/services/person-pictures.ts'
import { deferred, listenOn, eventually } from './helpers.ts'

const headers = { authorization: 'Bearer test', 'x-workerdeck-person': 'Ada' }
const gif = Buffer.from('GIF89a1234')
const jpeg = Buffer.from([255, 216, 255, 224])
let server: WorkerServer
let dir: string

afterEach(async () => {
  vi.restoreAllMocks()
  await server?.close()
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = ''
  }
})

async function start(identityHeaders = false) {
  dir ||= await mkdtemp(join(tmpdir(), 'wd-pictures-'))
  server = createWorkerServer({
    authenticate: (req) => req.headers.authorization === headers.authorization,
    people: { pictureDir: dir, identityHeaders },
  })
  return (await listenOn(server)).base + '/people/picture'
}

async function lookup(url: string, authors = ['name:Ada', 'name:Bob'], keys: string[] = []) {
  const response = await fetch(url + 's', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ authors, keys }),
  })
  expect(response.status).toBe(200)
  return (await response.json()) as PictureLookupResponse
}

it('authenticates, binds writes to the caller and serves sniffed bytes across restarts', async () => {
  let url = await start()
  for (const method of ['GET', 'PUT', 'DELETE']) {
    expect((await fetch(url, { method })).status).toBe(401)
  }
  expect((await fetch(url, { method: 'PUT', headers: { ...headers, 'content-type': 'image/png' }, body: gif })).status).toBe(200)
  const { authors } = await lookup(url)
  expect(Object.keys(authors)).toEqual(['name:Ada'])
  const ref = authors['name:Ada']!
  expect((await lookup(url, [], [ref.key])).keys[ref.key]).toEqual(ref)
  const address = url + '?' + new URLSearchParams(ref)
  const image = await fetch(address, { headers })
  expect(image.headers.get('content-type')).toBe('image/gif')
  expect(image.headers.get('x-content-type-options')).toBe('nosniff')
  expect(Buffer.from(await image.arrayBuffer())).toEqual(gif)
  const bob = { ...headers, 'x-workerdeck-person': 'Bob' }
  expect((await fetch(address, { headers: bob, method: 'DELETE' })).status).toBe(400)
  await fetch(url, { headers: bob, method: 'DELETE' })
  await server.close()
  url = await start()
  const held = (await lookup(url)).authors['name:Ada']!
  expect(held.key).not.toEqual(ref.key)
  expect(held.picture).toBe(ref.picture)
  await fetch(url, { headers, method: 'PUT', body: jpeg })
  expect((await fetch(url + '?' + new URLSearchParams(held), { headers })).status).toBe(404)
  await fetch(url, { headers, method: 'DELETE' })
  expect((await lookup(url)).authors).toEqual({})
  expect(await readdir(dir)).toEqual([])
})

it('refuses invalid or oversized data', async () => {
  const url = await start()
  expect((await fetch(url, { method: 'PUT', headers, body: '<svg/>' })).status).toBe(415)
  const body = Buffer.alloc(PERSON_PICTURE_MAX + 1)
  gif.copy(body)
  expect((await fetch(url, { method: 'PUT', headers, body })).status).toBe(413)
  expect((await lookup(url)).authors).toEqual({})
})

it('imports only trusted Serve pictures once per URL, persists the digest and keeps explicit uploads', async () => {
  const request = globalThis.fetch
  const download = vi.fn(async () => new Response(gif))
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => (input instanceof URL ? download() : request(input, init)))
  const served = { ...headers, 'tailscale-user-login': 'ADA@example.org', 'tailscale-user-profile-pic': 'https://images.test/pic?secret' }
  let url = await start()
  await fetch(url, { headers: served })
  expect(download).not.toHaveBeenCalled()
  await server.close()
  url = await start(true)
  await fetch(url, { headers: { ...served, authorization: 'bad' } })
  await fetch(url, { headers: { ...served, 'tailscale-user-profile-pic': 'http://images.test' } })
  expect(download).not.toHaveBeenCalled()
  await fetch(url, { headers: served })
  await fetch(url, { headers: served })
  const author = 'ada@example.org'
  await eventually(async () => expect((await lookup(url, [author])).authors[author]).toBeDefined())
  expect(download).toHaveBeenCalledTimes(1)
  expect(await readFile(join(dir, (await readdir(dir))[0]!), 'utf8')).not.toContain('secret')
  await server.close()
  url = await start(true)
  await fetch(url, { headers: served })
  expect(download).toHaveBeenCalledTimes(1)
  await fetch(url, { headers: { ...served, 'tailscale-user-profile-pic': 'https://images.test/2' } })
  expect(download).toHaveBeenCalledTimes(2)
  await fetch(url, { headers: served, method: 'PUT', body: jpeg })
  await fetch(url, { headers: { ...served, 'tailscale-user-profile-pic': 'https://images.test/3' } })
  const ref = (await lookup(url, [author])).authors[author]!
  expect((await fetch(url + '?key=' + ref.key, { headers })).headers.get('content-type')).toBe('image/jpeg')
  expect(download).toHaveBeenCalledTimes(2)
})

it('drops late, oversized and failed downloads', async () => {
  const pictures = new PersonPictures()
  const key = pictures.key('a')
  const late = deferred<Response>()
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(Buffer.alloc(PERSON_PICTURE_MAX + 1)))
    .mockRejectedValueOnce(new Error('offline'))
    .mockReturnValueOnce(late.promise)
  await pictures.importPicture('a', 'https://test/one')
  await pictures.importPicture('a', 'https://test/two')
  expect(pictures.get(key)).toBeUndefined()
  const pending = pictures.importPicture('a', 'https://test/three')
  pictures.set('a', jpeg)
  late.resolve(new Response(gif))
  await pending
  expect((await pictures.read(key))?.bytes).toEqual(jpeg)
  const cleared = deferred<Response>()
  vi.mocked(fetch).mockReturnValueOnce(cleared.promise)
  pictures.set('a')
  const pendingClear = pictures.importPicture('a', 'https://test/four')
  pictures.set('a')
  cleared.resolve(new Response(gif))
  await pendingClear
  expect(pictures.get(key)).toBeUndefined()
})
