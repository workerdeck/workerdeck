import type { AutoCompact } from '@workerdeck/protocol'

// `max_context_window` per model from `codex debug models --bundled` of 0.179.0, extracted 2026-12-30. The app-server
// reports only the effective window, never this one.
const LARGE = 872_000
const MAX_CONTEXT_WINDOW: Record<string, number> = {
  'gpt-6.3-astra': LARGE,
  'gpt-6.2-astra': LARGE,
  'gpt-6.2-sol': LARGE,
  'gpt-6.1-sol': LARGE,
  'gpt-6.1-terra': LARGE,
  'gpt-6-astra': LARGE,
  'gpt-6-sol': LARGE,
  'gpt-6-luna': LARGE,
  'gpt-5.6-sol': LARGE,
  'gpt-5.6-terra': LARGE,
  'gpt-5.6-luna': LARGE,
  'gpt-5.5': 272_000,
}

// Codex reports 95% of the configured window and compacts at 90% of it, or at the operator's lower limit.
const REPORTED_SHARE = 0.95
const COMPACT_SHARE = 0.9

export type CodexWindow = { maxTokens: number; autoCompactAt: number }

export function codexWindow(model: string | undefined, reported: number, limit?: number): CodexWindow {
  const configured = Math.round(reported / REPORTED_SHARE)
  const at = Math.floor(configured * COMPACT_SHARE)
  const max = (model === undefined ? undefined : MAX_CONTEXT_WINDOW[model]) ?? reported
  return { maxTokens: Math.max(max, reported), autoCompactAt: limit === undefined ? at : Math.min(at, limit) }
}

// Codex has no switch for auto-compaction, so `off` moves it as far back as the model allows: codex clamps the window
// to the model's maximum and the limit to 90% of that.
export function codexCompactConfig(autoCompact: AutoCompact | undefined): Record<string, unknown> {
  return autoCompact === 'off' ? { model_context_window: LARGE, model_auto_compact_token_limit: LARGE } : {}
}
