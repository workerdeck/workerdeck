import type { WorkerDeckClient } from './index.ts'

// A drop in a session list, as the gateways see it. `lead: null` leaves the team; only an agent can join one. `hostId` is
// the client's own name for a gateway.
export type TeamMovePlan = {
  mover: { hostId: string; sessionId: string; agentId?: string }
  lead: { hostId: string; agentId: string } | null
  order?: number
  siblings?: Array<{ hostId: string; agentId: string; order: number }>
}

// `committed: 'unknown'` means the gateway never answered the join, so it may still go through.
export type TeamMoveOutcome = {
  committed: 'yes' | 'no' | 'unknown'
  error?: string
  unordered?: Array<{ hostId: string; agentId: string }>
}

export const CROSS_GATEWAY_TEAMS = 'teams across gateways need paired gateways, which come with WorkerDeck mesh'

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
  } else if (lead.hostId !== plan.mover.hostId) {
    throw new Error(CROSS_GATEWAY_TEAMS)
  } else {
    outcome = await sameGateway(plan, client, agentId, lead.agentId)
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

async function sameGateway(move: TeamMovePlan, gateway: WorkerDeckClient, agentId: string, leadId: string): Promise<TeamMoveOutcome> {
  return settle(await step(gateway.updateAgent(agentId, { lead: leadId, ...orderOf(move) })))
}

// The one sentence a host shows for a move that did not simply go through; undefined when there is nothing to say.
export function teamMoveMessage(outcome: TeamMoveOutcome): string | undefined {
  const parts: string[] = []
  if (outcome.committed === 'no') {
    parts.push(sentence(outcome.error ?? 'The move was refused'))
  } else if (outcome.committed === 'unknown') {
    parts.push(`The gateway did not answer, so the join may still go through${outcome.error ? ` (${outcome.error})` : ''}.`)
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
      definite: typeof status === 'number' && status < 500,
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
