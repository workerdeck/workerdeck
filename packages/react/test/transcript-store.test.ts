import { afterEach, describe, expect, it } from 'vitest'
import { indexedDB as fakeIndexedDb } from 'fake-indexeddb'
import type { WorkerDeckClient } from '@workerdeck/client'
import type { SessionEvent } from '@workerdeck/protocol'
import { useClaudeSession } from '../src/hooks/use-session.ts'
import { createIndexedDbTranscriptStore } from '../src/lib/indexeddb-transcript-store.ts'
import { initialTranscriptState, seedFromSessionInfo, type TranscriptState } from '../src/lib/transcript.ts'
import {
  PERSISTED_MAX_CHARS,
  clearTranscriptCache,
  loadPersistedTranscript,
  persistTranscript,
  setTranscriptStore,
  transcriptCacheKey,
  withinReadWait,
  type TranscriptStore,
} from '../src/lib/transcript-cache.ts'
import { subscribeAttachTiming, type AttachTiming } from '../src/lib/attach-timing.ts'
import { renderHook } from './hook-runner.ts'

type Listener = (payload: unknown) => void

function mapStore(delayMs = 0): TranscriptStore & { rows: Map<string, string> } {
  const rows = new Map<string, string>()
  const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), delayMs))
  return {
    rows,
    read: (key) => later(rows.get(key)),
    write: async (key, value) => void rows.set(key, value),
    remove: async (key) => void rows.delete(key),
    clear: async () => rows.clear(),
  }
}

function held(lastSeq: number, id = 's1'): TranscriptState {
  return seedFromSessionInfo(
    { ...initialTranscriptState, lastSeq, items: [{ kind: 'user', id: 'u1', text: 'cached' }] },
    { id, status: 'idle', cwd: '/tmp', createdAt: 1, lastSeq, pendingPermissionCount: 0 },
  )
}

function fakeClient() {
  const attaches: { id: string; options: { afterSeq?: number } }[] = []
  const handles: { emit: (name: string, payload: unknown) => void }[] = []
  const client = {
    identityKey: 'gw',
    attach: (id: string, options: { afterSeq?: number }) => {
      attaches.push({ id, options })
      const listeners = new Map<string, Set<Listener>>()
      const handle = {
        on: (name: string, listener: Listener) => {
          const set = listeners.get(name) ?? new Set()
          set.add(listener)
          listeners.set(name, set)
          return () => set.delete(listener)
        },
        emit: (name: string, payload: unknown) => listeners.get(name)?.forEach((listener) => listener(payload)),
        detach: () => {},
        received: { frames: 1, chars: 10 },
      }
      handles.push(handle)
      return handle
    },
    listProfiles: async () => ({ profiles: [] }),
  }
  return { client: client as unknown as WorkerDeckClient, attaches, handles }
}

