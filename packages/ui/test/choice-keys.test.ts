import { describe, expect, it } from 'vitest'
import { choiceKeyAction } from '../src/lib/choice-keys.ts'

describe('choiceKeyAction', () => {
  it('chooses by digit and moves by arrow', () => {
    expect(choiceKeyAction({ key: '2' }, 3)).toEqual({ kind: 'choose', index: 1 })
    expect(choiceKeyAction({ key: 'ArrowDown' }, 3)).toEqual({ kind: 'move', delta: 1 })
    expect(choiceKeyAction({ key: 'ArrowUp', repeat: true }, 3)).toEqual({ kind: 'move', delta: -1 })
    expect(choiceKeyAction({ key: '4' }, 3)).toBeUndefined()
    expect(choiceKeyAction({ key: '0' }, 3)).toBeUndefined()
    expect(choiceKeyAction({ key: 'a' }, 3)).toBeUndefined()
  })

  it('leaves a first Enter or Space to the focused button', () => {
    expect(choiceKeyAction({ key: 'Enter' }, 3)).toBeUndefined()
    expect(choiceKeyAction({ key: ' ' }, 3)).toBeUndefined()
  })

  it('swallows a held activation key, so it cannot answer the next prompt', () => {
    expect(choiceKeyAction({ key: '1', repeat: true }, 3)).toEqual({ kind: 'swallow' })
    expect(choiceKeyAction({ key: 'Enter', repeat: true }, 3)).toEqual({ kind: 'swallow' })
    expect(choiceKeyAction({ key: ' ', repeat: true }, 3)).toEqual({ kind: 'swallow' })
  })

  it('ignores a digit that belongs to a shortcut or an input method', () => {
    expect(choiceKeyAction({ key: '1', metaKey: true }, 3)).toBeUndefined()
    expect(choiceKeyAction({ key: '1', ctrlKey: true }, 3)).toBeUndefined()
    expect(choiceKeyAction({ key: '1', altKey: true }, 3)).toBeUndefined()
    expect(choiceKeyAction({ key: '1', isComposing: true }, 3)).toBeUndefined()
    expect(choiceKeyAction({ key: '1', shiftKey: true }, 3)).toBeUndefined()
  })

  it('keeps a modified Enter or Space from pressing the focused button', () => {
    for (const key of ['Enter', ' ']) {
      expect(choiceKeyAction({ key, metaKey: true }, 3)).toEqual({ kind: 'swallow' })
      expect(choiceKeyAction({ key, ctrlKey: true }, 3)).toEqual({ kind: 'swallow' })
      expect(choiceKeyAction({ key, altKey: true }, 3)).toEqual({ kind: 'swallow' })
      expect(choiceKeyAction({ key, shiftKey: true }, 3)).toEqual({ kind: 'swallow' })
      expect(choiceKeyAction({ key, isComposing: true }, 3)).toEqual({ kind: 'swallow' })
    }
  })
})
