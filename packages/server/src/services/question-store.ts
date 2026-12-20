import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentLabel, ParkedQuestion, QuestionAnswerItem } from '@workerdeck/protocol'
import { isMissing, writeJsonAtomicSync } from '../lib/atomic-file.ts'
import { fail } from '../lib/http.ts'

export type WithdrawalNotice = { text: string; by: AgentLabel }

export type QuestionQueue = {
  next: number
  open: ParkedQuestion[]
  resolved: ParkedQuestion[]
  notices: WithdrawalNotice[]
}

export class QuestionStore {
  #memory = new Map<string, QuestionQueue>()
  #dir?: string

  constructor(dir?: string) {
    this.#dir = dir
  }

  get(id: string): QuestionQueue {
    const cached = this.#memory.get(id)
    if (cached) {
      return cached
    }
    if (this.#dir) {
      try {
        const queue = JSON.parse(readFileSync(join(this.#dir, `${encodeURIComponent(id)}.json`), 'utf8')) as QuestionQueue
        if (
          !Number.isSafeInteger(queue.next) ||
          queue.next < 1 ||
          !Array.isArray(queue.open) ||
          !Array.isArray(queue.resolved) ||
          !Array.isArray(queue.notices)
        ) {
          throw new Error('invalid question queue')
        }
        this.#memory.set(id, queue)
        return queue
      } catch (error) {
        if (!isMissing(error)) {
          throw error
        }
      }
    }
    return { next: 1, open: [], resolved: [], notices: [] }
  }

  hasNotices(id: string): boolean {
    return Boolean(this.#memory.get(id)?.notices.length)
  }

  save(id: string, queue: QuestionQueue): void {
    if (this.#dir) {
      writeJsonAtomicSync(join(this.#dir, `${encodeURIComponent(id)}.json`), queue)
    }
    this.#memory.set(id, queue)
  }

  delete(id: string): void {
    if (this.#dir) {
      rmSync(join(this.#dir, `${encodeURIComponent(id)}.json`), { force: true })
    }
    this.#memory.delete(id)
  }
}

export function openQuestion(queue: QuestionQueue, id: string): ParkedQuestion {
  const question = queue.open.find((entry) => entry.id === id)
  if (!question) {
    fail(409, 'The question is no longer open.')
  }
  return question
}

export function resolveQuestion(queue: QuestionQueue, question: ParkedQuestion): QuestionQueue {
  return {
    ...queue,
    open: queue.open.filter((entry) => entry.id !== question.id),
    resolved: [question, ...queue.resolved.slice(0, 19)],
  }
}

export function readAnswer(question: ParkedQuestion, input: unknown): QuestionAnswerItem[] {
  const raw = input as { items?: unknown; updatedAt?: unknown } | null
  if (raw?.updatedAt !== undefined && raw.updatedAt !== question.updatedAt) {
    fail(409, 'The question was edited. Review it again before answering.')
  }
  if (!Array.isArray(raw?.items) || raw.items.length !== question.items.length) {
    fail(400, 'Answer or skip each item in the question.')
  }
  return raw.items.map((value: unknown, index) => {
    const item = question.items[index]!
    const answer = value as { choices?: unknown; text?: unknown; skipped?: unknown } | null
    if (!Array.isArray(answer?.choices) || (answer.text !== undefined && typeof answer.text !== 'string')) {
      fail(400, 'Expected choices and optional text.')
    }
    const { choices, skipped } = answer
    const text = answer.text?.trim()
    if (skipped === true && !text && choices.length === 0) {
      return { choices: [], skipped: true }
    }
    if (
      skipped !== undefined ||
      (!choices.length && !text) ||
      (!item.multiSelect && choices.length > 1) ||
      new Set(choices).size !== choices.length ||
      choices.some((choice) => !item.options.some((option) => option.label === choice))
    ) {
      fail(400, 'Invalid answer. Select an offered option, enter text or skip.')
    }
    return { choices, ...(text ? { text } : {}) }
  })
}

export function answerMessage(question: ParkedQuestion, answers: QuestionAnswerItem[]): string {
  return question.items
    .map((item, index) => {
      const { choices, skipped, text } = answers[index]!
      const selected = choices.join(', ')
      const response = skipped ? 'Skipped' : selected || text
      const note = selected && text ? ` Note: ${text}` : ''
      return `Answer to ${question.id} (${item.header}): ${JSON.stringify(item.question)} -> ${response}.${note}`
    })
    .join('\n')
}
