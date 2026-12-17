import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TranscriptRequest, TranscriptToHost, TranscriptToWebview } from '../src/bridge-protocol.ts'
import { handleTranscriptMessage, setTranscriptDir } from '../src/transcript-files.ts'

let dir: string
let id = 0

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wd-transcripts-'))
  setTranscriptDir(dir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function ask(msg: TranscriptRequest): Promise<TranscriptToWebview> {
  let reply: TranscriptToWebview | undefined
  await handleTranscriptMessage({ ...msg, id: ++id } as TranscriptToHost, (out) => {
    reply = out
  })
  return reply!
}

describe('transcript files', () => {
  it('writes, reads back, removes and clears', async () => {
    await ask({ kind: 'wd-transcript-write', key: 'gw\u0000s1', value: '{"a":1}' })
    expect((await ask({ kind: 'wd-transcript-read', key: 'gw\u0000s1' })).value).toBe('{"a":1}')
    expect((await ask({ kind: 'wd-transcript-read', key: 'gw\u0000s2' })).value).toBeUndefined()
    await ask({ kind: 'wd-transcript-remove', key: 'gw\u0000s1' })
    expect((await ask({ kind: 'wd-transcript-read', key: 'gw\u0000s1' })).value).toBeUndefined()
    await ask({ kind: 'wd-transcript-write', key: 'k', value: 'v' })
    await ask({ kind: 'wd-transcript-clear' })
    expect(await readdir(dir)).toEqual([])
  })

  it('keeps at most sixteen transcripts', async () => {
    for (let i = 0; i < 18; i++) {
      await ask({ kind: 'wd-transcript-write', key: `k${i}`, value: String(i) })
    }
    expect((await readdir(dir)).filter((name) => name.endsWith('.transcript.json'))).toHaveLength(16)
    expect((await ask({ kind: 'wd-transcript-read', key: 'k17' })).value).toBe('17')
  })
})
