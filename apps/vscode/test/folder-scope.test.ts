import { describe, expect, it } from 'vitest'
import { agentFolder } from '../src/folder-scope.ts'

const project = { name: 'deck', root: '/repo/apps/deck' }

describe('agentFolder', () => {
  it('scopes a session without a project to its cwd', () => {
    expect(agentFolder('/tmp/x', undefined)).toEqual({ folder: '/tmp/x' })
  })

  it('scopes a project without git to the project folder and reveals a nested cwd', () => {
    expect(agentFolder('/repo/apps/deck/src', { project })).toEqual({ folder: '/repo/apps/deck', reveal: '/repo/apps/deck/src' })
  })

  it('keeps the project subfolder in a linked worktree', () => {
    const worktree = { root: '/wt/feat', main: '/repo', name: 'feat', primary: false }
    expect(agentFolder('/wt/feat/apps/deck/lib', { project, worktree })).toEqual({
      folder: '/wt/feat/apps/deck',
      worktree: '/wt/feat',
      reveal: '/wt/feat/apps/deck/lib',
    })
  })

  it('scopes the primary checkout to the project root without a reveal at the root', () => {
    const worktree = { root: '/repo', main: '/repo', name: 'repo', primary: true }
    expect(agentFolder('/repo/apps/deck', { project, worktree })).toEqual({ folder: '/repo/apps/deck', worktree: '/repo' })
  })

  it('does not reveal a cwd outside the project', () => {
    expect(agentFolder('/elsewhere', { project })).toEqual({ folder: '/repo/apps/deck' })
  })
})
