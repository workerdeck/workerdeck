import { useMemo } from 'react'
import {
  errorMessage,
  meshSessionRows,
  type GatewayIdentityResponse,
  type MeshLinkState,
  type MeshPairInfo,
  type MeshRow,
  type SessionRow,
} from '@workerdeck/protocol'
import { clientFor, currentHosts, isLocal, onHostsChange } from '../lib/hosts.ts'
import { createPolledStore } from '../lib/store.ts'
import type { HostSnapshot } from './useSessions.ts'

const REFRESH_MS = 5_000

// One gateway's mesh as it reports it. `identity` is absent where the gateway has no mesh or the caller is no operator.
export type HostMesh = {
  identity?: GatewayIdentityResponse
  pairs: MeshPairInfo[]
  rows: MeshRow[]
  error?: string
}

export type MeshState = Readonly<Record<string, HostMesh>>

const store = createPolledStore<MeshState>({}, { load: loadMesh, intervalMs: REFRESH_MS })

let unwatch: (() => void) | undefined

export function refreshMesh(): Promise<void> {
  return store.refresh()
}

function refused(error: unknown): boolean {
  const status = (error as { status?: unknown }).status
  return typeof status === 'number' && status < 500
}

// A gateway that did not answer keeps its last good answer, so one failed poll does not throw its remote rows out of their teams.
async function loadHost(hostId: string, last: HostMesh | undefined): Promise<HostMesh> {
  const client = clientFor(hostId)
  if (!client) {
    return { pairs: [], rows: [], error: 'unusable address' }
  }
  const [pairs, rows] = await Promise.allSettled([client.meshPairs(), client.meshRows()])
  const next: HostMesh = { pairs: [], rows: [] }
  if (pairs.status === 'fulfilled') {
    next.identity = { gatewayId: pairs.value.gatewayId, name: pairs.value.name }
    next.pairs = pairs.value.pairs
  } else {
    next.error = errorMessage(pairs.reason)
    if (!refused(pairs.reason) && last) {
      next.identity = last.identity
      next.pairs = last.pairs
    }
  }
  if (rows.status === 'fulfilled') {
    next.rows = rows.value.rows
  } else if (!refused(rows.reason) && last) {
    next.rows = last.rows
  }
  return next
}

async function loadMesh(): Promise<void> {
  unwatch ??= onHostsChange(() => void store.refresh())
  const previous = store.get()
  const entries = await Promise.all(currentHosts().map(async (host) => [host.id, await loadHost(host.id, previous[host.id])] as const))
  store.set(Object.fromEntries(entries))
}

export function useMesh(): MeshState {
  return store.use()
}

export function meshLink(mesh: MeshState, hostId: string, gatewayId: string): MeshLinkState | undefined {
  return mesh[hostId]?.pairs.find((pair) => pair.gatewayId === gatewayId)?.link
}

// The rows the list draws: each held row stamped with its gateway's mesh id, then the rows paired gateways reported.
export function useMeshRows(rows: SessionRow[], snapshots: HostSnapshot[], mesh: MeshState): SessionRow[] {
  return useMemo(() => {
    const held = new Set(snapshots.flatMap(({ host }) => mesh[host.id]?.identity?.gatewayId ?? []))
    const stamped = rows.map((row) => {
      const gatewayId = mesh[row.hostId]?.identity?.gatewayId
      return gatewayId === undefined ? row : { ...row, gatewayId }
    })
    const remote = snapshots.flatMap(({ host }) =>
      meshSessionRows(mesh[host.id]?.rows ?? [], { hostId: host.id, hostName: host.name, local: isLocal(host) }, held),
    )
    return [...stamped, ...remote]
  }, [rows, snapshots, mesh])
}
