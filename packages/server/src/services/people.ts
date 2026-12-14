import { isSlashCommand, type SendMessageOptions } from '@workerdeck/core'
import { type MessageAuthor, sameAuthor } from '@workerdeck/protocol'
import { peopleOf, type SessionRecords } from './session-records.ts'

// The one decision on who a message is from, made before the send: the first person of a conversation is never
// wrapped, so a solo conversation reaches the model byte for byte as before; from the second person on, every
// person's message is, the first of those with a sentence of framing. Commands and attachment-only messages are
// neither counted nor wrapped. Saved before the send, so a crash after it wraps once more rather than once less.
export async function attribute(records: SessionRecords, id: string, author: MessageAuthor, text: string): Promise<SendMessageOptions> {
  if (!text.trim() || isSlashCommand(text)) {
    return { author }
  }
  let options: SendMessageOptions = { author }
  await records.transact(id, (current) => {
    if (!current) {
      return undefined
    }
    const people = peopleOf(current)
    if (!people) {
      return { ...current, people: { n: current.conversation, first: author } }
    }
    if (people.multi) {
      options = { author, attribution: {} }
      return undefined
    }
    if (sameAuthor(people.first, author)) {
      return undefined
    }
    options = { author, attribution: { framing: people.first.name } }
    return { ...current, people: { ...people, multi: true } }
  })
  return options
}
