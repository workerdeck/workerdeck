import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Runner } from '@workerdeck/core'
import { personPictureType, resolvePosix, type ApiMessage } from '@workerdeck/protocol'
import { isMissing, writeFileAtomicSync } from '../lib/atomic-file.ts'
import { hashBytes } from '../lib/http.ts'
import { createHostFileRoots, readContained, resolveExisting, type HostFileRoots } from './host-files.ts'

export type HostImage = { data: Buffer; type: string }

export type HostImagesOptions = {
  roots: HostFileRoots | null
  // Where copies of shown images are kept; without it an image lives only as long as its file.
  dir?: string
  maxSessionBytes?: number
  onError?: (error: unknown) => void
}

export const HOST_IMAGE_MAX_BYTES = 20 * 1024 * 1024

const SESSION_BUDGET_BYTES = 128 * 1024 * 1024

const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))/g

const FOREIGN_SCHEME = /^(?!file:)[a-z][a-z0-9+.-]*:/i

export function markdownImagePaths(text: string, cwd: string | undefined): string[] {
  const paths = [...text.matchAll(MARKDOWN_IMAGE)].flatMap((match) => {
    const source = (match[1] ?? match[2]!).trim()
    if (FOREIGN_SCHEME.test(source) || source.startsWith('//')) {
      return []
    }
    return resolvePosix(source.replace(/^file:\/\/(?:localhost)?/i, ''), cwd) ?? []
  })
  return [...new Set(paths)]
}

// Markdown renderers percent-encode a source, so a path with a space arrives in either spelling.
function spellings(path: string): string[] {
  try {
    return [...new Set([path, decodeURIComponent(path)])]
  } catch {
    return [path]
  }
}

function proseOf(message: ApiMessage): string {
  if (typeof message.content === 'string') {
    return message.content
  }
  return message.content.flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n')
}

function withTempDirs(roots: HostFileRoots): HostFileRoots {
  const temp = [...new Set(['/tmp', tmpdir()])].filter((dir) => existsSync(dir))
  return { ...roots, roots: [...roots.roots, ...createHostFileRoots(temp).roots] }
}

export class HostImages {
  readonly #roots: HostFileRoots | null
  readonly #dir?: string
  readonly #maxSessionBytes: number
  readonly #onError: (error: unknown) => void

  constructor({ roots, dir, maxSessionBytes = SESSION_BUDGET_BYTES, onError = () => {} }: HostImagesOptions) {
    this.#roots = roots && withTempDirs(roots)
    this.#dir = dir
    this.#maxSessionBytes = maxSessionBytes
    this.#onError = onError
  }

  // A replayed mention never replaces a held copy: the file may have been rewritten since.
  watch(runner: Runner): (() => void) | undefined {
    if (!this.#roots || !this.#dir) {
      return undefined
    }
    let replaying = true
    const detach = runner.subscribe((event) => {
      if (event.type !== 'assistant_message') {
        return
      }
      const text = proseOf(event.message)
      if (!text.includes('![')) {
        return
      }
      for (const path of markdownImagePaths(text, runner.info().cwd)) {
        try {
          this.#keep(runner.id, path, replaying || event.replay === true)
        } catch (error) {
          this.#onError(error)
        }
      }
    }, 0)
    replaying = false
    return detach
  }

  async read(sessionId: string, path: string): Promise<HostImage | undefined> {
    for (const spelling of spellings(path)) {
      const image = this.#live(spelling) ?? (await this.#kept(sessionId, spelling))
      if (image) {
        return image
      }
    }
    return undefined
  }

  drop(sessionId: string): void {
    if (this.#dir) {
      rmSync(this.#sessionDir(this.#dir, sessionId), { recursive: true, force: true })
    }
  }

  #live(path: string): HostImage | undefined {
    const found = this.#roots && resolveExisting(this.#roots, path)
    if (!found?.ok || found.kind !== 'file' || !this.#fits(found.path)) {
      return undefined
    }
    const read = readContained(found.path)
    const type = read.ok && read.data.length <= HOST_IMAGE_MAX_BYTES ? personPictureType(read.data) : undefined
    return read.ok && type ? { data: read.data, type } : undefined
  }

  #fits(path: string): boolean {
    try {
      return lstatSync(path).size <= HOST_IMAGE_MAX_BYTES
    } catch {
      return false
    }
  }

  async #kept(sessionId: string, path: string): Promise<HostImage | undefined> {
    if (!this.#roots || !this.#dir) {
      return undefined
    }
    try {
      const data = await readFile(this.#copyPath(this.#dir, sessionId, path))
      const type = personPictureType(data)
      return type ? { data, type } : undefined
    } catch (error) {
      if (!isMissing(error)) {
        this.#onError(error)
      }
      return undefined
    }
  }

  #keep(sessionId: string, mentioned: string, onlyMissing: boolean): void {
    for (const path of spellings(mentioned)) {
      const copy = this.#copyPath(this.#dir!, sessionId, path)
      if (onlyMissing && existsSync(copy)) {
        return
      }
      const image = this.#live(path)
      if (image) {
        writeFileAtomicSync(copy, image.data)
        this.#trim(sessionId)
        return
      }
    }
  }

  #trim(sessionId: string): void {
    const dir = this.#sessionDir(this.#dir!, sessionId)
    const copies = readdirSync(dir)
      .map((name) => ({ path: join(dir, name), stats: statSync(join(dir, name)) }))
      .sort((a, b) => b.stats.mtimeMs - a.stats.mtimeMs)
    let held = 0
    for (const { path, stats } of copies) {
      held += stats.size
      if (held > this.#maxSessionBytes) {
        rmSync(path, { force: true })
      }
    }
  }

  #sessionDir(dir: string, sessionId: string): string {
    return join(dir, hashBytes(Buffer.from(sessionId)))
  }

  #copyPath(dir: string, sessionId: string, path: string): string {
    return join(this.#sessionDir(dir, sessionId), hashBytes(Buffer.from(path)))
  }
}
