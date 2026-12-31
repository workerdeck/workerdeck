export type Held<T> = { value: T; release: () => void }

type Entry<T> = { widget: string; version: number; value: T; open: number; stale: boolean }
type Making<T> = { entry: Promise<Entry<T>>; waiting: number }

// The builds of widget versions. One is dropped once a newer version of its widget is built, or as the oldest over the
// limit, but never while someone holds it.
export class WidgetBuilds<T> {
  readonly #limit: number
  readonly #alive: (value: T) => boolean
  readonly #drop: (value: T) => void
  readonly #making = new Map<string, Making<T>>()
  readonly #entries = new Map<string, Entry<T>>()

  constructor(limit: number, alive: (value: T) => boolean, drop: (value: T) => void) {
    this.#limit = limit
    this.#alive = alive
    this.#drop = drop
  }

  async hold(widget: string, version: number, make: () => Promise<T>): Promise<Held<T>> {
    const key = `${widget}\n${version}`
    const entry = this.#entries.get(key)
    if (entry && this.#alive(entry.value)) {
      entry.open++
      return this.#held(key, entry)
    }
    if (entry) {
      this.#entries.delete(key)
      this.#drop(entry.value)
    }
    let making = this.#making.get(key)
    if (making) {
      making.waiting++
    } else {
      making = { waiting: 1, entry: make().then((value) => this.#finish(key, { widget, version, value, open: 0, stale: false })) }
      this.#making.set(key, making)
      making.entry.catch(() => this.#making.delete(key))
    }
    return this.#held(key, await making.entry)
  }

  // Everyone who waited holds the entry from here on, so that a build finishing next cannot take it from them.
  #finish(key: string, entry: Entry<T>): Entry<T> {
    entry.open = this.#making.get(key)?.waiting ?? 1
    this.#making.delete(key)
    this.#entries.set(key, entry)
    const versions = [...this.#entries.values()].filter(({ widget }) => widget === entry.widget).map(({ version }) => version)
    const newest = Math.max(...versions)
    let extra = this.#entries.size - this.#limit
    for (const [other, held] of this.#entries) {
      held.stale ||= held.widget === entry.widget && held.version < newest
      if (held.open === 0 && (held.stale || extra > 0)) {
        extra--
        this.#remove(other, held)
      }
    }
    return entry
  }

  #held(key: string, entry: Entry<T>): Held<T> {
    let released = false
    return {
      value: entry.value,
      release: () => {
        if (released) {
          return
        }
        released = true
        entry.open--
        if (entry.open === 0 && entry.stale) {
          this.#remove(key, entry)
        }
      },
    }
  }

  #remove(key: string, entry: Entry<T>): void {
    if (this.#entries.get(key) === entry) {
      this.#entries.delete(key)
      this.#drop(entry.value)
    }
  }
}
