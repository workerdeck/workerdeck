import type { ContextUsageCategory, ProfileEngine } from '@workerdeck/protocol'

export interface ContextNote {
  summary: string
  hint: string
  detail: string[]
  caveat: string
}

const CODEX_CONTEXT_NOTE: ContextNote = {
  summary:
    'The bar is measured against the model’s full window in Codex, up to 872K. By default Codex works in a smaller one, 272K on most models, and compacts at 90% of it (~245k).',
  hint: 'To compact later, set the agent’s autoCompact to "off", or model_context_window in ~/.codex/config.toml - and watch for auto-compaction failing afterwards.',
  detail: [
    'Codex cannot turn auto-compaction off. With autoCompact "off" the agent gets the full window and compacts at ~785k. For every session, set model_context_window in ~/.codex/config.toml, up to 872000 (Codex itself reports 828400). Codex clamps to its own max_context_window, itself below OpenAI’s stated 922,000 max input.',
    'Above 272K input, a request bills at 2x input / 1.5x output for the whole request. It is a cost decision on your account, so WorkerDeck only raises the window for an agent you set to "off".',
  ],
  caveat:
    'Raise it and watch for auto-compaction failing: openai/codex #16068 reports it stops firing after the first overflow. Unverified here on 0.149.0.',
}

export function inWindow(categories: readonly ContextUsageCategory[]): ContextUsageCategory[] {
  return categories.filter((category) => category.kind !== 'deferred')
}

export function contextNote(engine: ProfileEngine | undefined): ContextNote | undefined {
  return (engine ?? 'claude') === 'codex' ? CODEX_CONTEXT_NOTE : undefined
}
