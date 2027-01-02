export type HostSearchRequest = {
  path: string
  query: string
  isRegex?: boolean
  matchCase?: boolean
  wholeWord?: boolean
  includes?: string[]
  excludes?: string[]
  useIgnoreFiles?: boolean
  maxResults?: number
}

export type HostSearchRange = {
  line: number
  column: number
  endLine: number
  endColumn: number
}

export type HostSearchMatch = HostSearchRange & { text: string }

export type HostSearchLine = {
  line: number
  start: number
  text: string
  matches: HostSearchMatch[]
}

export type HostSearchFile = {
  type: 'file'
  path: string
  relative: string
  lines: HostSearchLine[]
}

export type HostSearchDone = {
  type: 'done'
  files: number
  matches: number
  truncated: boolean
  // Files with a match that is not UTF-8 text, which no event carries.
  skipped?: number
}

export type HostSearchFailure = {
  type: 'error'
  message: string
}

export type HostSearchEvent = HostSearchFile | HostSearchDone | HostSearchFailure

export type ReplaceOptions = {
  query: string
  replace: string
  isRegex?: boolean
  matchCase?: boolean
  preserveCase?: boolean
}

export const HOST_SEARCH_MAX_RESULTS = 20_000

export function searchGlobs(text: string, root?: string): string[] {
  const globs: string[] = []
  for (const raw of splitGlobList(text)) {
    let pattern = raw.replaceAll('\\', '/')
    if (root && pattern.startsWith('/')) {
      const base = root.endsWith('/') ? root : `${root}/`
      if (pattern === root || pattern === base.slice(0, -1)) {
        continue
      }
      if (!pattern.startsWith(base)) {
        continue
      }
      pattern = `./${pattern.slice(base.length)}`
    }
    pattern = pattern.replace(/\/+$/, '')
    if (pattern === '' || pattern === '.') {
      continue
    }
    const anchored = pattern.startsWith('./')
    // The slash anchors: a glob without one matches at any depth, and a leading `!` would negate it.
    const body = anchored ? `/${pattern.slice(2)}` : pattern.startsWith('**/') || pattern === '**' ? pattern : `**/${pattern}`
    for (const glob of [body, `${body}/**`]) {
      const tidy = glob.replaceAll('**/**', '**')
      if (!globs.includes(tidy)) {
        globs.push(tidy)
      }
    }
  }
  return globs
}

export function escapeGlob(path: string): string {
  return path.replace(/[[\]{}*?,]/g, '[$&]')
}

function splitGlobList(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  let classEnd = -1
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    if (char === '[' && i > classEnd) {
      classEnd = text.indexOf(']', i + 2)
    }
    if (i <= classEnd) {
      current += char
      continue
    }
    if (char === '{') {
      depth++
    } else if (char === '}' && depth > 0) {
      depth--
    }
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter((part) => part !== '')
}

export function isMultilineSearch(search: Pick<HostSearchRequest, 'query' | 'isRegex'>): boolean {
  return search.query.includes('\n') || (search.isRegex === true && search.query.includes('\\n'))
}

// Lets a newline in a pattern match a Windows line end too.
export function anyNewline(pattern: string): string {
  let out = ''
  // ripgrep nests classes (`[[:space:]\n]`), and a group written inside one would add its own characters to it.
  let depth = 0
  let afterReturn = false
  for (let i = 0; i < pattern.length; i++) {
    const token = pattern[i] === '\\' && i + 1 < pattern.length ? pattern.slice(i, ++i + 1) : pattern[i]!
    if (depth === 0 && (token === '\\n' || token === '\n')) {
      out += afterReturn ? token : '(?:\\r?\\n)'
      afterReturn = false
      continue
    }
    afterReturn = token === '\\r' || token === '\r' || (afterReturn && token === '?')
    out += token
    if (token === ']' && depth > 0) {
      depth--
    } else if (token === '[') {
      depth++
      const head = /^\^?\]?/.exec(pattern.slice(i + 1))![0]
      out += head
      i += head.length
    }
  }
  return out
}

