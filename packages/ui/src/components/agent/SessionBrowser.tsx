import { Fragment, useMemo } from 'react'
import type { HTMLAttributes, ReactNode } from 'react'
import { Archive, ArchiveRestore, ChevronDown, ChevronRight, FolderOpen, GitBranch, Layers, Plus, Search, SearchX, X } from 'lucide-react'
import {
  clearFilters,
  filterProjects,
  filterRows,
  groupRows,
  hostProjectKey,
  hasFacetFilter,
  relayHostsOf,
  scopeActive,
  sessionKey,
  sessionLabel,
  subsetSummary,
  teamSummaryText,
  teamView,
  isMemberPinned,
  toggleMemberPinned,
  toggleTeamExpanded,
  expandedStepsOf,
  isGroupCollapsed,
  orderGroups,
  toggleGroupCollapsed,
  isWorktreesOpen,
  toggleWorktreesOpen,
  toggleStepsExpanded,
  placeGroup,
} from '@workerdeck/protocol'
import type {
  FoldableStepKind,
  HostProject,
  HostRelays,
  ProjectIcon as ProjectIconInfo,
  SessionGroup,
  SessionRow,
  SessionTask,
  TeamView,
  ViewConfig,
  WorkspaceScope,
} from '@workerdeck/protocol'
import { Empty } from '../ui/Empty.tsx'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../ui/Menu.tsx'
import { Input } from '../ui/Input.tsx'
import { KeepAwakeNote } from './KeepAwakeNote.tsx'
import { WorktreeRollout, type WorktreeSource } from '../worktree/WorktreeRollout.tsx'
import { ProjectIcon } from './ProjectIcon.tsx'
import { SessionFilters } from './SessionFilters.tsx'
import { SessionItem, type SelectModifiers } from './SessionItem.tsx'
import { FoldButton, GroupHeading, HeadingAction, ProjectGroupHeader } from './SessionGroups.tsx'
import { useListDrag, type DragCue, type DragItem } from './use-list-drag.tsx'
import { crossOwnerDrop, joinDrop, memberDrop, type TeamMove } from '../../lib/team-drop.ts'
import { teamMovePatches, useHeldEdits } from '../../lib/held-edits.ts'
import { groupSlot, sameSlot, sessionTarget, type DragTarget, type Slot } from '../../lib/row-drag.ts'
import { cn } from '../../lib/utils.ts'

export { SessionStatusIcon } from './SessionStatusIcon.tsx'

export interface SessionBrowserProps {
  rows: SessionRow[]
  config: ViewConfig
  onConfigChange: (config: ViewConfig) => void
  scope?: WorkspaceScope
  activeId?: string
  activeSubagentId?: string
  activeShellId?: string
  showTime?: boolean
  rowAttributes?: (row: SessionRow) => Record<`data-${string}`, string>
  // Overrides `activeId`, for a host whose session ids are unique only per gateway.
  isActive?: (row: SessionRow) => boolean
  // Replaces the pencil / eraser / trash; rename then falls back to the card's own double-click.
  rowActions?: (row: SessionRow) => ReactNode
  // A row's context menu items (right click, or a touch long press), mounted only while the menu is open.
  rowMenu?: (row: SessionRow) => ReactNode
  // Overrides the count of gateways among `rows` when deciding whether a card names its gateway.
  gatewayCount?: number
  showSubset?: boolean
  onSelect?: (row: SessionRow, modifiers: SelectModifiers) => void
  onRename?: (row: SessionRow, title: string) => void
  // An agent card's name is the agent's, not the session title; without this, agent cards are not renamable.
  onRenameAgent?: (row: SessionRow, name: string) => void
  onSelectSubagent?: (row: SessionRow, toolUseId: string) => void
  onSelectTask?: (row: SessionRow, task: SessionTask) => void
  onStopTask?: (row: SessionRow, toolUseId: string) => void
  onSelectShell?: (row: SessionRow, shellId: string) => void
  onKillShell?: (row: SessionRow, shellId: string) => void
  onShellAgentWrite?: (row: SessionRow, shellId: string, enabled: boolean) => void
  onShellKeepAwake?: (row: SessionRow, shellId: string, enabled: boolean) => void
  // A "Conversations" link on an agent's hover card.
  onAgentConversations?: (row: SessionRow) => void
  // Makes cards draggable onto each other: the middle of an agent's card joins its team, a member dragged out of its team leaves.
  // Reject with an Error to draw its message under the card.
  onTeamMove?: (move: TeamMove) => Promise<void> | void
  // Each gateway's `GatewayMeta.relay` by host id: draws a member under a lead on another gateway, and allows the drop.
  relays?: HostRelays
  // Host ids whose gateway reports `GatewayMeta.keepAwake`: draws `KeepAwakeNote` under the list while one holds.
  keepAwake?: Readonly<Record<string, boolean | 'always' | undefined>>
  // Draws a `+` on each project heading: start an agent on that gateway, in that project's root.
  onCreateInGroup?: (target: GroupTarget) => void
  // Draws an archive (or, on an archived project, a restore) button on each project heading.
  onArchiveGroup?: (target: GroupTarget, archived: boolean) => void
  // The registered projects (one archive side only, as `rows`): each one no row draws gets an empty heading.
  projects?: readonly HostProject[]
  // Draws a remove button on an empty project heading.
  onRemoveGroup?: (target: GroupTarget & { cwd: string }) => void
  // Draws a branch on a project heading that holds a git worktree: rolls its worktrees out under the heading.
  worktreeSource?: (hostId: string) => WorktreeSource | undefined
  emptyState?: ReactNode
  // The facet controls, drawn inline. A host with a header puts `SessionFiltersButton` there instead.
  showControls?: boolean
  showSearch?: boolean
  autoFocusSearch?: boolean
  projectIcons?: Record<string, string>
  className?: string
}

