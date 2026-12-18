import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  claudeSessionMessages,
  findClaudeTranscript,
  resolveClaudeSdkEntry,
  tailGoalStatuses,
  type GoalStatus,
  type GoalStatusFn,
  type HistoryFn,
} from '@workerdeck/core'

export type ClaudeHistoryCacheOptions = {
  dir: string
  read?: HistoryFn
  tailGoals?: (path: string) => Promise<GoalStatus[] | undefined>
  sdkVersion?: string
  maxEntryBytes?: number
  maxTotalBytes?: number
  onError?: (error: unknown, op: 'read' | 'write' | 'evict') => void
}

export type ClaudeHistoryCache = {
  history(configDir: string, read?: HistoryFn): HistoryFn
  goalStatuses: GoalStatusFn
  settled(): Promise<void>
}

type Messages = Awaited<ReturnType<HistoryFn>>
type FileKey = { path: string; size: number; mtimeMs: number }
type MessagesEntry = FileKey & { v: number; sdk: string; dir: string | null; messages: Messages }
type GoalsEntry = FileKey & { v: number; goals: GoalStatus[] }

const FORMAT = 1
const DEFAULT_MAX_ENTRY_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024 * 1024
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

// Keyed by the transcript's identity and the SDK's version, never extended: the SDK resolves the chain by parentUuid,
// so a tail parse is not equivalent to a full read.
export function createClaudeHistoryCache(options: ClaudeHistoryCacheOptions): ClaudeHistoryCache {
  const read = options.read ?? claudeSessionMessages
  const tailGoals = options.tailGoals ?? tailGoalStatuses
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES
  const sdk = options.sdkVersion ?? claudeSdkVersion()
  const pending = new Set<Promise<void>>()

  function report(error: unknown, op: 'read' | 'write' | 'evict'): void {
    options.onError?.(error, op)
  }

  function background(job: () => Promise<void>): void {
    const run = new Promise<void>((resolve) => setImmediate(resolve)).then(job).catch((error: unknown) => report(error, 'write'))
    pending.add(run)
    void run.finally(() => pending.delete(run))
  }

  async function load<T extends FileKey & { v: number }>(file: string, matches: (entry: T) => boolean): Promise<T | undefined> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      return undefined
    }
    try {
      const entry = JSON.parse(text) as T
      if (entry?.v !== FORMAT || !matches(entry)) {
        return undefined
      }
      const now = new Date()
      void utimes(file, now, now).catch(() => {})
      return entry
    } catch (error) {
      report(error, 'read')
      return undefined
    }
  }

  async function store(file: string, entry: unknown): Promise<void> {
    const text = JSON.stringify(entry)
    if (Buffer.byteLength(text) > maxEntryBytes) {
      return
    }
    await mkdir(options.dir, { recursive: true, mode: 0o700 })
    const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await writeFile(temp, text, { mode: 0o600 })
      await rename(temp, file)
    } catch (error) {
      await unlink(temp).catch(() => {})
      throw error
    }
    await evict().catch((error: unknown) => report(error, 'evict'))
  }

  async function evict(): Promise<void> {
    const names = (await readdir(options.dir)).filter((name) => name.endsWith('.json'))
    const files: Array<{ path: string; size: number; at: number }> = []
    for (const name of names) {
      const path = join(options.dir, name)
      const info = await stat(path).catch(() => undefined)
      if (info) {
        files.push({ path, size: info.size, at: info.mtimeMs })
      }
    }
    let total = files.reduce((sum, file) => sum + file.size, 0)
    files.sort((a, b) => a.at - b.at)
    for (const file of files) {
      if (total <= maxTotalBytes) {
        break
      }
      await unlink(file.path).catch(() => {})
      total -= file.size
    }
  }

  return {
    history(configDir, readFor = read) {
      return async (sdkSessionId, readOptions) => {
        const key = SAFE_ID.test(sdkSessionId) ? await transcriptKey(sdkSessionId, configDir) : undefined
        if (!key) {
          return readFor(sdkSessionId, readOptions)
        }
        const dir = readOptions.dir ?? null
        const file = join(options.dir, `${sdkSessionId}.messages.json`)
        const hit = await load<MessagesEntry>(file, (entry) => entry.sdk === sdk && entry.dir === dir && sameFile(entry, key))
        if (hit && Array.isArray(hit.messages)) {
          return hit.messages
        }
        const messages = await readFor(sdkSessionId, readOptions)
        if (Array.isArray(messages) && messages.length > 0) {
          background(() => store(file, { v: FORMAT, sdk, dir, ...key, messages } satisfies MessagesEntry))
        }
        return messages
      }
    },
    async goalStatuses(sdkSessionId, goalOptions) {
      const key = await transcriptKey(sdkSessionId, goalOptions.configDir)
      if (!key) {
        return undefined
      }
      if (!SAFE_ID.test(sdkSessionId)) {
        return tailGoals(key.path)
      }
      const file = join(options.dir, `${sdkSessionId}.goals.json`)
      const hit = await load<GoalsEntry>(file, (entry) => sameFile(entry, key))
      if (hit && Array.isArray(hit.goals)) {
        return hit.goals
      }
      const goals = await tailGoals(key.path)
      if (goals !== undefined) {
        background(() => store(file, { v: FORMAT, ...key, goals } satisfies GoalsEntry))
      }
      return goals
    },
    async settled() {
      while (pending.size > 0) {
        await Promise.all(pending)
      }
    },
  }
}

async function transcriptKey(sdkSessionId: string, configDir: string): Promise<FileKey | undefined> {
  const path = await findClaudeTranscript(sdkSessionId, configDir)
  if (path === undefined) {
    return undefined
  }
  try {
    const info = await stat(path)
    return { path, size: info.size, mtimeMs: info.mtimeMs }
  } catch {
    return undefined
  }
}

function sameFile(entry: FileKey, key: FileKey): boolean {
  return entry.path === key.path && entry.size === key.size && entry.mtimeMs === key.mtimeMs
}

function claudeSdkVersion(): string {
  const entry = resolveClaudeSdkEntry()
  if (!entry) {
    return 'unknown'
  }
  try {
    return (JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8')) as { version?: string }).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
