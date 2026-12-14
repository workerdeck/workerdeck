import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PictureSync } from '../src/person-picture.ts'

it('validates locally and syncs once per connection, path and person', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wd-test-'))
  try {
    const good = join(dir, 'face')
    const data = Buffer.from('RIFF1234WEBP')
    await writeFile(good, data)
    const bad = join(dir, 'fake.png')
    await writeFile(bad, '<svg>')
    const large = join(dir, 'large')
    await writeFile(large, Buffer.alloc(512 * 1024 + 1))
    const sync = new PictureSync()
    const client = { person: 'Ada', setPersonPicture: vi.fn(), clearPersonPicture: vi.fn() }
    const warn = vi.fn()
    const apply = (path: string) => sync.connected(client, path, warn)
    await apply(good)
    await apply(good)
    expect(client.setPersonPicture).toHaveBeenCalledExactlyOnceWith(data)
    client.person = 'Dan'
    await apply(good)
    sync.disconnected(client)
    await apply(good)
    expect(client.setPersonPicture).toHaveBeenCalledTimes(3)
    await apply(bad)
    await apply(large)
    await apply(join(dir, 'missing'))
    expect(warn).toHaveBeenCalledTimes(3)
    expect(client.setPersonPicture).toHaveBeenCalledTimes(3)
    await apply('')
    expect(client.clearPersonPicture).toHaveBeenCalledOnce()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
