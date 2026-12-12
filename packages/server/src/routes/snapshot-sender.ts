import type { PresenceFrame, ReactionsFrame } from '@workerdeck/protocol'

type Snapshot = PresenceFrame | ReactionsFrame
type Transport = { buffered: () => number; limit: number; send: (frame: Snapshot) => void; close: () => void }

export class SnapshotSender {
  #transport: Transport
  #pending = new Map<Snapshot['type'], () => Snapshot>()
  #timer?: ReturnType<typeof setTimeout>
  #drained = false
  #disposed = false

  constructor(transport: Transport) {
    this.#transport = transport
  }

  offer(frame: Snapshot, refresh: () => Snapshot = () => frame): void {
    if (this.#disposed) {
      return
    }
    if (frame.type === 'presence' && frame.ended) {
      this.dispose()
      this.#transport.send(frame)
      return
    }
    this.#pending.set(frame.type, refresh)
    if (!this.#timer) {
      this.#flush(frame)
    }
  }

  dispose(): void {
    this.#disposed = true
    clearTimeout(this.#timer)
    this.#pending.clear()
  }

  #flush(frame?: Snapshot): void {
    this.#timer = undefined
    if (!this.#pending.size) {
      return
    }
    const buffered = this.#transport.buffered()
    if (this.#drained && buffered > this.#transport.limit) {
      this.dispose()
      this.#transport.close()
      return
    }
    if (buffered) {
      this.#timer = setTimeout(() => this.#flush(), 100)
      this.#timer.unref()
      return
    }
    this.#drained = true
    for (const [type, refresh] of this.#pending) {
      this.#transport.send(frame?.type === type ? frame : refresh())
    }
    this.#pending.clear()
  }
}
