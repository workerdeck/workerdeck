import { goalCardText } from './goal.ts'
import { projectKey, projectRoot, SHELL_PROMOTE_MS } from './index.ts'
import type { ProjectEntry, ProjectRef, SessionInfo, ShellInfo, SubagentInfo } from './index.ts'
import { gatewayLabel, splitQualified } from './mesh.ts'
import type { MeshPairInfo, MeshRow } from './mesh.ts'

export type SessionState = 'attention' | 'working' | 'idle' | 'ended'

export const STATE_ORDER: readonly SessionState[] = ['attention', 'working', 'idle', 'ended']

export const STATE_LABELS: Record<SessionState, string> = {
  attention: 'Needs attention',
  working: 'Working',
  idle: 'Idle',
  ended: 'Ended',
}

export function sessionState(info: SessionInfo): SessionState {
  if (info.pendingPermissionCount > 0 || info.status === 'awaiting_approval') {
    return 'attention'
  }
  if (info.status === 'failed' || info.status === 'closed') {
    return 'ended'
  }
  if (info.status === 'running' || info.status === 'starting') {
    return 'working'
  }
  if (runningSubagents(info).length > 0) {
    return 'working'
  }
  return 'idle'
}

export type AttentionReason = 'approval' | 'failed' | 'question' | 'blocked'

export type Attention = { reasons: AttentionReason[] }

// What a person must act on, from gateway truth only: an approval, a failure the record keeps, or an agent that said it
// waits on the human. Unread prose is not attention. At most one reason, the most actionable: an agent that asks on a
// card usually also says it is blocked, and two chips for one question read as two things to do.
export function attentionOf(info: SessionInfo): Attention {
  if (info.pendingPermissionCount > 0 || info.status === 'awaiting_approval') {
    return { reasons: ['approval'] }
  }
  if (info.failure) {
    return { reasons: ['failed'] }
  }
  if ((info.openQuestions ?? 0) > 0) {
    return { reasons: ['question'] }
  }
  if (info.statusLabel?.waitingOn === 'human') {
    return { reasons: ['blocked'] }
  }
  return { reasons: [] }
}

export const ATTENTION_LABELS: Record<AttentionReason, string> = {
  approval: 'Approval',
  failed: 'Failed',
  question: 'Question',
  blocked: 'Blocked',
}

// A reason chip's tooltip: the failure's message, the label the agent is blocked on, or how many approvals wait.
export function attentionTitle(reason: AttentionReason, info: SessionInfo): string {
  if (reason === 'failed') {
    return info.failure?.message || ATTENTION_LABELS.failed
  }
  if (reason === 'question') {
    return (info.openQuestions ?? 0) > 1 ? `${info.openQuestions} questions waiting` : 'A question is waiting'
  }
  if (reason === 'blocked') {
    return info.statusLabel?.text ? `Waiting on you: ${info.statusLabel.text}` : 'Waiting on you'
  }
  return info.pendingPermissionCount > 1 ? `${info.pendingPermissionCount} approvals waiting` : 'An approval is waiting'
}

// The state a list sorts, filters and groups by: activity, overridden by `attentionOf`, so a failed or blocked session
// reads as Needs attention there while its card still draws what it is doing.
export function listState(row: Pick<SessionRow, 'state' | 'info'>): SessionState {
  return attentionOf(row.info).reasons.length > 0 ? 'attention' : row.state
}

export type CardStatus = { text: string; source: 'label' | 'goal' | 'task' | 'title' | 'state' }

// An agent card's second line: its own status label, else its goal, else the checklist item in progress, else its title,
// else its state.
export function cardStatus(info: SessionInfo, state: SessionState = sessionState(info)): CardStatus {
  const label = info.statusLabel
  if (label?.text) {
    return { text: label.text, source: 'label' }
  }
  const goal = goalCardText(info.goal)
  if (goal) {
    return { text: goal, source: 'goal' }
  }
  const task = info.checklist?.find((item) => item.status === 'in_progress')?.text.trim()
  if (task) {
    return { text: task, source: 'task' }
  }
  const title = info.title?.trim()
  if (title) {
    return { text: title, source: 'title' }
  }
  return { text: STATE_PHRASES[state](info), source: 'state' }
}

const STATE_PHRASES: Record<SessionState, (info: SessionInfo) => string> = {
  attention: () => 'Waiting for you',
  working: (info) => (info.status === 'starting' ? 'Starting…' : 'Working…'),
  idle: (info) => (info.engineAsleep ? 'Asleep' : 'Idle'),
  ended: (info) => (info.status === 'failed' ? 'Failed' : 'Ended'),
}

export function runningSubagents(info: SessionInfo): SubagentInfo[] {
  return (info.subagents ?? []).filter((sub) => sub.status === 'running')
}

export function isAgentRecord(sub: SubagentInfo): boolean {
  return sub.isAgent === true || (sub.agentType?.trim() ?? '') !== ''
}

export function subagentLabel(sub: SubagentInfo): string {
  const agent = sub.agentType?.trim()
  const description = sub.description?.trim()
  if (agent && description) {
    return `${agent} · ${description}`
  }
  return agent || description || 'Sub-agent'
}

