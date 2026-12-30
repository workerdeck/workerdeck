import type { Options } from '@anthropic-ai/claude-agent-sdk'
import type { AutoCompact, ContextUsage } from '@workerdeck/protocol'

export type ClaudeWindow = { maxTokens: number; autoCompactAt?: number; model?: string }

export type RawContextUsage = {
  maxTokens: number
  model: string
  autoCompactThreshold?: number
  isAutoCompactEnabled?: boolean
}

// `getContextUsage` measures against the compaction window, which can be smaller than the model's; only a turn result
// names the model's own. Kept for the process, so a woken session knows it before its first turn.
const modelWindows = new Map<string, number>()

export function learnModelWindows(modelUsage: Record<string, { contextWindow?: number }> | undefined): void {
  for (const [model, { contextWindow }] of Object.entries(modelUsage ?? {})) {
    if (contextWindow !== undefined && contextWindow > 0) {
      modelWindows.set(model, contextWindow)
    }
  }
}

export function claudeWindow(raw: RawContextUsage): ClaudeWindow {
  const at = raw.isAutoCompactEnabled ? raw.autoCompactThreshold : undefined
  return {
    maxTokens: Math.max(raw.maxTokens, modelWindows.get(raw.model) ?? 0),
    ...(at !== undefined && at > 0 ? { autoCompactAt: at } : {}),
    ...(raw.model ? { model: raw.model } : {}),
  }
}

export function measured(window: ClaudeWindow, totalTokens: number): Omit<ContextUsage, 'categories'> {
  return { totalTokens, percentage: Math.min(100, (totalTokens / window.maxTokens) * 100), ...window }
}

export function withAutoCompact(settings: Options['settings'], autoCompact: AutoCompact | undefined): Options['settings'] {
  if (autoCompact === undefined) {
    return settings
  }
  if (typeof settings === 'string') {
    if (!settings.trimStart().startsWith('{')) {
      throw new Error('autoCompact cannot merge into a settings file path; pass extraOptions.settings as an object')
    }
    settings = JSON.parse(settings) as Exclude<Options['settings'], string | undefined>
  }
  return { ...settings, autoCompactEnabled: autoCompact === 'on' }
}
