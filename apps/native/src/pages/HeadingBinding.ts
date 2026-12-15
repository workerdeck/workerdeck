// What a project heading's menu acts on. A menu's item is always built from the heading as it is drawn now (iOS takes
// the items before it says the menu opened), and carries that project's token. Each opening binds the project it
// opened on under an identity of its own; a dismissal moves that binding aside, where it waits `LATE_MS` for nsh's
// late selection (a system menu tells a choice after its dismissal). A choice acts on the binding whose token it
// carries, the open menu's first, and consumes that one alone; a choice no binding matches does nothing.
export type Held = { hostId: string; root: string; archived: boolean }

export function token(held: Held | null): string | null {
  return held ? JSON.stringify([held.hostId, held.root, held.archived]) : null
}

export const ITEM = 'archive:'

// The menu item's id for the heading as drawn now.
export function itemId(live: Held | null): string {
  return `${ITEM}${token(live) ?? ''}`
}

// How long a dismissed menu's binding waits for a late selection.
export const LATE_MS = 1000

export class HeadingBinding {
  #openings = 0
  #open: { opening: number; held: Held } | null = null
  #late = new Map<number, Held>()

  // A new opening on `live`: a menu still open is dismissed first.
  open(live: Held | null): number {
    this.close()
    this.#openings += 1
    this.#open = live ? { opening: this.#openings, held: live } : null
    return this.#openings
  }

  // Dismissed: answers the opening whose binding now waits for a late choice, to `expire` after `LATE_MS`.
  close(): number | null {
    const open = this.#open
    this.#open = null
    if (!open) {
      return null
    }
    this.#late.set(open.opening, open.held)
    return open.opening
  }

  expire(opening: number) {
    this.#late.delete(opening)
  }

  // The project to act on for a choice of the item `id` (`itemId`), once.
  take(id: string): Held | null {
    const shown = id.startsWith(ITEM) ? id.slice(ITEM.length) : null
    if (!shown) {
      return null
    }
    if (this.#open && token(this.#open.held) === shown) {
      const held = this.#open.held
      this.#open = null
      return held
    }
    for (const [opening, held] of this.#late) {
      if (token(held) === shown) {
        this.#late.delete(opening)
        return held
      }
    }
    return null
  }

  // The open menu's item id: what its drawn item chooses.
  openItem(): string | null {
    return this.#open ? itemId(this.#open.held) : null
  }
}
