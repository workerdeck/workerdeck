import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Runner } from '@workerdeck/core'
import type { SessionEvent } from '@workerdeck/protocol'
import { createHostFileRoots } from '../src/services/host-files.ts'
import { HostImages, markdownImagePaths } from '../src/services/host-images.ts'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
const REPAINTED = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 2])

let box: string
let root: string
let running: WorkerServer | undefined

beforeEach(() => {
  box = realpathSync(mkdtempSync(join(tmpdir(), 'wd-images-')))
  root = join(box, 'project')
  mkdirSync(root)
})

afterEach(async () => {
  await running?.close()
  running = undefined
  rmSync(box, { recursive: true, force: true })
})

function said(text: string): SessionEvent {
  const message = { role: 'assistant', content: [{ type: 'text', text }] }
  return { type: 'assistant_message', message, parentToolUseId: null, uuid: text, seq: 1, ts: 0 } as unknown as SessionEvent
}

function talker(history: SessionEvent[] = []) {
  let listener: (event: SessionEvent) => void = () => {}
  const runner = {
    id: 's1',
    info: () => ({ cwd: root }),
    subscribe: (next: typeof listener) => {
      history.forEach((event) => next(event))
      listener = next
      return () => {}
    },
  } as unknown as Runner
  return { runner, say: (text: string) => listener(said(text)) }
}

function images(maxSessionBytes?: number) {
  return new HostImages({ roots: createHostFileRoots([root]), dir: join(box, 'images'), maxSessionBytes })
}

describe('markdownImagePaths', () => {
  it('reads host paths and leaves web images and links alone', () => {
    const text =
      '![a](/tmp/a.png) ![b](art/b.png "title") ![c](</tmp/c d.png>) ![](file:///tmp/e.png) ![w](https://x.test/w.png) [l](/tmp/l.png)'
    expect(markdownImagePaths(text, '/work')).toEqual(['/tmp/a.png', '/work/art/b.png', '/tmp/c d.png', '/tmp/e.png'])
  })
})

describe('HostImages', () => {
  it('serves an image from the temp dir, which no root names', async () => {
    const path = join(box, 'Outlined.png')
    writeFileSync(path, PNG)
    expect(await images().read('s1', path)).toEqual({ data: PNG, type: 'image/png' })
  })

  it('refuses a file that is no image, a link out of the readable dirs and a path outside them', async () => {
    writeFileSync(join(box, 'notes.png'), 'plain text')
    symlinkSync(homedir(), join(box, 'home'))
    const held = images()
    expect(await held.read('s1', join(box, 'notes.png'))).toBeUndefined()
    expect(await held.read('s1', join(box, 'home'))).toBeUndefined()
    expect(await held.read('s1', join(homedir(), 'x.png'))).toBeUndefined()
  })

  it('keeps a shown image after its file is gone, for its own session only', async () => {
    const path = join(root, 'a b.png')
    writeFileSync(path, PNG)
    const held = images()
    const { runner, say } = talker()
    held.watch(runner)
    say('![shot](<a b.png>)')
    rmSync(path)
    expect((await held.read('s1', path.replace(' ', '%20')))?.data).toEqual(PNG)
    expect(await held.read('s2', path)).toBeUndefined()
    held.drop('s1')
    expect(await held.read('s1', path)).toBeUndefined()
  })

  it('replaces the copy on a new mention, never on a replayed one', async () => {
    const path = join(root, 'a.png')
    writeFileSync(path, PNG)
    const held = images()
    held.watch(talker([said('![](a.png)')]).runner)
    writeFileSync(path, REPAINTED)
    const live = talker([said('![](a.png)')])
    held.watch(live.runner)
    rmSync(path)
    expect((await held.read('s1', path))?.data).toEqual(PNG)
    writeFileSync(path, REPAINTED)
    live.say('![](a.png)')
    rmSync(path)
    expect((await held.read('s1', path))?.data).toEqual(REPAINTED)
  })

  it('holds a session to its byte budget', async () => {
    const held = images(PNG.length)
    const { runner, say } = talker()
    held.watch(runner)
    for (const name of ['a.png', 'b.png']) {
      writeFileSync(join(root, name), PNG)
      say(`![](${name})`)
      rmSync(join(root, name))
    }
    const left = await Promise.all(['a.png', 'b.png'].map((name) => held.read('s1', join(root, name))))
    expect(left.filter(Boolean)).toHaveLength(1)
  })

  it('serves nothing where host files are off', async () => {
    const path = join(root, 'a.png')
    writeFileSync(path, PNG)
    expect(await new HostImages({ roots: null, dir: join(box, 'images') }).read('s1', path)).toBeUndefined()
  })
})

describe('GET /sessions/:id/host-image', () => {
  it('404s an unknown session, whatever the path', async () => {
    const path = join(root, 'a.png')
    writeFileSync(path, PNG)
    running = createWorkerServer({ allowUnauthenticated: true, allowedCwdRoots: [root] })
    const { port } = await running.listen(0, '127.0.0.1')
    const res = await fetch(`http://127.0.0.1:${port}/v1/sessions/nope/host-image?path=${encodeURIComponent(path)}`)
    expect(res.status).toBe(404)
  })
})
