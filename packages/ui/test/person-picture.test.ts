import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { PersonFace } from '../src/components/agent/PersonFace.tsx'
import type { WorkerDeckClient } from '@workerdeck/client'
import { acquirePicture, pictureLookup } from '../src/components/agent/person-picture.tsx'

const ref = { key: 'abc', picture: 'v1' }

afterEach(() => {
  vi.restoreAllMocks()
})

it('keeps the initial tile until authenticated bytes are available', () => {
  const html = renderToString(createElement(PersonFace, { person: { ...ref, name: 'Ada', hue: 128 }, size: 14 }))
  expect(html).toContain('<span class="xp-tile">A</span>')
  expect(html).not.toContain('<img')
})

it('batches author and reaction lookups and caches missing pictures until a new version', async () => {
  const personPictures = vi.fn(async () => ({ authors: { 'name:Ada': ref }, keys: { abc: ref } }))
  const client = { personPictures } as unknown as WorkerDeckClient
  const lookup = pictureLookup(client)
  expect(
    await Promise.all([
      lookup('authors', 'name:Ada'),
      lookup('keys', 'abc'),
      lookup('authors', 'name:Ada'),
      lookup('authors', 'constructor'),
    ]),
  ).toEqual([ref, ref, ref, undefined])
  await lookup('authors', 'constructor')
  expect(personPictures).toHaveBeenCalledExactlyOnceWith({ authors: ['name:Ada', 'constructor'], keys: ['abc'] })
  await pictureLookup(client)('authors', 'name:Ada')
  expect(personPictures).toHaveBeenCalledTimes(2)
})

it('shares a blob per client and version and revokes it when the last face leaves', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const readPersonPicture = vi.fn(async () => new Blob(['GIF89a']))
  const client = { readPersonPicture } as unknown as WorkerDeckClient
  const a = acquirePicture(client, ref)
  const b = acquirePicture(client, ref)
  const c = acquirePicture({ readPersonPicture } as unknown as WorkerDeckClient, ref)
  const next = acquirePicture(client, { ...ref, picture: 'v2' })
  expect(await a.url).toBe(await b.url)
  expect(await a.url).not.toBe(await c.url)
  expect(await next.url).not.toBe(await a.url)
  expect(readPersonPicture).toHaveBeenCalledTimes(3)
  a.release()
  expect(revoke).not.toHaveBeenCalled()
  b.release()
  expect(revoke).toHaveBeenCalledExactlyOnceWith(await a.url)
  c.release()
  next.release()
  expect(revoke).toHaveBeenCalledTimes(3)
})
