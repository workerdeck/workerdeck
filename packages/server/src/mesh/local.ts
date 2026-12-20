import { randomUUID } from 'node:crypto'
import { peerSummary } from '@workerdeck/core'
import type { RemoteMember, SessionInfo } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import type { StoredAgent } from '../services/agent-store.ts'
import { isAgentRefusal, type AgentRefusal } from '../services/agents.ts'
import type { PeerService } from '../services/peers.ts'
import { isExposed, readMeshSender } from './policy.ts'
import { isUnknownOutcome, MeshUnreachableError, type MeshEdge, type MeshListRow, type MeshLocal, type MeshService } from './service.ts'

export type MeshLocalDeps = {
  ctx: () => ServerContext
  peers: () => PeerService | undefined
}

// This gateway's answers to its paired gateways, read from its own state on every frame.
export function createMeshLocal(deps: MeshLocalDeps): MeshLocal {
  const agents = () => deps.ctx().agents

  const sessions = async (): Promise<SessionInfo[]> => {
    const ctx = deps.ctx()
    const live = ctx.registry.list()
    const seen = new Set(live.map((info) => info.id))
    const dormant = (await ctx.parking.listInfo()).filter((info) => !seen.has(info.id))
    return [...live, ...dormant].filter((info) => ctx.agents.tombstone(info.id) === undefined).map((info) => ctx.projects.withProject(info))
  }

  const teamSpans = async (agent: StoredAgent, asker: string): Promise<boolean> => {
    const lead = agent.lead
    if (lead === undefined || !lead.includes(':')) {
      const team = lead === undefined ? agent : agents().get(lead)
      return team?.remoteMembers?.some((member) => member.gatewayId === asker) === true
    }
    const at = lead.indexOf(':')
    const gatewayId = lead.slice(0, at)
    if (gatewayId === asker) {
      return true
    }
    try {
      const gateways = await deps
        .ctx()
        .mesh?.request<unknown>(gatewayId, 'teamGateways', { lead: lead.slice(at + 1), member: agent.id, op: agent.leadOp })
      return Array.isArray(gateways) && gateways.includes(asker)
    } catch {
      return false
    }
  }

  const list = async (asker: string): Promise<MeshListRow[]> => {
    const rows: MeshListRow[] = []
    for (const info of await sessions()) {
      const agent = agents().get(info.id)
      if (!agent || !info.agent || info.scope !== undefined) {
        continue
      }
      const exposed = isExposed(agent.exposure) && agent.lead === undefined
      const spans = await teamSpans(agent, asker)
      if (exposed || spans) {
        rows.push({ session: peerSummary(info), agent: info.agent })
      }
    }
    return rows
  }

  const answer = async (
    asker: string,
    method: string,
    params: Record<string, unknown>,
    valid: () => boolean = () => true,
  ): Promise<unknown> => {
    switch (method) {
      case 'peek': {
        const sender = readMeshSender(params.sender)
        if (!sender || typeof params.target !== 'string') {
          throw new Error('peek names a target and a sender')
        }
        const recent = typeof params.recent === 'number' ? params.recent : undefined
        return (await peersOrThrow().meshPeek(asker, params.target, sender, recent)) ?? null
      }
      case 'send': {
        const sender = readMeshSender(params.sender)
        if (!sender || typeof params.target !== 'string' || typeof params.text !== 'string') {
          throw new Error('send names a target, a sender and the text')
        }
        return await peersOrThrow().meshSend(asker, params.target, sender, params.text, valid)
      }
      case 'reset': {
        const by = readMeshSender(params.by)
        if (!by || typeof params.target !== 'string') {
          throw new Error('reset names a target and who asks')
        }
        return await peersOrThrow().meshReset(
          asker,
          params.target,
          by,
          typeof params.prompt === 'string' ? params.prompt : undefined,
          valid,
        )
      }
      case 'question': {
        const by = readMeshSender(params.by)
        if (!by || typeof params.target !== 'string' || typeof params.request !== 'object' || params.request === null) {
          throw new Error('question requires a target, sender and request')
        }
        return await deps.ctx().questions.meshChange(asker, params.target, by, params.request as Record<string, unknown>, valid)
      }
      case 'goal': {
        const by = readMeshSender(params.by)
        if (!by || typeof params.target !== 'string' || typeof params.change !== 'object' || params.change === null) {
          throw new Error('goal names a target, who asks and the change')
        }
        return await deps.ctx().goals.meshChange(asker, params.target, by, params.change as Record<string, unknown>, valid)
      }
      case 'join': {
        return await join(asker, params, valid)
      }
      case 'leave': {
        return await leave(asker, params, valid)
      }
      case 'teamGateways': {
        const lead = typeof params.lead === 'string' ? agents().get(params.lead) : undefined
        const member = lead?.remoteMembers?.find(
          (entry) => entry.gatewayId === asker && entry.agentId === params.member && entry.op === params.op,
        )
        return member ? [...new Set(lead!.remoteMembers!.map((entry) => entry.gatewayId))] : []
      }
      case 'isMember': {
        return isMember(asker, params)
      }
      default: {
        throw new Error(`unknown mesh method: ${method}`)
      }
    }
  }

  const peersOrThrow = (): PeerService => {
    const peers = deps.peers()
    if (!peers) {
      throw new Error('peer messaging is turned off on that gateway')
    }
    return peers
  }

  const join = async (asker: string, params: Record<string, unknown>, valid: () => boolean): Promise<{ ok: true; lead: string }> => {
    const member = params.member as { agentId?: unknown; name?: unknown } | undefined
    if (typeof params.lead !== 'string' || typeof member?.agentId !== 'string' || member.agentId.includes(':')) {
      throw new Error('join names a lead and a member')
    }
    if (typeof params.op !== 'string' || params.op.length === 0 || params.op.length > 200) {
      throw new Error('join needs an operation id')
    }
    const op = params.op
    const agentId = member.agentId
    const name = typeof member.name === 'string' && member.name.length <= 64 ? member.name : agentId
    const outcome = await agents().patch(params.lead, (lead) => {
      if (!valid()) {
        return { status: 409, error: 'the mesh link changed' }
      }
      if (lead.lead !== undefined) {
        return { status: 409, error: `${lead.name} is a member of a team; teams are one level deep` }
      }
      if (agents().joining(lead.id)) {
        return { status: 409, error: `${lead.name} is joining a team itself; teams are one level deep` }
      }
      const others = (lead.remoteMembers ?? []).filter((m) => !(m.gatewayId === asker && m.agentId === agentId))
      const gateway = deps.ctx().mesh?.pairName(asker)
      const joined = { gatewayId: asker, agentId, name, ...(gateway ? { gateway } : {}), at: Date.now(), op }
      return { ...lead, remoteMembers: [...others, joined] }
    })
    if (isAgentRefusal(outcome)) {
      throw new Error(outcome.status === 404 ? `no such agent: ${params.lead}` : outcome.error)
    }
    return { ok: true, lead: outcome.name }
  }

  const leave = async (asker: string, params: Record<string, unknown>, valid: () => boolean): Promise<'ok'> => {
    if (typeof params.lead !== 'string' || typeof params.member !== 'string') {
      throw new Error('leave names a lead and a member')
    }
    await clearEdge(asker, { lead: params.lead, member: params.member, op: readOp(params.op) }, valid)
    return 'ok'
  }

  // `joining` is neither answer: a reconcile mid-join must not clear the edge the join is about to commit.
  const isMember = (asker: string, params: Record<string, unknown>): 'yes' | 'no' | 'unknown-agent' | 'joining' => {
    const { lead, member } = params
    const op = readOp(params.op)
    if (typeof lead !== 'string' || typeof member !== 'string') {
      throw new Error('isMember names a lead and a member')
    }
    if (agents().joining(lead) || agents().joining(member)) {
      return 'joining'
    }
    const localLead = agents().get(lead)
    if (localLead) {
      return localLead.remoteMembers?.some((m) => m.gatewayId === asker && m.agentId === member && m.op === op) ? 'yes' : 'no'
    }
    const localMember = agents().get(member)
    if (localMember) {
      return localMember.lead === `${asker}:${lead}` && localMember.leadOp === op ? 'yes' : 'no'
    }
    return 'unknown-agent'
  }

  const edges = (peer: string): MeshEdge[] => {
    const found: MeshEdge[] = []
    for (const info of agents().indexed()) {
      if (info.lead?.startsWith(`${peer}:`)) {
        found.push({ lead: info.lead.slice(peer.length + 1), member: info.id, op: info.leadOp })
      }
      for (const member of info.remoteMembers ?? []) {
        if (member.gatewayId === peer) {
          found.push({ lead: info.id, member: member.agentId, op: member.op })
        }
      }
    }
    return found
  }

  const clearEdge = async (peer: string, edge: MeshEdge, valid: () => boolean = () => true): Promise<void> => {
    if (agents().get(edge.lead)) {
      await agents().patch(edge.lead, (lead) => {
        if (!valid()) {
          return lead
        }
        const kept = (lead.remoteMembers ?? []).filter((m) => !(m.gatewayId === peer && m.agentId === edge.member && m.op === edge.op))
        if (kept.length === (lead.remoteMembers ?? []).length) {
          return lead
        }
        const { remoteMembers: _gone, ...rest } = lead
        return kept.length ? { ...rest, remoteMembers: kept } : rest
      })
      return
    }
    if (agents().get(edge.member)?.lead === `${peer}:${edge.lead}`) {
      await agents().patch(edge.member, (member) => {
        if (!valid() || member.lead !== `${peer}:${edge.lead}` || member.leadOp !== edge.op) {
          return member
        }
        const { lead: _lead, leadOp: _op, remoteLead: _far, ...rest } = member
        return rest
      })
    }
  }

  const renamed = async (peer: string, name: string): Promise<void> => {
    for (const info of agents().indexed()) {
      const leads = info.remoteMembers?.some((member) => member.gatewayId === peer && member.gateway !== name)
      const follows = info.lead?.startsWith(`${peer}:`) && info.remoteLead !== undefined && info.remoteLead.gateway !== name
      if (!leads && !follows) {
        continue
      }
      await agents().patch(info.id, (agent) => ({
        ...agent,
        ...(agent.remoteMembers
          ? { remoteMembers: agent.remoteMembers.map((member) => (member.gatewayId === peer ? { ...member, gateway: name } : member)) }
          : {}),
        ...(agent.lead?.startsWith(`${peer}:`) && agent.remoteLead ? { remoteLead: { ...agent.remoteLead, gateway: name } } : {}),
      }))
    }
  }

  return { list, answer, edges, clearEdge, renamed }
}

