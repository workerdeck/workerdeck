import type { SessionInfo } from '@workerdeck/protocol'
import { describe, expect, it } from 'vitest'
import { FACE_HUES, faceProjectOf } from '../src/lib/face-svg.ts'
import { agentHue, DEFAULT_PERSON_HUE, personHue } from '../src/lib/identity-hue.ts'

function info(face: unknown): SessionInfo {
  return { id: 's1', cwd: '/work/app', agent: { id: 'a1', name: 'A', face } } as SessionInfo
}

describe('personHue', () => {
  it('is stable per identity and keyed by login before name', () => {
    expect(personHue({ name: 'Toby' })).toBe(personHue({ name: 'Toby' }))
    expect(personHue({ name: 'Toby', login: 'T@Example.com' })).toBe(personHue({ name: 'Tobias', login: 't@example.com' }))
    expect(personHue(undefined)).toBe(DEFAULT_PERSON_HUE)
  })
})

describe('agentHue', () => {
  it('uses the agent colour including steel, with a project fallback', () => {
    for (const color of ['teal', 'steel'] as const) {
      expect(agentHue(info({ v: 2, animal: 'bat', color }))).toBe(FACE_HUES[color])
    }
    const plain = info({ v: 2, animal: 'fox' })
    expect(agentHue(plain)).toBe(FACE_HUES[faceProjectOf(plain)])
  })
})
