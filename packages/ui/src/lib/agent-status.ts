import type { SessionInfo, SessionStatus } from '@workerdeck/protocol'

export type AgentStatusState = 'idle' | 'working' | 'attention'

export type AgentStatus = { state: AgentStatusState; text: string; since?: number }

export type AgentActivity = { text: string; since: number }

// What a client that follows the session's own events knows ahead of the polled `SessionInfo`. Each field wins over the
// info's when present; `activity: null` says the live fold has none, where absent defers to the info.
export type LiveAgentReadings = {
  status?: SessionStatus
  pendingPermissionCount?: number
  activity?: AgentActivity | null
}

export const WAITING_FOR_APPROVAL = 'Waiting for approval'

export function agentStatus(info: SessionInfo, live?: LiveAgentReadings): AgentStatus {
  const status = live?.status ?? info.status
  const pending = live?.pendingPermissionCount ?? info.pendingPermissionCount
  const activity = live?.activity === undefined ? (info as { activity?: AgentActivity }).activity : (live.activity ?? undefined)
  const since = activity?.since
  if (pending > 0 || status === 'awaiting_approval') {
    return { state: 'attention', text: WAITING_FOR_APPROVAL, ...(since !== undefined ? { since } : {}) }
  }
  if (status === 'running' || status === 'starting') {
    const text = activity?.text || (status === 'starting' ? 'Starting' : 'Working')
    return { state: 'working', text, ...(since !== undefined ? { since } : {}) }
  }
  return { state: 'idle', text: '' }
}
