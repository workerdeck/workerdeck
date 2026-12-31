import type { WorkerDeckClient } from '@workerdeck/client'
import type { WidgetSummary } from '@workerdeck/protocol'
import type { WidgetCall } from '@workerdeck/ui'

const POLL_MS = 250
// A call is answered within seconds; one still open after this waits for something else, or was cut off.
const POLL_FOR_MS = 20_000

export type WidgetPlace = { id: string; version: number }

// Which widget a call draws, in which version, and how high it was: from the transcript where it says so, from the
// gateway's list while a call still runs (its result, which names the widget, waits for the widget to be drawn).
export class WidgetStore {
  readonly #client: WorkerDeckClient
  readonly #sessionId: string
  readonly #listeners = new Set<() => void>()
  readonly #heights = new Map<string, number>()
  readonly #adopted = new Map<string, string>()
  #calls: readonly WidgetCall[] = []
  #listed: readonly WidgetSummary[] = []
  #revision = 0
  #polling = false
  #asked = false
  readonly #checked = new Set<string>()
  readonly #check: (widgetId: string) => void

  constructor(client: WorkerDeckClient, sessionId: string, check: (widgetId: string) => void) {
    this.#check = check
    this.#client = client
    this.#sessionId = sessionId
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  revision = (): number => this.#revision

  setCalls = (calls: readonly WidgetCall[]): void => {
    this.#calls = calls
    this.#adopt()
    this.#changed()
    if (calls.length > 0 && !this.#asked) {
      this.#asked = true
      void this.#list()
    }
    if (calls.some((call) => call.running)) {
      void this.#poll()
    }
  }

  placeOf(call: WidgetCall): WidgetPlace | undefined {
    const id = call.id ?? this.#adopted.get(call.callId)
    if (id === undefined) {
      return undefined
    }
    const named = this.#calls.flatMap((other) => (other.id === id && other.version !== undefined ? [other.version] : []))
    const listed = this.#listed.flatMap((widget) => (widget.id === id ? [widget.version] : []))
    const versions = [...named, ...listed]
    return versions.length > 0 ? { id, version: Math.max(...versions) } : undefined
  }

  heightOf(call: WidgetCall): number | undefined {
    const id = call.id ?? this.#adopted.get(call.callId)
    return id === undefined ? undefined : (this.#heights.get(id) ?? this.#listed.find((widget) => widget.id === id)?.height)
  }

  setHeight(id: string, height: number): void {
    this.#heights.set(id, height)
  }

  #changed(): void {
    this.#revision++
    this.#listeners.forEach((run) => run())
  }

  // The first call of a widget has no id yet: it is the newest one with its title that no other call holds.
  #adopt(): void {
    const taken = new Set([...this.#calls.flatMap((call) => call.id ?? []), ...this.#adopted.values()])
    for (const call of this.#calls) {
      if (call.id !== undefined || this.#adopted.has(call.callId)) {
        continue
      }
      const found = this.#listed.find((widget) => widget.title === call.title && !taken.has(widget.id))
      if (found) {
        this.#adopted.set(call.callId, found.id)
        taken.add(found.id)
      }
    }
  }

  // An update that runs is new once the gateway lists a version no finished call has named.
  #checkRunning(): void {
    for (const call of this.#calls) {
      const place = call.running ? this.placeOf(call) : undefined
      const finished = place && this.#calls.some((other) => other.id === place.id && other.version === place.version)
      const key = place && `${place.id} ${place.version}`
      if (place && key && !finished && !this.#checked.has(key)) {
        this.#checked.add(key)
        this.#check(place.id)
      }
    }
  }

  async #list(): Promise<void> {
    const listed = await this.#client.listWidgets(this.#sessionId).then(
      ({ widgets }) => widgets,
      () => undefined,
    )
    if (listed && JSON.stringify(listed) !== JSON.stringify(this.#listed)) {
      this.#listed = listed
      this.#adopt()
      this.#changed()
    }
  }

  async #poll(): Promise<void> {
    if (this.#polling) {
      return
    }
    this.#polling = true
    const until = Date.now() + POLL_FOR_MS
    while (this.#calls.some((call) => call.running) && this.#listeners.size > 0 && Date.now() < until) {
      await this.#list()
      this.#checkRunning()
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
    this.#polling = false
  }
}
