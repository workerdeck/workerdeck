import type { AgentFace, SessionRow } from '@workerdeck/protocol'
import { expect, it } from 'vitest'
import { avatarAgentFor, supportsAvatarChanges } from '../src/lib/avatar-picker.ts'

const target = { hostId: 'one', sessionId: 'a' }

function row(hostId: string, animal: AgentFace['animal']): SessionRow {
  return { hostId, info: { id: 'a', agent: { id: 'a', name: 'A', face: { v: 2, animal } } } } as SessionRow
}

it('follows the selected session across snapshots and closes when it disappears', () => {
  const other = row('two', 'owl')
  expect(avatarAgentFor([other, row('one', 'fox')], target)?.face?.animal).toBe('fox')
  expect(avatarAgentFor([other, row('one', 'hare')], target)?.face?.animal).toBe('hare')
  expect(avatarAgentFor([other], target)).toBeUndefined()
  expect(avatarAgentFor([{ hostId: 'one', info: { id: 'a' } } as SessionRow], target)).toBeUndefined()
})

it('permits edits only when the gateway sent an animal face', () => {
  expect(supportsAvatarChanges(undefined)).toBe(false)
  expect(supportsAvatarChanges({ v: 1 } as unknown as AgentFace)).toBe(false)
  expect(supportsAvatarChanges({ v: 2, animal: 'fox' })).toBe(true)
})
