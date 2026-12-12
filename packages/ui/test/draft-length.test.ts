import { describe, expect, it } from 'vitest'
import { draftReport, type DraftSeen } from '../src/components/agent/Composer.tsx'

function run(start: DraftSeen, steps: [string, boolean][]): (number | undefined)[] {
  let seen = start
  return steps.map(([text, shell]) => {
    const report = draftReport(seen, text, shell)
    seen = report.seen
    return report.length
  })
}

describe('draftReport', () => {
  it('ignores the restored draft until it is edited', () => {
    const restored = { text: 'half a prompt', shellMode: false, reported: -1 }
    expect(
      run(restored, [
        ['half a prompt', false],
        ['half a prompt!', false],
      ]),
    ).toEqual([undefined, 14])
  })

  it('reports each edit, zero on clear, and zero once for shell mode', () => {
    const empty = { text: '', shellMode: false, reported: -1 }
    expect(
      run(empty, [
        ['h', false],
        ['hi', false],
        ['', false],
        ['', true],
        ['ls', true],
        ['ls -la', true],
        ['$ls -la', false],
      ]),
    ).toEqual([1, 2, 0, undefined, undefined, undefined, 7])
  })
})
