import { Fragment, useMemo } from 'react'
import type { HTMLAttributes, ReactNode } from 'react'
import { FolderOpen, Layers, SearchX } from 'lucide-react'
import {
  clearFilters,
  filterProjects,
  filterRows,
  groupRows,
  hostProjectRef,
  projectKey,
  hasFacetFilter,
  scopeActive,
  localRows,
  sessionKey,
  sessionLabel,
  subsetSummary,
  teamView,
  isMemberPinned,
  toggleMemberPinned,
  toggleTeamExpanded,
  expandedStepsOf,
  foldedRows,
  isGroupCollapsed,
  orderGroups,
  sortGroupsByName,
  isWorktreesOpen,
  toggleStepsExpanded,
  placeGroup,
} from '@workerdeck/protocol'
import type {
  HostProject,
  ProjectRef,
  SessionGroup,
  SessionRow,
  SessionTask,
  TeamView,
  ViewConfig,
  WorkspaceScope,
} from '@workerdeck/protocol'
import { Empty } from '../ui/Empty.tsx'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../ui/Menu.tsx'
import { KeepAwakeNote } from './KeepAwakeNote.tsx'
import { WorktreeRollout, type WorktreeSource } from '../worktree/WorktreeRollout.tsx'
import { ProjectHeading, worktreeProject } from './ProjectHeading.tsx'
import { SessionFilters } from './SessionFilters.tsx'
import type { SelectModifiers } from './SessionItem.tsx'
import { LIFTED, SessionRowItem, TeamBlock, type SessionRowItemProps } from './SessionRows.tsx'
import { SessionSearch } from './SessionSearch.tsx'
import { FoldButton, GroupHeading } from './SessionGroups.tsx'
import { useListDrag, type DragItem } from './use-list-drag.tsx'
import { joinDrop, memberDrop, type MeshLinks, type TeamMove } from '../../lib/team-drop.ts'
import { teamMovePatches, useHeldEdits } from '../../lib/held-edits.ts'
import { groupSlot, sameSlot, sessionTarget, type DragTarget, type Slot } from '../../lib/row-drag.ts'
import { cn } from '../../lib/utils.ts'

export { SessionStatusIcon } from './SessionStatusIcon.tsx'
export { SessionSearch } from './SessionSearch.tsx'

