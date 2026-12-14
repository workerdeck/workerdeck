import { isPeerSendTool, messageSpeaker, SELF_SPEAKER, type MessageAuthor, type RowSpeech, type Speaker } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'
import type { TranscriptRow } from '../components/agent/transcript-rows.ts'

export function itemSpeaker(item: TranscriptItem, you?: MessageAuthor): Speaker {
  return item.kind === 'user' ? messageSpeaker(item, you) : SELF_SPEAKER
}

export function rowSpeech(row: TranscriptRow | undefined, you?: MessageAuthor): RowSpeech {
  if (!row || 'line' in row || 'text' in row) {
    return {}
  }
  if (!('item' in row)) {
    return { speaker: SELF_SPEAKER }
  }
  const peerSend = row.item.kind === 'tool_call' && isPeerSendTool(row.item.name)
  return { speaker: itemSpeaker(row.item, you), ...(peerSend ? { peerSend } : {}) }
}