export type GroupTarget = { hostId: string; cwd?: string }

function worktreeHoldsProject(main: string | undefined, root: string): boolean {
  if (!main) {
    return false
  }
  const base = main.replace(/\/+$/, '')
  return root === base || root.startsWith(`${base}/`)
}

function worktreeProject(group: SessionGroup): string | undefined {
  const root = group.rows[0]?.info.project?.root
  return group.hostId && root && group.rows.some((row) => worktreeHoldsProject(row.info.worktree?.main, root)) ? root : undefined
}

export function rowShapeClass(active: boolean): string {
  return cn('px-2 py-1.5 hover:bg-row-hover', active ? 'mr-1 ml-0 rounded-r-md border-l-4 border-l-accent' : 'mx-1 rounded-md')
}

export function SessionBrowser({
  rows: incoming,
  config,
  onConfigChange,
  scope,
  activeId,
  activeSubagentId,
  activeShellId,
  showTime = true,
  rowAttributes,
  isActive = (row) => row.info.id === activeId,
  rowActions,
  rowMenu,
  gatewayCount,
  showSubset = true,
  onSelect,
  onRename: renameSession,
  onRenameAgent: renameAgent,
  onSelectSubagent,
  onSelectTask,
  onStopTask,
  onSelectShell,
  onKillShell,
  onShellAgentWrite,
  onShellKeepAwake,
  onTeamMove,
  relays,
  keepAwake,
  onCreateInGroup,
  onArchiveGroup,
  projects,
  onRemoveGroup,
  worktreeSource,
  emptyState,
  showControls = true,
  showSearch = showControls,
  autoFocusSearch,
  projectIcons,
  className,
}: SessionBrowserProps) {
  const { rows, hold } = useHeldEdits(incoming)
  const onRename =
    renameSession &&
    ((row: SessionRow, title: string) => {
      hold([[sessionKey(row), { title: title.trim() || null }]])
      renameSession(row, title)
    })
  const onRenameAgent =
    renameAgent &&
    ((row: SessionRow, name: string) => {
      if (name.trim()) {
        hold([[sessionKey(row), { name }]])
      }
      renameAgent(row, name)
    })
  const rowGateways = useMemo(() => new Set(rows.map((row) => row.hostId)).size, [rows])
  const gateways = gatewayCount ?? rowGateways
  const visible = useMemo(() => filterRows(rows, config, scope), [rows, config, scope])
  const relayHosts = useMemo(() => relayHostsOf(relays ?? {}), [relays])
  const shownProjects = useMemo(() => filterProjects(projects ?? [], config, scope), [projects, config, scope])
  const entries = useMemo(() => new Map((projects ?? []).map((p) => [hostProjectKey(p), p.entry])), [projects])
  const groups = useMemo(
    () =>
      orderGroups(groupRows(visible, config, { gatewayCount: gateways, all: rows, relayHosts, projects: shownProjects }), config),
    [visible, config, gateways, rows, relayHosts, shownProjects],
  )
  const subset = subsetSummary(config, scope, visible.length, rows.length)
  const views = useMemo(() => {
    const out = new Map<string, TeamView>()
    for (const group of groups) {
      for (const row of group.rows) {
        if (row.members?.length) {
          const selected = row.members.find(isActive)
          out.set(sessionKey(row), teamView(row, config, selected && sessionKey(selected)))
        }
      }
    }
    return out
  }, [groups, config, isActive])

  const set = (patch: Partial<ViewConfig>) => onConfigChange({ ...config, ...patch })
  const byKey = useMemo(() => {
    const out = new Map(rows.map((row) => [sessionKey(row), row]))
    for (const group of groups) {
      for (const row of group.rows) {
        if (row.members?.length) {
          out.set(sessionKey(row), row)
        }
      }
    }
    return out
  }, [rows, groups])
  const groupByDragKey = new Map(groups.map((group) => [groupDragKey(group), group]))

  const move = (key: string, next: TeamMove) => {
    drag.clearFailure()
    const patches = teamMovePatches(next, crossOwnerDrop(next.row, next.lead, relays))
    const release = patches && hold(patches)
    void Promise.resolve()
      .then(() => onTeamMove!(next))
      .catch((err: unknown) => {
        release?.()
        drag.fail(key, err)
      })
  }

  const resolveSession = (
    item: Extract<DragItem, { kind: 'session' }>,
    rowsAt: Parameters<typeof sessionTarget>[0],
    y: number,
    current: DragTarget,
    origin: Slot,
    team?: { top: number; bottom: number },
  ) => {
    const dragged = byKey.get(item.key)
    const joinable = (target: string) => {
      const lead = byKey.get(target)
      if (!onTeamMove || !dragged || !lead?.info.agent) {
        return undefined
      }
      const result = joinDrop(dragged, lead, relays)
      return typeof result === 'string' ? result : true
    }
    const leadShown = item.lead !== undefined && rowsAt.some((row) => row.key === item.lead)
    return sessionTarget(rowsAt, y, current, {
      dragged: item.key,
      origin,
      joinable,
      team: item.lead && team && leadShown ? { lane: teamLane(item.lead), lead: item.lead, ...team } : undefined,
    })
  }

  const commitGroup = (key: string, slot: Slot) => {
    const before = slot.before === undefined ? undefined : groupByDragKey.get(slot.before)
    const moving = groupByDragKey.get(key)
    if (!moving) {
      return
    }
    onConfigChange(placeGroup(config, groups, moving.key, before && !before.earlier ? before.key : undefined))
  }

  const commitSession = (item: Extract<DragItem, { kind: 'session' }>, target: DragTarget, origin: Slot) => {
    const dragged = byKey.get(item.key)
    if (!dragged || target.refusal) {
      return
    }
    if (target.join) {
      const lead = byKey.get(target.join)
      const result = lead && joinDrop(dragged, lead, relays)
      if (result && typeof result !== 'string') {
        move(target.join, result)
      }
      return
    }
    if (item.lead && target.leave) {
      move(item.key, { row: dragged, lead: null })
      return
    }
    if (sameSlot(target.slot, origin)) {
      return
    }
    const lead = item.lead ? byKey.get(item.lead) : undefined
    if (lead && target.slot.lane === teamLane(item.lead!)) {
      const before = target.slot.before ? byKey.get(target.slot.before) : undefined
      const result = memberDrop(dragged, lead, before ?? lead, 'before', relays)
      if (typeof result === 'string') {
        drag.fail(item.key, new Error(result))
      } else {
        move(item.key, result)
      }
    }
  }

  const drag = useListDrag({
    resolve: (item, geometry, y, current, origin) =>
      item.kind === 'group'
        ? { slot: groupSlot(geometry.rows, y, current.slot, item.key) }
        : resolveSession(item, geometry.rows, y, current, origin, geometry.team),
    commit: (item, target, origin) => (item.kind === 'group' ? commitGroup(item.key, target.slot) : commitSession(item, target, origin)),
  })
  const groupDrag = drag.active?.kind === 'group'
  const sessionDrag = drag.active?.kind === 'session' ? drag.active : undefined
  const folded = (group: SessionGroup) => groupDrag || (!group.earlier && isGroupCollapsed(config, group))
  const headingDrag = (group: SessionGroup): HTMLAttributes<HTMLElement> => {
    if (sessionDrag) {
      return {}
    }
    return {
      ...drag.row(groupDragKey(group), GROUPS_LANE, group.earlier ? 'pinned' : 'row'),
      ...(group.earlier ? {} : drag.grip({ kind: 'group', key: groupDragKey(group) })),
    }
  }
  const viewOf = (row: SessionRow): TeamView => {
    const members = row.members ?? []
    if (sessionDrag) {
      return sessionDrag.lead === sessionKey(row)
        ? { expanded: true, shown: members, tray: [] }
        : { expanded: false, shown: [], tray: members }
    }
    return views.get(sessionKey(row)) ?? { expanded: false, shown: members, tray: [] }
  }

  const rollout = (group: SessionGroup, hidden: boolean) => {
    const project = worktreeProject(group)
    const source = !hidden && project && group.hostId && isWorktreesOpen(config, group) ? worktreeSource?.(group.hostId) : undefined
    return source && project ? <WorktreeRollout source={source} project={project} className="mx-1" /> : null
  }

  const heading = (group: SessionGroup) => {
    if (group.earlier) {
      return (
        <GroupHeading
          {...headingDrag(group)}
          label="Earlier"
          title={`${group.rows.length} one-off session${group.rows.length === 1 ? '' : 's'}`}
          fold={<FoldButton name="Earlier" collapsed={!config.earlierOpen} onToggle={() => set({ earlierOpen: !config.earlierOpen })} />}
        />
      )
    }
    const target = group.hostId ? { hostId: group.hostId, cwd: group.cwd } : undefined
    const label = group.project ?? group.label ?? ''
    const worktrees = worktreeSource && group.hostId && worktreeProject(group) ? worktreeSource(group.hostId) : undefined
    const rolledOut = isWorktreesOpen(config, group)
    const entry = entries.get(group.key)
    const archived = group.rows[0] ? group.rows[0].info.projectArchived === true : entry?.archived === true
    const empty = group.rows.length === 0
    return (
      <ProjectGroupHeader
        group={group}
        label={label}
        badge={group.gateway}
        title={group.cwd}
        icon={
          <ProjectIcon
            icon={group.rows[0]?.info.project?.icon ?? entry?.icon}
            src={iconSrcOf(group.rows[0]?.info.project?.icon ?? entry?.icon, projectIcons)}
            name={label}
          />
        }
        actions={
          <>
            {worktrees ? (
              <HeadingAction
                label={`Worktrees of ${label}`}
                title={`${rolledOut ? 'Hide' : 'Show'} worktrees of ${label}`}
                pressed={rolledOut}
                onClick={() => onConfigChange(toggleWorktreesOpen(config, group))}
              >
                <GitBranch className="size-3" />
              </HeadingAction>
            ) : null}
            {target && onCreateInGroup ? (
              <HeadingAction label={`New agent in ${label}`} onClick={() => onCreateInGroup(target)}>
                <Plus className="size-3" />
              </HeadingAction>
            ) : null}
            {target?.cwd && onArchiveGroup ? (
              <HeadingAction
                label={archived ? `Restore ${label}` : `Archive ${label}`}
                onClick={() => onArchiveGroup(target, !archived)}
              >
                {archived ? <ArchiveRestore className="size-3" /> : <Archive className="size-3" />}
              </HeadingAction>
            ) : null}
            {empty && target?.cwd && onRemoveGroup ? (
              <HeadingAction label={`Remove ${label}`} onClick={() => onRemoveGroup({ ...target, cwd: target.cwd! })}>
                <X className="size-3" />
              </HeadingAction>
            ) : null}
          </>
        }
        dragProps={headingDrag(group)}
        draggable
        collapsed={folded(group)}
        onToggleCollapsed={() => onConfigChange(toggleGroupCollapsed(config, group))}
      />
    )
  }

  return (
    <div data-slot="session-browser" className={cn('flex flex-col gap-3', className)}>
      {showSearch ? (
        <SessionSearch value={config.search} onChange={(search) => set({ search })} autoFocus={autoFocusSearch} className="px-2" />
      ) : null}
      {showControls ? <SessionFilters config={config} onConfigChange={onConfigChange} rows={rows} scope={scope} className="px-2" /> : null}

      {subset && showSubset ? (
        <div className="flex items-center gap-2 px-3 text-label text-fg-4">
          <span>
            {subset.shown} of {subset.total}
            {subset.causes.length ? ` · ${subset.causes.join(' · ')}` : null}
          </span>
          <button
            type="button"
            className="text-fg-3 underline underline-offset-2 hover:text-fg-1"
            onClick={() => onConfigChange(clearFilters(config))}
          >
            Show all
          </button>
        </div>
      ) : null}

      {rows.length === 0 && !projects?.length ? (
        (emptyState ?? <Empty icon={<Layers />} title="No sessions yet" />)
      ) : groups.length === 0 ? (
        hasFacetFilter(config) ? (
          <Empty
            icon={<SearchX />}
            title="No matches"
            description="No session matches the current search and filters."
            action="Clear filters"
            onAction={() => onConfigChange(clearFilters(config))}
          />
        ) : scope && scopeActive(config, scope) ? (
          <Empty
            icon={<FolderOpen />}
            title="Nothing in this folder"
            description={`No session is running in ${scope.label}.`}
            action="Show all folders"
            onAction={() => set({ scoped: false })}
          />
        ) : (
          <Empty icon={<Layers />} title="Nothing here" description="No session to show." />
        )
      ) : (
        <div ref={drag.root} className={cn('relative flex flex-col gap-2 px-1', drag.active && 'pointer-events-none')}>
          {groups.map((group) => {
            const lane = laneOf(group)
            const hidden = (group.earlier && !config.earlierOpen) || folded(group)
            const item = (
              member: SessionRow,
              variant: 'card' | 'member',
              lead: SessionRow | undefined,
              extra: Partial<SessionRowItemProps> = {},
            ) => {
              const key = sessionKey(member)
              const handles = onTeamMove
                ? {
                    ...(lead || member.members?.length ? {} : drag.box(key)),
                    ...drag.row(key, lead ? teamLane(sessionKey(lead)) : lane),
                    ...drag.grip({ kind: 'session', key, lead: lead && sessionKey(lead) }),
                  }
                : undefined
              const node = (
                <SessionRowItem
                  key={key}
                  dragProps={handles}
                  dropCue={drag.cue(key)}
                  nameOf={(other) => {
                    const row = byKey.get(other)
                    return row ? (row.info.agent?.name ?? sessionLabel(row.info)) : other
                  }}
                  row={member}
                  variant={variant}
                  showProject={group.earlier === true}
                  showGateway={group.earlier && gateways > 1}
                  active={isActive(member)}
                  activeSubagentId={activeSubagentId}
                  activeShellId={activeShellId}
                  actions={rowActions?.(member)}
                  showTime={showTime}
                  rootAttributes={rowAttributes?.(member)}
                  expandedSteps={expandedStepsOf(config, member)}
                  onToggleSteps={(kind) => onConfigChange(toggleStepsExpanded(config, member, kind))}
                  onSelect={onSelect}
                  onRename={member.info.agent ? onRenameAgent : onRename}
                  onSelectSubagent={onSelectSubagent}
                  onSelectTask={onSelectTask}
                  onStopTask={onStopTask}
                  onSelectShell={onSelectShell}
                  onKillShell={onKillShell}
                  onShellAgentWrite={onShellAgentWrite}
                  {...(lead
                    ? { pinned: isMemberPinned(config, member), onTogglePin: () => onConfigChange(toggleMemberPinned(config, member)) }
                    : {})}
                  onShellKeepAwake={onShellKeepAwake}
                  {...extra}
                />
              )
              return rowMenu ? (
                <ContextMenu key={key}>
                  <ContextMenuTrigger className="contents">{node}</ContextMenuTrigger>
                  <ContextMenuContent onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                    {rowMenu(member)}
                  </ContextMenuContent>
                </ContextMenu>
              ) : (
                node
              )
            }
            return (
              <Fragment key={group.key}>
                {drag.spacer(GROUPS_LANE, groupDragKey(group))}
                <div {...drag.box(groupDragKey(group))} className={cn('flex flex-col gap-1 rounded-md', LIFTED)}>
                  {heading(group)}
                  {rollout(group, hidden)}
                  {hidden || group.rows.length === 0 ? null : (
                    <div data-drag-fold="" className="flex flex-col gap-1">
                      {group.rows.map((row) => {
                        const key = sessionKey(row)
                        if (!row.members?.length) {
                          return (
                            <Fragment key={key}>
                              {drag.spacer(lane, key)}
                              {item(row, 'card', undefined, { className: row.context ? 'opacity-50' : undefined })}
                            </Fragment>
                          )
                        }
                        const view = viewOf(row)
                        const leadActive = isActive(row)
                        const teamSelected = leadActive || view.shown.some(isActive)
                        return (
                          <Fragment key={key}>
                            {drag.spacer(lane, key)}
                            <TeamBlock
                              lead={row}
                              view={view}
                              selected={teamSelected}
                              boxProps={onTeamMove ? drag.box(key) : {}}
                              spacer={(before) => drag.spacer(teamLane(key), before)}
                              landing={
                                sessionDrag?.height !== undefined && sessionDrag.target?.slot.lane === teamLane(key)
                                  ? sessionDrag.target.slot.before
                                  : null
                              }
                              lifted={sessionDrag && drag.lifted(sessionDrag.key) ? sessionDrag.key : undefined}
                              memberBox={(member) => (onTeamMove ? drag.box(member) : {})}
                              onToggle={() => onConfigChange(toggleTeamExpanded(config, row))}
                              renderLead={(tray) =>
                                item(row, 'card', undefined, {
                                  className: cn(row.context && 'opacity-50', teamSelected && !leadActive && 'hover:bg-transparent'),
                                  teamTray: tray,
                                })
                              }
                              renderMember={(member) => item(member, 'member', row)}
                            />
                          </Fragment>
                        )
                      })}
                      {drag.spacer(lane, undefined)}
                    </div>
                  )}
                </div>
              </Fragment>
            )
          })}
          {drag.spacer(GROUPS_LANE, undefined)}
        </div>
      )}
      {keepAwake ? <KeepAwakeNote rows={rows} awake={keepAwake} /> : null}
    </div>
  )
}

