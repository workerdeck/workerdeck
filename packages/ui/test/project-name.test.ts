import { describe, expect, it } from 'vitest'
import { humanProjectName } from '../src/lib/project-name.ts'

describe('humanProjectName', () => {
  it('humanizes the folder name an unnamed project falls back to', () => {
    expect(humanProjectName('atomic-stack', '/p/atomic-stack')).toBe('Atomic Stack')
    expect(humanProjectName('ops', '/p/ops/')).toBe('Ops')
  })

  it('keeps a declared name or a shortcode as written', () => {
    expect(humanProjectName('WorkerDeck', '/p/workerdeck')).toBe('WorkerDeck')
    expect(humanProjectName('wd', '/p/workerdeck')).toBe('wd')
    expect(humanProjectName('ops', '/p/ops', 'ops')).toBe('ops')
  })
})
