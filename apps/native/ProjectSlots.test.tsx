import { expect, test } from 'nsh/test'
import { dropOnto, slotAt, slotTop } from './src/pages/ProjectSlots'

const keys = ['a', 'b', 'c', 'd']
const rest = [
  { key: 'a', top: 0 },
  { key: 'b', top: 56 },
  { key: 'c', top: 112 },
  { key: 'd', top: 168 },
]
const shown = [
  { key: 'a', top: 0 },
  { key: 'c', top: 56 },
  { key: 'd', top: 112 },
  { key: 'b', top: 168 },
]

test('a lifted heading keeps its place until its top crosses a neighbour middle, wherever its gap shows', () => {
  expect(slotAt(rest, keys, 'b', 56, 56)).toBe(1)
  expect(slotAt(shown, keys, 'b', 56, 56)).toBe(1)
  expect(slotAt(rest, keys, 'b', 83, 56)).toBe(1)
  expect(slotAt(rest, keys, 'b', 85, 56)).toBe(2)
  expect(slotAt(shown, keys, 'b', 85, 56)).toBe(2)
  expect(slotAt(rest, keys, 'b', 27, 56)).toBe(0)
  expect(slotAt(rest, keys, 'b', 500, 56)).toBe(3)
})

test('with no other heading measured there is no place, and recycled ones are counted past', () => {
  expect(slotAt([{ key: 'b', top: 56 }], keys, 'b', 85, 56)).toBe(undefined)
  expect(slotAt([{ key: 'd', top: 112 }], keys, 'b', 500, 56)).toBe(3)
  expect(slotAt([{ key: 'd', top: 112 }], keys, 'b', 0, 56)).toBe(2)
})

test('the gap of a place is where the heading it lands before rests, or under the last one', () => {
  expect(slotTop(rest, keys, 'b', 1, 56)).toBe(56)
  expect(slotTop(shown, keys, 'b', 3, 56)).toBe(168)
  expect(slotTop(rest, keys, 'b', 0, 56)).toBe(0)
})

test('a drop names the heading it lands after going down and before going up, and none for its own place', () => {
  expect(dropOnto(keys, 'b', 1)).toBe(null)
  expect(dropOnto(keys, 'b', 2)).toBe('c')
  expect(dropOnto(keys, 'b', 3)).toBe('d')
  expect(dropOnto(keys, 'b', 0)).toBe('a')
})
