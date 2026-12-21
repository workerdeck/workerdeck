import type { CardStatus, SessionInfo } from '@workerdeck/protocol'
import { agentStatus, type AgentStatus } from './agent-status.ts'

export type LiveCardStatus = CardStatus & Pick<AgentStatus, 'state' | 'questionCount'>

export function liveCardStatus(info: SessionInfo): LiveCardStatus | undefined {
  const live = agentStatus(info)
  const questions = live.questionCount ? { questionCount: live.questionCount } : {}
  if (live.state === 'working') {
    return { text: live.text.endsWith('…') ? live.text : `${live.text}…`, source: 'state', state: live.state, ...questions }
  }
  if (live.state === 'attention') {
    return { text: live.text, source: 'state', state: live.state, ...questions }
  }
  return info.statusLabel?.text ? { text: info.statusLabel.text, source: 'label', state: live.state, ...questions } : undefined
}
