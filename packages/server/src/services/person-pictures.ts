import { createHmac, randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { PERSON_PICTURE_MAX, personPictureType, type PictureLookup, type PictureLookupResponse } from '@workerdeck/protocol'
import { readJsonOr, readJsonOrSync, writeJsonAtomicSync } from '../lib/atomic-file.ts'
import { hashBytes } from '../lib/http.ts'

type Picture = { bytes: Buffer; type: string; revision: string; source?: string }
type PictureEntry = { revision: string; source?: string; file: string } | Picture

function decode(value: unknown): Picture | undefined {
  const stored = value as { data?: unknown; source?: unknown } | null
  if (typeof stored?.data !== 'string' || stored.data.length > Math.ceil(PERSON_PICTURE_MAX / 3) * 4) {
    return
  }
  return pictureOf(Buffer.from(stored.data, 'base64'), typeof stored.source === 'string' ? stored.source : undefined)
}

function pictureOf(bytes: Buffer, source?: string): Picture | undefined {
  const type = personPictureType(bytes)
  return type && bytes.length <= PERSON_PICTURE_MAX ? { bytes, type, revision: hashBytes(bytes).slice(0, 16), source } : undefined
}

async function download(url: URL): Promise<Buffer | undefined> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > PERSON_PICTURE_MAX) {
    await response.body?.cancel()
    return
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      return Buffer.concat(chunks)
    }
    size += value.length
    if (size > PERSON_PICTURE_MAX) {
      await reader.cancel()
      return
    }
    chunks.push(value)
  }
}

export class PersonPictures {
  readonly #secret = randomBytes(32)
  readonly #pictures = new Map<string, PictureEntry>()
  readonly #seen = new Map<string, { source: string }>()
  readonly #loaded = new Set<string>()
  readonly #dir?: string
  version = 0
  onChange?: () => void

  constructor(dir?: string) {
    this.#dir = dir
  }

  key(author: string): string {
    const id = hashBytes(Buffer.from(author))
    const key = createHmac('sha256', this.#secret).update(id).digest().subarray(0, 16).toString('base64url')
    if (this.#dir && !this.#pictures.has(key) && !this.#loaded.has(key)) {
      const file = join(this.#dir, id)
      const picture = decode(readJsonOrSync(file, null))
      if (picture) {
        this.#pictures.set(key, { file, revision: picture.revision, source: picture.source })
      }
      if (this.#loaded.size >= 4096) {
        this.#loaded.clear()
      }
      this.#loaded.add(key)
    }
    return key
  }

  async read(key: string): Promise<Picture | undefined> {
    const entry = this.get(key)
    if (!entry || !('file' in entry)) {
      return entry
    }
    const picture = decode(await readJsonOr(entry.file, null))
    return this.get(key) === entry && picture?.revision === entry.revision ? picture : undefined
  }

  get(key: string): PictureEntry | undefined {
    return this.#pictures.get(key)
  }

  lookup({ authors, keys }: PictureLookup): PictureLookupResponse {
    const resolve = (values: string[], byAuthor: boolean) =>
      Object.fromEntries(
        values.flatMap((value) => {
          const key = byAuthor ? this.key(value) : value
          const picture = this.get(key)?.revision
          return picture ? [[value, { key, picture }]] : []
        }),
      )
    return { authors: resolve(authors, true), keys: resolve(keys, false) }
  }

  set(author: string, bytes?: Buffer, source?: string): boolean {
    const key = this.key(author)
    const previous = this.get(key)
    const picture = bytes && pictureOf(bytes, source)
    if (bytes && !picture) {
      return false
    }
    if (!source) {
      this.#seen.delete(key)
    }
    if (previous?.revision === picture?.revision && previous?.source === picture?.source) {
      return true
    }
    const file = this.#dir && join(this.#dir, hashBytes(Buffer.from(author)))
    if (file) {
      if (picture) {
        writeJsonAtomicSync(file, { data: picture.bytes.toString('base64'), source })
      } else {
        rmSync(file, { force: true })
      }
    }
    if (picture) {
      this.#pictures.set(key, file ? { file, revision: picture.revision, source } : picture)
    } else {
      this.#pictures.delete(key)
    }
    this.version++
    this.onChange?.()
    return true
  }

  async importPicture(author: string, raw: string): Promise<void> {
    try {
      const url = new URL(raw)
      if (url.protocol !== 'https:' || url.username || url.password) {
        return
      }
      const key = this.key(author)
      const previous = this.get(key)
      const source = hashBytes(Buffer.from(url.href))
      if ((previous && !previous.source) || this.#seen.get(key)?.source === source) {
        return
      }
      const attempt = { source }
      this.#seen.set(key, attempt)
      if (previous?.source === source) {
        return
      }
      const bytes = await download(url)
      if (bytes && this.#seen.get(key) === attempt) {
        this.set(author, bytes, source)
      }
    } catch {
      return
    }
  }
}
