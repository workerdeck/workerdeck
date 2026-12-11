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

  const list = async (asker: string): Promise<MeshListRow[]> => {
    const rows: MeshListRow[] = []
    for (const info of await sessions()) {
      const agent = agents().get(info.id)
      if (!agent || !info.agent || info.scope !== undefined) {
        continue
      }
      const exposed = isExposed(agent.exposure) && agent.lead === undefined
      const spans = agent.lead?.startsWith(`${asker}:`) === true || agent.remoteMembers?.some((m) => m.gatewayId === asker) === true
      if (exposed || spans) {
        rows.push({ session: peerSummary(info), agent: info.agent })
      }
    }
    return rows
  }

  const answer = async (asker: string, method: string, params: Record<string, unknown>): Promise<unknown> => {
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
        const hops = Array.isArray(params.hops) ? params.hops.filter((hop): hop is string => typeof hop === 'string').slice(0, 64) : []
        return await peersOrThrow().meshSend(asker, params.target, sender, params.text, hops)
      }
      case 'reset': {
        const by = readMeshSender(params.by)
        if (!by || typeof params.target !== 'string') {
          throw new Error('reset names a target and who asks')
        }
        return await peersOrThrow().meshReset(asker, params.target, by, typeof params.prompt === 'string' ? params.prompt : undefined)
      }
      case 'goal': {
        const by = readMeshSender(params.by)
        if (!by || typeof params.target !== 'string' || typeof params.change !== 'object' || params.change === null) {
          throw new Error('goal names a target, who asks and the change')
        }
        return await deps.ctx().goals.meshChange(asker, params.target, by, params.change as Record<string, unknown>)
      }
      case 'join': {
        return await join(asker, params)
      }
      case 'leave': {
        return await leave(asker, params)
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

  const join = async (asker: string, params: Record<string, unknown>): Promise<{ ok: true; lead: string }> => {
    const member = params.member as { agentId?: unknown; name?: unknown } | undefined
    if (typeof params.lead !== 'string' || typeof member?.agentId !== 'string' || member.agentId.includes(':')) {
      throw new Error('join names a lead and a member')
    }
    const agentId = member.agentId
    const name = typeof member.name === 'string' && member.name.length <= 64 ? member.name : agentId
    const outcome = await agents().patch(params.lead, (lead) => {
      if (lead.lead !== undefined) {
        return { status: 409, error: `${lead.name} is a member of a team; teams are one level deep` }
      }
      if (agents().joining(lead.id)) {
        return { status: 409, error: `${lead.name} is joining a team itself; teams are one level deep` }
      }
      const others = (lead.remoteMembers ?? []).filter((m) => !(m.gatewayId === asker && m.agentId === agentId))
      return { ...lead, remoteMembers: [...others, { gatewayId: asker, agentId, name, at: Date.now() }] }
    })
    if (isAgentRefusal(outcome)) {
      throw new Error(outcome.status === 404 ? `no such agent: ${params.lead}` : outcome.error)
    }
    return { ok: true, lead: outcome.name }
  }

  const leave = async (asker: string, params: Record<string, unknown>): Promise<'ok'> => {
    if (typeof params.lead !== 'string' || typeof params.member !== 'string') {
      throw new Error('leave names a lead and a member')
    }
    await clearEdge(asker, { lead: params.lead, member: params.member })
    return 'ok'
  }

  // `joining` is neither answer: a reconcile mid-join must not clear the edge the join is about to commit.
  const isMember = (asker: string, params: Record<string, unknown>): 'yes' | 'no' | 'unknown-agent' | 'joining' => {
    const { lead, member } = params
    if (typeof lead !== 'string' || typeof member !== 'string') {
      throw new Error('isMember names a lead and a member')
    }
    if (agents().joining(lead) || agents().joining(member)) {
      return 'joining'
    }
    const localLead = agents().get(lead)
    if (localLead) {
      return localLead.remoteMembers?.some((m) => m.gatewayId === asker && m.agentId === member) ? 'yes' : 'no'
    }
    const localMember = agents().get(member)
    if (localMember) {
      return localMember.lead === `${asker}:${lead}` ? 'yes' : 'no'
    }
    return 'unknown-agent'
  }

  const edges = (peer: string): MeshEdge[] => {
    const found: MeshEdge[] = []
    for (const info of agents().list()) {
      if (info.lead?.startsWith(`${peer}:`)) {
        found.push({ lead: info.lead.slice(peer.length + 1), member: info.id })
      }
      for (const member of info.remoteMembers ?? []) {
        if (member.gatewayId === peer) {
          found.push({ lead: info.id, member: member.agentId })
        }
      }
    }
    return found
  }

  const clearEdge = async (peer: string, edge: MeshEdge): Promise<void> => {
    if (agents().get(edge.lead)) {
      await agents().patch(edge.lead, (lead) => {
        const kept = (lead.remoteMembers ?? []).filter((m) => !(m.gatewayId === peer && m.agentId === edge.member))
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
        if (member.lead !== `${peer}:${edge.lead}`) {
          return member
        }
        const { lead: _lead, ...rest } = member
        return rest
      })
    }
  }

  return { list, answer, edges, clearEdge }
}

// The mover's side of a cross-gateway join: reserved as joining while it asks; on a refusal it releases, on an unknown
// outcome it sends `leave` best effort and releases.
export async function joinRemoteLead(ctx: ServerContext, id: string, gatewayId: string, leadId: string): Promise<StoredAgent | AgentRefusal> {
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
  try {
    try {
      await mesh.request(gatewayId, 'join', { lead: leadId, member: { agentId: id, name: mover.name } })
    } catch (error) {
      if (error instanceof MeshUnreachableError) {
        return { status: 409, error: error.message }
      }
      if (isUnknownOutcome(error)) {
        void mesh.request(gatewayId, 'leave', { lead: leadId, member: id }).catch(() => {})
        return { status: 504, error: `${mesh.pairName(gatewayId) ?? gatewayId} did not answer; the join did not go through` }
      }
      return { status: 409, error: error instanceof Error ? error.message : String(error) }
    }
    const before = agents.get(id)?.lead
    const outcome = await agents
      .patch(id, (current) => (agents.hasMembers(current.id) ? { status: 409, error: `${current.name} leads a team; teams are one level deep` } : { ...current, lead: qualified }))
      .catch((error: unknown) => ({ status: 500, error: error instanceof Error ? error.message : String(error) }))
    if (isAgentRefusal(outcome)) {
      void mesh.request(gatewayId, 'leave', { lead: leadId, member: id }).catch(() => {})
      return outcome
    }
    if (before !== undefined && before !== qualified) {
      announceLeave(ctx, id, before)
    }
    return outcome
  } finally {
    agents.releaseJoining(id)
  }
}

// Best effort: the other side drops its half; reconcile repairs a missed one.
export function announceLeave(ctx: ServerContext, memberId: string, lead: string): void {
  const at = lead.indexOf(':')
  if (at <= 0 || !ctx.mesh) {
    return
  }
  void ctx.mesh.request(lead.slice(0, at), 'leave', { lead: lead.slice(at + 1), member: memberId }).catch(() => {})
}

export function announceRemoteMembersLeft(mesh: MeshService | undefined, leadId: string, members: readonly RemoteMember[] | undefined): void {
  for (const member of members ?? []) {
    void mesh?.request(member.gatewayId, 'leave', { lead: leadId, member: member.agentId }).catch(() => {})
  }
}
