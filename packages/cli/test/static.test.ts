import { mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, get, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { contentTypeFor, dashboardCsp, looksLikeAsset, resolveWithinRoot, serveFile } from '../src/lib/static.ts'

describe('resolveWithinRoot', () => {
  const root = '/srv/web'

  it('resolves ordinary asset paths', () => {
    expect(resolveWithinRoot(root, '/assets/index-abc123.js')).toBe(resolve('/srv/web/assets/index-abc123.js'))
  })

  it('refuses to escape the root', () => {
    expect(resolveWithinRoot(root, '/../../etc/passwd')).toBeNull()
    expect(resolveWithinRoot(root, '/assets/../../../etc/passwd')).toBeNull()
  })

  it('refuses an escape hidden in percent-encoding', () => {
    expect(resolveWithinRoot(root, '/%2e%2e/%2e%2e/etc/passwd')).toBeNull()
  })

  it('allows traversal that stays inside the root', () => {
    expect(resolveWithinRoot(root, '/assets/../index.html')).toBe(resolve('/srv/web/index.html'))
  })

  it('refuses malformed encoding and NUL bytes rather than guessing', () => {
    expect(resolveWithinRoot(root, '/%zz')).toBeNull()
    expect(resolveWithinRoot(root, '/a%00.js')).toBeNull()
  })

  it('does not treat a sibling directory with the same prefix as inside', () => {
    expect(resolveWithinRoot('/srv/web', '/../web-secrets/key.txt')).toBeNull()
  })
})

describe('looksLikeAsset', () => {
  it('is true for known static extensions', () => {
    for (const p of ['/assets/a-1.js', '/favicon.svg', '/x.woff2', '/g.wasm', '/index.html']) {
      expect(looksLikeAsset(p)).toBe(true)
    }
  })

  it('is false for app routes, which must fall through to the entry document', () => {
    for (const p of ['/', '/sessions', '/settings/profiles']) {
      expect(looksLikeAsset(p)).toBe(false)
    }
  })

  it('is false for an unknown extension, so it is served as a document not a download', () => {
    expect(looksLikeAsset('/report.pdf')).toBe(false)
  })
})

describe('contentTypeFor', () => {
  it('maps the types the dashboard actually ships', () => {
    expect(contentTypeFor('/a.js')).toMatch(/text\/javascript/)
    expect(contentTypeFor('/a.css')).toMatch(/text\/css/)
    expect(contentTypeFor('/a.woff2')).toBe('font/woff2')
    expect(contentTypeFor('/a.wasm')).toBe('application/wasm')
  })

  it('falls back to octet-stream rather than guessing', () => {
    expect(contentTypeFor('/a.xyz')).toBe('application/octet-stream')
    expect(contentTypeFor('/noext')).toBe('application/octet-stream')
  })
})

describe('dashboardCsp', () => {
  it('admits exactly the inline scripts served, by hash, and never frames or beacons', () => {
    const csp = dashboardCsp('<script>boot()</script><script type="module" src="/assets/a.js"></script>')
    expect(csp).toContain("'sha256-")
    expect(csp.match(/'sha256-/g)).toHaveLength(1)
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toMatch(/img-src 'self' data: blob:/)
    expect(csp).not.toMatch(/img-src[^;]*https:/)
    expect(csp).not.toContain("'unsafe-eval'")
  })
})

describe('serveFile compression', () => {
  async function fetchAsset(path: string, headers: Record<string, string>): Promise<{ headers: IncomingHttpHeaders; bytes: Buffer }> {
    const server = createServer((req, res) => {
      void serveFile(req, res, path, { immutable: true })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo
    try {
      return await new Promise((done, reject) => {
        get({ port, host: '127.0.0.1', headers }, (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => done({ headers: res.headers, bytes: Buffer.concat(chunks) }))
        }).on('error', reject)
      })
    } finally {
      await new Promise((done) => server.close(done))
    }
  }

  it('serves a text asset brotli-encoded, and the same bytes again from the cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wd-static-'))
    const file = join(dir, 'app.js')
    const source = 'export const line = "a dashboard bundle line"\n'.repeat(500)
    await writeFile(file, source)

    const first = await fetchAsset(file, { 'accept-encoding': 'gzip, br' })
    expect(first.headers['content-encoding']).toBe('br')
    expect(first.headers.vary).toBe('accept-encoding')
    expect(Number(first.headers['content-length'])).toBe(first.bytes.length)
    expect(brotliDecompressSync(first.bytes).toString('utf8')).toBe(source)

    const again = await fetchAsset(file, { 'accept-encoding': 'br' })
    expect(again.bytes.equals(first.bytes)).toBe(true)

    const plain = await fetchAsset(file, {})
    expect(plain.headers['content-encoding']).toBeUndefined()
    expect(plain.bytes.toString('utf8')).toBe(source)
  })

  it('leaves binary assets alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wd-static-'))
    const file = join(dir, 'font.woff2')
    await writeFile(file, Buffer.alloc(4096, 7))
    const { headers } = await fetchAsset(file, { 'accept-encoding': 'br' })
    expect(headers['content-encoding']).toBeUndefined()
    expect(headers.vary).toBeUndefined()
  })
})
