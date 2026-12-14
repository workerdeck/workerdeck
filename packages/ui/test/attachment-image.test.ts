import { describe, expect, it } from 'vitest'
import { attachmentImages } from '../src/components/agent/attachment-image.tsx'

function urls() {
  const created: Blob[] = []
  const revoked: string[] = []
  return {
    created,
    revoked,
    create: (blob: Blob) => {
      created.push(blob)
      return `blob:test/${created.length}`
    },
    revoke: (url: string) => {
      revoked.push(url)
    },
  }
}

describe('attachmentImages', () => {
  it('reads the bytes once through the client and hands out an object URL', async () => {
    const reads: string[] = []
    const object = urls()
    const images = attachmentImages(async (id) => {
      reads.push(id)
      return new Blob(['png'], { type: 'image/png' })
    }, object)
    await expect(images.load('a1')).resolves.toBe('blob:test/1')
    await expect(images.load('a1')).resolves.toBe('blob:test/1')
    expect(reads).toEqual(['a1'])
    images.dispose()
    expect(object.revoked).toEqual(['blob:test/1'])
  })

  it('answers undefined for a failed read and asks again next time', async () => {
    let fail = true
    const images = attachmentImages(async () => {
      if (fail) {
        throw new Error('401')
      }
      return new Blob(['png'])
    }, urls())
    await expect(images.load('a1')).resolves.toBeUndefined()
    fail = false
    await expect(images.load('a1')).resolves.toBe('blob:test/1')
  })

  it('makes no URL for an empty body or a read that lands after dispose', async () => {
    const object = urls()
    let finish: (blob: Blob) => void = () => {}
    const images = attachmentImages(
      (id) => (id === 'empty' ? Promise.resolve(new Blob([])) : new Promise((resolve) => (finish = resolve))),
      object,
    )
    await expect(images.load('empty')).resolves.toBeUndefined()
    const late = images.load('late')
    images.dispose()
    finish(new Blob(['png']))
    await expect(late).resolves.toBeUndefined()
    expect(object.created).toEqual([])
  })
})