// The mover's side of a cross-gateway join: reserved as joining while it asks; on a refusal it releases, on an unknown
// outcome it sends `leave` best effort and releases.
export async function joinRemoteLead(
  ctx: ServerContext,
  id: string,
  gatewayId: string,
  leadId: string,
): Promise<StoredAgent | AgentRefusal> {
  const mesh = ctx.mesh
  const agents = ctx.agents
  const mover = agents.get(id)
  if (!mover) {
    return { status: 404, error: `no such agent: ${id}` }
  }
  if (!mesh || !mesh.pairs().some((pair) => pair.gatewayId === gatewayId)) {
    return { status: 404, error: `this gateway is not paired with ${gatewayId}` }
  }
  const qualified = `${gatewayId}:${leadId}`
  if (mover.lead === qualified) {
    return mover
  }
  if (agents.hasMembers(id)) {
    return { status: 409, error: `${mover.name} leads a team; teams are one level deep` }
  }
  if (!agents.reserveJoining(id)) {
    return { status: 409, error: `${mover.name} is already joining a team` }
  }
  const op = randomUUID()
  const generation = mesh.generation(gatewayId)
  try {
    let leadName: unknown
    try {
      leadName = (await mesh.request<{ lead?: unknown }>(gatewayId, 'join', { lead: leadId, op, member: { agentId: id, name: mover.name } }))?.lead
    } catch (error) {
      if (error instanceof MeshUnreachableError) {
        return { status: 409, error: error.message }
      }
      if (isUnknownOutcome(error)) {
        void mesh.request(gatewayId, 'leave', { lead: leadId, member: id, op }).catch(() => {})
        return { status: 504, error: `${mesh.pairName(gatewayId) ?? gatewayId} did not answer; the join did not go through` }
      }
      return { status: 409, error: error instanceof Error ? error.message : String(error) }
    }
    const before = agents.get(id)
    const outcome = await agents
      .patch(id, (current) => {
        if (!mesh.online(gatewayId) || mesh.generation(gatewayId) !== generation) {
          return { status: 409, error: 'the mesh link changed while joining' }
        }
        return agents.hasMembers(current.id)
          ? { status: 409, error: `${current.name} leads a team; teams are one level deep` }
          : {
              ...current,
              lead: qualified,
              leadOp: op,
              remoteLead: { gateway: mesh.pairName(gatewayId) ?? gatewayId, name: typeof leadName === 'string' ? leadName.slice(0, 64) : leadId },
            }
      })
      .catch((error: unknown) => ({ status: 500, error: error instanceof Error ? error.message : String(error) }))
    if (isAgentRefusal(outcome)) {
      void mesh.request(gatewayId, 'leave', { lead: leadId, member: id, op }).catch(() => {})
      return outcome
    }
    if (before?.lead !== undefined && before.lead !== qualified) {
      announceLeave(ctx, id, before.lead, before.leadOp)
    }
    return outcome
  } finally {
    agents.releaseJoining(id)
  }
}

// Best effort: the other side drops its half; reconcile repairs a missed one.
export function announceLeave(ctx: ServerContext, memberId: string, lead: string, op?: string): void {
  const at = lead.indexOf(':')
  if (at <= 0 || !ctx.mesh) {
    return
  }
  void ctx.mesh.request(lead.slice(0, at), 'leave', { lead: lead.slice(at + 1), member: memberId, op }).catch(() => {})
}

export function announceRemoteMembersLeft(
  mesh: MeshService | undefined,
  leadId: string,
  members: readonly RemoteMember[] | undefined,
): void {
  for (const member of members ?? []) {
    void mesh?.request(member.gatewayId, 'leave', { lead: leadId, member: member.agentId, op: member.op }).catch(() => {})
  }
}

function readOp(value: unknown): string | undefined {
  if (value === undefined || typeof value === 'string') {
    return value
  }
  throw new Error('operation id must be a string')
}
