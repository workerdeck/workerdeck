import type { HostRelays, SessionRow } from '@workerdeck/protocol'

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

// Mirrors the gateway's `leadRefusal`, so a drag can say no before it asks; the 409 stays the authority. Across
// gateways both must dial a relay that routes teams. Two owners are not a refusal but a question (`crossOwnerDrop`).
export function teamDropRefusal(dragged: SessionRow, lead: SessionRow, relays: HostRelays = {}): string | undefined {
  const mover = dragged.info.agent
  const target = lead.info.agent
  if (dragged.hostId !== lead.hostId) {
    const crossing = crossGatewayRefusal(relays[dragged.hostId], relays[lead.hostId], dragged, lead)
    if (crossing) {
      return crossing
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

function crossGatewayRefusal(from: HostRelays[string], to: HostRelays[string], dragged: SessionRow, lead: SessionRow): string | undefined {
  if (!from || !to) {
    return 'a team spans gateways only through a relay both gateways dial'
  }
  for (const [relay, row] of [
    [from, dragged],
    [to, lead],
  ] as const) {
    if (!relay.online) {
      return `${row.hostName} is not connected to its relay`
    }
    if (!relay.features.includes('teams')) {
      return 'the relay does not route teams yet'
    }
  }
  return undefined
}

// The session's own owner; a gateway from before owners has only its relay's.
export function rowOwner(row: SessionRow, relays: HostRelays = {}): string | undefined {
  return row.info.owner ?? relays[row.hostId]?.owner
}

// A drop between two owners' agents goes through only with the person's confirmation: `crossOwner` on one gateway,
// the mover's owner on the invitation across gateways. Leaving a team needs none.
export function crossOwnerDrop(dragged: SessionRow, lead: SessionRow | null, relays: HostRelays = {}): boolean {
  return lead !== null && rowOwner(dragged, relays) !== rowOwner(lead, relays)
}

// A reorder inside the team the agent is already in: the gateway still wants `crossOwner`, but the person agreed to
// that team when it was joined, so nothing asks again.
export function alreadyInTeam(dragged: SessionRow, lead: SessionRow | null): boolean {
  const leadId = lead?.info.agent?.id
  return leadId !== undefined && dragged.info.agent?.lead === leadId
}

// The move a drop over a member asks for: join (or reorder within) that member's team, at the member's place.
export function memberDrop(
  dragged: SessionRow,
  lead: SessionRow,
  member: SessionRow,
  zone: DropZone,
  relays: HostRelays = {},
): TeamMove | string {
  const refusal = teamDropRefusal(dragged, lead, relays)
  if (refusal) {
    return refusal
  }
  const others = (lead.members ?? []).filter((row) => row.info.id !== dragged.info.id || row.hostId !== dragged.hostId)
  const at = others.findIndex((row) => row.info.id === member.info.id && row.hostId === member.hostId)
  const index = at < 0 ? others.length : zone === 'before' ? at : at + 1
  return placeMember(dragged, lead, others, index)
}

export function joinDrop(dragged: SessionRow, lead: SessionRow, relays: HostRelays = {}): TeamMove | string {
  const refusal = teamDropRefusal(dragged, lead, relays)
  if (refusal) {
    return refusal
  }
  const others = (lead.members ?? []).filter((row) => row.info.id !== dragged.info.id || row.hostId !== dragged.hostId)
  return placeMember(dragged, lead, others, others.length)
}

export function placeMember(dragged: SessionRow, lead: SessionRow, others: readonly SessionRow[], index: number): TeamMove {
  const siblings = others
    .map((row, i) => ({ row, order: i < index ? i : i + 1 }))
    .filter(({ row, order }) => row.info.agent?.order !== order)
  return { row: dragged, lead, order: index, ...(siblings.length ? { siblings } : {}) }
}
