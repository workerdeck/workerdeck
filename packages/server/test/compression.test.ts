import { createServer, get, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { negotiateEncoding, appendVary } from '../src/lib/compression.ts'
import { json } from '../src/lib/http.ts'

function fakeRequest(acceptEncoding?: string): Parameters<typeof negotiateEncoding>[0] {
  return { headers: acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding } } as Parameters<typeof negotiateEncoding>[0]
}

describe('negotiateEncoding', () => {
  it('prefers brotli, falls back to gzip, and honours q=0', () => {
    expect(negotiateEncoding(fakeRequest('gzip, deflate, br'))).toBe('br')
    expect(negotiateEncoding(fakeRequest('gzip, deflate'))).toBe('gzip')
    expect(negotiateEncoding(fakeRequest('br;q=0, gzip;q=0.5'))).toBe('gzip')
    expect(negotiateEncoding(fakeRequest('identity'))).toBeUndefined()
    expect(negotiateEncoding(fakeRequest())).toBeUndefined()
  })
})

describe('appendVary', () => {
  it('merges without duplicating', () => {
    expect(appendVary(undefined, 'accept-encoding')).toBe('accept-encoding')
    expect(appendVary('origin', 'accept-encoding')).toBe('origin, accept-encoding')
    expect(appendVary('Origin, Accept-Encoding', 'accept-encoding')).toBe('Origin, Accept-Encoding')
  })
})

describe('json', () => {
  let server: Server | undefined

  afterEach(async () => {
    await new Promise((resolve) => server?.close(resolve))
    server = undefined
  })

  async function request(body: unknown, acceptEncoding?: string): Promise<{ headers: IncomingHttpHeaders; bytes: Buffer }> {
    server = createServer((req, res) => {
      res.setHeader('vary', 'origin')
      json(res, 200, body)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return new Promise((resolve, reject) => {
      get({ port, host: '127.0.0.1', headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {} }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({ headers: res.headers, bytes: Buffer.concat(chunks) }))
      }).on('error', reject)
    })
  }

  const large = { items: Array.from({ length: 200 }, (_, index) => ({ index, text: 'a repeated tool result line' })) }

  it('brotli-encodes a large body for a client that accepts it', async () => {
    const { headers, bytes } = await request(large, 'gzip, br')
    expect(headers['content-encoding']).toBe('br')
    expect(headers.vary).toBe('origin, accept-encoding')
    expect(Number(headers['content-length'])).toBe(bytes.length)
    expect(JSON.parse(brotliDecompressSync(bytes).toString('utf8'))).toEqual(large)
    expect(bytes.length).toBeLessThan(JSON.stringify(large).length / 4)
  })

  it('gzip-encodes when brotli is not offered', async () => {
    const { headers, bytes } = await request(large, 'gzip')
    expect(headers['content-encoding']).toBe('gzip')
    expect(JSON.parse(gunzipSync(bytes).toString('utf8'))).toEqual(large)
  })

  it('sends identity without accept-encoding or below the threshold', async () => {
    const plain = await request(large)
    expect(plain.headers['content-encoding']).toBeUndefined()
    expect(JSON.parse(plain.bytes.toString('utf8'))).toEqual(large)
    const small = await request({ ok: true }, 'br')
    expect(small.headers['content-encoding']).toBeUndefined()
    expect(JSON.parse(small.bytes.toString('utf8'))).toEqual({ ok: true })
  })
})
