// What a project heading's menu acts on. Each opening binds the project it opened on (host, root, archived) under an
// identity of its own; a choice acts only when that binding exists and is the one the menu showed, else nothing
// happens. A dismissal without a choice keeps the binding only for nsh's late selection (a system menu tells a choice
// after its dismissal), then drops it.
export type Held = { hostId: string; root: string; archived: boolean }

export function token(held: Held | null): string | null {
  return held ? JSON.stringify([held.hostId, held.root, held.archived]) : null
}

// How long a dismissed menu's binding waits for a late selection.
export const LATE_MS = 1000

export class HeadingBinding {
  #openings = 0
  #bound: { opening: number; held: Held; closed: boolean } | null = null

  // A new opening: whatever an earlier one bound is gone. Answers the opening's identity.
  open(live: Held | null): number {
    this.#openings += 1
    this.#bound = live ? { opening: this.#openings, held: live, closed: false } : null
    return this.#openings
  }

  // Dismissed: the binding waits `LATE_MS` for a late selection (`expire`).
  close(): number | null {
    if (!this.#bound) {
      return null
    }
    this.#bound.closed = true
    return this.#bound.opening
  }

  expire(opening: number) {
    if (this.#bound?.opening === opening && this.#bound.closed) {
      this.#bound = null
    }
  }

  // The project to act on for a choice of the menu that showed `shown` (`token` of what it was built from), once.
  take(shown: string | null): Held | null {
    const bound = this.#bound
    this.#bound = null
    return bound && shown !== null && token(bound.held) === shown ? bound.held : null
  }

  // What the menu shows: the bound project while one is bound, else the heading's own.
  shows(live: Held | null): Held | null {
    return this.#bound?.held ?? live
  }
}