export type Facet = 'gateway' | 'adapter' | 'state' | 'project'
export type SortBy = 'recent' | 'name' | 'state'

const SORT_BY: readonly SortBy[] = ['recent', 'name', 'state']

export type ViewConfig = {
  search: string
  gateways: string[]
  adapters: string[]
  states: SessionState[]
  projects?: string[]
  scoped: boolean
  sortBy: SortBy
  // `teamKey` values: the teams this client draws expanded rather than Auto. A viewing preference, never sent to the gateway.
  expandedTeams?: string[]
  // `SessionGroup.key` values: the project headings whose worktrees this client rolls out. A viewing preference.
  openWorktrees?: string[]
  // `SessionGroup.key` values: the project groups this client draws folded. A viewing preference too.
  collapsedGroups?: string[]
  // `sessionKey` values: the team members this client keeps drawn while their team is in Auto. A viewing preference.
  pinnedMembers?: string[]
  // `sessionKey` -> the step kinds this client draws as rows on that card; every other kind folds into a chip.
  expandedSteps?: Record<string, FoldableStepKind[]>
  // `SessionGroup.key` values of project groups, in the order the operator dragged them into. A viewing preference.
  groupOrder?: string[]
  earlierOpen?: boolean
}

export type FoldableStepKind = 'agent' | 'shell' | 'bash' | 'task'

export const DEFAULT_VIEW_CONFIG: ViewConfig = {
  search: '',
  gateways: [],
  adapters: [],
  states: [],
  projects: [],
  scoped: true,
  sortBy: 'recent',
}

export type ScopeRoot = { hostId?: string; path: string }

export type WorkspaceScope = { label: string; roots: ScopeRoot[] }

export type SessionRow = {
  hostId: string
  hostName: string
  local: boolean
  adapter: string
  state: SessionState
  info: SessionInfo
  // Messages this client has not read - `unseenCount` against its watermark, so the
  // unit is prose (`SessionInfo.proseCount`) wherever the gateway reports it. A session
  // that is only running tools contributes 0: the badge answers "is there something to
  // read", not "is anything happening", which is what `state` is for.
  unseen: number
  // Set by `groupRows` on a lead: its members, in team order, drawn under it and never top-level.
  members?: SessionRow[]
  // Set by `groupRows` on a lead: the most urgent `listState` across the lead and its members.
  teamState?: SessionState
  // A lead drawn only because a filter matched one of its members.
  context?: true
  // The mesh id of the gateway the session runs on, where the client knows it.
  gatewayId?: string
  // A session on a paired gateway (`meshSessionRows`): `hostId` is the gateway that reported it and nothing here can
  // act on it. Drawn only inside a team that reaches a session this client holds.
  remote?: RemoteGateway
  // The paired gateway this member's lead runs on. A card draws it only while the lead itself is not in the list.
  leadGateway?: string
}

// `unpaired`: the gateway is no longer paired with the one that reported the row, so it is unavailable, not just offline.
export type RemoteGateway = { gateway: string; online: boolean; unpaired?: true }

export type MeshHost = Pick<SessionRow, 'hostId' | 'hostName' | 'local'>

// The rows one gateway reports for its paired gateways. `held` names the gateways this client lists itself: their
// sessions are already rows, so a second copy is left out. An offline row is a member its lead keeps on record: never
// working, never asking for anyone, and dropped once the same agent answers for itself.
export function meshSessionRows(mesh: readonly MeshRow[], host: MeshHost, held: ReadonlySet<string> = new Set()): SessionRow[] {
  const online = new Set(mesh.flatMap((row) => (row.online && row.agent ? row.agent.id : [])))
  return mesh.flatMap((row) => {
    const { session, agent } = row
    if (agent === undefined || held.has(row.gatewayId) || (!row.online && online.has(agent.id))) {
      return []
    }
    const at = session.lastActivityAt ?? 0
    const info: SessionInfo = {
      id: session.id,
      status: row.online ? session.status : 'idle',
      cwd: session.cwd,
      createdAt: at,
      lastSeq: 0,
      pendingPermissionCount: row.online ? session.pendingPermissionCount : 0,
      agent,
      ...(session.engine !== undefined ? { engine: session.engine } : {}),
      ...(session.model !== undefined ? { model: session.model } : {}),
      ...(session.title !== undefined ? { title: session.title } : {}),
      ...(session.lastActivityAt !== undefined ? { lastActivityAt: at } : {}),
      ...(session.contextUsage !== undefined ? { contextUsage: session.contextUsage } : {}),
      ...(row.online && session.fresh ? { fresh: true as const } : {}),
      ...(session.project !== undefined ? { project: { name: session.project, root: session.projectRoot ?? session.cwd } } : {}),
    }
    return [
      {
        ...host,
        adapter: session.engine ?? 'claude',
        state: sessionState(info),
        info,
        unseen: 0,
        gatewayId: row.gatewayId,
        remote: { gateway: row.gateway, online: row.online, ...(row.unpaired ? { unpaired: true } : {}) },
      },
    ]
  })
}

