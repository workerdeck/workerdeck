import { PersonFace, type HostPerson } from '@workerdeck/ui'

export function PeopleLine({ people }: { people: readonly HostPerson[] }) {
  return (
    <div
      data-slot="people"
      className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border px-2 py-1.5 text-label"
    >
      <span className="text-fg-4">People</span>
      {people.map((person) => (
        <span key={`${person.hostId}:${person.key}`} className="flex min-w-0 items-center gap-1 text-fg-3">
          <PersonFace hostId={person.hostId} person={person} size={14} />
          <span className="truncate">{person.name}</span>
        </span>
      ))}
    </div>
  )
}
