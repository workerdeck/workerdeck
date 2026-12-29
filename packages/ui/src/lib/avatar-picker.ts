import type { AgentFace, FaceSwatch, SessionRow } from '@workerdeck/protocol'
import { faceProjectOf } from './face-svg.ts'

export type AvatarDialogAgent = { id: string; name: string; face?: AgentFace; project: FaceSwatch }
export type AvatarTarget = { hostId: string; sessionId: string }

export function avatarAgentFor(rows: readonly SessionRow[], target: AvatarTarget | undefined): AvatarDialogAgent | undefined {
  if (!target) {
    return undefined
  }
  const info = rows.find((row) => row.hostId === target.hostId && row.info.id === target.sessionId)?.info
  return info?.agent && { ...info.agent, project: faceProjectOf(info) }
}

export function supportsAvatarChanges(face: AgentFace | undefined): boolean {
  return face?.v === 2
}
