import type { ContextUsageCategory, ContextUsageItem } from '@workerdeck/protocol'

export type ContextRow = { name: string; tokens: number; items?: ContextUsageItem[] }

const MAX_ITEMS = 15
const NEUTRAL = 'inactive'

export function contextItems(items: readonly ContextUsageItem[]): ContextUsageItem[] {
  const sorted = items.filter((item) => item.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  if (sorted.length <= MAX_ITEMS) {
    return sorted
  }
  const rest = sorted.slice(MAX_ITEMS - 1)
  const tokens = rest.reduce((sum, item) => sum + item.tokens, 0)
  return [...sorted.slice(0, MAX_ITEMS - 1), { name: `${rest.length} more`, tokens }]
}

export function sameRows(a: readonly ContextRow[], b: readonly ContextRow[] | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function sumByName(items: readonly ContextUsageItem[]): ContextUsageItem[] {
  const sums = new Map<string, number>()
  for (const { name, tokens } of items) {
    sums.set(name, (sums.get(name) ?? 0) + tokens)
  }
  return [...sums].map(([name, tokens]) => ({ name, tokens }))
}

// The rows are estimates and the total is measured, so the rows are scaled until they add up to it.
export function scaledCategories(rows: readonly ContextRow[] | undefined, totalTokens: number, maxTokens: number): ContextUsageCategory[] {
  const estimated = (rows ?? []).reduce((sum, row) => sum + row.tokens, 0)
  if (!rows || estimated <= 0) {
    return []
  }
  const scale = totalTokens / estimated
  const scaled = (tokens: number): number => Math.round(tokens * scale)
  const used = rows
    .filter((row) => row.tokens > 0)
    .map(({ name, tokens, items }): ContextUsageCategory => {
      const shown = contextItems((items ?? []).map((item) => ({ name: item.name, tokens: scaled(item.tokens) })))
      return { name, tokens: scaled(tokens), color: NEUTRAL, kind: 'used', ...(shown.length > 0 ? { items: shown } : {}) }
    })
  return [...used, { name: 'Free space', tokens: Math.max(0, maxTokens - totalTokens), color: NEUTRAL, kind: 'free' }]
}
