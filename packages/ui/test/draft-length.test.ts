import { describe, expect, it } from 'vitest'
import { DraftTracker, draftReport, type DraftSeen } from '../src/components/agent/draft-report.ts'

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
      ]),
    ).toEqual([1, 2, 0, undefined, undefined, undefined])
  })

  it('leaving shell mode reports nothing until the next ordinary edit', () => {
    const shell = { text: 'ls -la', shellMode: true, reported: 0 }
    expect(
      run(shell, [
        ['$ls -la', false],
        ['$ls -la ', false],
      ]),
    ).toEqual([undefined, 8])
    expect(
      run(shell, [
        ['', false],
        ['x', false],
      ]),
    ).toEqual([undefined, 1])
  })
})

describe('DraftTracker', () => {
  it('skips the mount, reports edits, and clears a reported draft when the composer goes away', () => {
    const sent: number[] = []
    const report = (length: number) => sent.push(length)
    const tracker = new DraftTracker()
    tracker.update('restored', false, report)
    tracker.update('restored!', false, report)
    tracker.dispose()
    expect(sent).toEqual([9, 0])
  })

  it('stays silent with presence off and re-seeds when it comes on', () => {
    const sent: number[] = []
    const report = (length: number) => sent.push(length)
    const tracker = new DraftTracker()
    tracker.update('a', false, undefined)
    tracker.update('ab', false, undefined)
    tracker.update('abc', false, report)
    tracker.dispose()
    expect(sent).toEqual([])
  })
})
