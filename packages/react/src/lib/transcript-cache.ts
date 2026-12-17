import type { WorkerDeckClient } from '@workerdeck/client'
import type { TranscriptState } from './transcript.ts'

const MAX_ENTRIES = 5

export const PERSISTED_TRANSCRIPTS = 16
export const PERSISTED_MAX_CHARS = 8_000_000
export const PERSISTED_READ_WAIT_MS = 300

// Strings in, strings out: the store never sees a `TranscriptState`, so a backend can be a file, a row or a message.
export type TranscriptStore = {
  read(key: string): Promise<string | undefined>
  write(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
  clear(): Promise<void>
}

type Envelope = { build: string; key: string; savedAt: number; state: TranscriptState }

const entries = new Map<string, TranscriptState>()
let persisted: { store: TranscriptStore; build: string } | undefined

// NUL separates unambiguously: `identityKey` is JSON.stringify output, so no two pairs spell one key.
export function transcriptCacheKey(client: WorkerDeckClient, sessionId: string): string {
  return `${client.identityKey}\u0000${sessionId}`
}

export function readTranscriptCache(key: string): TranscriptState | undefined {
  return entries.get(key)
}

export function writeTranscriptCache(key: string, state: TranscriptState): void {
  entries.delete(key)
  entries.set(key, state)
  if (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value
    if (oldest !== undefined) {
      entries.delete(oldest)
    }
  }
}

export function deleteTranscriptCache(key: string): void {
  entries.delete(key)
  void persisted?.store.remove(key).catch(() => {})
}

export function clearTranscriptCache(): void {
  entries.clear()
  void persisted?.store.clear().catch(() => {})
}

// `build` names the client build that wrote an entry: one written by any other build is dropped unread, since the
// reducer's state shape is only stable within a build.
export function setTranscriptStore(store: TranscriptStore | undefined, build = ''): void {
  persisted = store ? { store, build } : undefined
}

export function hasTranscriptStore(): boolean {
  return persisted !== undefined
}

export async function loadPersistedTranscript(key: string): Promise<TranscriptState | undefined> {
  const target = persisted
  if (!target) {
    return undefined
  }
  let text: string | undefined
  try {
    text = await target.store.read(key)
  } catch {
    return undefined
  }
  if (text === undefined) {
    return undefined
  }
  const state = decodeEnvelope(text, key, target.build)
  if (!state) {
    void target.store.remove(key).catch(() => {})
  }
  return state
}

export async function persistTranscript(key: string, state: TranscriptState): Promise<void> {
  const target = persisted
  if (!target) {
    return
  }
  const envelope: Envelope = { build: target.build, key, savedAt: Date.now(), state }
  const text = JSON.stringify(envelope)
  try {
    if (text.length > PERSISTED_MAX_CHARS) {
      await target.store.remove(key)
      return
    }
    await target.store.write(key, text)
  } catch {
    return
  }
}

export function decodeEnvelope(text: string, key: string, build: string): TranscriptState | undefined {
  try {
    const envelope = JSON.parse(text) as Partial<Envelope>
    if (
      envelope.build !== build ||
      envelope.key !== key ||
      typeof envelope.state?.lastSeq !== 'number' ||
      !Array.isArray(envelope.state.items)
    ) {
      return undefined
    }
    return envelope.state
  } catch {
    return undefined
  }
}

// The first of a read and a timer: an attach waits this long for the store at most, then goes cold.
export function withinReadWait<T>(read: Promise<T>, waitMs = PERSISTED_READ_WAIT_MS): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), waitMs)
    read.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      },
    )
  })
}