// `around` is the text ripgrep matched in: the line, or the whole document for a multiline search. Undefined when the
// replacement names a group whose text is not certain, because a skipped match is fine and wrong text in a file is not.
export function replacementFor(matched: string, options: ReplaceOptions, around?: { text: string; index: number }): string | undefined {
  const value = options.isRegex ? expandReplacePattern(options.replace, matched, groupsOf(matched, options, around)) : options.replace
  return value !== undefined && options.preserveCase ? withCaseOf(matched, value) : value
}

function groupsOf(matched: string, options: ReplaceOptions, around?: { text: string; index: number }): RegExpExecArray | undefined {
  const pattern = anyNewline(options.query)
  if (
    groupsMayDiffer(pattern, around?.text ?? matched, options.matchCase !== true) ||
    (!around && /\(\?<?[=!]|\\[bB]|[$^]/.test(pattern))
  ) {
    return undefined
  }
  let regex: RegExp
  try {
    regex = new RegExp(around ? pattern : `^(?:${pattern})$`, options.matchCase ? 'muy' : 'imuy')
  } catch {
    return undefined
  }
  regex.lastIndex = around?.index ?? 0
  const found = regex.exec(around?.text ?? matched)
  return found?.[0] === matched ? found : undefined
}

type OpenGroup = { captures: boolean; look: boolean; behind: boolean; takesText: boolean; canBeEmpty: boolean }

const OPTIONAL = /^(?:[*?]|\{[0,])/
const ESCAPE = /^(?:x[\da-fA-F]{2}|u[\da-fA-F]{4}|u\{[^}]*\}|c[a-zA-Z]|[^])/u

let lastDiffer: { pattern: string; text: string; ignoreCase: boolean; differs: boolean } | undefined

// The matches of a file ask about the same text one after the other.
function groupsMayDiffer(pattern: string, text: string, ignoreCase: boolean): boolean {
  if (lastDiffer?.pattern !== pattern || lastDiffer.text !== text || lastDiffer.ignoreCase !== ignoreCase) {
    lastDiffer = { pattern, text, ignoreCase, differs: readsDifferently(pattern, text, ignoreCase) }
  }
  return lastDiffer.differs
}

// True when JavaScript could split the same match into other groups than ripgrep's engines do.
function readsDifferently(pattern: string, text: string, ignoreCase: boolean): boolean {
  const ascii = isAscii(text)
  if (/[\u2028\u2029]|\r(?!\n)/.test(text) || (ignoreCase && !isAscii(pattern))) {
    return true
  }
  const open: OpenGroup[] = []
  // A part that must take text makes its alternative safe to repeat.
  const addPart = (after: string): void => {
    const group = open.at(-1)
    if (group && !OPTIONAL.test(after)) {
      group.takesText = true
    }
  }
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const char = String.fromCodePoint(pattern.codePointAt(i)!)
    i += char.length - 1
    const rest = pattern.slice(i + 1)
    if (char === '\\') {
      if (/^[pPkKv1-9]/.test(rest) || (!ascii && /^[wWdDbBsS]/.test(rest))) {
        return true
      }
      const length = ESCAPE.exec(rest)?.[0].length ?? 0
      i += length
      if (!inClass && !/^[bB]/.test(rest)) {
        addPart(rest.slice(length))
      }
    } else if (inClass) {
      if (char === '[' || ('&-~'.includes(char) && rest[0] === char)) {
        return true
      }
      if (char === ']') {
        inClass = false
        addPart(rest)
      }
    } else if (char === '[') {
      if (/^\^?\]/.test(rest)) {
        return true
      }
      inClass = true
    } else if (char === '(') {
      if (/^\?[a-zA-Z-]/.test(rest)) {
        return true
      }
      const head = /^\?(?:<?[=!]|:|<[^>]*>)/.exec(rest)?.[0] ?? ''
      const look = /[=!]$/.test(head)
      open.push({ captures: head === '' || head.endsWith('>'), look, behind: look && head[1] === '<', takesText: false, canBeEmpty: false })
      i += head.length
    } else if (char === '|') {
      const group = open.at(-1)
      if (group) {
        group.canBeEmpty ||= !group.takesText
        group.takesText = false
      }
    } else if (char === ')') {
      const group = open.pop()
      if (!group) {
        return true
      }
      // JavaScript forgets inner groups on each repeat, reads a lookbehind from its end, and refuses an empty pass through
      // a repeated or optional group where ripgrep takes it.
      const canBeEmpty = group.canBeEmpty || !group.takesText
      if ((group.captures && (group.behind || /^[*+{]/.test(rest))) || (canBeEmpty && /^[*+?{]/.test(rest))) {
        return true
      }
      const parent = open.at(-1)
      if (parent && group.captures) {
        parent.captures = true
      }
      if (!group.look && !canBeEmpty) {
        addPart(rest)
      }
    } else if (char === '^' || char === '$') {
      if (text.includes('\r')) {
        return true
      }
    } else if (char === '{') {
      i += Math.max(0, rest.indexOf('}') + 1)
    } else if (!'*+?'.includes(char)) {
      addPart(rest)
    }
  }
  return false
}

function isAscii(text: string): boolean {
  // oxlint-disable-next-line no-control-regex
  return /^[\u0000-\u007f]*$/.test(text)
}

type CaseOp = 'upper' | 'lower'

function expandReplacePattern(pattern: string, matched: string, found: ArrayLike<string | undefined> | undefined): string | undefined {
  const groups = found ?? [matched]
  let out = ''
  let once: CaseOp | undefined
  let span: CaseOp | undefined
  function emit(text: string): void {
    for (const char of text) {
      let next = span === 'upper' ? char.toUpperCase() : span === 'lower' ? char.toLowerCase() : char
      if (once) {
        next = once === 'upper' ? char.toUpperCase() : char.toLowerCase()
        once = undefined
      }
      out += next
    }
  }
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!
    const next = pattern[i + 1]
    if (char === '\\' && next !== undefined) {
      i++
      if (next === 'n') {
        emit('\n')
      } else if (next === 't') {
        emit('\t')
      } else if (next === 'u') {
        once = 'upper'
      } else if (next === 'l') {
        once = 'lower'
      } else if (next === 'U') {
        span = 'upper'
      } else if (next === 'L') {
        span = 'lower'
      } else if (next === 'E') {
        span = undefined
      } else {
        emit(next === '\\' ? '\\' : `\\${next}`)
      }
      continue
    }
    if (char === '$' && next !== undefined) {
      if (next === '$') {
        i++
        emit('$')
        continue
      }
      if (next === '&') {
        i++
        emit(groups[0] ?? '')
        continue
      }
      const digits = /^\d{1,2}/.exec(pattern.slice(i + 1))?.[0]
      if (digits) {
        const index = digits.length === 2 && Number(digits) >= groups.length ? Number(digits[0]) : Number(digits)
        if (!found && index > 0) {
          return undefined
        }
        if (index < groups.length) {
          i += String(index).length
          emit(groups[index] ?? '')
          continue
        }
      }
    }
    emit(char)
  }
  return out
}

function withCaseOf(matched: string, value: string): string {
  if (matched === '' || value === '') {
    return value
  }
  const hyphens = splitsAlike(matched, value, '-')
  const underscores = splitsAlike(matched, value, '_')
  if (hyphens !== underscores) {
    const separator = hyphens ? '-' : '_'
    const from = matched.split(separator)
    return value
      .split(separator)
      .map((part, i) => withCaseOf(from[i]!, part))
      .join(separator)
  }
  if (matched.toUpperCase() === matched) {
    return value.toUpperCase()
  }
  if (matched.toLowerCase() === matched) {
    return value.toLowerCase()
  }
  const first = matched[0]!
  if (first.toLowerCase() !== first) {
    return value[0]!.toUpperCase() + value.slice(1)
  }
  if (first.toUpperCase() !== first) {
    return value[0]!.toLowerCase() + value.slice(1)
  }
  return value
}

function splitsAlike(matched: string, value: string, separator: string): boolean {
  return matched.includes(separator) && value.includes(separator) && matched.split(separator).length === value.split(separator).length
}
