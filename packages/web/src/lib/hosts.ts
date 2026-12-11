import { useSyncExternalStore } from 'react'
import { WorkerDeckClient, apiUrl, hostAuth, isLoopbackHost } from '@workerdeck/client'
import { readJson, readPref, writeJson, writePref } from './storage.ts'
import { createStore } from './store.ts'
import { getPersonName, writePersonName } from './settings.ts'

export type GatewayHost = {
  id: string
  name: string
  baseUrl: string
  // The gateway that served this page: not editable, not removable, and credential-free, since its auth is the cookie.
  implicit?: boolean
}

const HOSTS_KEY = 'workerdeck.hosts.v1'
function keyKey(id: string) {
  return `workerdeck.host.${id}.key`
}

// Changing it re-keys every stored watermark and badges the operator's whole history.
export const IMPLICIT_HOST_ID = 'gateway'

type State = {
  hosts: GatewayHost[]
  ready: boolean
}

const store = createStore<State>({ hosts: [], ready: false })

// Clearing the client cache is part of publishing hosts: a client is bound to a base URL and a key.
function emit(next: State): void {
  clients.clear()
  store.set(next)
}

function readStored(): GatewayHost[] {
  const parsed = readJson<GatewayHost[]>(HOSTS_KEY, [])
  // Never trust a stored `implicit`: the probe decides it, and a hand-edited entry claiming it has no credential path.
  return Array.isArray(parsed) ? parsed.map(({ implicit: _, ...h }) => h) : []
}

function persist(hosts: GatewayHost[]): void {
  writeJson(
    HOSTS_KEY,
    hosts.filter((h) => !h.implicit),
  )
}

// Not `crypto.randomUUID()`: it is gated on a secure context, so it is undefined on exactly the deployment this exists
// for - a dashboard served over plain HTTP on a tailnet name. `getRandomValues` carries no such gate.
export function newHostId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40 // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // variant 1
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function keyFor(id: string): string {
  return readPref(keyKey(id)) ?? ''
}

function setKey(id: string, key: string): void {
  writePref(keyKey(id), key === '' ? undefined : key)
}

const clients = new Map<string, WorkerDeckClient>()

// One client per host id: two for one gateway would open two sockets and split the tool bridge's "first attached client".
export function clientFor(hostId: string): WorkerDeckClient | undefined {
  const cached = clients.get(hostId)
  if (cached) {
    return cached
  }
  const host = store.get().hosts.find((h) => h.id === hostId)
  if (!host) {
    return undefined
  }
  const base = apiUrl(host)
  if (base === undefined) {
    return undefined
  }
  const client = new WorkerDeckClient({
    baseUrl: base,
    ...(host.implicit ? {} : hostAuth({ baseUrl: base, key: keyFor(host.id) })),
    person: getPersonName(),
  })
  clients.set(hostId, client)
  return client
}

// A gateway behind `tailscale serve` names you from your tailnet login and ignores this.
export function setPersonName(name: string): void {
  writePersonName(name)
  for (const client of clients.values()) {
    client.person = name
  }
}

export function hostById(id: string): GatewayHost | undefined {
  return store.get().hosts.find((h) => h.id === id)
}

export function primaryHost(): GatewayHost | undefined {
  return store.get().hosts.find((h) => h.implicit) ?? store.get().hosts[0]
}

export function primaryClient(): WorkerDeckClient | undefined {
  const host = primaryHost()
  return host ? clientFor(host.id) : undefined
}

export function isLocal(host: GatewayHost): boolean {
  return isLoopbackHost(host)
}

export function saveHost(host: GatewayHost, key: string): void {
  const stored = readStored()
  const next = stored.some((h) => h.id === host.id) ? stored.map((h) => (h.id === host.id ? host : h)) : [...stored, host]
  persist(next)
  setKey(host.id, key)
  emit({ ...store.get(), hosts: [...store.get().hosts.filter((h) => h.implicit), ...next] })
}

export function removeHost(id: string): void {
  const next = readStored().filter((h) => h.id !== id)
  persist(next)
  setKey(id, '')
  emit({ ...store.get(), hosts: [...store.get().hosts.filter((h) => h.implicit), ...next] })
}

// The *shape* of `/auth/status` is checked, not just the status: "it replied 200" is not "it is a gateway".
async function probeOrigin(): Promise<boolean> {
  try {
    const res = await fetch(`${location.origin}/auth/status`, {
      headers: { accept: 'application/json' },
    })
    if (!res.ok) {
      return false
    }
    if (!res.headers.get('content-type')?.includes('application/json')) {
      return false
    }
    const body: unknown = await res.json()
    return typeof body === 'object' && body !== null && 'enabled' in body
  } catch {
    return false
  }
}

let started = false

function start(): void {
  if (started) {
    return
  }
  started = true
  const stored = readStored()
  // Stored hosts render at once and the implicit one joins when the probe answers, so `ready` is what tells an
  // empty list apart from an unasked question.
  emit({ hosts: stored, ready: false })
  void probeOrigin().then((served) => {
    emit({
      hosts: served
        ? [
            {
              id: IMPLICIT_HOST_ID,
              name: 'This gateway',
              baseUrl: location.origin,
              implicit: true,
            },
            ...stored,
          ]
        : stored,
      ready: true,
    })
  })
}

// Subscribing is what starts the store: nothing polls hosts, the first reader triggers the probe.
function subscribe(listener: () => void): () => void {
  start()
  return store.subscribe(listener)
}

export function useHosts(): State {
  return useSyncExternalStore(subscribe, store.get, store.get)
}

export function currentHosts(): GatewayHost[] {
  start()
  return store.get().hosts
}

export function onHostsChange(listener: () => void): () => void {
  return subscribe(listener)
}
