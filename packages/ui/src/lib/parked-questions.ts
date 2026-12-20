import type { ParkedQuestion, QuestionAnswer, QuestionAnswerItem } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'

export function parkedTitle(item: Extract<TranscriptItem, { kind: 'tool_call' }>): string | undefined {
  if ((item.name !== 'question_ask' && item.name !== 'mcp__workerdeck__question_ask') || !item.result || item.result.isError) {
    return undefined
  }
  const id = /^Parked as (q\d+)\b/.exec(item.result.text)?.[1]
  const items = (item.input as { items?: unknown } | null)?.items
  const header = Array.isArray(items) ? items[0]?.header : undefined
  return id && typeof header === 'string' ? `Parked ${id}: ${header}` : undefined
}

export function chooseOption(answer: QuestionAnswerItem, label: string, multi = false): QuestionAnswerItem {
  const choices = answer.choices.includes(label)
    ? answer.choices.filter((choice) => choice !== label)
    : multi
      ? [...answer.choices, label]
      : [label]
  return { choices, text: answer.text }
}

export function answered(item: QuestionAnswerItem): boolean {
  return Boolean(item.skipped || item.choices.length || item.text?.trim())
}

export function packAnswer(pack: ParkedQuestion, items: QuestionAnswerItem[]): QuestionAnswer | undefined {
  if (items.length !== pack.items.length || !items.every(answered)) {
    return undefined
  }
  return {
    updatedAt: pack.updatedAt,
    items: items.map(({ choices, text, skipped }) => {
      if (skipped) {
        return { choices: [], skipped: true }
      }
      return text?.trim() ? { choices, text: text.trim() } : { choices }
    }),
  }
}
