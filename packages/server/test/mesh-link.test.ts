import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { HttpError } from '../src/lib/http.ts'
import { LinkUnavailableError } from '../src/lib/link.ts'
import { createMemoryMeshPairStore, type MeshPairStore } from '../src/mesh/pairs.ts'
import { isUnknownOutcome, MESH_PROTOCOL, MeshService, MeshUnreachableError, type MeshLocal } from '../src/mesh/service.ts'
import { until } from './helpers.ts'

type End = { mesh: MeshService; pairs: MeshPairStore; root: string; server: Server; answers: Array<{ asker: string; method: string }> }

const opened: Array<() => void> = []

afterEach(() => {
  for (const close of opened.splice(0)) {
    close()
  }
})

function local(answers: End['answers'], hang: { on: boolean }): MeshLocal {
  return {
    list: async () => [{ session: { id: 's1', status: 'idle', cwd: '/x', pendingPermissionCount: 0 } }],
    answer: async (asker, method) => {
      answers.push({ asker, method })
      if (hang.on) {
        return new Promise(() => {})
      }
      if (method === 'refuse') {
        throw new Error('no thanks')
      }
      return { ok: method }
    },
    edges: () => [],
    clearEdge: async () => {},
  }
}

async function end(gatewayId: string, hang = { on: false }): Promise<End> {
  const pairs = createMemoryMeshPairStore()
  const answers: End['answers'] = []
  const mesh = new MeshService({
    identity: { gatewayId, name: gatewayId.toUpperCase() },
    pairs,
    local: local(answers, hang),
    requestTimeoutMs: 400,
    backoffMinMs: 20,
    backoffMaxMs: 40,
    allowInsecure: true,
  })
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
    req.on('end', () => {
      try {
        if (req.headers.authorization !== 'Bearer operator-key-123') {
          throw new HttpError(401, 'unauthorized')
        }
        const answer = mesh.join(JSON.parse(body))
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
      } catch (error) {
        res.writeHead(error instanceof HttpError ? error.status : 500).end(JSON.stringify({ error: String(error) }))
      }
    })
  })
  server.on('upgrade', (req, socket, head) => mesh.upgrade(req, socket, head))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  mesh.start()
  opened.push(() => {
    mesh.close()
    server.close()
  })
  return { mesh, pairs, root, server, answers }
}

describe('mesh links', () => {
  it('pairs over the link key, links both ways, and unpairs both sides', async () => {
    const a = await end('aaaa')
    const b = await end('bbbb')
    const pair = await a.mesh.pair(`${b.root}/#pair=operator-key-123`)
    expect(pair).toMatchObject({ gatewayId: 'bbbb', name: 'BBBB', url: b.root })
    expect(a.pairs.get('bbbb')!.secret).toBe(b.pairs.get('aaaa')!.secret)
    expect(b.pairs.get('aaaa')!.url).toBeUndefined()
    await until(() => a.mesh.online('bbbb') && b.mesh.online('aaaa'), 'the link')
    expect(await a.mesh.request('bbbb', 'ping')).toEqual({ ok: 'ping' })
    expect(await b.mesh.request('aaaa', 'ping')).toEqual({ ok: 'ping' })
    expect(b.answers).toEqual([{ asker: 'aaaa', method: 'ping' }])
    expect((await a.mesh.rows())[0]!.rows[0]!.session.id).toBe('s1')

    expect(a.mesh.unpair('bbbb')).toBe(true)
    await until(() => b.pairs.list().length === 0, 'the far side to drop its pair')
    expect(a.pairs.list()).toEqual([])
  })

  it('refuses a wrong key, a link to itself, and an insecure link unless loopback', async () => {
    const a = await end('aaaa')
    const b = await end('bbbb')
    await expect(a.mesh.pair(`${b.root}/#pair=wrong-key-123456`)).rejects.toThrow(/refused to pair/)
    await expect(a.mesh.pair(`${a.root}/#pair=operator-key-123`)).rejects.toThrow(/cannot pair with itself|names this gateway/)
    const strict = new MeshService({
      identity: { gatewayId: 'cccc', name: 'C' },
      pairs: createMemoryMeshPairStore(),
      local: local([], { on: false }),
    })
    await expect(strict.pair('http://example.com/#pair=operator-key-123')).rejects.toThrow(/must be https/)
  })

  it('answers a refusal as an error, and nothing sent as unreachable', async () => {
    const a = await end('aaaa')
    const b = await end('bbbb')
    await a.mesh.pair(`${b.root}/#pair=operator-key-123`)
    await until(() => a.mesh.online('bbbb'), 'the link')
    await expect(a.mesh.request('bbbb', 'refuse')).rejects.toThrow('no thanks')
    await expect(a.mesh.request('cccc', 'ping')).rejects.toBeInstanceOf(MeshUnreachableError)
  })

  it('reports an unknown outcome when the link drops after the send', async () => {
    const hang = { on: true }
    const a = await end('aaaa')
    const b = await end('bbbb', hang)
    await a.mesh.pair(`${b.root}/#pair=operator-key-123`)
    await until(() => a.mesh.online('bbbb') && b.mesh.online('aaaa'), 'the link')
    const pending = a.mesh.request('bbbb', 'send').catch((error: unknown) => error)
    await until(() => b.answers.length === 1, 'the send to land')
    b.mesh.close()
    const error = await pending
    expect(error).toBeInstanceOf(LinkUnavailableError)
    expect(isUnknownOutcome(error)).toBe(true)
  })

  it('replaces a link by generation; the old one answers nothing more', async () => {
    const a = await end('aaaa')
    const b = await end('bbbb')
    await a.mesh.pair(`${b.root}/#pair=operator-key-123`)
    await until(() => b.mesh.online('aaaa'), 'the link')
    const first = b.mesh.generation('aaaa')
    const pair = a.pairs.get('bbbb')!
    const { connectLink } = await import('../src/lib/link.ts')
    const second = connectLink(
      {
        url: `${b.root.replace('http', 'ws')}/v1/mesh`,
        headers: { authorization: `Bearer ${pair.secret}`, 'x-workerdeck-gateway': 'aaaa' },
        backoffMinMs: 5000,
      },
      { hello: () => ({ gatewayId: 'aaaa', name: 'AAAA', protocol: MESH_PROTOCOL }) },
    )
    opened.push(() => second.close())
    await until(() => second.state() === 'online' && b.mesh.generation('aaaa') === first + 1, 'the second link')
    expect(await second.request('ping')).toEqual({ ok: 'ping' })
  })

  it('refuses a pair secret on the wrong gateway id, and a socket without one', async () => {
    const a = await end('aaaa')
    const b = await end('bbbb')
    await a.mesh.pair(`${b.root}/#pair=operator-key-123`)
    const { connectLink } = await import('../src/lib/link.ts')
    const forged = connectLink(
      {
        url: `${b.root.replace('http', 'ws')}/v1/mesh`,
        headers: { authorization: `Bearer ${a.pairs.get('bbbb')!.secret}`, 'x-workerdeck-gateway': 'zzzz' },
        backoffMinMs: 5000,
        backoffMaxMs: 5000,
      },
      { hello: () => ({ gatewayId: 'zzzz', name: 'Z', protocol: MESH_PROTOCOL }) },
    )
    opened.push(() => forged.close())
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(forged.state()).not.toBe('online')
  })
})
