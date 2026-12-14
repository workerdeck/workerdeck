import { describe, expect, it } from 'vitest'
import { safeJson, toolInputPreview } from '../src/lib/format.ts'

describe('safeJson', () => {
  it('writes plain data exactly as JSON does', () => {
    expect(safeJson({ a: [1, 'x', null] })).toBe('{"a":[1,"x",null]}')
    expect(safeJson(undefined)).toBe('')
  })

  it('does not throw on a BigInt or a cycle', () => {
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    expect(safeJson({ n: 1n })).toBe('{"n":"1n"}')
    expect(safeJson(cyclic)).toBe('[unserializable]')
  })
})

describe('toolInputPreview', () => {
  it('previews an input JSON cannot write instead of throwing', () => {
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    expect(toolInputPreview({ n: 1n })).toBe('{"n":"1n"}')
    expect(toolInputPreview(cyclic)).toBe('[unserializable]')
    expect(toolInputPreview({ command: 'ls' })).toBe('ls')
  })
})
