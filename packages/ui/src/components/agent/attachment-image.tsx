import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'

export type AttachmentImageLoader = (attachmentId: string) => Promise<string | undefined>

export type AttachmentImages = { load: AttachmentImageLoader; dispose: () => void }

type ObjectUrls = { create: (blob: Blob) => string; revoke: (url: string) => void }

const BROWSER_URLS: ObjectUrls = {
  create: (blob) => URL.createObjectURL(blob),
  revoke: (url) => URL.revokeObjectURL(url),
}

export function attachmentImages(read: (attachmentId: string) => Promise<Blob>, urls: ObjectUrls = BROWSER_URLS): AttachmentImages {
  const cache = new Map<string, Promise<string | undefined>>()
  const made = new Set<string>()
  const load: AttachmentImageLoader = (attachmentId) => {
    const hit = cache.get(attachmentId)
    if (hit) {
      return hit
    }
    const pending = read(attachmentId).then(
      (blob) => {
        if (blob.size === 0 || cache.get(attachmentId) !== pending) {
          return undefined
        }
        const url = urls.create(blob)
        made.add(url)
        return url
      },
      () => {
        if (cache.get(attachmentId) === pending) {
          cache.delete(attachmentId)
        }
        return undefined
      },
    )
    cache.set(attachmentId, pending)
    return pending
  }
  const dispose = () => {
    for (const url of made) {
      urls.revoke(url)
    }
    made.clear()
    cache.clear()
  }
  return { load, dispose }
}

export function useAttachmentImages(client: WorkerDeckClient, sessionId: string | undefined): AttachmentImageLoader | undefined {
  const images = useMemo(
    () => (sessionId ? attachmentImages((attachmentId) => client.readAttachment(sessionId, attachmentId)) : undefined),
    [client, sessionId],
  )
  useEffect(() => () => images?.dispose(), [images])
  return images?.load
}

const AttachmentImageContext = createContext<AttachmentImageLoader | undefined>(undefined)

export function AttachmentImageProvider({ value, children }: { value: AttachmentImageLoader | undefined; children: ReactNode }) {
  return <AttachmentImageContext.Provider value={value}>{children}</AttachmentImageContext.Provider>
}

export function useAttachmentImageLoader(): AttachmentImageLoader | undefined {
  return useContext(AttachmentImageContext)
}
