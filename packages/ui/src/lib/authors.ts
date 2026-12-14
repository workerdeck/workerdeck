import { authorKey, sameAuthor, type MessageAuthor } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'
import type { Tone } from '../components/terminal/row.tsx'

const PERSON_TONES: readonly Tone[] = ['blue', 'green', 'yellow', 'magenta']

// One tone per person, the same in every client and every session.
export function personTone(author: MessageAuthor): Tone {
  let hash = 0
  for (const char of authorKey(author)) {
    hash = (hash * 31 + char.charCodeAt(0)) | 0
  }
  return PERSON_TONES[Math.abs(hash) % PERSON_TONES.length]!
}

// Your own messages draw as they always did; only someone else's keep the author that names them. Without `you` the
// gateway names nobody, so nothing is named.
export function othersAuthors(items: TranscriptItem[], you: MessageAuthor | undefined): TranscriptItem[] {
  let changed: TranscriptItem[] | undefined
  items.forEach((item, index) => {
    if (item.kind === 'user' && item.author && (you === undefined || sameAuthor(item.author, you))) {
      changed ??= items.slice()
      const { author: _own, ...rest } = item
      changed[index] = rest
    }
    if (item.kind === 'tool_call' && item.answeredBy && (you === undefined || sameAuthor(item.answeredBy.author, you))) {
      changed ??= items.slice()
      const { answeredBy: _own, ...rest } = item
      changed[index] = rest
    }
  })
  return changed ?? items
}