// What one gateway reports of its mesh; `gatewayId` is its own id.
export type MeshReport = { gatewayId?: string; pairs: ReadonlyArray<Pick<MeshPairInfo, 'gatewayId' | 'name'>>; rows: readonly MeshRow[] }

// The list a client draws: its own rows, each stamped with what its gateway's mesh says about it, then the rows the
// paired gateways reported. `mesh` is keyed by host id.
export function meshListRows(
  rows: readonly SessionRow[],
  hosts: readonly MeshHost[],
  mesh: Readonly<Record<string, MeshReport | undefined>>,
): SessionRow[] {
  const held = new Set(hosts.flatMap((host) => mesh[host.hostId]?.gatewayId ?? []))
  const stamped = rows.map((row) => {
    const own = mesh[row.hostId]
    const far = splitQualified(row.info.agent?.lead ?? '')
    if (!own) {
      return far && row.info.agent?.leadGateway ? { ...row, leadGateway: row.info.agent.leadGateway } : row
    }
    if (own.gatewayId === undefined && !far) {
      return row
    }
    const pair = far && own.pairs.find((other) => other.gatewayId === far.gatewayId)
    const leadGateway = far && (pair ? gatewayLabel(pair.name, pair.gatewayId, own.pairs) : (row.info.agent?.leadGateway ?? far.gatewayId))
    return { ...row, ...(own.gatewayId !== undefined ? { gatewayId: own.gatewayId } : {}), ...(leadGateway ? { leadGateway } : {}) }
  })
  return [...stamped, ...hosts.flatMap((host) => meshSessionRows(mesh[host.hostId]?.rows ?? [], host, held))]
}

export function localRows<T extends Pick<SessionRow, 'remote'>>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.remote === undefined)
}

export type SessionGroup = {
  key: string
  label?: string
  // Set on a project group once there is more than one gateway: `label` split into its two parts.
  gateway?: string
  project?: string
  rows: SessionRow[]
  // Set on a project group: the project, and where a session started from its header runs.
  ref?: ProjectRef
  // The trailing fold of ended sessions that belong to no agent.
  earlier?: true
}

// `all` is the unfiltered list: a member matched by a filter pulls its lead in from there as a context row.
// `projects` (already through `filterProjects`) adds a heading for each registered project no row draws.
export type GroupOptions = {
  gatewayCount?: number
  all?: readonly SessionRow[]
  projects?: readonly HostProject[]
}

// A gateway's registered project (`GET /v1/projects`), carried with the host it came from.
export type HostProject = { hostId: string; hostName: string; local: boolean; entry: ProjectEntry }

export function hostProjectRef(project: Pick<HostProject, 'hostId' | 'entry'>): ProjectRef {
  return { hostId: project.hostId, root: projectRoot(project.entry.root) }
}

export function splitArchivedProjects<T extends Pick<HostProject, 'entry'>>(projects: readonly T[]): { active: T[]; archived: T[] } {
  return { active: projects.filter((p) => !p.entry.archived), archived: projects.filter((p) => p.entry.archived) }
}

// The registered projects that still draw an empty heading under `config`: none while an adapter or state filter asks
// for sessions. Split off the archived ones first (`splitArchivedProjects`), as rows are.
export function filterProjects(projects: readonly HostProject[], config: ViewConfig, scope?: WorkspaceScope): HostProject[] {
  if (config.adapters.length > 0 || config.states.length > 0) {
    return []
  }
  const needle = config.search.trim().toLowerCase()
  const scoping = scopeActive(config, scope) ? scope : undefined
  return projects.filter(
    (project) =>
      (config.gateways.length === 0 || config.gateways.includes(project.hostId)) &&
      (!config.projects?.length || config.projects.includes(projectKey(hostProjectRef(project)))) &&
      (!scoping ||
        scoping.roots.some(
          (root) =>
            (root.hostId ? root.hostId.toLowerCase() === project.hostId.toLowerCase() : project.local) &&
            isWithin(root.path, project.entry.root),
        )) &&
      (!needle ||
        project.entry.name.toLowerCase().includes(needle) ||
        (project.entry.shortcode?.toLowerCase().includes(needle) ?? false)),
  )
}

export function splitArchived<T extends Pick<SessionRow, 'info'>>(rows: readonly T[]): { active: T[]; archived: T[] } {
  const active: T[] = []
  const archived: T[] = []
  for (const row of rows) {
    ;(row.info.projectArchived ? archived : active).push(row)
  }
  return { active, archived }
}

export function sessionKey(row: Pick<SessionRow, 'hostId' | 'info'>): string {
  return `${row.hostId}:${row.info.id}`
}

// A stored value this reader does not know falls back to the default; unknown keys stay unread.
const VIEW_CONFIG_KEYS = [
  'search',
  'gateways',
  'adapters',
  'states',
  'projects',
  'scoped',
  'sortBy',
  'expandedTeams',
  'openWorktrees',
  'collapsedGroups',
  'pinnedMembers',
  'expandedSteps',
  'groupOrder',
  'earlierOpen',
] as const satisfies readonly (keyof ViewConfig)[]

