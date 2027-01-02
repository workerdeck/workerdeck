import { resolveAgentFace } from '@workerdeck/protocol'
import type { SessionRow, SessionState } from '@workerdeck/protocol'
import { EngineIcon, vendorColor, vendorMarkClass } from './EngineIcon.tsx'
import { SessionStatusIcon } from './SessionStatusIcon.tsx'
import { FoldAvatar } from './FoldAvatar.tsx'
import { contextPercent } from '@workerdeck/protocol'
import { faceProjectOf, faceStateOf } from '../../lib/face-svg.ts'
import { cn } from '../../lib/utils.ts'

export interface AgentAvatarProps {
  row: SessionRow
  size?: number
  // The state the face draws; a folded lead passes its team's most urgent one.
  state?: SessionState
  context?: boolean
  badge?: boolean
  title?: string
  className?: string
}

export function AgentAvatar({ row, size = 32, state, context = false, badge = true, title, className }: AgentAvatarProps) {
  const { info } = row
  const agent = info.agent
  if (!agent) {
    return <EngineTile row={row} size={size} state={state} badge={badge} context={context} title={title} className={className} />
  }
  const usage = context ? contextPercent(info.contextUsage?.percentage) : undefined
  const face = resolveAgentFace(agent.face, agent.id)
  const pose = faceStateOf(row, state)
  const reading = usage !== undefined ? `Context ${usage}%` : undefined
  return (
    <span
      data-slot="agent-avatar"
      className={cn('relative inline-flex shrink-0', className)}
      style={{ width: size, height: size }}
      title={title ?? [agent.name, reading].filter(Boolean).join(' · ')}
    >
      <FoldAvatar
        animal={face.animal}
        swatch={face.color ?? faceProjectOf(info)}
        phase={agent.id}
        size={size}
        state={pose === 'working' ? (info.activity?.kind ?? 'working') : pose}
      />
    </span>
  )
}

// A plain session drawn in the agent card's shape: its engine's mark, with the status badge top right where a face draws
// its state, leaving the bottom right to the card's unread count.
function EngineTile({
  row,
  size,
  state,
  badge,
  context,
  title,
  className,
}: Required<Pick<AgentAvatarProps, 'row' | 'size' | 'badge'>> & AgentAvatarProps) {
  const { info } = row
  const shown = state ?? row.state
  const engine = info.engine ?? 'claude'
  const badgeSize = size >= 28 ? 14 : 11
  const usage = context ? contextPercent(info.contextUsage?.percentage) : undefined
  const vendor = vendorColor(engine, info.model)
  const tint = (share: number) => `color-mix(in oklab, ${vendor ?? 'var(--fg-4)'} ${share}%, var(--bg))`
  return (
    <span
      data-slot="agent-avatar"
      className={cn('relative inline-flex shrink-0', className)}
      style={{ width: size, height: size }}
      title={title ?? (usage !== undefined ? `Context ${usage}%` : undefined)}
    >
      <span className="relative flex size-full items-center justify-center overflow-hidden rounded-[4px]" style={{ background: tint(24) }}>
        <EngineIcon engine={engine} model={info.model} className={cn('relative size-1/2', vendorMarkClass(engine, info.model))} />
      </span>
      {badge && (shown !== 'idle' || info.engineAsleep) ? (
        <span
          className="absolute -top-1 -right-1 flex items-center justify-center rounded-full bg-bg"
          style={{ width: badgeSize, height: badgeSize }}
        >
          <SessionStatusIcon row={{ ...row, state: shown }} className="size-full p-px" />
        </span>
      ) : null}
    </span>
  )
}

export function LeadChip({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded-[3px] border border-accent/50 px-1 text-[0.625rem] leading-3.5 font-medium tracking-wide text-accent',
        className,
      )}
    >
      LEAD
    </span>
  )
}

export interface AgentHeadingProps {
  row: SessionRow
  // Overrides `AgentRef.conversation`, which a gateway sends from the second conversation on.
  conversation?: number
  className?: string
}

// A session panel's title for an agent: avatar, name, its place in a team. Plain sessions keep the host's own title.
export function AgentHeading({ row, conversation, className }: AgentHeadingProps) {
  const agent = row.info.agent
  if (!agent) {
    return null
  }
  const n = conversation ?? agent.conversation ?? 1
  const detail = [
    agent.lead !== undefined && agent.team ? `${agent.team} team` : undefined,
    agent.exposure ? `exposed: ${agent.exposure}` : undefined,
    `conversation ${n}`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <span data-slot="agent-heading" className={cn('flex min-w-0 items-center gap-2', className)}>
      <AgentAvatar row={row} size={20} />
      <span className="truncate text-body-sm font-medium text-fg-1">{agent.name}</span>
      {agent.leads ? <LeadChip /> : null}
      {detail ? <span className="shrink-0 text-label text-fg-4">{detail}</span> : null}
    </span>
  )
}
