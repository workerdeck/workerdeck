import {
  REACTION_EMOJI,
  type Person,
  type Reaction,
  type ReactionEmoji,
  type ReactionTarget,
  type TypingSample,
} from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'
import type { TranscriptRow } from './transcript-rows.ts'

export const LIVE_BAR_FACES = 4
export const REACTION_FACES = 3

const FALLBACK_ID = /^(user|text)-\d+/
const BAR_MIN_CH = 3
const BAR_MAX_CH = 24
const CHARS_PER_CH = 12

export type LiveBarViewers = { faces: Person[]; more: number; count: number }
export type Typist = { person: Person; length: number }
export type ReactionGroup = { emoji: ReactionEmoji; people: Person[]; mine: boolean }

// The bar is about company: a viewer alone with the session draws nothing, however the count reads.
export function hasCompany(viewers: readonly Person[], selfKey: string | undefined): boolean {
  return viewers.some((person) => person.key !== selfKey)
}

export function liveBarViewers(viewers: readonly Person[], max = LIVE_BAR_FACES): LiveBarViewers {
  return { faces: viewers.slice(0, max), more: Math.max(0, viewers.length - max), count: viewers.length }
}

export function typists(viewers: readonly Person[], typing: readonly TypingSample[], selfKey: string | undefined): Typist[] {
  return typing.flatMap((sample) => {
    const person = sample.key === selfKey || sample.length <= 0 ? undefined : viewers.find((viewer) => viewer.key === sample.key)
    return person ? [{ person, length: sample.length }] : []
  })
}

export function typingBarCh(length: number): number {
  return Math.min(BAR_MAX_CH, BAR_MIN_CH + Math.floor(Math.max(0, length) / CHARS_PER_CH))
}

function targetOf(item: TranscriptItem): ReactionTarget | undefined {
  if (item.kind !== 'user' && item.kind !== 'assistant_text' && item.kind !== 'tool_call') {
    return undefined
  }
  if (item.parentToolUseId != null || FALLBACK_ID.test(item.id)) {
    return undefined
  }
  if ((item.kind === 'user' && item.queued) || (item.kind === 'assistant_text' && item.streaming)) {
    return undefined
  }
  return { kind: item.kind, id: item.id }
}

// A folded run names its real children; a Task names its own call, never the nested rows.
export function rowReactionTargets(row: TranscriptRow): ReactionTarget[] {
  if ('line' in row || 'text' in row) {
    return []
  }
  const items = 'task' in row ? [row.task] : 'run' in row ? row.run : [row.item]
  return items.flatMap((item) => targetOf(item) ?? [])
}

export function reactionKey(target: ReactionTarget): string {
  return `${target.kind}\u0000${target.id}`
}

export function reactionIndex(reactions: readonly Reaction[]): Map<string, Reaction[]> {
  const index = new Map<string, Reaction[]>()
  for (const reaction of reactions) {
    const key = reactionKey(reaction)
    const list = index.get(key)
    if (list) {
      list.push(reaction)
    } else {
      index.set(key, [reaction])
    }
  }
  return index
}

export function reactionGroups(marks: readonly Reaction[], selfKey: string | undefined): ReactionGroup[] {
  return REACTION_EMOJI.flatMap((emoji) => {
    const people = marks.filter((mark) => mark.emoji === emoji).map((mark) => mark.by)
    return people.length ? [{ emoji, people, mine: selfKey !== undefined && people.some((person) => person.key === selfKey) }] : []
  })
}
