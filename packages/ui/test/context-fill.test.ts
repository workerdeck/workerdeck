import { it, expect } from 'vitest'
import { contextFill, contextPercent } from '../src/lib/face-svg.ts'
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

it.each([
  [undefined, undefined, undefined],
  [null, undefined, undefined],
  [NaN, undefined, undefined],
  [-2, 0, undefined],
  [19.9, 19, undefined],
  [29.9, 29, 'neutral'],
  [49.9, 49, 'amber'],
  [125, 100, 'coral'],
] as const)('uses one bounded whole percentage for %s', (value, expected, tone) => {
  const percent = contextPercent(value)
  expect(percent).toBe(expected)
  expect(contextFill(percent === undefined ? undefined : percent / 100)).toBe(tone)
})
