import { PersonPictures } from './person-pictures.ts'
import {
  authorKey,
  AUTHOR_NAME_MAX,
  boundedAuthor,
  personHue,
  PRESENCE_LEASE_MS,
  TYPING_INTERVAL_MS,
  TYPING_LENGTH_MAX,
  TYPING_TTL_MS,
  type ClientFrame,
  type MessageAuthor,
  type Person,
  type PresenceFrame,
  type SessionInfo,
  type TypingSample,
} from '@workerdeck/protocol'

type Subscriber = {
  person: Person
  send: (frame: PresenceFrame, refresh: () => PresenceFrame) => void
  retire: () => void
  joined: number
  viewingUntil: number
  typingUntil: number
  length: number
}

const SUBSCRIBER_LIMIT = 64
const PUBLISH_INTERVAL_MS = 100
const FOCUS_BURST = 4

export class Presence {
  #rooms = new Map<string, Room>()
  readonly pictures: PersonPictures

  constructor(dir?: string) {
    this.pictures = new PersonPictures(dir)
    this.pictures.onChange = () => {
      for (const room of this.#rooms.values()) {
        room.changed()
      }
    }
  }

  person(author: MessageAuthor | undefined): Person | undefined {
    const safe = boundedAuthor(author?.name, author?.login)
    if (!safe) {
      return undefined
    }
    const key = this.pictures.key(authorKey(safe))
    const login = safe.login?.slice(0, AUTHOR_NAME_MAX).toLowerCase()
    const name = login === safe.name.slice(0, AUTHOR_NAME_MAX).toLowerCase() ? 'Person' : safe.name
    const picture = this.pictures.get(key)?.revision
    return { key, name, hue: personHue(safe), ...(picture ? { picture } : {}) }
  }

  decorate(info: SessionInfo, self: Person | undefined): SessionInfo {
    const room = this.#rooms.get(info.id)
    if (!room || !self || room.conversation !== info.conversation || info.status === 'closed' || info.status === 'failed') {
      return info
    }
    const viewers = room.viewers()
    return viewers.length ? { ...info, viewers, viewerSelfKey: self.key } : info
  }

  clear(id: string): void {
    this.#rooms.get(id)?.dispose()
    this.#rooms.delete(id)
  }

  bind(id: string, conversation: number, person: Person, send: Subscriber['send'], subscribe?: () => () => void) {
    const socket: Subscriber = {
      person,
      send,
      retire: () => {
        detached = true
        unsubscribe?.()
        unsubscribe = undefined
      },
      joined: 0,
      viewingUntil: 0,
      typingUntil: 0,
      length: 0,
    }
    let room: Room | undefined
    let unsubscribe: (() => void) | undefined
    let detached = false
    let focusWindow = 0
    let focusCount = 0
    let nextTyping = 0

    const leave = () => {
      socket.retire()
      if (room?.subscribers.delete(socket)) {
        if (room.subscribers.size === 0 && room === this.#rooms.get(id)) {
          this.clear(id)
        } else if (socket.viewingUntil) {
          room.changed()
        }
      }
    }

    const clearTyping = () => {
      if (socket.typingUntil) {
        socket.typingUntil = 0
        room?.changed()
      }
    }

    const receive = (frame: ClientFrame) => {
      if (detached || frame.generation !== conversation || Object.keys(frame).length !== 3) {
        return
      }
      const now = performance.now()
      if (frame.type === 'presence' && typeof frame.focused === 'boolean') {
        const initial = !room
        if (!room) {
          const existing = this.#rooms.get(id)
          if (existing && (existing.conversation !== conversation || existing.subscribers.size >= SUBSCRIBER_LIMIT)) {
            throw new Error('presence unavailable')
          }
          room = existing ?? new Room(conversation, this.pictures)
          this.#rooms.set(id, room)
          room.subscribers.add(socket)
          unsubscribe = subscribe?.()
        }
        if (now >= focusWindow) {
          focusWindow = now + 1000
          focusCount = 0
        }
        if (frame.focused && focusCount < FOCUS_BURST) {
          focusCount++
          const joined = socket.viewingUntil <= now
          socket.viewingUntil = now + PRESENCE_LEASE_MS
          if (joined) {
            socket.joined = room.nextJoin()
            room.changed()
          }
        } else if (!frame.focused && socket.viewingUntil) {
          socket.viewingUntil = 0
          socket.typingUntil = 0
          room.changed()
        }
        if (initial && !frame.focused) {
          send(room.snapshot(), () => room!.snapshot())
        }
      } else if (frame.type === 'typing' && room && socket.viewingUntil > now && Number.isInteger(frame.length)) {
        if (frame.length === 0) {
          clearTyping()
        } else if (frame.length > 0 && frame.length <= TYPING_LENGTH_MAX && now >= nextTyping) {
          nextTyping = now + TYPING_INTERVAL_MS
          socket.length = frame.length
          socket.typingUntil = now + TYPING_TTL_MS
          room.changed()
        }
      }
    }
    return { receive, leave, clearTyping }
  }
}

