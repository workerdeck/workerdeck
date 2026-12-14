import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { WorkerDeckClient } from '@workerdeck/client'
import { PERSON_PICTURE_MAX, personPictureType } from '@workerdeck/protocol'

type Client = Pick<WorkerDeckClient, 'person' | 'setPersonPicture' | 'clearPersonPicture'>
type Sync = { path?: string; person?: string; done: Promise<void> }

export async function readPersonPicture(path: string): Promise<Buffer<ArrayBuffer>> {
  const file = await open(/^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > PERSON_PICTURE_MAX) {
      throw new Error('Choose a file up to 512 KiB.')
    }
    const bytes = Buffer.alloc(stat.size)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== stat.size) {
      throw new Error('Could not read the entire picture.')
    }
    if (!personPictureType(bytes)) {
      throw new Error('Choose a PNG, JPEG, WebP or GIF image.')
    }
    return bytes
  } finally {
    await file.close()
  }
}

export class PictureSync {
  readonly #states = new WeakMap<Client, Sync>()

  disconnected(client: Client) {
    const state = this.#states.get(client)
    if (state) {
      state.path = undefined
    }
  }

  connected(client: Client, path: string, warn: (message: string) => void): Promise<void> {
    const last = this.#states.get(client)
    const person = client.person
    if (last?.path === path && last.person === person) {
      return last.done
    }
    const current = () => this.#states.get(client) === state && client.person === person
    const done = Promise.resolve(last?.done)
      .then(async () => {
        if (!current()) {
          return
        }
        if (!path) {
          await client.clearPersonPicture()
          return
        }
        const bytes = await readPersonPicture(path)
        if (current()) {
          await client.setPersonPicture(bytes)
        }
      })
      .catch((error) => {
        if (current()) {
          warn(error instanceof Error ? error.message : 'Unable to update your picture.')
        }
      })
    const state = { path, person, done }
    this.#states.set(client, state)
    return done
  }
}