export function normalizeViewConfig(stored: Partial<ViewConfig> | undefined): ViewConfig {
  const config: Record<string, unknown> = { ...DEFAULT_VIEW_CONFIG }
  for (const key of VIEW_CONFIG_KEYS) {
    if (stored?.[key] !== undefined) {
      config[key] = stored[key]
    }
  }
  const picked = config as ViewConfig
  if (!SORT_BY.includes(picked.sortBy)) {
    picked.sortBy = DEFAULT_VIEW_CONFIG.sortBy
  }
  if (picked.groupOrder !== undefined && !(Array.isArray(picked.groupOrder) && picked.groupOrder.every((key) => typeof key === 'string'))) {
    delete picked.groupOrder
  }
  return picked
}

export function adaptersOf(rows: readonly SessionRow[]): string[] {
  return [...new Set(rows.map((r) => r.adapter))].sort()
}

export function projectsOf(rows: readonly SessionRow[]): { key: string; label: string }[] {
  const byKey = new Map<string, string>()
  for (const row of localRows(rows)) {
    byKey.set(projectKey(projectRefOf(row)), projectLabel(row))
  }
  return [...byKey].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()))
}

export function sessionLabel(info: SessionInfo): string {
  return info.title ?? info.id.slice(0, 8)
}

export function projectRefOf(row: Pick<SessionRow, 'hostId' | 'info'>): ProjectRef {
  return { hostId: row.hostId, root: projectRoot(row.info.project?.root ?? row.info.cwd) }
}

export function projectLabel(row: Pick<SessionRow, 'info'>): string {
  return row.info.project?.shortcode || projectName(row)
}

export function projectName(row: Pick<SessionRow, 'info'>): string {
  const name = row.info.project?.name
  if (name) {
    return name
  }
  const dir = normalizePath(row.info.cwd)
  return dir.slice(dir.lastIndexOf('/') + 1) || 'No project'
}

export function projectSubpath(row: Pick<SessionRow, 'info'>): string | undefined {
  const root = row.info.project?.root
  if (root === undefined || !row.info.cwd) {
    return undefined
  }
  const base = projectBase(root, row.info.worktree)
  const dir = normalizePath(row.info.cwd)
  if (dir === base) {
    return undefined
  }
  if (!dir.startsWith(`${base}/`)) {
    return undefined
  }
  return dir.slice(base.length + 1) || undefined
}

export function isJobRun(info: SessionInfo): boolean {
  return typeof info.meta?.jobId === 'string'
}

export function visibleShells(info: SessionInfo, now: number): ShellInfo[] {
  return (info.shells ?? []).filter((shell) => shell.status === 'running' && now - shell.startedAt >= SHELL_PROMOTE_MS)
}

function matchesSearch(row: SessionRow, needle: string): boolean {
  if (!needle) {
    return true
  }
  return (
    sessionLabel(row.info).toLowerCase().includes(needle) ||
    (row.info.agent?.name.toLowerCase().includes(needle) ?? false) ||
    row.info.cwd.toLowerCase().includes(needle) ||
    (row.info.project?.name.toLowerCase().includes(needle) ?? false) ||
    (row.info.project?.shortcode?.toLowerCase().includes(needle) ?? false) ||
    row.hostName.toLowerCase().includes(needle) ||
    row.adapter.toLowerCase().includes(needle) ||
    row.info.id.startsWith(needle)
  )
}

