import type { IncomingMessage } from 'node:http'
import { promisify } from 'node:util'
import { brotliCompress, brotliCompressSync, constants, gzip, gzipSync } from 'node:zlib'

export type ContentEncoding = 'br' | 'gzip'

// Below this a body fits in one TCP segment anyway, and the encoding header costs more than it saves.
export const COMPRESS_MIN_BYTES = 1024

const COMPRESSIBLE_RE = /^(text\/|application\/(json|javascript|xml|wasm|manifest\+json)|image\/svg\+xml)/i

export function isCompressible(contentType: string): boolean {
  return COMPRESSIBLE_RE.test(contentType)
}

export function negotiateEncoding(req: IncomingMessage | undefined): ContentEncoding | undefined {
  const header = req?.headers['accept-encoding']
  if (typeof header !== 'string' || header === '') {
    return undefined
  }
  const accepted = new Set<string>()
  for (const entry of header.split(',')) {
    const [name, ...params] = entry.trim().toLowerCase().split(';')
    const q = params.map((param) => param.trim()).find((param) => param.startsWith('q='))
    if (name && (q === undefined || Number(q.slice(2)) > 0)) {
      accepted.add(name)
    }
  }
  if (accepted.has('br')) {
    return 'br'
  }
  return accepted.has('gzip') ? 'gzip' : undefined
}

// Synchronous on purpose: the callers answer inline, and at these settings a megabyte of JSON costs a few milliseconds.
export function compressSync(body: Buffer, encoding: ContentEncoding): Buffer {
  return encoding === 'br'
    ? brotliCompressSync(body, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 4,
          [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
          [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
        },
      })
    : gzipSync(body, { level: 6 })
}

const brotliAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

// For bodies that are compressed once and then served many times, such as the dashboard's static assets.
export function compressOnce(body: Buffer, encoding: ContentEncoding): Promise<Buffer> {
  return encoding === 'br'
    ? brotliAsync(body, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 9,
          [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
          [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
        },
      })
    : gzipAsync(body, { level: 9 })
}

export function appendVary(existing: string | number | string[] | undefined, value: string): string {
  const current = existing === undefined ? '' : String(existing)
  const names = current
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
  if (names.some((name) => name.toLowerCase() === value.toLowerCase() || name === '*')) {
    return names.join(', ')
  }
  return [...names, value].join(', ')
}