export interface SessionBrowserProps {
  rows: SessionRow[]
  config: ViewConfig
  onConfigChange: (config: ViewConfig) => void
  scope?: WorkspaceScope
  activeId?: string
  activeSubagentId?: string
  activeShellId?: string
  showTime?: boolean
  liveStatus?: boolean
  // Who else is viewing each agent: two faces and a count, from the list's `viewers`.
  viewers?: boolean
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
  // Lets a card join a lead on another gateway the client lists, where the two are paired and the link is up.
  meshLinks?: MeshLinks
  // Host ids whose gateway reports `GatewayMeta.keepAwake`: draws `KeepAwakeNote` under the list while one holds.
  keepAwake?: Readonly<Record<string, boolean | 'always' | undefined>>
  // Draws a `+` on each project heading: start an agent on that gateway, in that project's root.
  onCreateInGroup?: (ref: ProjectRef) => void
  // Draws an archive (or, on an archived project, a restore) button on each project heading.
  onArchiveGroup?: (ref: ProjectRef, archived: boolean) => void
  // The registered projects (one archive side only, as `rows`): each one no row draws gets an empty heading.
  projects?: readonly HostProject[]
  // The archived side: projects by name, folded until opened, never dragged.
  archived?: boolean
  // Draws a remove button on an empty project heading.
  onRemoveGroup?: (ref: ProjectRef) => void
  // Draws a branch on a project heading that holds a git worktree: rolls its worktrees out under the heading.
  worktreeSource?: (hostId: string) => WorktreeSource | undefined
  onSelectWorktree?: (hostId: string, worktree: string, folder: string) => void
  selectedWorktree?: { hostId: string; worktree: string }
  emptyState?: ReactNode
  // The facet controls, drawn inline. A host with a header puts `SessionFiltersButton` there instead.
  showControls?: boolean
  showSearch?: boolean
  autoFocusSearch?: boolean
  projectIcons?: Record<string, string>
  className?: string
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
  liveStatus = false,
  viewers = false,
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
  meshLinks,
  keepAwake,
  onCreateInGroup,
  onArchiveGroup,
  projects,
  archived = false,
  onRemoveGroup,
  worktreeSource,
  onSelectWorktree,
  selectedWorktree,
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
  const shownProjects = useMemo(() => filterProjects(projects ?? [], config, scope), [projects, config, scope])
  const entries = useMemo(() => new Map((projects ?? []).map((p) => [projectKey(hostProjectRef(p)), p.entry])), [projects])
  const groups = useMemo(() => {
    const ranked = groupRows(visible, config, { gatewayCount: gateways, all: rows, projects: shownProjects })
    return archived ? sortGroupsByName(ranked) : orderGroups(ranked, config)
  }, [visible, config, gateways, rows, shownProjects, archived])
  const subset = subsetSummary(config, scope, localRows(visible).length, localRows(rows).length)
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
    const patches = teamMovePatches(next)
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
      const result = joinDrop(dragged, lead, meshLinks)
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
      const result = lead && joinDrop(dragged, lead, meshLinks)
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
      const result = memberDrop(dragged, lead, before ?? lead, 'before', meshLinks)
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
  const folded = (group: SessionGroup) => groupDrag || (!group.earlier && isGroupCollapsed(config, group) !== archived)
  const drawnRows = (group: SessionGroup, hidden: boolean) => (!hidden ? group.rows : groupDrag ? [] : foldedRows(group))
  const headingDrag = (group: SessionGroup): HTMLAttributes<HTMLElement> => {
    if (sessionDrag || archived) {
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
    const source = !hidden && project && group.ref && isWorktreesOpen(config, group) ? worktreeSource?.(group.ref.hostId) : undefined
    const hostId = group.ref?.hostId
    if (!source || !project || !hostId) {
      return null
    }
    return (
      <WorktreeRollout
        source={source}
        project={project}
        selected={selectedWorktree?.hostId === hostId ? selectedWorktree.worktree : undefined}
        onSelect={onSelectWorktree && ((worktree, folder) => onSelectWorktree(hostId, worktree, folder))}
        className="mx-1"
      />
    )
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
    return (
      <ProjectHeading
        group={group}
        config={config}
        onConfigChange={onConfigChange}
        entry={entries.get(group.key)}
        worktreeSource={worktreeSource}
        onCreateInGroup={onCreateInGroup}
        onArchiveGroup={onArchiveGroup}
        onRemoveGroup={onRemoveGroup}
        projectIcons={projectIcons}
        dragProps={headingDrag(group)}
        draggable={!archived}
        collapsed={folded(group)}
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
              const held = !member.remote
              const handles = onTeamMove
                ? {
                    ...(lead || member.members?.length ? {} : drag.box(key)),
                    ...drag.row(key, lead ? teamLane(sessionKey(lead)) : lane),
                    ...(held ? drag.grip({ kind: 'session', key, lead: lead && sessionKey(lead) }) : {}),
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
                  actions={held ? rowActions?.(member) : undefined}
                  showTime={showTime}
                  liveStatus={liveStatus}
                  viewers={viewers}
                  rootAttributes={rowAttributes?.(member)}
                  expandedSteps={expandedStepsOf(config, member)}
                  onToggleSteps={(kind) => onConfigChange(toggleStepsExpanded(config, member, kind))}
                  onSelect={held ? onSelect : undefined}
                  onRename={!held ? undefined : member.info.agent ? onRenameAgent : onRename}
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
              return rowMenu && held ? (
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
                  {drawnRows(group, hidden).length === 0 ? null : (
                    <div data-drag-fold="" className="flex flex-col gap-1">
                      {drawnRows(group, hidden).map((row) => {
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
      {keepAwake ? <KeepAwakeNote rows={localRows(rows)} awake={keepAwake} /> : null}
    </div>
  )
}

const GROUPS_LANE = 'groups'

function laneOf(group: SessionGroup): string {
  return `group:${group.key}`
}

function groupDragKey(group: SessionGroup): string {
  return `group:${group.key}`
}

function teamLane(lead: string): string {
  return `team:${lead}`
}
