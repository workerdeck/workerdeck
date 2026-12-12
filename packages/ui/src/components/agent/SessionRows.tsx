import { Fragment } from 'react'
import type { HTMLAttributes, ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { sessionKey, teamSummaryText } from '@workerdeck/protocol'
import type { FoldableStepKind, SessionRow, SessionTask, TeamView } from '@workerdeck/protocol'
import { SessionItem, type SelectModifiers } from './SessionItem.tsx'
import type { DragCue } from './use-list-drag.tsx'
import { cn } from '../../lib/utils.ts'

const SPACER = '\0spacer'
export const LIFTED = 'data-[drag-lifted]:bg-surface data-[drag-lifted]:shadow-lg data-[drag-lifted]:ring-1 data-[drag-lifted]:ring-border'

export interface SessionRowItemProps {
  showProject?: boolean
  showGateway?: boolean
  row: SessionRow
  variant?: 'card' | 'member'
  teamTray?: ReactNode
  pinned?: boolean
  onTogglePin?: () => void
  className?: string
  dragProps?: HTMLAttributes<HTMLElement>
  dropCue?: DragCue
  nameOf?: (key: string) => string
  active?: boolean
  actions?: ReactNode
  activeSubagentId?: string
  activeShellId?: string
  showTime?: boolean
  liveStatus?: boolean
  viewers?: boolean
  rootAttributes?: Record<`data-${string}`, string>
  expandedSteps?: readonly FoldableStepKind[]
  onToggleSteps?: (kind: FoldableStepKind) => void
  onSelect?: (row: SessionRow, modifiers: SelectModifiers) => void
  onRename?: (row: SessionRow, title: string) => void
  onSelectSubagent?: (row: SessionRow, toolUseId: string) => void
  onSelectTask?: (row: SessionRow, task: SessionTask) => void
  onStopTask?: (row: SessionRow, toolUseId: string) => void
  onSelectShell?: (row: SessionRow, shellId: string) => void
  onKillShell?: (row: SessionRow, shellId: string) => void
  onShellAgentWrite?: (row: SessionRow, shellId: string, enabled: boolean) => void
  onShellKeepAwake?: (row: SessionRow, shellId: string, enabled: boolean) => void
}

export function SessionRowItem({
  row,
  variant,
  teamTray,
  pinned,
  onTogglePin,
  className,
  dragProps,
  dropCue,
  nameOf,
  active,
  actions,
  activeSubagentId,
  activeShellId,
  showTime,
  liveStatus,
  viewers,
  rootAttributes,
  expandedSteps,
  onToggleSteps,
  onSelect,
  onRename,
  onSelectSubagent,
  onSelectTask,
  onStopTask,
  onSelectShell,
  onKillShell,
  onShellAgentWrite,
  onShellKeepAwake,
  showProject = false,
  showGateway = false,
}: SessionRowItemProps) {
  const item = (
    <SessionItem
      row={row}
      variant={variant}
      teamTray={teamTray}
      pinned={pinned}
      onTogglePin={onTogglePin}
      className={className}
      active={active === true}
      activeStepKey={active ? (activeShellId ?? activeSubagentId) : undefined}
      showTime={showTime}
      liveStatus={liveStatus}
      viewers={viewers}
      rootAttributes={rootAttributes}
      showGateway={showGateway}
      showProject={showProject}
      expandedSteps={expandedSteps}
      onToggleSteps={onToggleSteps}
      onSelect={(modifiers) => onSelect?.(row, modifiers)}
      onSelectSubagent={onSelectSubagent ? (id) => onSelectSubagent(row, id) : undefined}
      onSelectTask={onSelectTask ? (task) => onSelectTask(row, task) : undefined}
      onStopTask={onStopTask ? (id) => onStopTask(row, id) : undefined}
      onSelectShell={onSelectShell ? (id) => onSelectShell(row, id) : undefined}
      onKillShell={onKillShell ? (id) => onKillShell(row, id) : undefined}
      onShellAgentWrite={onShellAgentWrite ? (id, enabled) => onShellAgentWrite(row, id, enabled) : undefined}
      onShellKeepAwake={onShellKeepAwake ? (id, enabled) => onShellKeepAwake(row, id, enabled) : undefined}
      onRename={onRename ? (title) => onRename(row, title) : undefined}
      actions={actions}
    />
  )
  const badge = dropCue?.badge
  if (!dragProps && !dropCue?.zone && !badge) {
    return item
  }
  const zone = dropCue?.zone
  return (
    <div
      {...dragProps}
      title={zone === 'refused' ? dropCue?.message : undefined}
      className={cn(
        'rounded-md',
        LIFTED,
        zone === 'join' && 'bg-accent/10 ring-1 ring-accent',
        zone === 'refused' && 'ring-1 ring-danger/60',
        (badge?.join || badge?.message) && 'opacity-85',
      )}
    >
      {item}
      {badge ? (
        <span
          role="status"
          className={cn(
            'pointer-events-none absolute -top-2 right-2 z-10 max-w-[calc(100%-1rem)] truncate rounded-sm px-1.5 text-label leading-4 shadow-sm',
            badge.tone === 'danger' ? 'bg-danger text-white' : 'bg-accent text-accent-fg',
          )}
        >
          {badge.message ?? (badge.join ? `Join ${nameOf?.(badge.join) ?? 'team'}` : 'Leave team')}
        </span>
      ) : null}
      {zone === 'refused' && dropCue?.message ? (
        <div role="status" className="px-3 pb-1 text-label text-danger">
          {dropCue.message}
        </div>
      ) : null}
    </div>
  )
}

// Auto draws the members `teamView` shows inside the team's card under the lead, and the rest as a tray on its first
// line: a face selects that member, the trailing `+N` or chevron expands the team. Expanded, the lead's `^ N` chip returns
// it to Auto. A leading count says how many members need a person.
// An elbow under the lead avatar's left third (a 2 px trunk at 11 to 13 px; the avatar spans 4 to 32, the members
// start at 20): the trunk runs from the lead avatar's bottom edge through the 4 px gap above each member and stops at
// the last one's middle, the stub meets the avatar.
const TREE_BRANCH = cn(
  'relative',
  'before:absolute before:left-[-9px] before:w-0.5 before:bg-border-strong',
  'after:absolute after:top-[calc(50%-1px)] after:left-[-9px] after:z-10 after:h-0.5 after:w-[13px] after:bg-border-strong',
)

export function TeamBlock({
  lead,
  view,
  selected,
  boxProps,
  spacer,
  landing,
  lifted,
  memberBox,
  onToggle,
  renderLead,
  renderMember,
}: {
  lead: SessionRow
  view: TeamView
  selected: boolean
  boxProps: HTMLAttributes<HTMLElement>
  spacer: (before: string | undefined) => ReactNode
  // Where the dragged row lands in this team (`undefined` is last), or null when it lands elsewhere.
  landing: string | undefined | null
  lifted: string | undefined
  memberBox: (key: string) => HTMLAttributes<HTMLElement>
  onToggle: () => void
  renderLead: (tray?: ReactNode) => ReactNode
  renderMember: (member: SessionRow) => ReactNode
}) {
  const team = lead.info.agent?.name ?? 'team'
  const summary = teamSummaryText(lead)
  const open = view.expanded || view.tray.length === 0
  const members = lead.members?.length ? (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? `Show only active Team Members of ${team}` : `Show all Team Members of ${team}`}
      title={open ? 'Show only active Members' : 'Show all Members'}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      className="mr-0.5 flex size-5 shrink-0 items-center justify-center rounded-[4px] text-fg-4 outline-none hover:bg-row-hover hover:text-fg-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
    </button>
  ) : undefined
  const tray = members ? (
    <span title={summary} className="flex shrink-0 items-center">
      {members}
    </span>
  ) : undefined
  const nested = view.shown.length > 0
  // The rail runs through the rows that hold a place: every member but the lifted one, and the spacer where it lands.
  const railed = view.shown.map(sessionKey).filter((key) => key !== lifted)
  if (landing !== null) {
    const at = landing === undefined ? -1 : railed.indexOf(landing)
    railed.splice(at < 0 ? railed.length : at, 0, SPACER)
  }
  const tail = spacer(undefined)
  const branch = (key: string) => {
    const i = railed.indexOf(key)
    const last = i === railed.length - 1
    return cn(
      TREE_BRANCH,
      i === 0 ? 'before:-top-2' : 'before:-top-1',
      last ? (i === 0 ? 'before:h-[calc(50%+9px)]' : 'before:h-[calc(50%+5px)]') : 'before:bottom-0',
    )
  }
  return (
    <div
      {...boxProps}
      data-slot="team"
      data-drag-team={sessionKey(lead)}
      data-expanded={view.expanded || undefined}
      className={cn('flex flex-col rounded-[6px]', selected && 'bg-row-nest', LIFTED)}
    >
      {renderLead(tray)}
      {nested ? (
        <div className="flex flex-col gap-1 py-1 pr-1 pl-5">
          {view.shown.map((member) => {
            const key = sessionKey(member)
            const gap = spacer(key)
            return (
              <Fragment key={key}>
                {gap ? <div className={branch(SPACER)}>{gap}</div> : null}
                <div {...memberBox(key)} className={cn('relative rounded-md', key !== lifted && branch(key), LIFTED)}>
                  {renderMember(member)}
                </div>
              </Fragment>
            )
          })}
          {tail ? <div className={branch(SPACER)}>{tail}</div> : null}
        </div>
      ) : null}
    </div>
  )
}
