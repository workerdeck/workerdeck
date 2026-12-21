import type { SessionInfo, SessionStatus } from '@workerdeck/protocol'

export type AgentStatusState = 'idle' | 'working' | 'attention'

export type AgentStatus = { state: AgentStatusState; text: string; since?: number; questionCount?: number }

export type AgentActivity = { text: string; since: number }

// `activity: null` says the live fold has none; absent defers to the info's.
export type LiveAgentReadings = {
  status?: SessionStatus
  pendingPermissionCount?: number
  pendingQuestionCount?: number
  openQuestions?: number
  activity?: AgentActivity | null
}

export const WAITING_FOR_APPROVAL = 'Waiting for approval'
export const ASKING_A_QUESTION = 'Asking a question'

export function agentStatus(info: SessionInfo, live?: LiveAgentReadings): AgentStatus {
  const status = live?.status ?? info.status
  const pending = live?.pendingPermissionCount ?? info.pendingPermissionCount
  const asking = live?.pendingPermissionCount === undefined ? (info.pendingQuestionCount ?? 0) : (live.pendingQuestionCount ?? 0)
  const questionCount = asking + (live?.openQuestions ?? info.openQuestions ?? 0)
  const questions = questionCount ? { questionCount } : {}
  const activity = live?.activity === undefined ? info.activity : (live.activity ?? undefined)
  const since = activity?.since
  if (pending > 0 || status === 'awaiting_approval') {
    const text = pending > 0 && asking === pending ? ASKING_A_QUESTION : WAITING_FOR_APPROVAL
    return { state: 'attention', text, ...questions, ...(since !== undefined ? { since } : {}) }
  }
  if (status === 'running' || status === 'starting') {
    const text = activity?.text || (status === 'starting' ? 'Starting' : 'Working')
    return { state: 'working', text, ...questions, ...(since !== undefined ? { since } : {}) }
  }
  return { state: 'idle', text: '', ...questions }
}
