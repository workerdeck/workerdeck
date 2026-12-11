import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MeshPairInfo } from '@workerdeck/protocol'
import { afterAll, describe, expect, it } from 'vitest'
import { formatPairs, runMesh } from '../src/lib/mesh.ts'

const KEY = 'k3y-for-the-mesh-tests'
const LINK = 'https://mini.tail1234.ts.net/#pair=secret-key-xyz'

const dirs: string[] = []
afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wd-mesh-'))
  dirs.push(dir)
  await writeFile(join(dir, 'auth-key'), `${KEY}\n`, { mode: 0o600 })
  return dir
}

const MINI: MeshPairInfo = { gatewayId: 'mini000001', name: 'mini', url: 'https://mini.tail1234.ts.net', pairedAt: 1, link: 'online' }
const MAC_A: MeshPairInfo = { gatewayId: 'maca000001', name: 'mac', pairedAt: 2, link: 'offline' }
const MAC_B: MeshPairInfo = { gatewayId: 'macb000001', name: 'Mac', pairedAt: 3, link: 'connecting' }

type Seen = { method: string; url: string; key?: string; body?: unknown }

function fakeGateway(pairs: MeshPairInfo[], answer?: { status: number; body: unknown }) {
  const seen: Seen[] = []
  const http = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    seen.push({
      method: init?.method ?? 'GET',
      url,
      ...(headers['x-workerdeck-key'] ? { key: headers['x-workerdeck-key'] } : {}),
      ...(init?.body ? { body: JSON.parse(init.body as string) } : {}),
    })
    if (answer) {
      return new Response(JSON.stringify(answer.body), { status: answer.status })
    }
    if (url.endsWith('/mesh/pair')) {
      return new Response(JSON.stringify({ pair: MINI }), { status: 200 })
    }
    if (url.endsWith('/mesh/pairs') && (init?.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ gatewayId: 'self000001', name: 'studio', pairs }), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  }) as typeof fetch
  return { http, seen }
}

function capture() {
  const lines: string[] = []
  const errors: string[] = []
  return { lines, errors, out: (text: string) => lines.push(text), err: (text: string) => errors.push(text) }
}

describe('workerdeck mesh', () => {
  it('pairs with the link read from the prompt, in the body, with the local key', async () => {
    const dir = await stateDir()
    const { http, seen } = fakeGateway([])
    const io = capture()
    const code = await runMesh(['pair', '--state-dir', dir, '--port', '9001'], { ...io, fetch: http, env: {}, readLink: async () => `${LINK}\n` })
    expect(code).toBe(0)
    expect(seen).toEqual([{ method: 'POST', url: 'http://127.0.0.1:9001/v1/mesh/pair', key: KEY, body: { link: LINK } }])
    expect(io.lines).toEqual(['paired with mini (mini000001), link online'])
  })

  it('refuses a link given as an argument and never sends it', async () => {
    const { http, seen } = fakeGateway([])
    const io = capture()
    expect(await runMesh(['pair', LINK], { ...io, fetch: http, env: {}, readLink: async () => LINK })).toBe(1)
    expect(seen).toEqual([])
    expect(io.errors[0]).toMatch(/never an argument/)
    expect(io.errors.join('')).not.toContain('secret-key-xyz')
  })

  it('reports the gateway refusal', async () => {
    const dir = await stateDir()
    const { http } = fakeGateway([], { status: 400, body: { error: 'cannot pair a gateway with itself' } })
    const io = capture()
    expect(await runMesh(['pair', '--state-dir', dir], { ...io, fetch: http, env: {}, readLink: async () => LINK })).toBe(1)
    expect(io.errors).toEqual(['cannot pair a gateway with itself'])
  })

  it('refuses an empty link', async () => {
    const { http, seen } = fakeGateway([])
    const io = capture()
    expect(await runMesh(['pair'], { ...io, fetch: http, env: { WORKERDECK_AUTH_KEY: KEY }, readLink: async () => '  \n' })).toBe(1)
    expect(seen).toEqual([])
  })

  it('unpairs by id or by a unique name, case-insensitively', async () => {
    const { http, seen } = fakeGateway([MINI, MAC_A])
    const io = capture()
    expect(await runMesh(['unpair', 'MINI'], { ...io, fetch: http, env: { WORKERDECK_AUTH_KEY: KEY } })).toBe(0)
    expect(await runMesh(['unpair', 'maca000001'], { ...io, fetch: http, env: { WORKERDECK_AUTH_KEY: KEY } })).toBe(0)
    expect(seen.filter((s) => s.method === 'DELETE').map((s) => s.url)).toEqual([
      'http://127.0.0.1:8787/v1/mesh/pairs/mini000001',
      'http://127.0.0.1:8787/v1/mesh/pairs/maca000001',
    ])
    expect(io.lines).toEqual(['unpaired mini (mini000001)', 'unpaired mac (maca000001)'])
  })

  it('refuses an ambiguous or unknown name', async () => {
    const { http, seen } = fakeGateway([MAC_A, MAC_B])
    const io = capture()
    expect(await runMesh(['unpair', 'mac'], { ...io, fetch: http, env: {} })).toBe(1)
    expect(await runMesh(['unpair', 'nope'], { ...io, fetch: http, env: {} })).toBe(1)
    expect(seen.some((s) => s.method === 'DELETE')).toBe(false)
    expect(io.errors[0]).toMatch(/maca000001, macb000001/)
    expect(io.errors[1]).toMatch(/no paired gateway/)
  })

  it('lists the identity and the pairs, labelling clashing names', async () => {
    const { http } = fakeGateway([MINI, MAC_A, MAC_B])
    const io = capture()
    expect(await runMesh(['list'], { ...io, fetch: http, env: {} })).toBe(0)
    expect(io.lines).toEqual([
      'this gateway: studio (self000001)',
      '  mini000001  mini  online  https://mini.tail1234.ts.net',
      '  maca000001  mac (maca)  offline',
      '  macb000001  Mac (macb)  connecting',
    ])
    expect(formatPairs({ gatewayId: 'g', name: 'n', pairs: [] })[1]).toMatch(/no paired gateways/)
  })

  it('says when the key is wrong and when nothing answers', async () => {
    const io = capture()
    const refused = fakeGateway([], { status: 401, body: { error: 'unauthorized' } })
    expect(await runMesh(['list'], { ...io, fetch: refused.http, env: {} })).toBe(1)
    const down = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    expect(await runMesh(['list'], { ...io, fetch: down, env: {} })).toBe(1)
    expect(io.errors[0]).toMatch(/refused the request/)
    expect(io.errors[1]).toMatch(/no gateway answers/)
  })

  it('prints help and refuses an unknown command', async () => {
    const io = capture()
    expect(await runMesh(['--help'], io)).toBe(0)
    expect(await runMesh(['frob'], { ...io, env: {} })).toBe(1)
    expect(io.lines[0]).toMatch(/usage: workerdeck mesh/)
    expect(io.errors).toEqual(['unknown mesh command: frob'])
  })
})