const GROUPS_LANE = 'groups'
const SPACER = '\0spacer'
const LIFTED = 'data-[drag-lifted]:bg-surface data-[drag-lifted]:shadow-lg data-[drag-lifted]:ring-1 data-[drag-lifted]:ring-border'

function laneOf(group: SessionGroup): string {
  return `group:${group.key}`
}

function groupDragKey(group: SessionGroup): string {
  return `group:${group.key}`
}

function teamLane(lead: string): string {
  return `team:${lead}`
}

function iconSrcOf(icon: ProjectIconInfo | undefined, icons: Record<string, string> | undefined): string | undefined {
  return icon?.type === 'image' ? icons?.[icon.hash] : undefined
}

interface SessionRowItemProps {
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

function SessionRowItem({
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

function TeamBlock({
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

export function SessionSearch({
  value,
  onChange,
  autoFocus,
  className,
  inputClassName,
}: {
  value: string
  onChange: (value: string) => void
  autoFocus?: boolean
  className?: string
  inputClassName?: string
}) {
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute top-1/2 left-4.5 size-3.5 -translate-y-1/2 text-fg-4" />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation()
            onChange('')
          }
        }}
        placeholder="Search sessions"
        aria-label="Search sessions"
        autoFocus={autoFocus}
        className={cn('pr-7 pl-8', inputClassName)}
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange('')}
          className="absolute top-1/2 right-3.5 -translate-y-1/2 rounded p-0.5 text-fg-4 hover:text-fg-1"
        >
          <X className="size-3" />
        </button>
      ) : null}
    </div>
  )
}
