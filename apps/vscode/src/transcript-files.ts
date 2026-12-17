import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TranscriptToHost, TranscriptToWebview } from './bridge-protocol.ts'

const SUFFIX = '.transcript.json'
// The react package's `PERSISTED_TRANSCRIPTS`, restated: the extension host must not bundle React.
const PERSISTED_TRANSCRIPTS = 16

let dir: string | undefined
let queue: Promise<unknown> = Promise.resolve()

export function isTranscriptMessage(msg: { kind: string }): msg is TranscriptToHost {
  return msg.kind.startsWith('wd-transcript-')
}

export function setTranscriptDir(path: string): void {
  dir = path
}

function file(root: string, key: string): string {
  return join(root, createHash('sha256').update(key).digest('hex').slice(0, 32) + SUFFIX)
}

// One queue for every webview: a write, its prune and a later read of the same key never interleave.
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task)
  queue = next.catch(() => {})
  return next
}

async function write(root: string, key: string, value: string): Promise<void> {
  await mkdir(root, { recursive: true })
  const path = file(root, key)
  const partial = `${path}.partial`
  await writeFile(partial, value, { mode: 0o600 })
  await rename(partial, path)
  await prune(root)
}

async function prune(root: string): Promise<void> {
  const names = (await readdir(root)).filter((name) => name.endsWith(SUFFIX))
  if (names.length <= PERSISTED_TRANSCRIPTS) {
    return
  }
  const dated = await Promise.all(names.map(async (name) => ({ name, mtime: (await stat(join(root, name))).mtimeMs })))
  dated.sort((a, b) => b.mtime - a.mtime)
  await Promise.all(dated.slice(PERSISTED_TRANSCRIPTS).map(({ name }) => rm(join(root, name), { force: true })))
}

async function clear(root: string): Promise<void> {
  const names = (await readdir(root).catch(() => [])).filter((name) => name.endsWith(SUFFIX))
  await Promise.all(names.map((name) => rm(join(root, name), { force: true })))
}

export async function handleTranscriptMessage(msg: TranscriptToHost, post: (msg: TranscriptToWebview) => void): Promise<void> {
  const root = dir
  try {
    if (!root) {
      throw new Error('no transcript directory')
    }
    switch (msg.kind) {
      case 'wd-transcript-read': {
        const value = await serial(() => readFile(file(root, msg.key), 'utf8').catch(() => undefined))
        post({ kind: 'wd-transcript-done', id: msg.id, ...(value === undefined ? {} : { value }) })
        return
      }
      case 'wd-transcript-write': {
        await serial(() => write(root, msg.key, msg.value))
        break
      }
      case 'wd-transcript-remove': {
        await serial(() => rm(file(root, msg.key), { force: true }))
        break
      }
      case 'wd-transcript-clear': {
        await serial(() => clear(root))
        break
      }
    }
    post({ kind: 'wd-transcript-done', id: msg.id })
  } catch (error) {
    post({ kind: 'wd-transcript-done', id: msg.id, error: error instanceof Error ? error.message : String(error) })
  }
}
