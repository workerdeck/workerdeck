import type { ApiMessage, MessageAuthor, MessageOrigin } from '@workerdeck/protocol'
import { isSlashCommand } from './local-command.ts'
import { isSyntheticUserText } from './normalize.ts'

// A person's unwrapped prompt in a replayed conversation is its first author's: wrapping starts at the second person.
export function replayedAuthor(
  message: ApiMessage,
  restored: { origin?: MessageOrigin; author?: MessageAuthor },
  firstAuthor: MessageAuthor | undefined,
): MessageAuthor | undefined {
  if (restored.author || restored.origin || !firstAuthor) {
    return restored.author
  }
  if (isSyntheticUserText(message)) {
    return undefined
  }
  const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content
  if (blocks.some((block) => block.type === 'tool_result')) {
    return undefined
  }
  const texts = blocks.filter((block) => block.type === 'text').map((block) => (block as { text?: unknown }).text)
  const last = texts.at(-1)
  if (typeof last === 'string' && (isSlashCommand(last) || last.trimStart().startsWith('<'))) {
    return undefined
  }
  return blocks.length > 0 ? firstAuthor : undefined
}
