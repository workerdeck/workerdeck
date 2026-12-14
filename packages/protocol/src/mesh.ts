import type { AgentRef } from './agents.ts'
import type { PeerSessionSummary } from './peer-mentions.ts'

export type MeshLinkState = 'online' | 'connecting' | 'offline'

// A paired gateway as `GET /v1/mesh/pairs` reports it: never the pair secret.
export type MeshPairInfo = {
  gatewayId: string
  name: string
  url?: string
  pairedAt: number
  link: MeshLinkState
}

export type MeshPairsResponse = { gatewayId: string; name: string; pairs: MeshPairInfo[] }

// The pairing link travels in the body, never in a query string a proxy would log.
export type MeshPairRequest = { link: string }

export type MeshPairResponse = { pair: MeshPairInfo }

export type MeshJoinRequest = { gatewayId: string; name: string; url?: string }

export type MeshJoinResponse = { gatewayId: string; name: string; secret: string }

export type UpdateGatewayRequest = { name: string }

export type GatewayIdentityResponse = { gatewayId: string; name: string }

// A member on a paired gateway, recorded by its lead's gateway when the join went through. Authoritative for "this lead
// has members"; draws the member as unavailable while its gateway is offline. `gateway` is that gateway's name when it
// joined, which outlives the pair.
export type RemoteMember = { gatewayId: string; agentId: string; name: string; gateway?: string; at: number; op?: string }

// The other half, kept by the member's gateway beside `lead`: the lead's name and its gateway's, as the join answered.
export type RemoteLead = { gateway: string; name: string }

// A session on a paired gateway as the session list draws it. `session.id` and the ids in `agent` are qualified
// (`gatewayId:id`), except ids that name an agent on the gateway answering, which stay bare so they match local rows.
export type MeshRow = {
  gatewayId: string
  gateway: string
  online: boolean
  // Set on a member a lead still has on record after its gateway was unpaired: unavailable, where a pair is only offline.
  unpaired?: true
  session: PeerSessionSummary
  agent?: AgentRef
}

export type MeshRowsResponse = { rows: MeshRow[] }

// Splits `gatewayId:id`; undefined for a bare id (local agent ids are UUIDs and never contain a colon).
export function splitQualified(id: string): { gatewayId: string; id: string } | undefined {
  const at = id.indexOf(':')
  return at <= 0 || at === id.length - 1 ? undefined : { gatewayId: id.slice(0, at), id: id.slice(at + 1) }
}

// `Name (id4)` when another paired gateway shares the display name, so two "mac"s stay apart.
export function gatewayLabel(name: string, gatewayId: string, others: ReadonlyArray<{ name: string; gatewayId: string }>): string {
  const clash = others.some((other) => other.gatewayId !== gatewayId && other.name.toLowerCase() === name.toLowerCase())
  return clash ? `${name} (${gatewayId.slice(0, 4)})` : name
}
