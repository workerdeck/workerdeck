import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, sep } from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

// Serves widget pages to the frames in the session view, which take none of VS Code's own addresses. The random first
// part of every path is what keeps other local programs and web pages out.
export class WidgetServer {
  readonly #token = randomBytes(24).toString('hex')
  readonly #external: (url: string) => Promise<string>
  readonly #folders = new Map<string, string>()
  readonly #pages = new Map<string, string>()
  #server: Server | undefined
  #base: Promise<string> | undefined
  #next = 1
  #disposed = false

  constructor(external: (url: string) => Promise<string> = async (url) => url) {
    this.#external = external
  }

  // The address everything is served under, without a slash at the end. A failed start is tried again on the next call.
  base(): Promise<string> {
    this.#base ??= this.#start().catch((error: unknown) => {
      this.#base = undefined
      throw error
    })
    return this.#base
  }

  folder(dir: string): string {
    const name = `d${this.#next++}`
    this.#folders.set(name, dir)
    return name
  }

  page(html: string): string {
    const name = `p${this.#next++}`
    this.#pages.set(name, html)
    return name
  }

  remove(name: string): void {
    this.#folders.delete(name)
    this.#pages.delete(name)
  }

  dispose(): void {
    this.#disposed = true
    this.#server?.close()
    this.#server?.closeAllConnections()
  }

  async #start(): Promise<string> {
    const server = createServer((req, res) => {
      this.#serve(req, res).catch(() => refuse(res, 500))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    this.#server = server
    if (this.#disposed) {
      this.dispose()
      throw new Error('The window is closing.')
    }
    const external = await this.#external(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`).catch((error: unknown) => {
      server.close()
      throw error
    })
    return `${external.replace(/\/$/, '')}/${this.#token}`
  }

  async #serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      refuse(res, 405)
      return
    }
    const [, token, name, ...rest] = new URL(req.url ?? '/', 'http://internal').pathname.split('/')
    if (token !== this.#token || name === undefined) {
      refuse(res, 404)
      return
    }
    const html = this.#pages.get(name)
    if (html !== undefined) {
      res.writeHead(200, { ...headers('.html'), 'content-length': Buffer.byteLength(html) }).end(html)
      return
    }
    const dir = this.#folders.get(name)
    const path = dir && inside(dir, rest)
    const found = path ? await stat(path).catch(() => undefined) : undefined
    if (!path || !found?.isFile()) {
      refuse(res, 404)
      return
    }
    sendFile(req, res, path, found.size)
  }
}

function headers(extension: string): Record<string, string> {
  return {
    'content-type': TYPES[extension] ?? 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
    'referrer-policy': 'no-referrer',
  }
}

function refuse(res: ServerResponse, status: number): void {
  if (!res.headersSent) {
    res.writeHead(status)
  }
  res.end()
}

function inside(dir: string, parts: readonly string[]): string | undefined {
  try {
    const path = join(dir, ...parts.map(decodeURIComponent))
    return path.startsWith(dir + sep) && !path.includes('\0') ? path : undefined
  } catch {
    return undefined
  }
}

// Ranges because a video plays and seeks only with them.
function sendFile(req: IncomingMessage, res: ServerResponse, path: string, size: number): void {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (range && start > end) {
    res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
    return
  }
  res.writeHead(range ? 206 : 200, {
    ...headers(extname(path).toLowerCase()),
    'accept-ranges': 'bytes',
    'content-length': end - start + 1,
    ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
  })
  if (req.method === 'HEAD' || size === 0) {
    res.end()
    return
  }
  const stream = createReadStream(path, { start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}
