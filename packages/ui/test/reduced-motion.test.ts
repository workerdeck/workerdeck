import { afterEach, describe, expect, it, vi } from 'vitest'
import { identityColor, reducedMotion } from '../src/lib/reduced-motion.ts'

function page(os: boolean, bodyClasses: string[]): void {
  vi.stubGlobal('matchMedia', () => ({ matches: os }))
  vi.stubGlobal('document', { body: { classList: { contains: (name: string) => bodyClasses.includes(name) } } })
}

afterEach(() => vi.unstubAllGlobals())

describe('reducedMotion', () => {
  it('follows the OS preference', () => {
    page(true, [])
    expect(reducedMotion()).toBe(true)
    page(false, [])
    expect(reducedMotion()).toBe(false)
  })

  it('follows the VS Code body class when the OS says nothing', () => {
    page(false, ['vscode-dark', 'vscode-reduce-motion'])
    expect(reducedMotion()).toBe(true)
  })
})

describe('identityColor', () => {
  it('takes the theme lightness and chroma, with a default when the theme sets none', () => {
    expect(identityColor(' 0.5', ' 0.15', 250)).toBe('oklch(0.5 0.15 250)')
    expect(identityColor('', '', 32)).toBe('oklch(0.78 0.16 32)')
  })
})
