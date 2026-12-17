import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, resolve, sep } from 'node:path'
import {
  appendVary,
  COMPRESS_MIN_BYTES,
  compressOnce,
  compressSync,
  isCompressible,
  negotiateEncoding,
  type ContentEncoding,
} from '@workerdeck/server'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
}

export function contentTypeFor(pathname: string): string {
  const dot = pathname.lastIndexOf('.')
  if (dot < 0) {
    return 'application/octet-stream'
  }
  return CONTENT_TYPES[pathname.slice(dot).toLowerCase()] ?? 'application/octet-stream'
}

export function looksLikeAsset(pathname: string): boolean {
  const dot = pathname.lastIndexOf('.')
  if (dot < 0) {
    return false
  }
  return pathname.slice(dot).toLowerCase() in CONTENT_TYPES
}

export function resolveWithinRoot(root: string, pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0')) {
    return null
  }
  // Never normalise `decoded` first: that collapses an absolute pathname's leading `..` segments and rebases the
  // escape attempt inside the root, leaving the containment check below with nothing to catch.
  const candidate = resolve(join(root, decoded))
  const base = resolve(root)
  if (candidate !== base && !candidate.startsWith(base + sep)) {
    return null
  }
  return candidate
}

// Images stay on this origin (plus loopback gateways, which a page cannot exfiltrate to), so markdown in a transcript
// cannot beacon anywhere; `connect-src` stays open because the dashboard talks to other gateways by design. Inline
// scripts are admitted by hash, computed from the document actually served.
export function dashboardCsp(html: string): string {
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (match) => `'sha256-${createHash('sha256').update(match[1]!, 'utf8').digest('base64')}'`,
  )
  return [
    "default-src 'self'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...hashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: http://127.0.0.1:* http://localhost:*",
    "font-src 'self' data:",
    "connect-src 'self' http: https: ws: wss:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

function htmlHeaders(html: string): Record<string, string> {
  return {
    'content-security-policy': dashboardCsp(html),
    // The dashboard holds an ambient session cookie, so framing it elsewhere is only ever clickjacking.
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  }
}

export function sendHtml(req: IncomingMessage, res: ServerResponse, status: number, html: string, cache: string): void {
  const raw = Buffer.from(html, 'utf8')
  const encoding = raw.length >= COMPRESS_MIN_BYTES ? negotiateEncoding(req) : undefined
  const body = encoding ? compressSync(raw, encoding) : raw
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': body.byteLength,
    'cache-control': cache,
    vary: appendVary(res.getHeader('vary'), 'accept-encoding'),
    ...(encoding ? { 'content-encoding': encoding } : {}),
    ...htmlHeaders(html),
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}

type CompressedFile = { mtimeMs: number; size: number; encoded: Map<ContentEncoding, Promise<Buffer>> }

const COMPRESSED_CACHE_LIMIT = 256
const compressedFiles = new Map<string, CompressedFile>()

// A dashboard asset is compressed once per build and kept: the bundle is a few megabytes, served to every remote load.
function compressedFile(filePath: string, mtimeMs: number, size: number, encoding: ContentEncoding): Promise<Buffer> {
  let entry = compressedFiles.get(filePath)
  if (!entry || entry.mtimeMs !== mtimeMs || entry.size !== size) {
    if (compressedFiles.size >= COMPRESSED_CACHE_LIMIT) {
      compressedFiles.delete(compressedFiles.keys().next().value!)
    }
    entry = { mtimeMs, size, encoded: new Map() }
    compressedFiles.set(filePath, entry)
  }
  let encoded = entry.encoded.get(encoding)
  if (!encoded) {
    const owner = entry
    encoded = readFile(filePath).then((bytes) => compressOnce(bytes, encoding))
    encoded.catch(() => owner.encoded.delete(encoding))
    entry.encoded.set(encoding, encoded)
  }
  return encoded
}

export type ServeResult = 'served' | 'not-found' | 'method-not-allowed'

export async function serveFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  options: { immutable?: boolean } = {},
): Promise<ServeResult> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return 'method-not-allowed'
  }

  let size: number
  let mtimeMs: number
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return 'not-found'
    }
    size = info.size
    mtimeMs = info.mtimeMs
  } catch {
    return 'not-found'
  }

  const contentType = contentTypeFor(filePath)
  if (contentType.startsWith('text/html')) {
    const html = await readFile(filePath, 'utf8').catch(() => undefined)
    if (html === undefined) {
      return 'not-found'
    }
    sendHtml(req, res, 200, html, options.immutable ? 'public, max-age=31536000, immutable' : 'no-cache, must-revalidate')
    return 'served'
  }
  const cacheControl = options.immutable ? 'public, max-age=31536000, immutable' : 'no-cache, must-revalidate'
  const compressible = isCompressible(contentType)
  const encoding = compressible && size >= COMPRESS_MIN_BYTES ? negotiateEncoding(req) : undefined
  if (encoding) {
    const body = await compressedFile(filePath, mtimeMs, size, encoding).catch(() => undefined)
    if (body === undefined) {
      return 'not-found'
    }
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': body.length,
      'content-encoding': encoding,
      'cache-control': cacheControl,
      vary: appendVary(res.getHeader('vary'), 'accept-encoding'),
      'x-content-type-options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
    return 'served'
  }
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': size,
    'cache-control': cacheControl,
    ...(compressible ? { vary: appendVary(res.getHeader('vary'), 'accept-encoding') } : {}),
    'x-content-type-options': 'nosniff',
  })
  if (req.method === 'HEAD') {
    res.end()
    return 'served'
  }
  await new Promise<void>((resolvePromise) => {
    const stream = createReadStream(filePath)
    stream.on('error', () => {
      res.destroy()
      resolvePromise()
    })
    stream.on('end', () => resolvePromise())
    stream.pipe(res)
  })
  return 'served'
}
