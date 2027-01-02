import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { Readable } from 'node:stream'
import { resolveBundledRipgrep } from '@workerdeck/core'
import {
  anyNewline,
  HOST_SEARCH_MAX_RESULTS,
  type HostSearchEvent,
  type HostSearchFile,
  type HostSearchLine,
  type HostSearchMatch,
  type HostSearchRequest,
} from '@workerdeck/protocol'

export type TextSearchQuery = Omit<HostSearchRequest, 'path'>

export type TextSearchLimits = { timeoutMs: number; outputChars: number; recordBytes: number }

type Submatch = { start: number; end: number }

type RgText = { text?: string; bytes?: string }

type RgMessage =
  | { type: 'begin'; data: { path: RgText } }
  | { type: 'match'; data: { path: RgText; lines: RgText; line_number: number | null; submatches: Submatch[] } }
  | { type: 'end'; data: { path: RgText } }
  | { type: string; data?: unknown }

const DEFAULT_LIMITS: TextSearchLimits = { timeoutMs: 30_000, outputChars: 16 * 1024 * 1024, recordBytes: 16 * 1024 * 1024 }
const PREVIEW_LEAD = 40
const PREVIEW_CHARS = 400
const STDERR_BYTES = 4096
const RUST_REGEX_META = /[\\.+*?()|[\]{}^$#&\-~]/g

export function resolveRipgrep(override?: string | false): string | undefined {
  if (override === false) {
    return undefined
  }
  if (override) {
    return override
  }
  const bundled = resolveBundledRipgrep()
  if (bundled) {
    return bundled
  }
  const name = process.platform === 'win32' ? 'rg.exe' : 'rg'
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) {
      continue
    }
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) {
        return candidate
      }
    } catch {}
  }
  return undefined
}

export function ripgrepArgs(query: TextSearchQuery): string[] {
  const multiline = query.query.includes('\n') || (query.isRegex === true && query.query.includes('\\n'))
  const args = ['--json', '--no-config', '--no-messages', '--hidden', '--no-ignore-parent', '--no-ignore-global']
  if (query.useIgnoreFiles === false) {
    args.push('--no-ignore')
  }
  args.push(query.matchCase ? '--case-sensitive' : '--ignore-case')
  if (query.wholeWord) {
    args.push('--word-regexp')
  }
  let pattern = query.query
  if (multiline) {
    args.push('--multiline')
    pattern = anyNewline(query.isRegex ? pattern : pattern.replace(RUST_REGEX_META, '\\$&'))
  } else if (!query.isRegex) {
    args.push('--fixed-strings')
  }
  if (query.isRegex) {
    args.push('--crlf', '--engine', 'auto')
  }
  for (const glob of query.includes ?? []) {
    args.push('--glob', glob)
  }
  for (const glob of query.excludes ?? []) {
    args.push('--glob', `!${glob}`)
  }
  args.push('--regexp', pattern, '--', '.')
  return args
}

export async function* searchText(
  rg: string,
  base: string,
  query: TextSearchQuery,
  signal: AbortSignal,
  limits: TextSearchLimits = DEFAULT_LIMITS,
): AsyncGenerator<HostSearchEvent> {
  if (signal.aborted) {
    return
  }
  const limit = Math.min(Math.max(1, query.maxResults ?? HOST_SEARCH_MAX_RESULTS), HOST_SEARCH_MAX_RESULTS)
  let child: ChildProcessByStdio<null, Readable, Readable>
  try {
    child = spawn(rg, ripgrepArgs(query), { cwd: base, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    yield { type: 'error', message: failureText('', -1) }
    return
  }
  const stop = (): void => {
    child.kill()
  }
  signal.addEventListener('abort', stop, { once: true })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(0, STDERR_BYTES)
  })
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(-1))
    child.once('close', (code) => resolve(code))
  })
  let files = 0
  let matches = 0
  let chars = 0
  let truncated = false
  let skipped = 0
  let skippedHere = false
  const timer = setTimeout(() => {
    truncated = true
    stop()
  }, limits.timeoutMs)
  let current: HostSearchFile | undefined
  try {
    for await (const raw of records(child.stdout, limits.recordBytes)) {
      if (signal.aborted) {
        return
      }
      if (raw === undefined) {
        truncated = true
        continue
      }
      let message: RgMessage
      try {
        message = JSON.parse(raw) as RgMessage
      } catch {
        continue
      }
      if (message.type === 'begin') {
        skippedHere = false
        const relative = relativeOf((message as Extract<RgMessage, { type: 'begin' }>).data.path)
        current = relative === undefined ? undefined : { type: 'file', path: join(base, relative), relative, lines: [] }
        continue
      }
      if (message.type === 'match') {
        const data = (message as Extract<RgMessage, { type: 'match' }>).data
        if (!current || data.lines.text === undefined) {
          skipped += skippedHere ? 0 : 1
          skippedHere = true
          continue
        }
        const line = searchLine(data.lines, data.line_number, data.submatches, limit - matches)
        if (line) {
          current.lines.push(line)
          matches += line.matches.length
          chars += line.matches.reduce((sum, match) => sum + match.text.length, line.text.length)
        }
        if (matches >= limit || chars >= limits.outputChars) {
          truncated = true
          yield current
          files++
          current = undefined
          child.kill()
          break
        }
        continue
      }
      if (message.type === 'end' && current) {
        if (current.lines.length > 0) {
          yield current
          files++
        }
        current = undefined
      }
    }
    const code = await exited
    if (truncated && current && current.lines.length > 0 && !signal.aborted) {
      yield current
      files++
    }
    if (signal.aborted) {
      return
    }
    // --no-messages keeps unreadable files out of stderr, so exit 2 without text is a search that ran.
    if (!truncated && matches === 0 && (code === -1 || (code === 2 && stderr.trim() !== ''))) {
      yield { type: 'error', message: failureText(stderr, code) }
      return
    }
    yield { type: 'done', files, matches, truncated, ...(skipped > 0 ? { skipped } : {}) }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    if (child.exitCode === null) {
      child.kill()
    }
  }
}

