import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { WidgetServer } from '../src/widget-server.ts'

let root: string
let server: WidgetServer

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wd-server-')))
  writeFileSync(join(root, 'a b.js'), '0123456789')
  server = new WidgetServer()
})
afterEach(() => {
  server.dispose()
  rmSync(root, { recursive: true, force: true })
})

it('serves folders and pages only under its random path', async () => {
  const base = await server.base()
  const folder = server.folder(root)
  const page = server.page('<p>hi')
  const script = await fetch(`${base}/${folder}/a%20b.js`)
  expect(script.headers.get('content-type')).toContain('text/javascript')
  expect(script.headers.get('access-control-allow-origin')).toBeNull()
  expect(await script.text()).toBe('0123456789')
  expect(await (await fetch(`${base}/${page}`)).text()).toBe('<p>hi')
  const { origin } = new URL(base)
  for (const url of [
    `${origin}/${folder}/a%20b.js`,
    `${origin}/x/${page}`,
    `${base}/${folder}/`,
    `${base}/${folder}/..%2f..%2fetc%2fhosts`,
    base,
  ]) {
    expect((await fetch(url)).status).toBe(404)
  }
  expect((await fetch(`${base}/${page}`, { method: 'POST' })).status).toBe(405)
  server.remove(page)
  expect((await fetch(`${base}/${page}`)).status).toBe(404)
})

it('stops listening when it is closed while its address is still being asked for', async () => {
  let inner = ''
  let answer!: (url: string) => void
  const slow = new WidgetServer((url) => {
    inner = url
    return new Promise((resolve) => (answer = resolve))
  })
  const base = slow.base().catch(() => undefined)
  while (!inner) {
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  slow.dispose()
  answer(inner)
  await base
  await expect(fetch(inner)).rejects.toThrow()
})

it('answers ranges, which a video needs', async () => {
  const url = `${await server.base()}/${server.folder(root)}/a%20b.js`
  const part = await fetch(url, { headers: { range: 'bytes=2-4' } })
  expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 2-4/10', '234'])
  expect((await fetch(url, { headers: { range: 'bytes=20-' } })).status).toBe(416)
})
