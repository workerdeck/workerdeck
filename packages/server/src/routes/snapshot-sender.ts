import type { PresenceFrame } from '@workerdeck/protocol'

type Transport = { buffered: () => number; limit: number; send: (frame: PresenceFrame) => void; close: () => void }

export class SnapshotSender {
  #transport: Transport
  #pending?: () => PresenceFrame
  #timer?: ReturnType<typeof setTimeout>
  #drained = false
  #disposed = false
  constructor(transport: Transport) {
    this.#transport = transport
  }
  offer(frame: PresenceFrame, refresh: () => PresenceFrame): void {
    if (this.#disposed) {
      return
    }
    if (frame.ended) {
      this.dispose()
      this.#transport.send(frame)
      return
    }
    this.#pending = refresh
    if (!this.#timer) {
      this.#flush(frame)
    }
  }
  dispose(): void {
    this.#disposed = true
    clearTimeout(this.#timer)
    this.#pending = undefined
  }
  #flush(frame?: PresenceFrame): void {
    this.#timer = undefined
    if (!this.#pending) {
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
    const current = frame ?? this.#pending()
    this.#pending = undefined
    this.#transport.send(current)
  }
}
