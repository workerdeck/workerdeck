import type { SessionEventBody } from './index.ts'
import type { Person } from './presence.ts'

export const REACTION_EMOJI = ['heart', 'thumbs_up', 'laugh', 'celebrate'] as const
export const REACTION_ID_MAX = 256
export const LOCAL_COMMAND_OUTPUT = /^<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>$/
export const LOCAL_COMMAND_CAVEAT = '<local-command-caveat>'
export type ReactionEmoji = (typeof REACTION_EMOJI)[number]
export type ReactionTarget = { kind: 'user' | 'assistant_text' | 'tool_call'; id: string }
export type Reaction = ReactionTarget & { emoji: ReactionEmoji; by: Person }
export type ReactionChange = ReactionTarget & { emoji: ReactionEmoji; present: boolean }
export type SetReactionRequest = ReactionChange & { expectedSelfKey: string }
export type ReactionsFrame = { type: 'reactions'; conversation: number; revision: number; items: Reaction[] }

export function assistantBlockId(uuid: string, index: number): string {
  return `${uuid}-${index}`
}

export function validReactionId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= REACTION_ID_MAX
}

export function reactionTargets(event: SessionEventBody): ReactionTarget[] {
  if ((event.type !== 'assistant_message' && event.type !== 'user_message') || event.parentToolUseId != null) {
    return []
  }
  const { content } = event.message
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content
  if (event.type === 'user_message') {
    if (event.synthetic || event.shell || !validReactionId(event.uuid)) {
      return []
    }
    const text = blocks.some(
      (block) =>
        block.type === 'text' &&
        typeof block.text === 'string' &&
        !LOCAL_COMMAND_OUTPUT.test(block.text.trim()) &&
        !block.text.trimStart().startsWith(LOCAL_COMMAND_CAVEAT),
    )
    return text ? [{ kind: 'user', id: event.uuid }] : []
  }
  const targets: ReactionTarget[] = []
  blocks.forEach((block, index) => {
    if (block.type === 'text' && validReactionId(event.uuid)) {
      const id = assistantBlockId(event.uuid, index)
      if (validReactionId(id)) {
        targets.push({ kind: 'assistant_text', id })
      }
    } else if (block.type === 'tool_use' && validReactionId(block.id)) {
      targets.push({ kind: 'tool_call', id: block.id })
    }
  })
  return targets
}
