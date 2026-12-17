import { PERSISTED_TRANSCRIPTS, type TranscriptStore } from './transcript-cache.ts'

const STORE = 'transcripts'
const BY_SAVED = 'savedAt'

type Row = { key: string; value: string; savedAt: number }

export type IndexedDbStoreOptions = { name?: string; limit?: number; factory?: IDBFactory }

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.addEventListener('success', () => resolve(req.result))
    req.addEventListener('error', () => reject(req.error))
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => resolve())
    tx.addEventListener('error', () => reject(tx.error))
    tx.addEventListener('abort', () => reject(tx.error))
  })
}

function open(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  const req = factory.open(name, 1)
  req.addEventListener('upgradeneeded', () => {
    req.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex(BY_SAVED, BY_SAVED)
  })
  return request(req)
}

// Undefined where the page has no IndexedDB (a sandboxed frame, a private mode that refuses it): the cache stays in memory.
export function createIndexedDbTranscriptStore(options?: IndexedDbStoreOptions): TranscriptStore | undefined {
  const factory = options?.factory ?? (typeof indexedDB === 'undefined' ? undefined : indexedDB)
  if (!factory) {
    return undefined
  }
  const limit = options?.limit ?? PERSISTED_TRANSCRIPTS
  let db: Promise<IDBDatabase> | undefined
  const connect = () => {
    db ??= open(factory, options?.name ?? 'workerdeck-transcripts').catch((error: unknown) => {
      db = undefined
      throw error
    })
    return db
  }
  return {
    async read(key) {
      const tx = (await connect()).transaction(STORE, 'readonly')
      const row = (await request(tx.objectStore(STORE).get(key))) as Row | undefined
      return row?.value
    },
    async write(key, value) {
      const tx = (await connect()).transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      store.put({ key, value, savedAt: Date.now() } satisfies Row)
      const over = (await request(store.count())) - limit
      if (over > 0) {
        const oldest = (await request(store.index(BY_SAVED).getAllKeys(null, over))) as IDBValidKey[]
        for (const stale of oldest) {
          store.delete(stale)
        }
      }
      await done(tx)
    },
    async remove(key) {
      const tx = (await connect()).transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(key)
      await done(tx)
    },
    async clear() {
      const tx = (await connect()).transaction(STORE, 'readwrite')
      tx.objectStore(STORE).clear()
      await done(tx)
    },
  }
}
