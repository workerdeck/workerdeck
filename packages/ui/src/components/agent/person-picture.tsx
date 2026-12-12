import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'
import { PICTURE_LOOKUP_MAX, type PictureRef, type Person } from '@workerdeck/protocol'
import { attachmentImages, type AttachmentImages } from './attachment-image.tsx'

type Lookup = (kind: 'authors' | 'keys', value: string) => Promise<PictureRef | undefined>
type Entry = { images: AttachmentImages; users: number }
type ClientFor = (hostId: string) => WorkerDeckClient | undefined
type Source = { client: WorkerDeckClient; lookup: Lookup }
type Pending = { kind: 'authors' | 'keys'; value: string; resolve: (ref?: PictureRef) => void }

const clients = new WeakMap<WorkerDeckClient, Map<string, Entry>>()
const Panel = createContext<Source | undefined>(undefined)
const Sidebar = createContext<ClientFor | undefined>(undefined)

export function pictureLookup(client: WorkerDeckClient): Lookup {
  const cache = new Map<string, Promise<PictureRef | undefined>>()
  const pending: Pending[] = []
  const flush = async () => {
    const batch = pending.splice(0)
    const request = { authors: [] as string[], keys: [] as string[] }
    for (const { kind, value } of batch) {
      request[kind].push(value)
    }
    const result = await client.personPictures(request).catch(() => undefined)
    for (const { kind, value, resolve } of batch) {
      const refs = result?.[kind]
      resolve(refs && Object.hasOwn(refs, value) ? refs[value] : undefined)
    }
  }
  return (kind, value) => {
    const id = kind + ':' + value
    const hit = cache.get(id)
    if (hit) {
      return hit
    }
    const promise = new Promise<PictureRef | undefined>((resolve) => {
      pending.push({ kind, value, resolve })
      if (pending.length === 1) {
        queueMicrotask(() => {
          if (pending.length) {
            void flush()
          }
        })
      }
      if (pending.length === PICTURE_LOOKUP_MAX) {
        void flush()
      }
    })
    cache.set(id, promise)
    return promise
  }
}

export function acquirePicture(client: WorkerDeckClient, ref: PictureRef) {
  let cache = clients.get(client)
  if (!cache) {
    cache = new Map()
    clients.set(client, cache)
  }
  const id = ref.key + ':' + ref.picture
  const entry = cache.get(id) ?? { images: attachmentImages(() => client.readPersonPicture(ref)), users: 0 }
  cache.set(id, entry)
  entry.users++
  return {
    url: entry.images.load(id),
    release: () => {
      if (--entry.users === 0) {
        cache.delete(id)
        entry.images.dispose()
      }
    },
  }
}

export function ViewerPictureProvider({ clientFor, children }: { clientFor: ClientFor; children: ReactNode }) {
  return <Sidebar.Provider value={clientFor}>{children}</Sidebar.Provider>
}

export function PanelPictures({ client, version, children }: { client: WorkerDeckClient; version?: number; children: ReactNode }) {
  const source = useMemo(() => ({ client, lookup: pictureLookup(client) }), [client, version])
  return <Panel.Provider value={source}>{children}</Panel.Provider>
}

type TileProps = { initial: string; person?: Person; author?: string; hostId?: string }

export function PersonTile({ initial, person, author, hostId }: TileProps) {
  const source = useContext(Panel)
  const clientFor = useContext(Sidebar)
  const client = source?.client ?? (hostId !== undefined ? clientFor?.(hostId) : undefined)
  const identity = author ?? person?.key
  const kind = author ? 'authors' : 'keys'
  const [found, setFound] = useState<{ client: WorkerDeckClient; identity: string; kind: string; ref?: PictureRef }>()
  useEffect(() => {
    if (!source || !identity) {
      return
    }
    let active = true
    void source.lookup(kind, identity).then((ref) => {
      if (active) {
        setFound({ client: source.client, identity, kind, ref })
      }
    })
    return () => {
      active = false
    }
  }, [source, identity, kind])
  const match = found && found.client === client && found.identity === identity && found.kind === kind
  const ref = source ? (match ? found.ref : undefined) : person
  return (
    <span className="xp-tile">
      {client && ref?.picture ? <PictureImage client={client} personKey={ref.key} picture={ref.picture} initial={initial} /> : initial}
    </span>
  )
}

type ImageProps = { client: WorkerDeckClient; personKey: string; picture: string; initial: string }

function PictureImage({ client, personKey, picture, initial }: ImageProps) {
  const ref = useMemo(() => ({ key: personKey, picture, client }), [personKey, picture, client])
  const [image, setImage] = useState<{ ref: typeof ref; url: string }>()
  useEffect(() => {
    let active = true
    const held = acquirePicture(client, ref)
    void held.url.then((url) => {
      if (active && url) {
        setImage({ ref, url })
      }
    })
    return () => {
      active = false
      held.release()
    }
  }, [client, ref])
  return image?.ref === ref ? <img alt="" src={image.url} onError={() => setImage(undefined)} /> : initial
}