// readline would buffer one minified line whole, and a large enough one throws outside the request. Yields undefined for a skipped record.
async function* records(stream: Readable, maxBytes: number): AsyncGenerator<string | undefined> {
  let held: Buffer[] = []
  let size = 0
  let skipping = false
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let from = 0
    while (from < chunk.length) {
      const newline = chunk.indexOf(10, from)
      const part = chunk.subarray(from, newline === -1 ? chunk.length : newline)
      from += part.length + 1
      if (!skipping) {
        held.push(part)
        size += part.length
      }
      if (size > maxBytes) {
        skipping = true
        held = []
        size = 0
      }
      if (newline === -1) {
        continue
      }
      yield skipping ? undefined : Buffer.concat(held).toString('utf8')
      held = []
      size = 0
      skipping = false
    }
  }
}

function relativeOf(path: RgText): string | undefined {
  if (path.text === undefined) {
    return undefined
  }
  return path.text.startsWith('./') ? path.text.slice(2) : path.text
}

function searchLine(lines: RgText, lineNumber: number | null, submatches: Submatch[], room: number): HostSearchLine | undefined {
  if (lines.text === undefined || lineNumber === null || submatches.length === 0 || room <= 0) {
    return undefined
  }
  const bytes = Buffer.from(lines.text, 'utf8')
  const first = lineNumber - 1
  const at = { offset: 0, line: first, column: 0 }
  const advance = (offset: number): string => {
    const text = bytes.subarray(at.offset, offset).toString('utf8')
    const lastBreak = text.lastIndexOf('\n')
    at.line += lastBreak === -1 ? 0 : text.split('\n').length - 1
    at.column = lastBreak === -1 ? at.column + text.length : text.length - lastBreak - 1
    at.offset = offset
    return text
  }
  const matches: HostSearchMatch[] = submatches.slice(0, room).map(({ start, end: to }) => {
    // An editor has no position between the two halves of a line end.
    const end = to - start > 1 && bytes[to - 1] === 13 && bytes[to] === 10 ? to - 1 : to
    advance(start)
    const { line, column } = at
    const text = advance(end)
    return { line, column, endLine: at.line, endColumn: at.column, text }
  })
  const firstLine = lines.text.split('\n', 1)[0]!.replace(/\r$/, '')
  const anchor = matches[0]!.line === first ? matches[0]!.column : 0
  let start = Math.max(0, anchor - PREVIEW_LEAD)
  if (start > 0 && isLowSurrogate(firstLine.charCodeAt(start))) {
    start--
  }
  let end = Math.min(firstLine.length, start + PREVIEW_CHARS)
  if (end < firstLine.length && isLowSurrogate(firstLine.charCodeAt(end))) {
    end++
  }
  return { line: first, start, text: firstLine.slice(start, end), matches }
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function failureText(stderr: string, code: number | null): string {
  const text = stderr.replace(/^rg: /gm, '').trim()
  if (text) {
    return text
  }
  return code === -1 ? 'ripgrep could not be started' : 'search failed'
}
