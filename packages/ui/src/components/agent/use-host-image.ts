import { useCallback, useEffect, useMemo } from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'
import type { ProducedFileRef } from '@workerdeck/react'

type HostImageStore = { cache: Map<string, Promise<string | undefined>>; urls: Set<string>; live: boolean }

// A definitive "no image" stays cached; a failed request does not, so a later render can ask again.
export function useHostImage(
  client: WorkerDeckClient,
  sessionId: string | undefined,
  producedFiles: Record<string, ProducedFileRef> | undefined,
): (path: string) => Promise<string | undefined> {
  const store = useMemo<HostImageStore>(() => ({ cache: new Map(), urls: new Set(), live: true }), [client, sessionId])
  useEffect(() => {
    store.live = true
    return () => {
      store.live = false
      for (const url of store.urls) {
        URL.revokeObjectURL(url)
      }
      store.urls.clear()
      store.cache.clear()
    }
  }, [store])
  return useCallback(
    (path: string) => {
      if (!sessionId) {
        return Promise.resolve(undefined)
      }
      const produced = producedFiles?.[path]
      const key = produced ? `produced:${produced.fileId}` : `host:${path}`
      const hit = store.cache.get(key)
      if (hit) {
        return hit
      }
      const request = produced ? client.readProducedFile(sessionId, produced.fileId) : client.readHostImage(sessionId, path)
      const pending = objectUrl(request, store).catch(() => {
        if (store.cache.get(key) === pending) {
          store.cache.delete(key)
        }
        return undefined
      })
      store.cache.set(key, pending)
      return pending
    },
    [client, sessionId, producedFiles, store],
  )
}

async function objectUrl(request: Promise<Blob>, store: HostImageStore): Promise<string | undefined> {
  const blob = await request
  if (blob.size === 0) {
    return undefined
  }
  const url = URL.createObjectURL(blob)
  if (!store.live) {
    URL.revokeObjectURL(url)
    throw new Error('host image store disposed')
  }
  store.urls.add(url)
  return url
}