function settle(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

afterEach(() => {
  setTranscriptStore(undefined)
  clearTranscriptCache()
})

describe('persisted transcript envelope', () => {
  it('round-trips under the same build and key', async () => {
    setTranscriptStore(mapStore(), 'b1')
    await persistTranscript('k', held(9))
    expect((await loadPersistedTranscript('k'))?.lastSeq).toBe(9)
  })

  it('drops an entry another build wrote, unread', async () => {
    const store = mapStore()
    setTranscriptStore(store, 'b1')
    await persistTranscript('k', held(9))
    setTranscriptStore(store, 'b2')
    expect(await loadPersistedTranscript('k')).toBeUndefined()
    await settle()
    expect(store.rows.has('k')).toBe(false)
  })

  it('never serves one key under another', async () => {
    const store = mapStore()
    setTranscriptStore(store, 'b1')
    await persistTranscript('a', held(9))
    store.rows.set('b', store.rows.get('a')!)
    expect(await loadPersistedTranscript('b')).toBeUndefined()
  })

  it('removes instead of writing an entry over the size cap', async () => {
    const store = mapStore()
    setTranscriptStore(store, 'b1')
    await persistTranscript('k', held(1))
    const huge = { ...held(2), items: [{ kind: 'user' as const, id: 'u', text: 'x'.repeat(PERSISTED_MAX_CHARS) }] }
    await persistTranscript('k', huge)
    expect(store.rows.has('k')).toBe(false)
  })

  it('gives up on a slow read', async () => {
    expect(await withinReadWait(new Promise((resolve) => setTimeout(() => resolve('late'), 50)), 5)).toBeUndefined()
    expect(await withinReadWait(Promise.resolve('fast'), 50)).toBe('fast')
  })
})

describe('IndexedDB transcript store', () => {
  it('keeps the newest entries up to its limit', async () => {
    const store = createIndexedDbTranscriptStore({ name: `t-${Math.random()}`, limit: 3, factory: fakeIndexedDb })!
    for (const key of ['a', 'b', 'c', 'd']) {
      await store.write(key, key)
      await settle(2)
    }
    expect(await store.read('a')).toBeUndefined()
    expect(await store.read('d')).toBe('d')
    await store.write('b', 'b2')
    await settle(2)
    await store.write('e', 'e')
    expect(await store.read('c')).toBeUndefined()
    expect(await store.read('b')).toBe('b2')
    await store.remove('b')
    expect(await store.read('b')).toBeUndefined()
    await store.clear()
    expect(await store.read('d')).toBeUndefined()
  })
})

describe('useClaudeSession with a persistent store', () => {
  it('paints the stored transcript and attaches after its last seq', async () => {
    const store = mapStore(1)
    setTranscriptStore(store, 'b1')
    const { client, attaches, handles } = fakeClient()
    await persistTranscript(transcriptCacheKey(client, 's1'), held(40))
    const reports: AttachTiming[] = []
    const off = subscribeAttachTiming((timing) => reports.push(timing))
    try {
      const hook = renderHook(() => useClaudeSession(client, 's1'))
      expect(attaches).toHaveLength(0)
      await settle(10)
      expect(attaches).toEqual([{ id: 's1', options: expect.objectContaining({ afterSeq: 40 }) }])
      expect(hook.current.state.items).toEqual([{ kind: 'user', id: 'u1', text: 'cached' }])
      handles[0]!.emit('attached', {
        type: 'attached',
        protocolVersion: 1,
        replayingFrom: 40,
        session: { id: 's1', status: 'idle', createdAt: 1, lastSeq: 41 },
      })
      handles[0]!.emit('event', {
        type: 'user_message',
        message: { role: 'user', content: 'new' },
        parentToolUseId: null,
        uuid: 'u2',
        seq: 41,
        ts: 0,
      } as SessionEvent)
      hook.rerender()
      expect(reports[0]).toMatchObject({ seeded: true, seededFrom: 'store', afterSeq: 40 })
      hook.unmount()
      await settle()
      expect((await loadPersistedTranscript(transcriptCacheKey(client, 's1')))?.lastSeq).toBe(41)
    } finally {
      off()
    }
  })

  it('takes the first copy a moment after the replay is in, without waiting for a detach', async () => {
    const store = mapStore()
    setTranscriptStore(store, 'b1')
    const { client, handles } = fakeClient()
    const hook = renderHook(() => useClaudeSession(client, 's1'))
    await settle(5)
    handles[0]!.emit('connectionChange', true)
    handles[0]!.emit('attached', {
      type: 'attached',
      protocolVersion: 1,
      replayingFrom: 0,
      session: { id: 's1', status: 'idle', createdAt: 1, lastSeq: 0 },
    })
    handles[0]!.emit('event', {
      type: 'user_message',
      message: { role: 'user', content: 'hi' },
      parentToolUseId: null,
      uuid: 'u1',
      seq: 1,
      ts: 0,
    } as SessionEvent)
    hook.rerender()
    expect(store.rows.size).toBe(0)
    await settle(1_100)
    expect((await loadPersistedTranscript(transcriptCacheKey(client, 's1')))?.lastSeq).toBe(1)
    hook.unmount()
  })

  it('attaches cold when the store answers too late', async () => {
    setTranscriptStore(mapStore(1_000), 'b1')
    const { client, attaches } = fakeClient()
    await persistTranscript(transcriptCacheKey(client, 's1'), held(40))
    const hook = renderHook(() => useClaudeSession(client, 's1'))
    await settle(400)
    expect(attaches).toHaveLength(1)
    expect(attaches[0]!.options.afterSeq).toBeUndefined()
    hook.unmount()
  })

  it('attaches cold without asking the store when caching is off', async () => {
    setTranscriptStore(mapStore(), 'b1')
    const { client, attaches } = fakeClient()
    await persistTranscript(transcriptCacheKey(client, 's1'), held(40))
    const hook = renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
    expect(attaches).toHaveLength(1)
    expect(attaches[0]!.options.afterSeq).toBeUndefined()
    hook.unmount()
  })
})
