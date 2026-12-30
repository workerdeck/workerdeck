import { resolvePosix } from './paths.ts'

export type PathKind = 'file' | 'dir'

export type NearbyText = { before: string; after: string }

export type LocatedPath = { path: string; kind: PathKind }

export type LocateRequest = {
  path: string
  // Tried in order: the session's cwd first, then the project folder.
  bases: readonly (string | undefined)[]
  home?: string
  near?: NearbyText
}

export type PathLookup = {
  kind: (path: string) => Promise<PathKind | undefined>
  dirs: (path: string) => Promise<readonly string[]>
  find: (base: string, suffix: string) => Promise<readonly string[]>
}

export const NEARBY_CHARS = 300

const MAX_NEARBY = 24
const LOCATE_MS = 6_000
const TOKEN = /[^\s'"`()[\]{}<>|,;]+/g
const HOME = /^\/(?:Users|home)\/[^/]+(?=\/|$)/

// Timers exist in every runtime this package serves, but it compiles without a DOM or Node lib.
declare function setTimeout(run: () => void, ms: number): unknown
declare function clearTimeout(timer: unknown): void

export async function locatePath(request: LocateRequest, unbounded: PathLookup): Promise<LocatedPath[]> {
  const bases = unique(request.bases.map((base) => (base ? resolvePosix(base, undefined) : undefined)))
  const home = request.home ?? HOME.exec(bases[0] ?? '')?.[0]
  const spellings = unique([request.path, decoded(request.path)]).map((path) => expandHome(path, home))
  const folderOnly = request.path.endsWith('/')
  const lookup = withDeadline(unbounded, Date.now() + LOCATE_MS)
  const tried = new Set<string>()

  const probe = async (path: string | undefined): Promise<LocatedPath | undefined> => {
    if (!path || tried.has(path)) {
      return undefined
    }
    tried.add(path)
    const kind = await lookup.kind(path)
    return kind && (kind === 'dir' || !folderOnly) ? { path, kind } : undefined
  }

  for (const spelling of spellings) {
    const hit = await probe(resolvePosix(spelling, bases[0]))
    if (hit) {
      return [hit]
    }
  }
  // An absolute path outside the project means exactly that path: a namesake inside the project would be the wrong file.
  if (spellings.some((spelling) => spelling.startsWith('/') && !bases.some((base) => isInside(spelling, base)))) {
    return []
  }
  for (const spelling of spellings) {
    for (const base of bases) {
      const hit = await probe(resolvePosix(relativeTo(spelling, bases), base))
      if (hit) {
        return [hit]
      }
    }
  }

  const wanted = spellings.map((spelling) => relativeTo(spelling, bases)).filter((path) => path !== '')
  const folders = await nearbyFolders(request.near, bases, home, lookup)
  const nearby: LocatedPath[] = []
  for (const folder of folders) {
    for (const path of wanted) {
      const hit = await probe(resolvePosix(path, folder))
      if (hit) {
        nearby.push(hit)
      }
    }
  }
  if (nearby.length > 0) {
    return nearby
  }

  if (folderOnly) {
    return []
  }

  // A project folder usually holds the cwd, so the widest base alone covers both.
  const searched = bases.filter((base) => !bases.some((other) => other !== base && isInside(base, other)))
  const found = new Set<string>()
  for (const path of wanted) {
    const suffix = path.replace(/^(?:\.\.?\/)+/, '').replace(/\/+$/, '')
    if (suffix === '' || suffix.startsWith('~')) {
      continue
    }
    for (const base of searched) {
      for (const match of await lookup.find(base, suffix)) {
        if (match.endsWith(`/${suffix}`)) {
          found.add(match)
        }
      }
    }
  }
  return [...found].sort((a, b) => a.length - b.length || a.localeCompare(b)).map((path) => ({ path, kind: 'file' }))
}

function withDeadline(lookup: PathLookup, deadline: number): PathLookup {
  const bounded = async <T>(start: () => Promise<T>, late: T): Promise<T> => {
    const left = deadline - Date.now()
    if (left <= 0) {
      return late
    }
    let timer: unknown
    const expiry = new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(late), left)
    })
    try {
      return await Promise.race([start(), expiry])
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    kind: (path) => bounded(() => lookup.kind(path), undefined),
    dirs: (path) => bounded(() => lookup.dirs(path), []),
    find: (base, suffix) => bounded(() => lookup.find(base, suffix), []),
  }
}

async function nearbyFolders(
  near: NearbyText | undefined,
  bases: readonly string[],
  home: string | undefined,
  lookup: PathLookup,
): Promise<string[]> {
  const tokens = near ? nearbyTokens(near) : []
  if (tokens.length === 0) {
    return []
  }
  const known = new Map<string, Set<string>>()
  for (const base of bases) {
    known.set(base, new Set(await lookup.dirs(base)))
  }
  const folders = new Set<string>()
  for (const token of tokens) {
    const path = expandHome(token, home)
    for (const folder of withAncestors(path)) {
      if (folder.startsWith('/')) {
        if (folder === path || bases.some((base) => isInside(folder, base))) {
          folders.add(folder)
        }
        continue
      }
      for (const base of bases) {
        const resolved = resolvePosix(folder, base)
        if (resolved && known.get(base)?.has(folder.split('/', 1)[0]!)) {
          folders.add(resolved)
        }
      }
    }
  }
  return [...folders].slice(0, MAX_NEARBY)
}

function nearbyTokens({ before, after }: NearbyText): string[] {
  const placed = [
    ...[...before.slice(-NEARBY_CHARS).matchAll(TOKEN)].map((m) => ({
      text: m[0],
      distance: Math.min(before.length, NEARBY_CHARS) - m.index - m[0].length,
    })),
    ...[...after.slice(0, NEARBY_CHARS).matchAll(TOKEN)].map((m) => ({ text: m[0], distance: m.index })),
  ]
  placed.sort((a, b) => a.distance - b.distance)
  return unique(
    placed.map(({ text }) =>
      text
        .replace(/^@/, '')
        .replace(/^\.\//, '')
        .replace(/(?::\d+)*[.:!?/]*$/, ''),
    ),
  )
}

function withAncestors(path: string): string[] {
  const out: string[] = []
  for (let at = path; at !== ''; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
    out.push(at)
  }
  return out
}

function relativeTo(path: string, bases: readonly string[]): string {
  const base = bases.find((candidate) => isInside(path, candidate))
  return (base ? path.slice(base.length) : path).replace(/^\/+/, '')
}

function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder === '/' ? folder : `${folder}/`)
}

function expandHome(path: string, home: string | undefined): string {
  return home && (path === '~' || path.startsWith('~/')) ? home + path.slice(1) : path
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

function unique(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== undefined && value !== ''))]
}
