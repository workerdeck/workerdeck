import { createRequire } from 'node:module'
import { getSessionMessages, type SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import type { MessageAuthor, SessionEventBody } from '@workerdeck/protocol'
import { replayedAuthor } from '../../lib/authors.ts'
import { isSyntheticUserText, toApiMessage } from '../../lib/normalize.ts'
import { withoutPeerContextMessage, type RestoredMessage } from '../../lib/peers.ts'
import { AddressedThinking, apiMessageId } from './addressed-thinking.ts'
import { isReplayedGoalCommand } from './goals.ts'

export function claudeHistoryBodies(m: SessionMessage, addressed: AddressedThinking, firstAuthor?: MessageAuthor): SessionEventBody[] {
  if (m.type === 'user') {
    const raw = toApiMessage(m.message)
    const restored: RestoredMessage = m.parent_tool_use_id == null ? withoutPeerContextMessage(raw) : { message: raw }
    const { message, origin, notice } = restored
    const notices = notice ? [notice] : []
    if (notice && message.content.length === 0) {
      return notices
    }
    const synthetic = isSyntheticUserText(message) || isReplayedGoalCommand(message)
    const author = m.parent_tool_use_id == null && !synthetic ? replayedAuthor(message, restored, firstAuthor) : undefined
    return [
      {
        type: 'user_message',
        message,
        parentToolUseId: m.parent_tool_use_id,
        replay: true,
        synthetic: synthetic ? true : undefined,
        ...(origin ? { origin } : {}),
        ...(author ? { author } : {}),
        uuid: m.uuid,
      },
      ...notices,
    ]
  }
  if (m.type === 'assistant') {
    return [
      addressed.stamp(apiMessageId(m.message), {
        type: 'assistant_message',
        message: toApiMessage(m.message),
        parentToolUseId: m.parent_tool_use_id,
        replay: true,
        uuid: m.uuid,
      }),
    ]
  }
  return []
}

export function claudeHistoryEvents(messages: readonly SessionMessage[]): SessionEventBody[] {
  const addressed = new AddressedThinking()
  return messages.flatMap((m) => claudeHistoryBodies(m, addressed))
}

export function resolveClaudeSdkEntry(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk')
  } catch {
    return undefined
  }
}

export function claudeSessionMessages(sessionId: string, options: { dir?: string }): Promise<SessionMessage[]> {
  return getSessionMessages(sessionId, options)
}
