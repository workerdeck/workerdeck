import type { AgentRef, Exposure } from '@workerdeck/protocol'

export type MeshReach = 'peek' | 'send'

// MESH.md 5.4: teammates reach each other whatever their exposure; otherwise both sides must be exposed, and a send
// needs `full` on both so the reply can come back. Checked by the sending gateway and again by the target's.
export function meshAllows(reach: MeshReach, sender: Exposure | undefined, target: Exposure | undefined, teammates: boolean): boolean {
  if (teammates) {
    return true
  }
  if (reach === 'send') {
    return sender === 'full' && target === 'full'
  }
  return isExposed(sender) && isExposed(target)
}

export function isExposed(exposure: Exposure | undefined): boolean {
  return exposure === 'peek' || exposure === 'full'
}

// Two qualified refs on one team: lead and member either way, or two members of one lead.
export function meshTeammates(a: AgentRef | undefined, b: AgentRef | undefined): boolean {
  if (!a || !b) {
    return false
  }
  return a.id === b.lead || b.id === a.lead || (a.lead !== undefined && a.lead === b.lead)
}

// The sending gateway's check, on refs qualified with their gateways. A member reaches its teammates only, as inside
// one gateway; everyone else goes by exposure.
export function meshReaches(reach: MeshReach, from: AgentRef | undefined, to: AgentRef | undefined): boolean {
  if (meshTeammates(from, to)) {
    return true
  }
  if (!from || !to || from.lead !== undefined || to.lead !== undefined) {
    return false
  }
  return meshAllows(reach, from.exposure, to.exposure, false)
}

// What a gateway knows of an agent on a paired gateway that addresses one of its own: attested by the sending gateway
// under the trust premise; `lead` as that gateway stores it.
export type MeshSender = { sessionId: string; agentId?: string; name?: string; engine?: string; exposure?: Exposure; lead?: string }

export type MeshTarget = { id: string; lead?: string; exposure?: Exposure; remoteMembers?: Array<{ gatewayId: string; agentId: string }> }

export function readMeshSender(value: unknown): MeshSender | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.sessionId !== 'string' || raw.sessionId.length === 0 || raw.sessionId.length > 200) {
    return undefined
  }
  const text = (key: string): string | undefined => (typeof raw[key] === 'string' && (raw[key] as string).length <= 200 ? (raw[key] as string) : undefined)
  const exposure = raw.exposure === 'peek' || raw.exposure === 'full' ? raw.exposure : undefined
  return {
    sessionId: raw.sessionId,
    ...(text('agentId') ? { agentId: text('agentId') } : {}),
    ...(text('name') ? { name: text('name') } : {}),
    ...(text('engine') ? { engine: text('engine') } : {}),
    ...(exposure ? { exposure } : {}),
    ...(text('lead') ? { lead: text('lead') } : {}),
  }
}

// The target gateway's re-check, from its own records: its edges are authoritative, the sender's lead is attested.
export function meshTargetReaches(
  reach: MeshReach,
  target: MeshTarget,
  asker: string,
  sender: MeshSender,
  leadOf: (id: string) => MeshTarget | undefined,
): boolean {
  if (meshTargetTeammates(target, asker, sender, leadOf)) {
    return true
  }
  if (target.lead !== undefined || sender.lead !== undefined || sender.agentId === undefined) {
    return false
  }
  return meshAllows(reach, sender.exposure, target.exposure, false)
}

export function meshTargetTeammates(target: MeshTarget, asker: string, sender: MeshSender, leadOf: (id: string) => MeshTarget | undefined): boolean {
  const agentId = sender.agentId
  if (agentId === undefined) {
    return false
  }
  const holds = (lead: MeshTarget | undefined) => lead?.remoteMembers?.some((m) => m.gatewayId === asker && m.agentId === agentId) === true
  if (target.lead === `${asker}:${agentId}` || holds(target)) {
    return true
  }
  if (target.lead === undefined) {
    return false
  }
  if (!target.lead.includes(':')) {
    return holds(leadOf(target.lead))
  }
  const senderLead = sender.lead === undefined ? undefined : sender.lead.includes(':') ? sender.lead : `${asker}:${sender.lead}`
  return senderLead === target.lead
}
