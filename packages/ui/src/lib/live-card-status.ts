import type { CardStatus, SessionInfo } from '@workerdeck/protocol'
import { agentStatus, type AgentStatus } from './agent-status.ts'

export type LiveCardStatus = CardStatus & { state: AgentStatus['state'] }

export function liveCardStatus(info: SessionInfo): LiveCardStatus | undefined {
  const live = agentStatus(info)
  if (live.state === 'working') {
    return { text: live.text.endsWith('…') ? live.text : `${live.text}…`, source: 'state', state: live.state }
  }
  if (live.state === 'attention') {
    return { text: live.text, source: 'state', state: live.state }
  }
  return info.statusLabel?.text ? { text: info.statusLabel.text, source: 'label', state: live.state } : undefined
}
