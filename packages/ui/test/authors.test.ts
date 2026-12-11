import { describe, expect, it } from 'vitest'
import type { TranscriptItem } from '@workerdeck/react'
import { othersAuthors, personTone } from '../src/lib/authors.ts'

const toby = { name: 'Toby', login: 'toby@example.com' }
const ruli = { name: 'Ruli', login: 'ruli@example.com' }

describe('othersAuthors', () => {
  const items: TranscriptItem[] = [
    { kind: 'user', id: 'a', text: 'mine', author: toby },
    { kind: 'user', id: 'b', text: 'theirs', author: ruli },
    { kind: 'user', id: 'c', text: 'old' },
  ]

  it("keeps only someone else's author", () => {
    const shown = othersAuthors(items, { name: 'T', login: 'TOBY@example.com' })
    expect(shown.map((item) => (item.kind === 'user' ? item.author : undefined))).toEqual([undefined, ruli, undefined])
  })

  it('names nobody without `you`, and returns the same array when nothing changes', () => {
    expect(othersAuthors(items, undefined).some((item) => item.kind === 'user' && item.author)).toBe(false)
    const plain = items.slice(1)
    expect(othersAuthors(plain, toby)).toBe(plain)
  })

  it("keeps only someone else's approval answer", () => {
    const tool = (id: string, author: typeof toby): TranscriptItem => ({
      kind: 'tool_call',
      id,
      name: 'Bash',
      input: {},
      parentToolUseId: null,
      status: 'settled',
      answeredBy: { author, behavior: 'allow' },
    })
    const shown = othersAuthors([tool('a', toby), tool('b', ruli)], toby)
    expect(shown.map((item) => (item.kind === 'tool_call' ? item.answeredBy?.author : undefined))).toEqual([undefined, ruli])
  })

  it('gives a person the same tone every time', () => {
    expect(personTone(ruli)).toBe(personTone({ name: 'Other name', login: 'ruli@example.com' }))
  })
})
