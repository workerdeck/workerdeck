import type { CSSProperties } from 'react'
import type { Person } from '@workerdeck/protocol'
import { PersonTile } from './person-picture.tsx'
import { cn } from '../../lib/utils.ts'
import type { CardViewers } from '../../lib/viewers.ts'

// `.xp-initial` and its colour variables live under `[data-experience]`, so the face carries the scope itself.
export function PersonFace({ person, size, className, hostId }: { person: Person; hostId?: string; size: number; className?: string }) {
  const initial = person.name.trim().charAt(0).toUpperCase() || '?'
  return (
    <span data-experience="" className={cn('inline-flex', className)}>
      <span className="xp-mini mr-0!">
        <span className="xp-face xp-initial" title={person.name} style={{ '--h': person.hue, width: size, height: size } as CSSProperties}>
          <PersonTile initial={initial} person={person} hostId={hostId} />
        </span>
      </span>
    </span>
  )
}

export function ViewerFaces({
  viewers,
  size = 14,
  className,
  hostId,
}: {
  viewers: CardViewers
  hostId?: string
  size?: number
  className?: string
}) {
  if (viewers.faces.length === 0) {
    return null
  }
  const names = viewers.faces.map((person) => person.name).join(', ')
  return (
    <span
      data-slot="viewers"
      title={viewers.more > 0 ? `${names} and ${viewers.more} more here` : `${names} here`}
      className={cn('flex shrink-0 items-center gap-0.5', className)}
    >
      {viewers.faces.map((person) => (
        <PersonFace hostId={hostId} key={person.key} person={person} size={size} />
      ))}
      {viewers.more > 0 ? <span className="text-label text-fg-4 tabular-nums">+{viewers.more}</span> : null}
    </span>
  )
}