class Room {
  readonly subscribers = new Set<Subscriber>()
  readonly conversation: number
  #timer?: ReturnType<typeof setTimeout>
  #publishAt = Infinity
  #nextPublish = 0
  #expiry = Infinity
  #viewers?: Person[]
  readonly #pictures: PersonPictures
  #join = 0
  nextJoin(): number {
    return ++this.#join
  }

  constructor(conversation: number, pictures: PersonPictures) {
    this.#pictures = pictures
    this.conversation = conversation
  }

  dispose(): void {
    clearTimeout(this.#timer)
    const ended: PresenceFrame = { type: 'presence', conversation: this.conversation, viewers: [], typing: [], ended: true }
    for (const socket of this.subscribers) {
      socket.retire()
      socket.send(ended, () => ended)
    }
    this.subscribers.clear()
  }

  viewers(): Person[] {
    const now = performance.now()
    if (!this.#viewers || now >= this.#expiry) {
      const viewers = [...this.subscribers].filter((socket) => socket.viewingUntil > now).sort((a, b) => b.joined - a.joined)
      const unique = new Map<string, Person>()
      for (const { person } of viewers) {
        if (!unique.has(person.key)) {
          const { key, name, hue } = person
          const picture = this.#pictures.get(key)?.revision
          unique.set(key, { key, name, hue, ...(picture ? { picture } : {}) })
        }
      }
      this.#viewers = [...unique.values()]
    }
    return this.#viewers
  }

  snapshot(): PresenceFrame {
    const now = performance.now()
    const typing = new Map<string, TypingSample>()
    const freshest = new Map<string, number>()
    for (const { person, length, typingUntil, viewingUntil } of this.subscribers) {
      const ttlMs = Math.ceil(Math.min(typingUntil, viewingUntil) - now)
      if (ttlMs > 0 && typingUntil > (freshest.get(person.key) ?? 0)) {
        freshest.set(person.key, typingUntil)
        typing.set(person.key, { key: person.key, length, ttlMs })
      }
    }
    return {
      type: 'presence',
      pictureVersion: this.#pictures.version,
      conversation: this.conversation,
      viewers: this.viewers(),
      typing: [...typing.values()],
    }
  }

  changed(): void {
    this.#viewers = undefined
    this.#publishAt = this.#nextPublish
    this.#schedule()
  }

  #schedule(): void {
    clearTimeout(this.#timer)
    this.#expiry = Infinity
    for (const socket of this.subscribers) {
      this.#expiry = Math.min(this.#expiry, socket.viewingUntil || Infinity, socket.typingUntil || Infinity)
    }
    const deadline = Math.min(this.#expiry, this.#publishAt)
    if (deadline !== Infinity) {
      this.#timer = setTimeout(() => this.#tick(), Math.max(0, Math.ceil(deadline - performance.now())))
      this.#timer.unref()
    }
  }

  #tick(): void {
    const now = performance.now()
    if (now >= this.#expiry) {
      let expired = false
      for (const socket of this.subscribers) {
        if (socket.viewingUntil && socket.viewingUntil <= now) {
          expired = true
          socket.viewingUntil = 0
          socket.typingUntil = 0
        } else if (socket.typingUntil && socket.typingUntil <= now) {
          expired = true
          socket.typingUntil = 0
        }
      }
      if (expired) {
        this.#viewers = undefined
        this.#publishAt = this.#nextPublish
      }
    }
    if (now >= this.#publishAt) {
      this.#nextPublish = now + PUBLISH_INTERVAL_MS
      this.#publishAt = Infinity
      const frame = this.snapshot()
      for (const socket of this.subscribers) {
        socket.send(frame, () => this.snapshot())
      }
    }
    this.#schedule()
  }
}
