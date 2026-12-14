import { useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import { Heart, Laugh, PartyPopper, ThumbsUp, type LucideIcon } from 'lucide-react'
import {
  REACTION_EMOJI,
  type Person,
  type Reaction,
  type ReactionEmoji,
  type ReactionTarget,
  type TypingSample,
} from '@workerdeck/protocol'
import type { UsePresenceResult } from '@workerdeck/react'
import { PersonFace } from './PersonFace.tsx'
import {
  liveBarViewers,
  reactionGroups,
  reactionIndex,
  reactionKey,
  REACTION_FACES,
  rowReactionTargets,
  typingBarCh,
  viewersLabel,
  typists,
  type ReactionGroup,
} from './presence-view.ts'
import type { TranscriptRow } from './transcript-rows.ts'

const FACE_PX = 18
const MINI_PX = 14
const ICONS: Record<ReactionEmoji, LucideIcon> = { heart: Heart, thumbs_up: ThumbsUp, laugh: Laugh, celebrate: PartyPopper }

function Glyph({ emoji }: { emoji: ReactionEmoji }) {
  const Icon = ICONS[emoji]
  return (
    <span className="xp-react-glyph" data-emoji={emoji}>
      <Icon aria-hidden strokeWidth={2} />
    </span>
  )
}
const LABELS: Record<ReactionEmoji, string> = { heart: 'Heart', thumbs_up: 'Thumbs up', laugh: 'Laugh', celebrate: 'Celebrate' }

type SetReaction = NonNullable<UsePresenceResult['setReaction']>

function hueStyle(hue: number, more?: CSSProperties): CSSProperties {
  return { '--h': hue, ...more } as CSSProperties
}

export function LivePresence({
  viewers,
  typing,
  selfKey,
}: {
  viewers: readonly Person[]
  typing: readonly TypingSample[]
  selfKey?: string
}) {
  const shown = liveBarViewers(viewers)
  const writing = typists(viewers, typing, selfKey)
  return (
    <>
      {writing.map(({ person, length }) => (
        <span
          key={person.key}
          className="xp-typing"
          style={hueStyle(person.hue)}
          role="status"
          aria-label={`${person.name} is typing`}
          title={`${person.name} is typing`}
        >
          <span className="xp-typing-name" aria-hidden>
            {person.name}
          </span>
          <span className="xp-bar" aria-hidden style={{ width: `${typingBarCh(length)}ch` }} />
        </span>
      ))}
      <span className="xp-perch" data-slot="viewers" role="img" aria-label={viewersLabel(viewers)}>
        {shown.faces.map((person) => (
          <span
            key={person.key}
            className="xp-perch-face"
            data-typing={writing.some((typist) => typist.person.key === person.key) || undefined}
            style={hueStyle(person.hue)}
          >
            <PersonFace person={person} size={FACE_PX} />
          </span>
        ))}
        {shown.more > 0 ? <span className="xp-here">+{shown.more}</span> : null}
        <span className="xp-here">{shown.count} here</span>
      </span>
    </>
  )
}

function names(people: readonly Person[]): string {
  return people.map((person) => person.name).join(', ')
}

function Chip({ group, onToggle }: { group: ReactionGroup; onToggle?: () => void }) {
  const extra = group.people.length - REACTION_FACES
  return (
    <button
      type="button"
      className="xp-react"
      data-mine={group.mine || undefined}
      disabled={!onToggle}
      aria-pressed={group.mine}
      aria-label={`${LABELS[group.emoji]}: ${names(group.people)}`}
      title={names(group.people)}
      onClick={onToggle}
    >
      <Glyph emoji={group.emoji} />
      {group.people.slice(0, REACTION_FACES).map((person) => (
        <PersonFace key={person.key} person={person} size={MINI_PX} />
      ))}
      {extra > 0 ? <span className="xp-here">+{extra}</span> : null}
    </button>
  )
}

function RowReactions({
  targets,
  index,
  selfKey,
  setReaction,
}: {
  targets: readonly ReactionTarget[]
  index: ReadonlyMap<string, Reaction[]>
  selfKey?: string
  setReaction?: SetReaction
}) {
  const pending = useRef(new Set<string>())
  const toggle = (target: ReactionTarget, emoji: ReactionEmoji, present: boolean) => {
    const key = `${reactionKey(target)}\u0000${emoji}`
    if (!setReaction || pending.current.has(key)) {
      return
    }
    pending.current.add(key)
    setReaction({ ...target, emoji, present })
      .catch(() => undefined)
      .finally(() => pending.current.delete(key))
  }
  const marked = targets.map((target) => ({ target, groups: reactionGroups(index.get(reactionKey(target)) ?? [], selfKey) }))
  const own = marked.at(-1)!
  return (
    <span className="xp-reactions" data-slot="reactions">
      {marked.flatMap(({ target, groups }) =>
        groups.map((group) => (
          <Chip
            key={`${target.id}:${group.emoji}`}
            group={group}
            onToggle={setReaction ? () => toggle(target, group.emoji, !group.mine) : undefined}
          />
        )),
      )}
      {setReaction ? (
        <span className="xp-react-add" role="group" aria-label="React">
          {REACTION_EMOJI.map((emoji) => {
            const mine = own.groups.some((group) => group.emoji === emoji && group.mine)
            return (
              <button
                key={emoji}
                type="button"
                className="xp-react-pick"
                data-mine={mine || undefined}
                aria-pressed={mine}
                aria-label={LABELS[emoji]}
                title={LABELS[emoji]}
                onClick={() => toggle(own.target, emoji, !mine)}
              >
                <Glyph emoji={emoji} />
              </button>
            )
          })}
        </span>
      ) : null}
    </span>
  )
}

export function useRowReactions({
  reactions,
  selfKey,
  setReaction,
}: Pick<UsePresenceResult, 'reactions' | 'selfKey' | 'setReaction'>): ((row: TranscriptRow) => ReactNode) | undefined {
  return useMemo(() => {
    if (!setReaction && reactions.length === 0) {
      return undefined
    }
    const index = reactionIndex(reactions)
    return (row: TranscriptRow) => {
      const targets = rowReactionTargets(row)
      if (targets.length === 0 || (!setReaction && !targets.some((target) => index.has(reactionKey(target))))) {
        return null
      }
      return <RowReactions targets={targets} index={index} selfKey={selfKey} setReaction={setReaction} />
    }
  }, [reactions, selfKey, setReaction])
}
