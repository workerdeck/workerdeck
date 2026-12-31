const MAX_LIVE = 4
const SETTLE_MS = 150
const HIDDEN_MS = 60_000

type Slot = { near: boolean; live: boolean; set: (live: boolean) => void }

function scrollerOf(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) {
      return at
    }
  }
  return null
}

// Decides which widgets run: those within a screen of the view once scrolling rests, the nearest first, none in a tab
// that has been hidden for a while.
export class WidgetSlots {
  readonly #slots = new Map<Element, Slot>()
  #scroller: Element | null = null
  #observer: IntersectionObserver | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #hiddenTimer: ReturnType<typeof setTimeout> | undefined
  #asleep = false

  add(element: Element, set: (live: boolean) => void): () => void {
    if (this.#slots.size === 0) {
      this.#start(element)
    }
    this.#slots.set(element, { near: false, live: false, set })
    this.#observer?.observe(element)
    return () => {
      this.#observer?.unobserve(element)
      this.#slots.delete(element)
      if (this.#slots.size === 0) {
        this.#stop()
      } else {
        this.#later()
      }
    }
  }

  #start(element: Element): void {
    this.#scroller = scrollerOf(element)
    this.#observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const slot = this.#slots.get(entry.target)
          if (slot) {
            slot.near = entry.isIntersecting
          }
        }
        this.#later()
      },
      { root: this.#scroller, rootMargin: '100% 0px' },
    )
    this.#scroller?.addEventListener('scroll', this.#later, { passive: true })
    document.addEventListener('visibilitychange', this.#onVisibility)
    this.#onVisibility()
  }

  #stop(): void {
    clearTimeout(this.#timer)
    clearTimeout(this.#hiddenTimer)
    this.#observer?.disconnect()
    this.#scroller?.removeEventListener('scroll', this.#later)
    document.removeEventListener('visibilitychange', this.#onVisibility)
    this.#asleep = false
  }

  #onVisibility = (): void => {
    clearTimeout(this.#hiddenTimer)
    if (document.visibilityState === 'hidden') {
      this.#hiddenTimer = setTimeout(() => {
        this.#asleep = true
        this.#settle()
      }, HIDDEN_MS)
    } else if (this.#asleep) {
      this.#asleep = false
      this.#settle()
    }
  }

  #later = (): void => {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.#settle(), SETTLE_MS)
  }

  #settle(): void {
    const view = this.#scroller?.getBoundingClientRect()
    const middle = view ? (view.top + view.bottom) / 2 : window.innerHeight / 2
    const distance = (element: Element) => {
      const { top, bottom } = element.getBoundingClientRect()
      return element.contains(document.activeElement) ? -1 : Math.max(0, top - middle, middle - bottom)
    }
    const nearest = [...this.#slots]
      .filter(([, slot]) => slot.near && !this.#asleep)
      .map(([element, slot]) => ({ slot, away: distance(element) }))
      .sort((a, b) => a.away - b.away)
      .slice(0, MAX_LIVE)
    const live = new Set(nearest.map(({ slot }) => slot))
    for (const slot of this.#slots.values()) {
      if (slot.live !== live.has(slot)) {
        slot.live = !slot.live
        slot.set(slot.live)
      }
    }
  }
}
