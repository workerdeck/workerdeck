import { describe, expect, it } from 'vitest'
import type { WorktreeArchiveRefusal, WorktreeEntry } from '@workerdeck/protocol'
import { WORKTREE_REFUSAL_TEXT, worktreeHomesText, worktreeKeepText, worktreeStatusText } from '../src/components/worktree/WorktreeList.tsx'

function entry(over: Partial<WorktreeEntry>): WorktreeEntry {
  return { path: '/wt/a', name: 'a', primary: false, homes: [], shells: [], ...over }
}

describe('worktree text', () => {
  it('never draws an unreadable status as clean', () => {
    expect(worktreeStatusText(entry({}))).toBe('status unknown')
    expect(worktreeStatusText(entry({ status: { dirty: false, untracked: false }, inPrimary: true }))).toBe('clean · in primary')
    expect(worktreeStatusText(entry({ status: { dirty: true, untracked: true, upstream: { ahead: 1, behind: 2 } }, inPrimary: false }))).toBe(
      'uncommitted changes · untracked files · 1 ahead, 2 behind · not in primary',
    )
    expect(worktreeStatusText(entry({ primary: true, status: { dirty: false, untracked: false }, inPrimary: true }))).toBe('clean')
  })

  it('marks homes the sidebar does not list', () => {
    expect(
      worktreeHomesText(
        [
          { state: 'live', agent: { id: '1', name: 'Work' } },
          { state: 'archived', agent: { id: '2', name: 'Neon' } },
          { state: 'live', sessionId: 's', title: 'job run' },
          { state: 'live', sessionId: 't' },
        ],
        2,
      ),
    ).toBe('Work, Neon (archived), job run, unnamed session · 2 shells')
    expect(worktreeHomesText([], 0)).toBeUndefined()
  })

  it('says what survives the archive, including when it cannot tell', () => {
    expect(worktreeKeepText({ path: '/wt/a', refusals: [], ignored: [], branch: 'wd/a', unmergedCommits: 0 })).toBe('Branch wd/a is kept.')
    expect(worktreeKeepText({ path: '/wt/a', refusals: [], ignored: [], branch: 'wd/a', unmergedCommits: 1 })).toBe('Branch wd/a is kept, 1 commit not in the primary.')
    expect(worktreeKeepText({ path: '/wt/a', refusals: [], ignored: [], branch: 'wd/a' })).toBe('Branch wd/a is kept, merge state unknown.')
    expect(worktreeKeepText({ path: '/wt/a', refusals: [], ignored: [] })).toBe('Detached, no branch to keep.')
  })

  it('words every refusal', () => {
    const all: WorktreeArchiveRefusal[] = ['primary', 'dirty', 'untracked', 'unreferenced-head', 'unreadable', 'home', 'running-shell', 'locked', 'prunable']
    expect(all.every((refusal) => WORKTREE_REFUSAL_TEXT[refusal].length > 0)).toBe(true)
  })
})
