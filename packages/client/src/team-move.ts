import type { WorkerDeckClient } from './index.ts'

// A drop in a session list, as the gateways see it. `lead: null` leaves the team; only an agent can join one. `hostId` is
// the client's own name for a gateway. A lead on another configured gateway is joined through the mover's gateway as
// `gatewayId:agentId`, which needs the two gateways paired; a host that already knows that id passes the mover's `hostId`.
export type TeamMovePlan = {
  mover: { hostId: string; sessionId: string; agentId?: string }
  lead: { hostId: string; agentId: string } | null
  order?: number
  siblings?: Array<{ hostId: string; agentId: string; order: number }>
}

// `committed: 'unknown'` means the mover's own gateway never answered, so the move may still have gone through. A paired
// gateway that never answers a join is the mover's gateway's 504: it withdrew the join, so that is a plain `no`.
export type TeamMoveOutcome = {
  committed: 'yes' | 'no' | 'unknown'
  error?: string
  unordered?: Array<{ hostId: string; agentId: string }>
}

type Step<T = unknown> = { ok: true; response: T } | { ok: false; definite: boolean; error: string }

// Throws only before its first change.
export async function runTeamMove(
  plan: TeamMovePlan,
  clientOf: (hostId: string) => WorkerDeckClient | undefined,
): Promise<TeamMoveOutcome> {
  const client = clientOf(plan.mover.hostId)
  if (!client) {
    throw new Error('that gateway is not configured here')
  }
  const lead = plan.lead
  const agentId = plan.mover.agentId
  let outcome: TeamMoveOutcome
  if (!lead) {
    outcome = agentId ? settle(await step(client.updateAgent(agentId, { lead: null }))) : { committed: 'yes' }
  } else if (!agentId) {
    throw new Error('only an agent can join a team, and this session is not one')
  } else {
    outcome = await join(plan, client, agentId, await leadIdOf(lead, plan.mover.hostId, clientOf))
  }
  if (outcome.committed !== 'yes') {
    return outcome
  }
  const unordered = [...(outcome.unordered ?? [])]
  for (const sibling of plan.siblings ?? []) {
    const done = await step(clientOf(sibling.hostId)?.updateAgent(sibling.agentId, { order: sibling.order }))
    if (!done.ok) {
      unordered.push({ hostId: sibling.hostId, agentId: sibling.agentId })
    }
  }
  return unordered.length ? { ...outcome, unordered } : outcome
}

async function leadIdOf(
  lead: { hostId: string; agentId: string },
  moverHostId: string,
  clientOf: (hostId: string) => WorkerDeckClient | undefined,
): Promise<string> {
  if (lead.hostId === moverHostId) {
    return lead.agentId
  }
  const gateway = clientOf(lead.hostId)
  if (!gateway) {
    throw new Error("the lead's gateway is not configured here")
  }
  const { gatewayId } = await gateway.meta()
  if (!gatewayId) {
    throw new Error("the lead's gateway cannot pair with other gateways; update it")
  }
  return `${gatewayId}:${lead.agentId}`
}

async function join(move: TeamMovePlan, gateway: WorkerDeckClient, agentId: string, leadId: string): Promise<TeamMoveOutcome> {
  return settle(await step(gateway.updateAgent(agentId, { lead: leadId, ...orderOf(move) })))
}

// The one sentence a host shows for a move that did not simply go through; undefined when there is nothing to say.
export function teamMoveMessage(outcome: TeamMoveOutcome): string | undefined {
  const parts: string[] = []
  if (outcome.committed === 'no') {
    parts.push(sentence(outcome.error ?? 'The move was refused'))
  } else if (outcome.committed === 'unknown') {
    parts.push(`The gateway did not answer, so the move may still have gone through${outcome.error ? ` (${outcome.error})` : ''}.`)
  }
  if (outcome.unordered?.length) {
    const count = outcome.unordered.length
    parts.push(`The team order of ${count} agent${count === 1 ? '' : 's'} was not saved; drag again to reorder.`)
  }
  return parts.length ? parts.join(' ') : undefined
}

async function step<T>(call: Promise<T> | undefined): Promise<Step<T>> {
  if (!call) {
    return { ok: false, definite: true, error: 'that gateway is not configured here' }
  }
  try {
    return { ok: true, response: await call }
  } catch (error) {
    const status = (error as { status?: unknown }).status
    return {
      ok: false,
      definite: typeof status === 'number' && (status < 500 || status === 504),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function orderOf(move: TeamMovePlan): { order?: number } {
  return move.order === undefined ? {} : { order: move.order }
}

function settle(result: Step): TeamMoveOutcome {
  if (result.ok) {
    return { committed: 'yes' }
  }
  return { committed: result.definite ? 'no' : 'unknown', error: result.error }
}

function sentence(text: string): string {
  const trimmed = text.trim()
  const capital = trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
  return /[.!?]$/.test(capital) ? capital : `${capital}.`
}