function projectBase(projectRoot: string, worktree: SessionInfo['worktree']): string {
  const root = normalizePath(projectRoot)
  if (!worktree || worktree.primary) {
    return root
  }
  const main = normalizePath(worktree.main)
  if (root !== main && !root.startsWith(`${main}/`)) {
    return root
  }
  return normalizePath(worktree.root) + root.slice(main.length)
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

function isWithin(root: string, path: string): boolean {
  const base = normalizePath(root)
  const dir = normalizePath(path)
  // The separator matters: /a/project must not swallow /a/project-2.
  return dir === base || dir.startsWith(`${base}/`)
}

export function inScope(row: SessionRow, scope: WorkspaceScope): boolean {
  return scope.roots.some(
    (root) => (root.hostId ? root.hostId.toLowerCase() === row.hostId.toLowerCase() : row.local) && isWithin(root.path, row.info.cwd),
  )
}

export function scopeActive(config: ViewConfig, scope: WorkspaceScope | undefined): boolean {
  return config.scoped && scope !== undefined
}

export function filterRows(rows: readonly SessionRow[], config: ViewConfig, scope?: WorkspaceScope): SessionRow[] {
  const needle = config.search.trim().toLowerCase()
  const scoping = scopeActive(config, scope) ? scope : undefined
  return rows.filter(
    (row) =>
      (config.gateways.length === 0 || config.gateways.includes(row.hostId)) &&
      (config.adapters.length === 0 || config.adapters.includes(row.adapter)) &&
      (config.states.length === 0 || config.states.includes(listState(row))) &&
      (!config.projects?.length || config.projects.includes(projectKey(projectRefOf(row)))) &&
      (!scoping || inScope(row, scoping)) &&
      matchesSearch(row, needle),
  )
}

function unitState(row: SessionRow): SessionState {
  return row.teamState ?? listState(row)
}

function projectGroupLabel(row: SessionRow, multiGateway: boolean): string {
  return multiGateway ? `${row.hostName} ${projectLabel(row)}` : projectLabel(row)
}

function projectGroupRank(row: SessionRow, multiGateway: boolean): string {
  const label = projectLabel(row).toLowerCase()
  return multiGateway ? `${row.hostName.toLowerCase()}\u0000${label}` : label
}

function byRecency(a: SessionRow, b: SessionRow) {
  return (b.info.lastActivityAt ?? b.info.createdAt) - (a.info.lastActivityAt ?? a.info.createdAt)
}

function compare(a: SessionRow, b: SessionRow, sortBy: SortBy): number {
  if (sortBy === 'recent') {
    return byRecency(a, b)
  }
  if (sortBy === 'name') {
    return (
      sessionLabel(a.info).localeCompare(sessionLabel(b.info), undefined, {
        sensitivity: 'base',
      }) || byRecency(a, b)
    )
  }
  return STATE_ORDER.indexOf(unitState(a)) - STATE_ORDER.indexOf(unitState(b)) || byRecency(a, b)
}

// `gatewayCount` defaults to the gateways among `rows`; a host passing filtered rows passes the unfiltered count, so a
// filter never renames a project heading.
export function groupRows(rows: readonly SessionRow[], config: ViewConfig, options: GroupOptions = {}): SessionGroup[] {
  const units = teamUnits(rows, options.all ?? rows).sort((a, b) => compare(a, b, config.sortBy))
  const earlier = units.filter(isEarlier)
  const sorted = earlier.length ? units.filter((row) => !isEarlier(row)) : units
  const trailing: SessionGroup[] = earlier.length ? [{ key: 'earlier', label: 'Earlier', rows: earlier, earlier: true }] : []
  const multiGateway =
    (options.gatewayCount ?? new Set([...rows, ...(options.projects ?? [])].map((row) => row.hostId)).size) > 1
  const groups = new Map<string, SessionGroup>()
  const ranks = new Map<string, string>()
  for (const row of sorted) {
    const anchor = groupAnchor(row)
    const ref = projectRefOf(anchor)
    const key = projectKey(ref)
    const group = groups.get(key)
    if (group) {
      group.rows.push(row)
    } else {
      ranks.set(key, projectGroupRank(anchor, multiGateway))
      groups.set(key, {
        key,
        label: projectGroupLabel(anchor, multiGateway),
        rows: [row],
        ref,
        ...(multiGateway ? { gateway: anchor.hostName, project: projectLabel(anchor) } : {}),
      })
    }
  }
  // Judged on the unfiltered list: a project whose agents a filter hid, or whose only agent draws under a lead
  // elsewhere, has agents. An ended session outside any agent is not one.
  const held = localRows(options.all ?? rows)
  const drawn = new Set(held.filter((row) => !isEarlier(row)).map((row) => projectKey(projectRefOf(row))))
  for (const project of options.projects ?? []) {
    const ref = hostProjectRef(project)
    const key = projectKey(ref)
    if (groups.has(key) || drawn.has(key)) {
      continue
    }
    const label = project.entry.shortcode || project.entry.name
    ranks.set(key, multiGateway ? `${project.hostName.toLowerCase()}\u0000${label.toLowerCase()}` : label.toLowerCase())
    groups.set(key, {
      key,
      label: multiGateway ? `${project.hostName} ${label}` : label,
      rows: [],
      ref,
      ...(multiGateway ? { gateway: project.hostName, project: label } : {}),
    })
  }
  return [...[...groups.values()].sort((a, b) => ranks.get(a.key)!.localeCompare(ranks.get(b.key)!)), ...trailing]
}

export function teamKey(row: Pick<SessionRow, 'hostId' | 'info'>): string | undefined {
  const agent = row.info.agent
  return agent ? `${row.hostId}:${agent.id}` : undefined
}

// A lead on a paired gateway is named `gatewayId:agentId`. Where this client lists that gateway itself, the name
// resolves to the row it already holds.
function leadKeyOf(row: SessionRow, hosts: ReadonlyMap<string, string>): string | undefined {
  const lead = row.info.agent?.lead
  if (lead === undefined) {
    return undefined
  }
  const far = splitQualified(lead)
  const host = far && hosts.get(far.gatewayId)
  return host === undefined ? `${row.hostId}:${lead}` : `${host}:${far!.id}`
}

// A remote lead has no project on a gateway this client holds, so it draws in its first held member's.
function groupAnchor(row: SessionRow): SessionRow {
  return (row.remote && row.members?.find((member) => !member.remote)) || row
}

function isEarlier(row: SessionRow): boolean {
  return row.info.agent === undefined && listState(row) === 'ended'
}

// A member whose lead is not in the list at all (its session gone) stays top-level rather than vanish.
function teamUnits(rows: readonly SessionRow[], all: readonly SessionRow[]): SessionRow[] {
  const leads = new Map<string, SessionRow>()
  const hosts = new Map<string, string>()
  for (const row of all) {
    const key = teamKey(row)
    if (key !== undefined && row.info.agent?.lead === undefined) {
      leads.set(key, row)
    }
    if (row.gatewayId !== undefined && !row.remote) {
      hosts.set(row.gatewayId, row.hostId)
    }
  }
  const shown = new Set(rows.map((row) => sessionKey(row)))
  const members = new Map<string, SessionRow[]>()
  const top: SessionRow[] = []
  for (const row of rows) {
    const lead = leadKeyOf(row, hosts)
    if (lead !== undefined && leads.has(lead)) {
      members.set(lead, [...(members.get(lead) ?? []), row])
    } else {
      top.push(row)
    }
  }
  for (const lead of members.keys()) {
    const leadRow = leads.get(lead)!
    if (!shown.has(sessionKey(leadRow))) {
      top.push({ ...leadRow, context: true })
    }
  }
  const units = top.map((row) => {
    const key = teamKey(row)
    const crew = key === undefined ? undefined : members.get(key)
    if (!crew) {
      return row
    }
    const ordered = [...crew].sort(byTeamOrder)
    return { ...row, members: ordered, teamState: teamState([row, ...ordered]) }
  })
  return units.filter((row) => !row.remote || row.members?.some((member) => !member.remote))
}

function byTeamOrder(a: SessionRow, b: SessionRow): number {
  const ao = a.info.agent?.order ?? Number.MAX_SAFE_INTEGER
  const bo = b.info.agent?.order ?? Number.MAX_SAFE_INTEGER
  return ao - bo || a.info.createdAt - b.info.createdAt
}

export function teamState(rows: readonly SessionRow[]): SessionState {
  let best = STATE_ORDER.length - 1
  for (const row of rows) {
    best = Math.min(best, STATE_ORDER.indexOf(listState(row)))
  }
  return STATE_ORDER[best]!
}

export function isTeamExpanded(config: ViewConfig, row: SessionRow): boolean {
  const key = teamKey(row)
  return key !== undefined && (config.expandedTeams ?? []).includes(key)
}

export function toggleTeamExpanded(config: ViewConfig, row: SessionRow): ViewConfig {
  const key = teamKey(row)
  if (key === undefined) {
    return config
  }
  const held = config.expandedTeams ?? []
  return { ...config, expandedTeams: held.includes(key) ? held.filter((k) => k !== key) : [...held, key] }
}

export function isMemberPinned(config: ViewConfig, row: Pick<SessionRow, 'hostId' | 'info'>): boolean {
  return (config.pinnedMembers ?? []).includes(sessionKey(row))
}

export function toggleMemberPinned(config: ViewConfig, row: Pick<SessionRow, 'hostId' | 'info'>): ViewConfig {
  const key = sessionKey(row)
  const held = config.pinnedMembers ?? []
  return { ...config, pinnedMembers: held.includes(key) ? held.filter((k) => k !== key) : [...held, key] }
}

export type TeamView = { expanded: boolean; shown: SessionRow[]; tray: SessionRow[] }

// Auto draws a member that needs a person (`attentionOf`), runs a turn, is pinned or is selected; the rest sit in the lead's
// tray. An expanded team, or one under a search or facet filter, draws every member. Either way a member that needs a
// person draws first, and goes back to its place once it no longer does. Under a remote lead a held member always draws:
// the lead is a guest here, and a person's own agent must not fold away behind it.
export function teamView(lead: SessionRow, config: ViewConfig, selected: string | undefined): TeamView {
  const members = lead.members ?? []
  const expanded = isTeamExpanded(config, lead)
  if (expanded || hasFacetFilter(config)) {
    return { expanded, shown: attentionFirst(members), tray: [] }
  }
  const shown: SessionRow[] = []
  const tray: SessionRow[] = []
  const guest = lead.remote !== undefined
  for (const member of members) {
    const state = listState(member)
    const own = guest && !member.remote
    const auto = own || state === 'attention' || state === 'working' || sessionKey(member) === selected || isMemberPinned(config, member)
    ;(auto ? shown : tray).push(member)
  }
  return { expanded, shown: attentionFirst(shown), tray }
}

function attentionFirst(rows: readonly SessionRow[]): SessionRow[] {
  return [...rows.filter((row) => listState(row) === 'attention'), ...rows.filter((row) => listState(row) !== 'attention')]
}

export function expandedStepsOf(config: ViewConfig, row: Pick<SessionRow, 'hostId' | 'info'>): FoldableStepKind[] {
  return config.expandedSteps?.[sessionKey(row)] ?? []
}

export function toggleStepsExpanded(config: ViewConfig, row: Pick<SessionRow, 'hostId' | 'info'>, kind: FoldableStepKind): ViewConfig {
  const key = sessionKey(row)
  const held = expandedStepsOf(config, row)
  const next = held.includes(kind) ? held.filter((k) => k !== kind) : [...held, kind]
  const expandedSteps = { ...config.expandedSteps }
  if (next.length) {
    expandedSteps[key] = next
  } else {
    delete expandedSteps[key]
  }
  return { ...config, expandedSteps }
}

export function isWorktreesOpen(config: ViewConfig, group: Pick<SessionGroup, 'key'>): boolean {
  return (config.openWorktrees ?? []).includes(group.key)
}

export function toggleWorktreesOpen(config: ViewConfig, group: Pick<SessionGroup, 'key'>): ViewConfig {
  const held = config.openWorktrees ?? []
  return { ...config, openWorktrees: held.includes(group.key) ? held.filter((k) => k !== group.key) : [...held, group.key] }
}

export function isGroupCollapsed(config: ViewConfig, group: Pick<SessionGroup, 'key'>): boolean {
  return (config.collapsedGroups ?? []).includes(group.key)
}

export function toggleGroupCollapsed(config: ViewConfig, group: Pick<SessionGroup, 'key'>): ViewConfig {
  const held = config.collapsedGroups ?? []
  return { ...config, collapsedGroups: held.includes(group.key) ? held.filter((k) => k !== group.key) : [...held, group.key] }
}

// A group the stored order does not name lands after its nearest ranked predecessor, so a new project appears where
// `groupRows` would have put it rather than at the end. The Earlier fold stays last.
export function orderGroups(groups: readonly SessionGroup[], config: ViewConfig): SessionGroup[] {
  const stored = config.groupOrder
  if (!stored?.length) {
    return [...groups]
  }
  const ranked = groups.filter((group) => !group.earlier)
  const byKey = new Map(ranked.map((group) => [group.key, group]))
  const out = stored.flatMap((key) => byKey.get(key) ?? [])
  ranked.forEach((group, i) => {
    if (out.includes(group)) {
      return
    }
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const placed = out.indexOf(ranked[j]!)
      if (placed >= 0) {
        at = placed + 1
        break
      }
    }
    out.splice(at, 0, group)
  })
  return [...out, ...groups.filter((group) => group.earlier)]
}

