import type { WorktreeStatus } from '@workerdeck/protocol'
import { realpathOrUndefined } from './git-worktree.ts'

export type ListedWorktree = {
  path: string
  listed: string
  primary: boolean
  bare: boolean
  head?: string
  branch?: string
  locked?: { reason?: string }
  prunable: boolean
}

export function parseWorktreeList(output: string): ListedWorktree[] {
  const entries: ListedWorktree[] = []
  let current: ListedWorktree | undefined
  for (const field of output.split('\0')) {
    if (field === '') {
      current = undefined
      continue
    }
    const space = field.indexOf(' ')
    const key = space === -1 ? field : field.slice(0, space)
    const value = space === -1 ? undefined : field.slice(space + 1)
    if (key === 'worktree' && value !== undefined) {
      current = { path: realpathOrUndefined(value) ?? value, listed: value, primary: entries.length === 0, bare: false, prunable: false }
      entries.push(current)
      continue
    }
    if (!current) {
      continue
    }
    if (key === 'HEAD' && value && !/^0+$/.test(value)) {
      current.head = value
    } else if (key === 'branch' && value) {
      current.branch = value.replace(/^refs\/heads\//, '')
    } else if (key === 'bare') {
      current.bare = true
    } else if (key === 'locked') {
      current.locked = value ? { reason: value } : {}
    } else if (key === 'prunable') {
      current.prunable = true
    }
  }
  return entries
}

export function parseStatus(output: string): WorktreeStatus {
  let dirty = false
  let untracked = false
  let upstream: WorktreeStatus['upstream']
  const fields = output.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!
    if (field.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(field)
      if (match) {
        upstream = { ahead: Number(match[1]), behind: Number(match[2]) }
      }
    } else if (field.startsWith('1 ') || field.startsWith('u ')) {
      dirty = true
    } else if (field.startsWith('2 ')) {
      dirty = true
      i++
    } else if (field.startsWith('? ')) {
      untracked = true
    }
  }
  return { dirty, untracked, ...(upstream ? { upstream } : {}) }
}
