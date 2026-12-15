import { sameAuthor, type MessageAuthor } from './authors.ts'
import type { MessageOrigin } from './index.ts'

export type Speaker = { kind: 'person'; author?: MessageAuthor } | { kind: 'agent'; name: string; sessionId?: string } | { kind: 'self' }

export type SpokenMessage = { origin?: Pick<MessageOrigin, 'kind' | 'name' | 'sessionId'>; author?: MessageAuthor }

// What one transcript row says about who speaks: nobody for a row that is not speech (a recap, a brief), and whether
// the row is a peer send, which draws its own "X to Y" line.
export type RowSpeech = { speaker?: Speaker; peerSend?: boolean }

export const SELF_SPEAKER: Speaker = { kind: 'self' }

export const UNNAMED_PEER = 'peer'

export const YOU = 'You'

// Who wrote a user message: the peer agent it came from, else its author, else the reader.
export function messageSpeaker(message: SpokenMessage, you?: MessageAuthor): Speaker {
  const origin = message.origin
  if (origin?.kind === 'peer') {
    return { kind: 'agent', name: origin.name ?? UNNAMED_PEER, sessionId: origin.sessionId }
  }
  return { kind: 'person', author: message.author ?? you }
}

export function speakerKey(speaker: Speaker | undefined): string | undefined {
  if (!speaker) {
    return undefined
  }
  if (speaker.kind === 'self') {
    return 'self'
  }
  return speaker.kind === 'agent' ? `agent:${speaker.name}` : `person:${speaker.author?.login ?? speaker.author?.name ?? ''}`
}

export function speakerLabel(speaker: Speaker, selfName: string, you?: MessageAuthor): string {
  if (speaker.kind === 'self') {
    return selfName
  }
  if (speaker.kind === 'agent') {
    return speaker.name
  }
  return !speaker.author || sameAuthor(speaker.author, you) ? YOU : speaker.author.name
}

// The speaker whose turn opens at `current`: set where the speaker differs from the row before.
export function turnSpeaker(previous: RowSpeech | undefined, current: RowSpeech | undefined): Speaker | undefined {
  const speaker = current?.speaker
  return speaker && speakerKey(speaker) !== speakerKey(previous?.speaker) ? speaker : undefined
}

// A peer send draws its own "X to Y" line, so the turn heading skips it and the row after it gets the plain one back.
export function headingSpeaker(previous: RowSpeech | undefined, current: RowSpeech | undefined): Speaker | undefined {
  if (current?.peerSend) {
    return undefined
  }
  return turnSpeaker(previous, current) ?? (previous?.peerSend ? current?.speaker : undefined)
}