// The archived projects are browsed by name: across gateways, whatever order the operator gave the active list.
export function sortGroupsByName(groups: readonly SessionGroup[]): SessionGroup[] {
  const nameOf = (group: SessionGroup) => group.project ?? group.label ?? ''
  const byName = (a: SessionGroup, b: SessionGroup) =>
    nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' }) ||
    (a.gateway ?? '').localeCompare(b.gateway ?? '', undefined, { sensitivity: 'base' })
  return [...groups.filter((group) => !group.earlier).sort(byName), ...groups.filter((group) => group.earlier)]
}

// `drawn` is the list as `orderGroups` returned it. Dropping on a group further down lands after it, further up
// before it, so every slot is reachable. Keys of groups a filter hides keep their place at the end.
// Puts `key` before `before` (or last) in the drawn order; keys of groups a filter hides keep their place at the end.
export function placeGroup(config: ViewConfig, drawn: readonly SessionGroup[], key: string, before: string | undefined): ViewConfig {
  const keys = drawn.filter((group) => !group.earlier).map((group) => group.key)
  if (!keys.includes(key)) {
    return config
  }
  const rest = keys.filter((k) => k !== key)
  const at = before === undefined ? -1 : rest.indexOf(before)
  const order = at < 0 ? [...rest, key] : [...rest.slice(0, at), key, ...rest.slice(at)]
  const hidden = (config.groupOrder ?? []).filter((k) => !keys.includes(k))
  return { ...config, groupOrder: [...order, ...hidden] }
}

