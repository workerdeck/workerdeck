import type { ContextReading } from './index.ts'

export const CONTEXT_CAUTION = 0.3
export const CONTEXT_CRITICAL = 0.5
export const COMPACT_NEAR = 0.8

export type ContextLevel = 'caution' | 'critical'

export function isContextLevel(value: unknown): value is ContextLevel {
  return value === 'caution' || value === 'critical'
}

export function contextPercent(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(Math.min(100, Math.max(0, value))) : undefined
}

export function contextLevelAt(share: number | undefined): ContextLevel | undefined {
  if (share === undefined || share < CONTEXT_CAUTION) {
    return undefined
  }
  return share >= CONTEXT_CRITICAL ? 'critical' : 'caution'
}

export function compactionPoint(usage: ContextReading | undefined): number | undefined {
  const at = usage?.autoCompactAt
  return usage === undefined || at === undefined || at <= 0 || at >= usage.maxTokens ? undefined : at
}

// The one rule behind the row colors and the notices an agent gets. A conversation that compacts by itself never turns critical.
export function contextLevel(usage: ContextReading | undefined): ContextLevel | undefined {
  const percent = contextPercent(usage?.percentage)
  if (usage === undefined || percent === undefined) {
    return undefined
  }
  const at = compactionPoint(usage)
  if (at !== undefined) {
    return usage.totalTokens >= at * COMPACT_NEAR ? 'caution' : undefined
  }
  return contextLevelAt(percent / 100)
}

export function contextNoticeRowText(text: string): string {
  return `Context notice to the agent: ${text}`
}
