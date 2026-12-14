import { sessionCardActions, type MeshRow, type SessionCardAction, type SessionInfo } from '@workerdeck/protocol'

export const SESSION_ACTIONS = [
  'stop',
  'moveToPanel',
  'openInEditor',
  'setStatus',
  'setGoal',
  'pauseGoal',
  'resumeGoal',
  'clearGoal',
  'newConversation',
  'sleep',
  'leaveTeam',
  'addToTeam',
  'dissolveTeam',
  'changeAvatar',
  'keepAgent',
  'editSettings',
  'expose',
  'conversations',
  'deleteAgent',
  'delete',
] as const

export type SessionAction = (typeof SESSION_ACTIONS)[number]

export function sessionActionCommand(action: SessionAction | 'more'): string {
  return `workerdeck.session.${action}`
}

export type SessionMenuContext = { hostId: string; sessionId: string }

export function teamLeadsFor(sessions: readonly SessionInfo[], info: SessionInfo): SessionInfo[] {
  const agent = info.agent
  return sessions.filter((s) => s.agent && s.agent.lead === undefined && s.agent.id !== agent?.id && s.id !== info.id)
}

// The leads on paired gateways an agent here can join: online, top-level, reported by this agent's own gateway.
export function remoteLeadsFor(mesh: readonly MeshRow[] | undefined): MeshRow[] {
  return (mesh ?? []).filter((row) => row.online && row.agent !== undefined && row.agent.lead === undefined)
}

export function sessionActions(info: SessionInfo, at: { surface?: 'editor' | 'panel'; hasLeads: boolean }): SessionAction[] {
  const card = sessionCardActions(info, at.hasLeads)
  const agent = info.agent !== undefined
  const surface: Record<Exclude<SessionAction, SessionCardAction>, boolean> = {
    stop: info.status === 'running' || info.status === 'starting',
    moveToPanel: at.surface === 'editor',
    openInEditor: at.surface !== 'editor',
    setStatus: true,
    keepAgent: info.agent?.temporary === true,
    editSettings: agent,
    conversations: true,
    deleteAgent: agent,
    delete: !agent,
  }
  return SESSION_ACTIONS.filter((action) => (action in surface ? surface[action as keyof typeof surface] : card.has(action as SessionCardAction)))
}

export function sessionMenuContext(info: SessionInfo, hostId: string, at: { surface?: 'editor' | 'panel'; hasLeads: boolean }): string {
  const flags = Object.fromEntries(sessionActions(info, at).map((action) => [`wd_${action}`, true]))
  return JSON.stringify({ webviewSection: 'session', hostId, sessionId: info.id, preventDefaultContextMenuItems: true, ...flags })
}
