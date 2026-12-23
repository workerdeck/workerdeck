import { z } from 'zod'
import type { QuestionItem } from '@workerdeck/protocol'
import { defineToolFamily, lateBoundDirectory, type GatewayToolOutput } from './gateway-tools.ts'

export type QuestionRequest =
  | { kind: 'ask'; items: QuestionItem[]; context?: string }
  | { kind: 'list'; target?: string }
  | { kind: 'update'; target?: string; id: string; items?: QuestionItem[]; context?: string }
  | { kind: 'withdraw'; target?: string; id: string; reason: string }

export interface QuestionDirectory {
  perform(from: string, request: QuestionRequest): Promise<string>
}

const BLOCKING_QUESTION_TOOL: Record<string, string> = { claude: 'AskUserQuestion', codex: 'request_user_input' }

export function questionGuidance(engine: string): string {
  const blocking = BLOCKING_QUESTION_TOOL[engine]
  return [
    'Park questions that can wait with question_ask and keep working. For any question that can wait, always use question_ask, even if other question tools are available. The answer arrives as a message.',
    blocking === undefined ? undefined : `Use ${blocking} only when you cannot continue without the answer.`,
    'A message that starts with "Answer to q" has already closed that question; never withdraw it. When the human settles an open question some other way in chat, or a teammate settles it, call question_withdraw with the reason.',
  ]
    .filter((line) => line !== undefined)
    .join(' ')
}

export const QUESTION_GUIDANCE = questionGuidance('claude')

const required = z.string().trim().min(1)
const target = required.optional().describe('Teammate session id or name. Omit for your own queue.')
const id = required.regex(/^q[1-9]\d*$/)
const context = z.string().trim().optional().describe('Optional markdown explaining the decision. An empty string clears it.')
const items = z
  .array(
    z.object({
      header: required,
      question: required,
      options: z.array(z.object({ label: required, description: z.string().optional() })),
      multiSelect: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(4)

export const QUESTION_TOOL_SHAPES = {
  question_ask: {
    description:
      'Park one to four questions for the human without stopping work. If you recommend an option, put it first and end its label with "(Recommended)". Use [] for free text.',
    shape: { items, context },
  },
  question_list: {
    description: 'List open and recently resolved questions for yourself or a teammate.',
    shape: { target },
  },
  question_update: {
    description: 'Replace the items or context of an open question on your queue or a teammate’s.',
    shape: { id, target, items: items.optional(), context },
  },
  question_withdraw: {
    description: 'Withdraw an open question on your queue or a teammate’s and explain why.',
    shape: { id, target, reason: required },
  },
} as const

async function perform(directory: QuestionDirectory, from: string, request: QuestionRequest): Promise<GatewayToolOutput> {
  if (request.kind === 'update' && request.items === undefined && request.context === undefined) {
    throw new Error('Supply items or context to update a question.')
  }
  if (
    'items' in request &&
    request.items?.some((item) => new Set(item.options.map((option) => option.label)).size !== item.options.length)
  ) {
    throw new Error('Give each option within a question a different label.')
  }
  return { text: await directory.perform(from, request), isError: false }
}

export const QUESTION_TOOLS = defineToolFamily<typeof QUESTION_TOOL_SHAPES, QuestionDirectory>(QUESTION_TOOL_SHAPES, {
  question_ask: (directory, from, input) => perform(directory, from, { kind: 'ask', ...input }),
  question_list: (directory, from, input) => perform(directory, from, { kind: 'list', ...input }),
  question_update: (directory, from, input) => perform(directory, from, { kind: 'update', ...input }),
  question_withdraw: (directory, from, input) => perform(directory, from, { kind: 'withdraw', ...input }),
})

export function questionDirectoryHandle(own: () => QuestionDirectory | undefined): QuestionDirectory {
  return lateBoundDirectory<QuestionDirectory>(['perform'], own, 'questions are not available on this gateway')
}