export function resetGroupOrder(config: ViewConfig): ViewConfig {
  if (!config.groupOrder) {
    return config
  }
  const { groupOrder: _dropped, ...rest } = config
  return rest
}

export type GroupSummary = { sessions: number; working: number; attention: number; unseen: number }

export function groupSummary(group: Pick<SessionGroup, 'rows'>): GroupSummary {
  const all = group.rows.flatMap((row) => [row, ...(row.members ?? [])])
  return {
    sessions: all.length,
    working: all.filter((row) => listState(row) === 'working').length,
    attention: all.filter((row) => listState(row) === 'attention').length,
    unseen: all.reduce((sum, row) => sum + row.unseen, 0),
  }
}

// A folded group heading's reading: "2 need you · 1 working · 3 unread", undefined when there is nothing to say.
export function groupFoldSummary(group: Pick<SessionGroup, 'rows'>): { text: string; attention: number } | undefined {
  const summary = groupSummary(group)
  const parts = [
    summary.attention ? `${summary.attention} need${summary.attention === 1 ? 's' : ''} you` : undefined,
    summary.working ? `${summary.working} working` : undefined,
    summary.unseen ? `${summary.unseen} unread` : undefined,
  ].filter(Boolean)
  return parts.length ? { text: parts.join(' · '), attention: summary.attention } : undefined
}

// What a folded group still draws: the units that need a person (a team by its lead, whose Auto view shows the
// member). The Team Auto rule, list-wide; a unit goes back into the fold once it no longer needs anyone.
export function foldedRows(group: Pick<SessionGroup, 'rows'>): SessionRow[] {
  return group.rows.filter((row) => unitState(row) === 'attention')
}

export type FoldableStep = { key: string; fold: FoldableStepKind; state: 'done' | 'running' | 'failed' | 'pending' }

export type StepChip = {
  kind: FoldableStepKind
  count: number
  label: string
  open: boolean
  failed: boolean
  running: number
  holdsActive: boolean
}

const CHIP_ORDER: readonly FoldableStepKind[] = ['agent', 'task', 'bash', 'shell']

