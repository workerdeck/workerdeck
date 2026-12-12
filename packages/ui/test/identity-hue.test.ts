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
  it('follows the head colour, the project when the face names none', () => {
    expect(agentHue(info({ v: 1, tile: { color: 'teal' } }))).toBe(FACE_HUES.teal)
    const plain = info({ v: 1 })
    expect(agentHue(plain)).toBe(FACE_HUES[faceProjectOf(plain)])
  })

  it('reads the backdrop under a steel head', () => {
    expect(agentHue(info({ v: 1, tile: { color: 'steel' }, backdrop: { color: 'violet/base' } }))).toBe(FACE_HUES.violet)
    const steel = info({ v: 1, tile: { color: 'steel' } })
    expect(agentHue(steel)).toBe(FACE_HUES[faceProjectOf(steel)])
  })
})
