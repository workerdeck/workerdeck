import type { MeshLinkState, SessionRow } from '@workerdeck/protocol'

export type DropZone = 'before' | 'join' | 'after'

// What a drop asks of the host: `lead: null` leaves the team. Joining renumbers the team densely from 0, so
// `siblings` lists the other members whose `order` changes; teams are small and most of them never moved.
export type TeamMove = { row: SessionRow; lead: SessionRow | null; order?: number; siblings?: { row: SessionRow; order: number }[] }

export function dropZone(offsetY: number, height: number): DropZone {
  if (height <= 0) {
    return 'join'
  }
  const at = offsetY / height
  return at < 0.25 ? 'before' : at > 0.75 ? 'after' : 'join'
}

// The link from the gateway a client calls `hostId` to the paired gateway `gatewayId`; undefined where they are not paired.
export type MeshLinks = (hostId: string, gatewayId: string) => MeshLinkState | undefined

export const UNPAIRED_GATEWAYS = 'pair the two gateways to team agents across them'

// Mirrors the gateway's `leadRefusal`, so a drag can say no before it asks; the 409 stays the authority.
export function teamDropRefusal(dragged: SessionRow, lead: SessionRow, links?: MeshLinks): string | undefined {
  const mover = dragged.info.agent
  const target = lead.info.agent
  if (dragged.remote) {
    return `${mover?.name ?? 'that agent'} runs on ${dragged.remote.gateway}; move it from there`
  }
  if (lead.remote && !lead.remote.online) {
    return `${lead.remote.gateway} is ${lead.remote.unpaired ? 'unavailable' : 'offline'}`
  }
  if (dragged.hostId !== lead.hostId) {
    const link = lead.gatewayId === undefined ? undefined : links?.(dragged.hostId, lead.gatewayId)
    if (link === undefined) {
      return UNPAIRED_GATEWAYS
    }
    if (link !== 'online') {
      return `${lead.hostName} is not connected`
    }
  }
  if (!target) {
    return 'only an agent can lead a team'
  }
  if (!mover) {
    return 'only an agent can join a team'
  }
  if (mover?.id === target.id || dragged.info.id === lead.info.id) {
    return 'an agent cannot lead its own team'
  }
  if (target.lead !== undefined) {
    return `${target.name} is a member of a team; teams are one level deep`
  }
  if (mover?.leads) {
    return `${mover.name} leads a team; teams are one level deep`
  }
  return undefined
}

// The move a drop over a member asks for: join (or reorder within) that member's team, at the member's place.
export function memberDrop(
  dragged: SessionRow,
  lead: SessionRow,
  member: SessionRow,
  zone: DropZone,
  links?: MeshLinks,
): TeamMove | string {
  const refusal = teamDropRefusal(dragged, lead, links)
  if (refusal) {
    return refusal
  }
  const others = (lead.members ?? []).filter((row) => row.info.id !== dragged.info.id || row.hostId !== dragged.hostId)
  const at = others.findIndex((row) => row.info.id === member.info.id && row.hostId === member.hostId)
  const index = at < 0 ? others.length : zone === 'before' ? at : at + 1
  return placeMember(dragged, lead, others, index)
}

export function joinDrop(dragged: SessionRow, lead: SessionRow, links?: MeshLinks): TeamMove | string {
  const refusal = teamDropRefusal(dragged, lead, links)
  if (refusal) {
    return refusal
  }
  const others = (lead.members ?? []).filter((row) => row.info.id !== dragged.info.id || row.hostId !== dragged.hostId)
  return placeMember(dragged, lead, others, others.length)
}

export function placeMember(dragged: SessionRow, lead: SessionRow, others: readonly SessionRow[], index: number): TeamMove {
  const siblings = others
    .map((row, i) => ({ row, order: i < index ? i : i + 1 }))
    .filter(({ row, order }) => !row.remote && row.info.agent?.order !== order)
  return { row: dragged, lead, order: index, ...(siblings.length ? { siblings } : {}) }
}

// The id the mover's own gateway knows the lead by: `gatewayId:agentId` for a lead on another gateway, `null` to leave.
export function teamMoveLead(move: Pick<TeamMove, 'row' | 'lead'>): string | null | undefined {
  const lead = move.lead
  if (lead === null) {
    return null
  }
  const id = lead.info.agent?.id
  if (id === undefined || lead.hostId === move.row.hostId) {
    return id
  }
  return lead.gatewayId === undefined ? undefined : `${lead.gatewayId}:${id}`
}
