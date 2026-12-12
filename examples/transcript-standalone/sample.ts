import type { UIMessage } from 'ai'
import type { PromptAnswer } from '@workerdeck/transcript'
import { fromUIMessages } from '@workerdeck/transcript/ai-sdk'

type Decision = Extract<PromptAnswer, { kind: 'option' }>

const request: UIMessage = {
  id: 'request',
  role: 'user',
  parts: [{ type: 'text', text: 'Fix the cart total when a coupon exceeds the subtotal. Add a regression test.' }],
}

const work: UIMessage['parts'] = [
  { type: 'reasoning', text: 'The total should stop at zero. I need to check whether the discount is applied before tax.', state: 'done' },
  {
    type: 'dynamic-tool',
    toolName: 'FindCallers',
    toolCallId: 'lookup',
    input: { symbol: 'cartTotal' },
    state: 'output-available',
    output: 'checkout.ts:28, cart.test.ts:14',
  },
  { type: 'text', text: 'I added a test for a $25 coupon on a $20 cart. The expected total is zero.' },
  {
    type: 'tool-Bash',
    toolCallId: 'repro',
    input: { command: 'pnpm test cart' },
    state: 'output-error',
    errorText: 'Expected 0, received -5',
  },
  { type: 'text', text: 'The checkout subtracts the full coupon. I’ll clamp the total and rerun the tests.' },
  {
    type: 'tool-Edit',
    toolCallId: 'fix',
    input: { file_path: 'src/cart.ts', old_string: 'return subtotal - discount', new_string: 'return Math.max(0, subtotal - discount)' },
    state: 'output-available',
    output: 'Updated src/cart.ts',
  },
  { type: 'data-checks', data: { passed: 8, total: 8 } },
]

const run = { type: 'tool-Bash', toolCallId: 'suite', input: { command: 'pnpm test' } } as const
const approval = { id: 'run-suite', requestReason: 'Run the full suite to check the rest of checkout?' }
const summary = 'The cart total now stops at zero. The new test covers a coupon larger than the subtotal.'

export function sample(answer: Decision | undefined, length: number) {
  const parts = [...work]
  if (!answer) {
    parts.push({ ...run, title: 'Run tests', state: 'approval-requested', approval })
  } else {
    const approved = answer.optionId === 'allow'
    parts.push(
      approved
        ? { ...run, state: 'output-available', output: '64 tests passed' }
        : { ...run, state: 'output-denied', approval: { id: approval.id, approved: false, reason: answer.note ?? 'Skipped' } },
    )
    const text = summary + (approved ? ' All 64 tests passed.' : ' I skipped the full suite.')
    parts.push({ type: 'text', text: text.slice(0, length), state: length < text.length ? 'streaming' : 'done' })
  }
  return fromUIMessages([request, { id: 'response', role: 'assistant', parts }])
}
