import { it, expect } from 'vitest'
import { contextFill } from '../src/lib/face-svg.ts'
it.each([
  [undefined, undefined],
  [0, undefined],
  [0.19, undefined],
  [0.2, 'neutral'],
  [0.299, 'neutral'],
  [0.3, 'amber'],
  [0.499, 'amber'],
  [0.5, 'coral'],
  [0.92, 'coral'],
  [1, 'coral'],
] as const)('shows the context colour for %s', (usage, color) => {
  expect(contextFill(usage)).toBe(color)
})