const CHIP_NOUN: Record<FoldableStepKind, [string, string]> = {
  agent: ['agent', 'agents'],
  task: ['task', 'tasks'],
  bash: ['bash', 'bash'],
  shell: ['shell', 'shells'],
}

// One chip per kind a card's steps fold into, in a fixed order; `expanded` kinds draw their rows under the card.
export function stepChips(steps: readonly FoldableStep[], expanded: readonly FoldableStepKind[], activeStepKey?: string): StepChip[] {
  return CHIP_ORDER.flatMap((kind) => {
    const own = steps.filter((step) => step.fold === kind)
    if (own.length === 0) {
      return []
    }
    const open = expanded.includes(kind)
    const [one, many] = CHIP_NOUN[kind]
    return [
      {
        kind,
        count: own.length,
        label: `${own.length} ${own.length === 1 ? one : many}`,
        open,
        failed: own.some((step) => step.state === 'failed'),
        running: own.filter((step) => step.state === 'running').length,
        holdsActive: !open && own.some((step) => step.key === activeStepKey),
      },
    ]
  })
}

// Members, each counted once: `attention` those with a reason, `working` and `idle` the rest, so the three add up.
export type TeamSummary = { members: number; attention: number; working: number; idle: number; unseen: number }

export function teamSummary(lead: SessionRow): TeamSummary {
  const members = lead.members ?? []
  const attention = members.filter((row) => listState(row) === 'attention').length
  const working = members.filter((row) => listState(row) === 'working').length
  return {
    members: members.length,
    attention,
    working,
    idle: members.length - attention - working,
    unseen: members.reduce((sum, row) => sum + row.unseen, 0),
  }
}

// The lead's tray line: "2 need you · 3 working · 1 idle", undefined for a lead without members.
export function teamSummaryText(lead: SessionRow): string | undefined {
  const summary = teamSummary(lead)
  const parts = [
    summary.attention ? `${summary.attention} need${summary.attention === 1 ? 's' : ''} you` : undefined,
    summary.working ? `${summary.working} working` : undefined,
    summary.idle ? `${summary.idle} idle` : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

// A lead's fleet strip row: a same-gateway member that needs a person now. `retry` names the failed start Retry repeats:
// its generation, and `at` so the gateway refuses once a later attempt replaced the failure this row shows.
export type FleetRetry = { n: number; at: number }
export type FleetRow = { key: string; id: string; name: string; reasons: AttentionReason[]; text: string; retry?: FleetRetry }

// Recomputed from the rows the client holds on every render, never kept: a row leaves when its reason clears.
export function leadFleet(lead: Pick<SessionRow, 'hostId' | 'info'>, rows: Iterable<SessionRow>): FleetRow[] {
  const agent = lead.info.agent
  if (!agent || agent.lead !== undefined) {
    return []
  }
  const members = [...rows].filter((row) => row.hostId === lead.hostId && row.info.agent?.lead === agent.id)
  return members.sort(byTeamOrder).flatMap((row) => {
    const { reasons } = attentionOf(row.info)
    if (reasons.length === 0) {
      return []
    }
    const failure = row.info.failure
    const retry = failure?.start && failure.conversation !== undefined ? { retry: { n: failure.conversation, at: failure.at } } : {}
    return [
      { key: sessionKey(row), id: row.info.id, name: row.info.agent!.name, reasons, text: attentionTitle(reasons[0]!, row.info), ...retry },
    ]
  })
}

export type SubsetSummary = { shown: number; total: number; causes: string[] }

export function subsetSummary(
  config: ViewConfig,
  scope: WorkspaceScope | undefined,
  shown: number,
  total: number,
): SubsetSummary | undefined {
  if (shown >= total) {
    return undefined
  }
  const causes: string[] = []
  if (scope && scopeActive(config, scope)) {
    causes.push(scope.label)
  }
  const facets =
    (config.gateways.length ? 1 : 0) + (config.adapters.length ? 1 : 0) + (config.states.length ? 1 : 0) + (config.projects?.length ? 1 : 0)
  if (facets > 0) {
    causes.push(`${facets} filter${facets === 1 ? '' : 's'}`)
  }
  if (config.search.trim()) {
    causes.push('search')
  }
  return { shown, total, causes }
}

export function hasFacetFilter(config: ViewConfig): boolean {
  return (
    config.search.trim().length > 0 ||
    config.gateways.length > 0 ||
    config.adapters.length > 0 ||
    config.states.length > 0 ||
    (config.projects?.length ?? 0) > 0
  )
}

export function facetFilterCount(config: ViewConfig): number {
  return [config.gateways, config.adapters, config.states, config.projects ?? []].filter((facet) => facet.length > 0).length
}

export function clearFilters(config: ViewConfig): ViewConfig {
  return {
    ...DEFAULT_VIEW_CONFIG,
    scoped: false,
    sortBy: config.sortBy,
    expandedTeams: config.expandedTeams,
    collapsedGroups: config.collapsedGroups,
    pinnedMembers: config.pinnedMembers,
    expandedSteps: config.expandedSteps,
    earlierOpen: config.earlierOpen,
    groupOrder: config.groupOrder,
    openWorktrees: config.openWorktrees,
  }
}
