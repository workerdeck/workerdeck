import type { Person, SessionInfo, SessionRow } from '@workerdeck/protocol'

export type CardViewers = { faces: Person[]; more: number }

export type HostPerson = Person & { hostId: string }

export function cardViewers(info: SessionInfo, max = 2): CardViewers {
  const others = (info.viewers ?? []).filter((person) => person.key !== info.viewerSelfKey)
  return { faces: others.slice(0, max), more: Math.max(0, others.length - max) }
}

// Keys are local to a gateway, so the same key on two hosts is two people.
export function peopleOf(rows: readonly SessionRow[]): HostPerson[] {
  const people = new Map<string, HostPerson>()
  for (const row of rows) {
    if (row.remote) {
      continue
    }
    for (const person of row.info.viewers ?? []) {
      const id = `${row.hostId}\u0000${person.key}`
      if (person.key !== row.info.viewerSelfKey && !people.has(id)) {
        people.set(id, { ...person, hostId: row.hostId })
      }
    }
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name))
}
