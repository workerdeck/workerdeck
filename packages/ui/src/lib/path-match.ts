import type { NearbyText } from '@workerdeck/protocol'

// One path segment: no whitespace, no separator, none of the characters that bracket a path in
// prose. `:` is out because it introduces `:line`.
const SEG = '[^\\s:\'"`()\\[\\]{}<>|]+'

// The first segment of a relative path additionally cannot start with `@`: in an `@file` mention
// (`@_docs/BACKLOG.md`) the `@` is the mention's sigil, not part of the name.
const HEAD = '[^\\s:\'"`()\\[\\]{}<>|@,]+'

// The match must start at a token boundary, never consumed into the path: unanchored,
// `@_docs/BACKLOG.md` matched the suffix `/BACKLOG.md` and opened at the filesystem root.
const PATH_PATTERN = new RegExp(`(?:^|[\\s'"\`([{<@,])((?:(?:\\.\\.?)?(?:/${SEG})+|${HEAD}(?:/${SEG})+)/?|${HEAD}/)(?::(\\d+))?`, 'g')

const FILE_PATTERN = /^([\w.@-]+\.[A-Za-z0-9]{1,10})(?::(\d+))?$/

const TRAILING = /[.,;:!?)\]}'"`]+$/

const PUNCTUATION = /[,;:!?)\]}'"`]+$/

const DOT_SEGMENT = /\/\.\.[,;:!?)\]}'"`]*$/

const FILENAME = /\.[A-Za-z0-9]{1,10}$/

export type PathHit = { path: string; line?: number; near?: NearbyText }

export type PathMatch = PathHit & {
  // How much of the inspected text the path accounted for, the "mostly a path" test the hover makes.
  length: number
}

// With several paths in one element, `at` (an offset into the text) picks the one closest to it.
export function matchPath(text: string | null | undefined, inCode = false, at?: number): PathMatch | undefined {
  const source = text ?? ''
  let closest: PathMatch | undefined
  let distance = Infinity
  for (const match of source.matchAll(PATH_PATTERN)) {
    const hit = readMatch(match, inCode)
    const start = match.index + match[0].indexOf(match[1]!)
    const away = hit ? Math.max(start - (at ?? 0), (at ?? 0) - start - hit.length, 0) : Infinity
    if (away < distance) {
      closest = hit
      distance = away
    }
  }
  if (inCode && closest && at !== undefined && distance > 0) {
    const token = source.slice(source.slice(0, at).search(/\S*$/)).match(/^\S*/)![0]
    return matchFilename(token.replace(TRAILING, '')) ?? closest
  }
  return closest ?? (inCode ? matchFilename(source) : undefined)
}

function readMatch(match: RegExpExecArray, inCode: boolean): PathMatch | undefined {
  const written = match[1]!
  const path = written.replace(DOT_SEGMENT.test(written) ? PUNCTUATION : TRAILING, '')
  if (!path.includes('/')) {
    return undefined
  }
  const rooted = /^(?:\/|\.\.?\/|~\/)/.test(path)
  if (!rooted && !inCode && !FILENAME.test(path)) {
    return undefined
  }
  const line = match[2] ? Number(match[2]) : undefined
  return { path, line, length: path.length + (match[2] ? match[2].length + 1 : 0) }
}

function matchFilename(text: string): PathMatch | undefined {
  const hit = FILE_PATTERN.exec(text.trim())
  if (!hit) {
    return undefined
  }
  const line = hit[2] ? Number(hit[2]) : undefined
  return { path: hit[1]!, line, length: hit[0].length }
}
