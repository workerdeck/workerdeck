import { faceThemeDeclarations } from '../src/lib/face-svg.ts'
import { FACE_ANIMALS } from '@workerdeck/protocol'
import { expect, it } from 'vitest'
import { foldDrawing, foldSvg, type FoldState } from '../src/lib/fold.ts'

const options = { animal: 'fox', swatch: 'mint', size: 32 } as const
it.each(['working', 'searching', 'constructor', '__proto__'])('draws %s as thinking', (state) => {
  expect(foldDrawing({ ...options, state: state as FoldState })).toEqual(foldDrawing({ ...options, state: 'thinking' }))
})
it('uses idle artwork for closed agents and standalone icons', () => {
  for (const animal of FACE_ANIMALS) {
    const face = { ...options, animal }
    const idle = foldDrawing(face)
    expect(foldDrawing({ ...face, state: 'closed' }).glyph).toEqual(idle.glyph)
    for (const theme of ['light', 'dark'] as const) {
      const svg = foldSvg({ ...face, theme })
      expect(svg).toContain(idle.shape.head)
      expect(svg).toContain(idle.shape.chin)
      expect(svg.match(/<rect /g)).toHaveLength(3)
      expect(svg).not.toContain('var(')
    }
  }
})

it('supplies the attention outline to embedded themes', () => {
  expect(faceThemeDeclarations('light')).toContain('--face-bubble: #f0a020;')
  expect(faceThemeDeclarations('dark')).toContain('--face-bubble: #f5a623;')
})
