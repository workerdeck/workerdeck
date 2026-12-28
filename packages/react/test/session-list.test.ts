import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VIEW_CONFIG,
  adaptersOf,
  clearFilters,
  displayedTasks,
  facetFilterCount,
  filterRows,
  groupRows,
  hasFacetFilter,
  inScope,
  isTeamExpanded,
  normalizeViewConfig,
  projectKey,
  projectRefOf,
  projectLabel,
  projectName,
  projectSubpath,
  projectsOf,
  scopeActive,
  sessionLabel,
  sessionState,
  subsetSummary,
  teamSummary,
  teamSummaryText,
  leadFleet,
  listState,
  teamView,
  toggleTeamExpanded,
  groupSummary,
  foldedRows,
  isGroupCollapsed,
  toggleGroupCollapsed,
  toggleStepsExpanded,
  expandedStepsOf,
  placeGroup,
  orderGroups,
  sortGroupsByName,
  resetGroupOrder,
  visibleShells,
  splitArchived,
  filterProjects,
  splitArchivedProjects,
  meshSessionRows,
  meshListRows,
  localRows,
} from '@workerdeck/protocol'
import type { HostProject, MeshRow, SessionInfo, SessionRow, ShellInfo, SubagentInfo, ViewConfig, WorkspaceScope } from '@workerdeck/protocol'

function info(over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: 'sess-00000001',
    status: 'idle',
    cwd: '/work/alpha',
    createdAt: 1_000,
    lastActivityAt: 1_000,
    numTurns: 0,
    pendingPermissionCount: 0,
    ...over,
  } as SessionInfo
}

function row(over: Partial<SessionRow> = {}): SessionRow {
  const inf = over.info ?? info()
  return {
    hostId: 'mac',
    hostName: 'Mac mini',
    local: true,
    adapter: 'claude',
    state: sessionState(inf),
    unseen: 0,
    ...over,
    info: inf,
  }
}

function config(over: Partial<ViewConfig> = {}): ViewConfig {
  return { ...DEFAULT_VIEW_CONFIG, ...over }
}

describe('sessionState', () => {
  it('promotes a pending approval over the raw status', () => {
    expect(sessionState(info({ status: 'running', pendingPermissionCount: 1 }))).toBe('attention')
    expect(sessionState(info({ status: 'awaiting_approval' }))).toBe('attention')
  })

  it('collapses the engine-shaped statuses into four buckets', () => {
    expect(sessionState(info({ status: 'starting' }))).toBe('working')
    expect(sessionState(info({ status: 'running' }))).toBe('working')
    expect(sessionState(info({ status: 'idle' }))).toBe('idle')
    expect(sessionState(info({ status: 'failed' }))).toBe('ended')
    expect(sessionState(info({ status: 'closed' }))).toBe('ended')
  })

  const sub = (status: SubagentInfo['status']): SubagentInfo => ({
    toolUseId: `tu-${status}`,
    status,
    startedAt: 1_000,
    toolCount: 3,
  })

  it('reads working while a background sub-agent outlives its turn', () => {
    expect(sessionState(info({ status: 'idle', subagents: [sub('running')] }))).toBe('working')
  })

  it('reads idle once every sub-agent has settled', () => {
    expect(sessionState(info({ status: 'idle', subagents: [sub('done'), sub('failed')] }))).toBe('idle')
  })

  it('never resurrects a terminal session off a stale running record', () => {
    expect(sessionState(info({ status: 'closed', subagents: [sub('running')] }))).toBe('ended')
    expect(sessionState(info({ status: 'failed', subagents: [sub('running')] }))).toBe('ended')
  })

  it('lets a pending approval outrank a running sub-agent', () => {
    expect(sessionState(info({ status: 'idle', pendingPermissionCount: 1, subagents: [sub('running')] }))).toBe('attention')
  })
})

describe('filterRows', () => {
  const rows = [
    row({ info: info({ id: 'a1', title: 'Refactor parser', cwd: '/work/alpha' }) }),
    row({
      hostId: 'pi',
      hostName: 'Pi',
      local: false,
      adapter: 'codex',
      info: info({ id: 'b2', title: 'Fix flake', cwd: '/srv/beta', status: 'running' }),
    }),
  ]

  it('matches search across title, cwd, gateway, adapter and id prefix', () => {
    const find = (search: string) => filterRows(rows, config({ search, scoped: false })).map((r) => r.info.id)
    expect(find('parser')).toEqual(['a1'])
    expect(find('/srv')).toEqual(['b2'])
    expect(find('pi')).toEqual(['b2'])
    expect(find('codex')).toEqual(['b2'])
    expect(find('a1')).toEqual(['a1'])
    expect(find('1')).toEqual([])
  })

  it('treats an empty facet as no filter, and facets as AND', () => {
    expect(filterRows(rows, config({ scoped: false })).length).toBe(2)
    expect(filterRows(rows, config({ scoped: false, adapters: ['codex'], gateways: ['mac'] })).length).toBe(0)
  })
})

describe('scope', () => {
  const local = row({ info: info({ cwd: '/work/alpha' }) })
  const remote = row({
    hostId: 'pi',
    local: false,
    info: info({ cwd: '/work/alpha' }),
  })

  it('only lets a real folder scope a loopback gateway', () => {
    const scope: WorkspaceScope = { label: 'alpha', roots: [{ path: '/work/alpha' }] }
    expect(inScope(local, scope)).toBe(true)
    expect(inScope(remote, scope)).toBe(false)
  })

  it('lets a gateway-tagged root scope exactly that gateway', () => {
    const scope: WorkspaceScope = { label: 'alpha', roots: [{ hostId: 'pi', path: '/work/alpha' }] }
    expect(inScope(remote, scope)).toBe(true)
    expect(inScope(local, scope)).toBe(false)
  })

  it('does not let a prefix swallow a sibling directory', () => {
    const scope: WorkspaceScope = { label: 'alpha', roots: [{ path: '/work/alpha' }] }
    expect(inScope(row({ info: info({ cwd: '/work/alpha-2' }) }), scope)).toBe(false)
    expect(inScope(row({ info: info({ cwd: '/work/alpha/pkg' }) }), scope)).toBe(true)
  })

  it('tolerates trailing separators and Windows separators', () => {
    const scope: WorkspaceScope = { label: 'alpha', roots: [{ path: 'C:\\work\\alpha\\' }] }
    expect(inScope(row({ info: info({ cwd: 'C:\\work\\alpha\\pkg' }) }), scope)).toBe(true)
  })

  it('is inert - not merely empty - with no scope at all', () => {
    expect(scopeActive(config(), undefined)).toBe(false)
    expect(filterRows([local, remote], config({ scoped: true })).length).toBe(2)
  })
})

describe('groupRows', () => {
  const zebra = row({ info: info({ id: 'x', title: 'Apple', cwd: '/work/zebra', lastActivityAt: 5 }) })
  const apple = row({ info: info({ id: 'y', title: 'Zebra', cwd: '/work/apple', lastActivityAt: 9 }) })

  it('orders project groups by label whatever the rows sort by', () => {
    const groups = groupRows([zebra, apple], config({ sortBy: 'name' }))
    expect(groups.map((g) => g.label)).toEqual(['apple', 'zebra'])
  })

  it('falls back to recency as the universal tiebreak', () => {
    const same = [
      row({ info: info({ id: 'old', title: 'Same', lastActivityAt: 1 }) }),
      row({ info: info({ id: 'new', title: 'Same', lastActivityAt: 2 }) }),
    ]
    const [group] = groupRows(same, config({ sortBy: 'name' }))
    expect(group?.rows.map((r) => r.info.id)).toEqual(['new', 'old'])
  })

  it('returns no groups at all for an empty list', () => {
    expect(groupRows([], config())).toEqual([])
  })
  const project = (root: string, name: string, over: Partial<HostProject> = {}): HostProject => ({
    hostId: 'mac',
    hostName: 'Mac mini',
    local: true,
    entry: { root, name },
    ...over,
  })

  it('draws an empty heading for a registered project no agent draws, ranked with the rest', () => {
    const groups = groupRows([zebra, apple], config(), { projects: [project('/work/mango/', 'mango'), project('/work/zebra', 'Zed')] })
    expect(groups.map((g) => [g.label, g.rows.length, g.ref?.root])).toEqual([
      ['apple', 1, '/work/apple'],
      ['mango', 0, '/work/mango'],
      ['zebra', 1, '/work/zebra'],
    ])
    expect(groups[1]).toMatchObject({ key: 'mac:/work/mango', ref: { hostId: 'mac', root: '/work/mango' } })
  })

  it('judges empty on the unfiltered list, but an ended session outside any agent does not count', () => {
    const ended = row({ info: info({ id: 'e', cwd: '/work/mango', status: 'closed', lastActivityAt: 1 }) })
    const groups = groupRows([apple], config(), { all: [zebra, apple, ended], projects: [project('/work/zebra', 'zebra'), project('/work/mango', 'mango')] })
    expect(groups.map((g) => g.label)).toEqual(['apple', 'mango'])
  })

  it('counts a gateway with only empty projects, so headings carry the gateway name', () => {
    const groups = groupRows([apple], config(), { projects: [project('/srv/web', 'web', { hostId: 'box', hostName: 'Box' })] })
    expect(groups.map((g) => g.label)).toEqual(['Box web', 'Mac mini apple'])
  })
})

describe('filterProjects', () => {
  const entry = (root: string, name: string, over: Partial<HostProject['entry']> = {}, host = 'mac'): HostProject => ({
    hostId: host,
    hostName: host,
    local: host === 'mac',
    entry: { root, name, ...over },
  })
  const all = [entry('/work/atlas', 'Atlas', { shortcode: 'AT' }), entry('/work/old', 'Old', { archived: true }), entry('/srv/web', 'Web', {}, 'box')]

  it('splits off archived projects, and drops every project while an adapter or state filter asks for sessions', () => {
    expect(splitArchivedProjects(all).archived.map((p) => p.entry.name)).toEqual(['Old'])
    expect(filterProjects(all, config()).map((p) => p.entry.name)).toEqual(['Atlas', 'Old', 'Web'])
    expect(filterProjects(all, config({ adapters: ['claude'] }))).toEqual([])
    expect(filterProjects(all, config({ states: ['working'] }))).toEqual([])
  })

  it('applies the gateway and project facets, the search and the scope to the project itself', () => {
    expect(filterProjects(all, config({ gateways: ['box'] })).map((p) => p.entry.name)).toEqual(['Web'])
    expect(filterProjects(all, config({ projects: ['mac:/work/atlas'] })).map((p) => p.entry.name)).toEqual(['Atlas'])
    expect(filterProjects(all, config({ search: 'at' })).map((p) => p.entry.name)).toEqual(['Atlas'])
    const scope: WorkspaceScope = { label: 'work', roots: [{ path: '/work' }] }
    expect(filterProjects(all, config({ scoped: true }), scope).map((p) => p.entry.name)).toEqual(['Atlas', 'Old'])
  })
})

describe('subsetSummary', () => {
  const scope: WorkspaceScope = { label: 'alpha', roots: [{ path: '/work/alpha' }] }

  it('is absent when nothing is hidden', () => {
    expect(subsetSummary(config(), scope, 12, 12)).toBeUndefined()
  })

  it('names every cause, counting the facets rather than listing them', () => {
    const summary = subsetSummary(config({ search: 'parser', adapters: ['codex'], states: ['idle'] }), scope, 3, 30)
    expect(summary).toEqual({ shown: 3, total: 30, causes: ['alpha', '2 filters', 'search'] })
  })

  it('omits scope when the scope filter is off', () => {
    expect(subsetSummary(config({ scoped: false, search: 'x' }), scope, 1, 2)?.causes).toEqual(['search'])
  })
})

describe('clearFilters', () => {
  it('turns off every filter including scope, and keeps the layout choices', () => {
    const next = clearFilters(config({ search: 'x', states: ['idle'], sortBy: 'name' }))
    expect(hasFacetFilter(next)).toBe(false)
    expect(next.scoped).toBe(false)
    expect(next.sortBy).toBe('name')
  })

  it('does not count scope as a facet filter', () => {
    expect(hasFacetFilter(config({ scoped: true }))).toBe(false)
  })

  it('keeps what the reader folded, which is layout too', () => {
    const next = clearFilters(
      config({ search: 'x', expandedTeams: ['mac:A'], collapsedGroups: ['mac:/work/alpha'], earlierOpen: true, groupOrder: ['mac:/work/beta'] }),
    )
    expect(next.expandedTeams).toEqual(['mac:A'])
    expect(next.collapsedGroups).toEqual(['mac:/work/alpha'])
    expect(next.earlierOpen).toBe(true)
    expect(next.groupOrder).toEqual(['mac:/work/beta'])
  })
})

describe('filter engagement', () => {
  it('counts facets, not search or scope', () => {
    expect(facetFilterCount(config({ search: 'x', scoped: true }))).toBe(0)
    expect(facetFilterCount(config({ states: ['idle'], projects: ['a'] }))).toBe(2)
  })
})

describe('visibleShells', () => {
  const shellOf = (over: Partial<ShellInfo>): ShellInfo =>
    ({
      id: 's',
      sessionId: 'x',
      ordinal: 1,
      command: 'ls',
      cwd: '/',
      owner: 'user',
      status: 'running',
      startedAt: 0,
      bytes: 0,
      ...over,
    }) as ShellInfo
  const inf = info({
    shells: [
      shellOf({ id: 'run' }),
      shellOf({ id: 'young', startedAt: 9_000 }),
      shellOf({ id: 'clean', status: 'exited', exitCode: 0, endedAt: 5_000 }),
      shellOf({ id: 'bad', status: 'exited', exitCode: 1, endedAt: 9_500 }),
    ],
  })

  it('draws only the promoted running shells', () => {
    expect(visibleShells(inf, 10_000).map((s) => s.id)).toEqual(['run'])
  })
})

describe('displayedTasks', () => {
  const inf = info({
    checklist: [
      { text: 'plan', status: 'completed' },
      { text: 'build', status: 'in_progress' },
    ],
    subagents: [
      { toolUseId: 'b', description: 'node server.js', status: 'running', startedAt: 0, toolCount: 0, stoppable: true },
      { toolUseId: 'f', description: 'broke', status: 'failed', startedAt: 0, toolCount: 0 },
    ],
  })

  it('hides done and failed tasks and carries the stop through', () => {
    expect(displayedTasks(inf).map((t) => t.label)).toEqual(['build', 'node server.js'])
    expect(displayedTasks(inf)[1]?.stoppable).toBe(true)
  })
})

describe('labels', () => {
  it('falls back to an id prefix when a session has no title', () => {
    expect(sessionLabel(info({ id: 'abcdef0123456789' }))).toBe('abcdef01')
    expect(sessionLabel(info({ title: 'Named' }))).toBe('Named')
  })

  it('derives the adapter chips from the rows present', () => {
    expect(adaptersOf([row(), row({ adapter: 'codex' }), row({ adapter: 'codex' })])).toEqual(['claude', 'codex'])
  })
})

describe('project facet', () => {
  const project = { name: 'WorkerDeck', root: '/work/deck' }
  const declaredUi = row({
    info: info({ id: 'p1', cwd: '/work/deck/packages/ui', project }),
  })
  const declaredWeb = row({
    info: info({ id: 'p2', cwd: '/work/deck/packages/web', project }),
  })
  const undeclared = row({ info: info({ id: 'u1', cwd: '/work/alpha' }) })
  const remoteTwin = row({
    hostId: 'pi',
    hostName: 'Pi',
    local: false,
    info: info({ id: 'r1', cwd: '/work/deck/packages/ui', project }),
  })
  const nowhere = row({ info: info({ id: 'n1', cwd: '' }) })

  it('keys by root per gateway - a name is not a key and a remote twin is not this project', () => {
    expect(projectKey(projectRefOf(declaredUi))).toBe(projectKey(projectRefOf(declaredWeb)))
    expect(projectKey(projectRefOf(declaredUi))).not.toBe(projectKey(projectRefOf(remoteTwin)))
    expect(projectKey(projectRefOf(undeclared))).toBe('mac:/work/alpha')
  })

  it('labels by the declared name, else the cwd basename, else No project', () => {
    expect(projectLabel(declaredUi)).toBe('WorkerDeck')
    expect(projectLabel(undeclared)).toBe('alpha')
    expect(projectLabel(nowhere)).toBe('No project')
  })

  it('prefers a declared shortcode for the label while projectName keeps the full name', () => {
    const coded = row({ info: info({ id: 'sc1', cwd: '/work/deck/packages/ui', project: { ...project, shortcode: 'WD' } }) })
    expect(projectLabel(coded)).toBe('WD')
    expect(projectName(coded)).toBe('WorkerDeck')
    expect(projectKey(projectRefOf(coded))).toBe(projectKey(projectRefOf(declaredUi)))
    expect(projectLabel(declaredUi)).toBe('WorkerDeck')
    expect(projectName(undeclared)).toBe('alpha')
    expect(projectName(nowhere)).toBe('No project')
  })

  it('answers the sub-path inside a project, and nothing at all at its root', () => {
    expect(projectSubpath(declaredUi)).toBe('packages/ui')
    expect(projectSubpath(declaredWeb)).toBe('packages/web')
    expect(projectSubpath(row({ info: info({ id: 'p3', cwd: '/work/deck', project }) }))).toBeUndefined()
    expect(projectSubpath(undeclared)).toBeUndefined()
    expect(projectSubpath(nowhere)).toBeUndefined()
  })

  it('reads the sub-path of a linked worktree against that worktree, marker folder included', () => {
    const linked = { root: '/wt/deck/feat', main: '/work/deck', name: 'feat', primary: false }
    expect(projectSubpath(row({ info: info({ id: 'w1', cwd: '/wt/deck/feat/packages/ui', project, worktree: linked }) }))).toBe(
      'packages/ui',
    )
    expect(projectSubpath(row({ info: info({ id: 'w2', cwd: '/wt/deck/feat', project, worktree: linked }) }))).toBeUndefined()
    const nested = { name: 'App', root: '/work/deck/app' }
    expect(projectSubpath(row({ info: info({ id: 'w3', cwd: '/wt/deck/feat/app/src', project: nested, worktree: linked }) }))).toBe('src')
    const primary = { ...linked, root: '/work/deck', primary: true }
    expect(projectSubpath(row({ info: info({ id: 'w4', cwd: '/work/deck/packages/web', project, worktree: primary }) }))).toBe(
      'packages/web',
    )
  })

  it('does not mistake a sibling directory for a child of the project', () => {
    expect(projectSubpath(row({ info: info({ id: 's1', cwd: '/work/deck-two/pkg', project }) }))).toBeUndefined()
  })

  it('offers one filter entry per project, keyed by root and labelled by name', () => {
    const options = projectsOf([declaredUi, declaredWeb, undeclared, remoteTwin, nowhere])
    expect(options).toEqual([
      { key: projectKey(projectRefOf(undeclared)), label: 'alpha' },
      { key: projectKey(projectRefOf(nowhere)), label: 'No project' },
      { key: projectKey(projectRefOf(declaredUi)), label: 'WorkerDeck' },
      { key: projectKey(projectRefOf(remoteTwin)), label: 'WorkerDeck' },
    ])
  })

  it('groups declared and undeclared rows side by side, alphabetically by label', () => {
    const groups = groupRows([undeclared, declaredUi, declaredWeb], config({ sortBy: 'recent' }))
    expect(groups.map((g) => g.label)).toEqual(['alpha', 'WorkerDeck'])
    expect(groups[1]?.rows.map((r) => r.info.id)).toEqual(['p1', 'p2'])
  })

  it('names the gateway on project groups once there is more than one', () => {
    const both = groupRows([declaredUi, remoteTwin], config())
    expect(both.map((g) => g.label)).toEqual(['Mac mini WorkerDeck', 'Pi WorkerDeck'])
    expect(both[0]).toMatchObject({ gateway: 'Mac mini', project: 'WorkerDeck' })
    expect(groupRows([declaredUi], config())[0]?.gateway).toBeUndefined()
    expect(groupRows([declaredUi], config())[0]?.label).toBe('WorkerDeck')
    expect(groupRows([declaredUi], config(), { gatewayCount: 2 })[0]?.label).toBe('Mac mini WorkerDeck')
  })

  it('carries where a session started from a project heading runs', () => {
    const [group] = groupRows([declaredUi], config())
    expect(group?.ref).toEqual({ hostId: 'mac', root: '/work/deck' })
    expect(groupRows([undeclared], config())[0]?.ref).toEqual({ hostId: 'mac', root: '/work/alpha' })
    expect(groupRows([nowhere], config())[0]?.ref).toEqual({ hostId: 'mac', root: '' })
  })

  it('filters by project key, and a config predating the field filters nothing', () => {
    const rows = [declaredUi, undeclared]
    const filtered = filterRows(rows, config({ scoped: false, projects: [projectKey(projectRefOf(declaredUi))] }))
    expect(filtered.map((r) => r.info.id)).toEqual(['p1'])
    const legacy = config({ scoped: false })
    delete (legacy as { projects?: string[] }).projects
    expect(filterRows(rows, legacy).length).toBe(2)
    expect(hasFacetFilter(legacy)).toBe(false)
  })

  it('matches search against the declared project name', () => {
    const found = filterRows([declaredUi, undeclared], config({ scoped: false, search: 'workerdeck' }))
    expect(found.map((r) => r.info.id)).toEqual(['p1'])
  })

  it('counts a project filter into the subset line and clearFilters resets it', () => {
    const filtered = config({ projects: ['mac:/work/deck'], scoped: false })
    expect(subsetSummary(filtered, undefined, 1, 2)?.causes).toEqual(['1 filter'])
    expect(hasFacetFilter(filtered)).toBe(true)
    expect(clearFilters(filtered).projects).toEqual([])
  })
})

function shell(over: Partial<ShellInfo> = {}): ShellInfo {
  return {
    id: 'sh_1',
    sessionId: 'sess-00000001',
    ordinal: 1,
    command: 'npm run dev',
    label: 'npm run dev',
    cwd: '/work/alpha',
    owner: 'user',
    status: 'running',
    startedAt: 0,
    bytes: 0,
    cols: 120,
    rows: 40,
    ...over,
  }
}

describe('normalizeViewConfig', () => {
  it('reads a sort it does not know as the default', () => {
    expect(normalizeViewConfig({ sortBy: 'project' as never }).sortBy).toBe(DEFAULT_VIEW_CONFIG.sortBy)
    expect(normalizeViewConfig({ sortBy: 'name' }).sortBy).toBe('name')
    expect(normalizeViewConfig(undefined)).toEqual(DEFAULT_VIEW_CONFIG)
  })

  it('drops a group order that is not a list of keys', () => {
    expect(normalizeViewConfig({ groupOrder: { project: ['a'] } as never })).not.toHaveProperty('groupOrder')
    expect(normalizeViewConfig({ groupOrder: ['a', 1] as never })).not.toHaveProperty('groupOrder')
    expect(normalizeViewConfig({ groupOrder: ['a', 'b'] }).groupOrder).toEqual(['a', 'b'])
  })
})

describe('agent teams in the list', () => {
  function agentRow(id: string, agent: SessionInfo['agent'], over: Partial<SessionInfo> = {}): SessionRow {
    return row({ info: info({ id, agent, ...over }) })
  }

  const lead = agentRow('s-lead', { id: 'A', name: 'Atlas', leads: true }, { lastActivityAt: 10 })
  const pip = agentRow('s-pip', { id: 'P', name: 'Pip', lead: 'A', team: 'Atlas', order: 1 }, { pendingPermissionCount: 1 })
  const juno = agentRow('s-juno', { id: 'J', name: 'Juno', lead: 'A', team: 'Atlas', order: 0 }, { status: 'running' })
  const solo = agentRow('s-solo', { id: 'M', name: 'Marlow' }, { lastActivityAt: 5 })
  const oneOff = row({ info: info({ id: 's-old', status: 'closed' }) })
  const all = [lead, pip, juno, solo, oneOff]

  it('draws members under their lead in team order, never top-level', () => {
    const [group] = groupRows(all, DEFAULT_VIEW_CONFIG)
    expect(group!.rows.map((r) => r.info.id)).toEqual(['s-lead', 's-solo'])
    expect(group!.rows[0]!.members?.map((r) => r.info.id)).toEqual(['s-juno', 's-pip'])
  })

  it('gives a team its most urgent state', () => {
    const [group] = groupRows(all, DEFAULT_VIEW_CONFIG)
    expect(group!.rows[0]!.teamState).toBe('attention')
  })

  it('keeps drawing what needs a person in a folded group, a team by its lead, until it no longer does', () => {
    const [group] = groupRows(all, DEFAULT_VIEW_CONFIG)
    expect(foldedRows(group!).map((r) => r.info.id)).toEqual(['s-lead'])
    const settled = agentRow('s-pip', { id: 'P', name: 'Pip', lead: 'A', team: 'Atlas', order: 1 })
    const [calm] = groupRows([lead, settled, juno, solo, oneOff], DEFAULT_VIEW_CONFIG)
    expect(foldedRows(calm!)).toEqual([])
  })

  it('keeps the lead as a dimmed context row when a filter matches only a member', () => {
    const working = { ...DEFAULT_VIEW_CONFIG, states: ['working' as const] }
    const [group] = groupRows(filterRows(all, working), working, { all })
    expect(group!.rows).toHaveLength(1)
    expect(group!.rows[0]).toMatchObject({ context: true, info: { id: 's-lead' } })
    expect(group!.rows[0]!.members?.map((r) => r.info.id)).toEqual(['s-juno'])
  })

  it('leaves a member top-level when its lead is not in the list at all', () => {
    const [group] = groupRows([pip, solo], DEFAULT_VIEW_CONFIG)
    expect(group!.rows.map((r) => r.info.id).sort()).toEqual(['s-pip', 's-solo'])
  })

  it('folds ended one-off sessions into a trailing Earlier group', () => {
    const groups = groupRows(all, DEFAULT_VIEW_CONFIG)
    expect(groups.at(-1)).toMatchObject({ key: 'earlier', earlier: true })
    expect(groups.at(-1)!.rows.map((r) => r.info.id)).toEqual(['s-old'])
  })

  it('toggles expansion per team key and sums the members for the summary', () => {
    const [group] = groupRows(all, DEFAULT_VIEW_CONFIG)
    const unit = group!.rows[0]!
    const expanded = toggleTeamExpanded(DEFAULT_VIEW_CONFIG, unit)
    expect(expanded.expandedTeams).toEqual(['mac:A'])
    expect(isTeamExpanded(expanded, unit)).toBe(true)
    expect(isTeamExpanded(toggleTeamExpanded(expanded, unit), unit)).toBe(false)
    expect(teamSummary(unit)).toEqual({ members: 2, attention: 1, working: 1, idle: 0, unseen: 0 })
  })
})

describe('teamView', () => {
  const member = (id: string, over: Partial<SessionInfo> = {}, unseen = 0) => row({ info: info({ id, ...over }), unseen })
  const busy = member('s-busy', { status: 'running' })
  const asks = member('s-asks', { pendingPermissionCount: 1 })
  const unread = member('s-unread', {}, 2)
  const failed = member('s-failed', { status: 'closed', failure: { message: 'engine died', at: 1 } })
  const blocked = member('s-blocked', { status: 'running', statusLabel: { text: 'need a key', waitingOn: 'human', setAt: 1 } })
  const quiet = member('s-quiet')
  const gone = member('s-gone', { status: 'closed' })
  const lead: SessionRow = {
    ...row({ info: info({ id: 's-lead', agent: { id: 'A', name: 'Atlas', leads: true } }) }),
    members: [busy, asks, unread, failed, blocked, quiet, gone],
  }
  const ids = (rows: SessionRow[]) => rows.map((r) => r.info.id)

  it('always draws a held member under a remote lead, and keeps the quiet remote ones in the tray', () => {
    const far = { gateway: 'Desk', online: true }
    const guest = { ...member('desk:s-fern'), remote: far }
    const visiting: SessionRow = { ...lead, remote: far, members: [quiet, guest] }
    const view = teamView(visiting, config(), undefined)
    expect(ids(view.shown)).toEqual(['s-quiet'])
    expect(ids(view.tray)).toEqual(['desk:s-fern'])
  })

  it('shows members that need a person first, then working ones, in Auto; unread and idle members sit in the tray', () => {
    const view = teamView(lead, DEFAULT_VIEW_CONFIG, undefined)
    expect(view.expanded).toBe(false)
    expect(ids(view.shown)).toEqual(['s-asks', 's-failed', 's-blocked', 's-busy'])
    expect(ids(view.tray)).toEqual(['s-unread', 's-quiet', 's-gone'])
  })

  it('keeps the selected member in the list', () => {
    const view = teamView(lead, DEFAULT_VIEW_CONFIG, 'mac:s-quiet')
    expect(ids(view.tray)).toEqual(['s-unread', 's-gone'])
  })

  it('shows every member when expanded or under a filter', () => {
    const expanded = teamView(lead, toggleTeamExpanded(DEFAULT_VIEW_CONFIG, lead), undefined)
    expect(expanded).toMatchObject({ expanded: true, tray: [] })
    expect(ids(expanded.shown)).toEqual(['s-asks', 's-failed', 's-blocked', 's-busy', 's-unread', 's-quiet', 's-gone'])
    const searched = teamView(lead, config({ search: 'x' }), undefined)
    expect(searched).toMatchObject({ expanded: false, tray: [] })
    expect(searched.shown).toHaveLength(7)
  })

  it('counts each member once: attention first, then working and idle, adding up to the team', () => {
    expect(teamSummary(lead)).toEqual({ members: 7, attention: 3, working: 1, idle: 3, unseen: 2 })
    expect(teamSummaryText(lead)).toBe('3 need you · 1 working · 3 idle')
    expect(teamSummaryText({ ...lead, members: [asks] })).toBe('1 needs you')
    expect(teamSummaryText({ ...lead, members: [] })).toBeUndefined()
  })
})

describe('listState', () => {
  const failed = row({ info: info({ status: 'closed', failure: { message: 'x', at: 1 } }) })
  const blocked = row({
    info: info({ id: 'sess-00000002', status: 'running', statusLabel: { text: 'stuck', waitingOn: 'human', setAt: 1 } }),
  })
  const plain = row({ info: info({ id: 'sess-00000003' }) })

  it('reads attention for a failed or blocked session and the activity state otherwise', () => {
    expect(listState(failed)).toBe('attention')
    expect(listState(blocked)).toBe('attention')
    expect(listState(plain)).toBe('idle')
  })

  it('drives the Needs attention filter, and keeps a failed one-off out of Earlier', () => {
    const rows = [failed, blocked, plain]
    expect(filterRows(rows, config({ states: ['attention'] })).map((r) => r.info.id)).toEqual([failed.info.id, blocked.info.id])
    expect(groupRows(rows, DEFAULT_VIEW_CONFIG).some((g) => g.earlier)).toBe(false)
  })
})

describe('group collapse', () => {
  it('toggles per group key and sums every session, members included, for the folded header', () => {
    const lead = row({ state: 'working', unseen: 2, members: [row({ state: 'attention' }), row({ state: 'working', unseen: 1 })] })
    const group = { key: 'mac:/work/alpha', rows: [lead, row({ state: 'idle' })] }
    const folded = toggleGroupCollapsed(DEFAULT_VIEW_CONFIG, group)
    expect(folded.collapsedGroups).toEqual(['mac:/work/alpha'])
    expect(isGroupCollapsed(folded, group)).toBe(true)
    expect(isGroupCollapsed(folded, { key: 'mac:/work/beta' })).toBe(false)
    expect(isGroupCollapsed(toggleGroupCollapsed(folded, group), group)).toBe(false)
    expect(groupSummary(group)).toEqual({ sessions: 4, working: 2, attention: 1, unseen: 3 })
  })
})

describe('expanded steps', () => {
  it('remembers per card which step kinds draw as rows, and forgets a card with none', () => {
    const card = row()
    const other = row({ info: info({ id: 'sess-00000002' }) })
    const shells = toggleStepsExpanded(DEFAULT_VIEW_CONFIG, card, 'shell')
    expect(expandedStepsOf(shells, card)).toEqual(['shell'])
    expect(expandedStepsOf(shells, other)).toEqual([])
    const both = toggleStepsExpanded(shells, card, 'agent')
    expect(expandedStepsOf(both, card)).toEqual(['shell', 'agent'])
    const folded = toggleStepsExpanded(toggleStepsExpanded(both, card, 'shell'), card, 'agent')
    expect(folded.expandedSteps).toEqual({})
    expect(clearFilters(both).expandedSteps).toEqual(both.expandedSteps)
  })
})

describe('project group order', () => {
  const g = (key: string, earlier = false) => ({ key, rows: [], ...(earlier ? { earlier: true as const } : {}) })
  const keys = (groups: { key: string }[]) => groups.map((group) => group.key)

  it('keeps the ranked order until the operator moves a group, and keeps Earlier last', () => {
    const ranked = [g('a'), g('b'), g('c'), g('earlier', true)]
    expect(keys(orderGroups(ranked, DEFAULT_VIEW_CONFIG))).toEqual(['a', 'b', 'c', 'earlier'])
    const down = placeGroup(DEFAULT_VIEW_CONFIG, ranked, 'a', undefined)
    expect(down.groupOrder).toEqual(['b', 'c', 'a'])
    expect(keys(orderGroups(ranked, down))).toEqual(['b', 'c', 'a', 'earlier'])
    const up = placeGroup(down, orderGroups(ranked, down), 'a', 'b')
    expect(up.groupOrder).toEqual(['a', 'b', 'c'])
  })

  it('sorts by project name across gateways, ignoring case, with Earlier last', () => {
    const at = (gateway: string, project: string) => ({ ...g(`${gateway}:${project}`), gateway, project, label: `${gateway} ${project}` })
    const groups = [at('air', 'Zed'), at('air', 'beta'), g('earlier', true), at('mini', 'Alpha'), at('mini', 'Beta')]
    expect(keys(sortGroupsByName(groups))).toEqual(['mini:Alpha', 'air:beta', 'mini:Beta', 'air:Zed', 'earlier'])
  })

  it('slots a group the stored order never named after its ranked predecessor', () => {
    const stored = { ...DEFAULT_VIEW_CONFIG, groupOrder: ['c', 'a'] }
    expect(keys(orderGroups([g('a'), g('b'), g('c')], stored))).toEqual(['c', 'a', 'b'])
    expect(keys(orderGroups([g('0'), g('c')], stored))).toEqual(['0', 'c'])
  })

  it('keeps hidden keys at the end, and resets to the ranked order', () => {
    const stored: ViewConfig = { ...DEFAULT_VIEW_CONFIG, groupOrder: ['c', 'gone', 'b'] }
    const moved = placeGroup(stored, [g('c'), g('b')], 'b', 'c')
    expect(moved.groupOrder).toEqual(['b', 'c', 'gone'])
    expect(resetGroupOrder(moved)).not.toHaveProperty('groupOrder')
    expect(resetGroupOrder(DEFAULT_VIEW_CONFIG)).toBe(DEFAULT_VIEW_CONFIG)
  })
})

describe('leadFleet', () => {
  const member = (id: string, order: number, over: Partial<SessionInfo> = {}, host = 'mac') =>
    row({ hostId: host, info: info({ id, agent: { id: `ag-${id}`, name: id.toUpperCase(), lead: 'A', order }, ...over }) })
  const lead = row({ info: info({ id: 's-lead', agent: { id: 'A', name: 'Atlas', leads: true } }) })
  const rows = [
    lead,
    member('s-busy', 1, { status: 'running' }),
    member('s-blocked', 4, { statusLabel: { text: 'need a key', waitingOn: 'human', setAt: 1 } }),
    member('s-crashed', 2, { status: 'closed', failure: { message: 'engine died', at: 1, conversation: 2 } }),
    member('s-unstarted', 3, { status: 'closed', failure: { message: 'no start', at: 1, conversation: 5, start: true } }),
    member('s-elsewhere', 0, { pendingPermissionCount: 1 }, 'box'),
    row({ info: info({ id: 's-plain', pendingPermissionCount: 1 }) }),
  ]

  it('lists the members that need a person, in team order, each with its first reason as text', () => {
    expect(leadFleet(lead, rows)).toEqual([
      { key: 'mac:s-crashed', id: 's-crashed', name: 'S-CRASHED', reasons: ['failed'], text: 'engine died' },
      { key: 'mac:s-unstarted', id: 's-unstarted', name: 'S-UNSTARTED', reasons: ['failed'], text: 'no start', retry: { n: 5, at: 1 } },
      { key: 'mac:s-blocked', id: 's-blocked', name: 'S-BLOCKED', reasons: ['blocked'], text: 'Waiting on you: need a key' },
    ])
  })

  it('is empty for a member, a plain session, and once every reason clears', () => {
    expect(leadFleet(rows[1]!, rows)).toEqual([])
    expect(leadFleet(rows[6]!, rows)).toEqual([])
    expect(leadFleet(lead, rows.slice(0, 2))).toEqual([])
  })
})

describe('splitArchived', () => {
  it('moves every row its gateway marks as in an archived project, and nothing else', () => {
    const rows = [
      row({ info: info({ id: 'a', projectArchived: true }) }),
      row({ info: info({ id: 'b' }) }),
      row({ info: info({ id: 'c', projectArchived: true }) }),
    ]
    const { active, archived } = splitArchived(rows)
    expect(archived.map((r) => r.info.id)).toEqual(['a', 'c'])
    expect(active.map((r) => r.info.id)).toEqual(['b'])
  })
})

describe('rows from paired gateways', () => {
  const HOST = { hostId: 'mac', hostName: 'Mac', local: true }
  const atlas = row({ info: info({ id: 's-atlas', cwd: '/work/alpha', agent: { id: 'a-atlas', name: 'Atlas', leads: true } }) })
  const pip = row({ info: info({ id: 's-pip', cwd: '/work/beta', agent: { id: 'a-pip', name: 'Pip', lead: 'desk:a-orbit' } }) })

  function mesh(id: string, agent: MeshRow['agent'], over: Partial<MeshRow> = {}): MeshRow {
    return {
      gatewayId: 'desk',
      gateway: 'Desk',
      online: true,
      session: { id: `desk:${id}`, status: 'running', cwd: '/srv/far', pendingPermissionCount: 1, lastActivityAt: 5_000 },
      agent,
      ...over,
    }
  }

  const vera = mesh('s-vera', { id: 'desk:a-vera', name: 'Vera', lead: 'a-atlas' })
  const orbit = mesh('s-orbit', { id: 'desk:a-orbit', name: 'Orbit', leads: true })
  const solo = mesh('s-solo', { id: 'desk:a-solo', name: 'Solo' })
  const nested = mesh('s-fern', { id: 'desk:a-fern', name: 'Fern', lead: 'desk:a-orbit' })

  it('turns a mesh row into a row of the gateway that reported it, and skips sessions without an agent', () => {
    const [made, ...rest] = meshSessionRows([vera, mesh('s-plain', undefined)], HOST)
    expect(rest).toEqual([])
    expect(made).toMatchObject({
      hostId: 'mac',
      hostName: 'Mac',
      gatewayId: 'desk',
      remote: { gateway: 'Desk', online: true },
      state: 'attention',
      unseen: 0,
      info: { id: 'desk:s-vera', agent: { id: 'desk:a-vera', lead: 'a-atlas' }, lastActivityAt: 5_000 },
    })
  })

  it('draws the rows of an offline gateway as idle, asking for nobody', () => {
    const [made] = meshSessionRows([{ ...vera, online: false }], HOST)
    expect(made).toMatchObject({ state: 'idle', remote: { online: false }, info: { status: 'idle', pendingPermissionCount: 0 } })
    expect(listState(made!)).toBe('idle')
  })

  it('draws an online member fresh as its gateway reports it, and an offline one never', () => {
    const fresh = { ...vera, session: { ...vera.session, fresh: true as const } }
    expect(meshSessionRows([fresh], HOST)[0]!.info.fresh).toBe(true)
    expect(meshSessionRows([{ ...fresh, online: false }], HOST)[0]!.info.fresh).toBeUndefined()
  })

  it('drops a member on record once the same agent answers for itself', () => {
    const stored = mesh('a-vera', { id: 'desk:a-vera', name: 'Vera', lead: 'a-atlas' }, { online: false })
    expect(meshSessionRows([vera, stored], HOST).map((r) => r.info.id)).toEqual(['desk:s-vera'])
    expect(meshSessionRows([stored], HOST).map((r) => r.info.id)).toEqual(['desk:a-vera'])
  })

  it('leaves out the gateways this client lists itself', () => {
    expect(meshSessionRows([vera, orbit], HOST, new Set(['desk']))).toEqual([])
  })

  it('draws a remote member under its local lead and a remote lead over its local member, in the project of that member', () => {
    const rows = [atlas, pip, ...meshSessionRows([vera, orbit, solo, nested], HOST)]
    const groups = groupRows(rows, DEFAULT_VIEW_CONFIG)
    expect(groups.map((g) => [g.label, g.rows.map((r) => r.info.id)])).toEqual([
      ['alpha', ['s-atlas']],
      ['beta', ['desk:s-orbit']],
    ])
    expect(groups[0]!.rows[0]!.members?.map((r) => r.info.id)).toEqual(['desk:s-vera'])
    expect(groups[1]!.rows[0]!.members?.map((r) => r.info.id).sort()).toEqual(['desk:s-fern', 's-pip'])
    expect(groups[1]!.ref).toEqual({ hostId: 'mac', root: '/work/beta' })
  })

  it('never draws a remote row outside a team that reaches a held session', () => {
    const rows = [atlas, ...meshSessionRows([orbit, solo, nested], HOST)]
    expect(groupRows(rows, DEFAULT_VIEW_CONFIG).flatMap((g) => g.rows.map((r) => r.info.id))).toEqual(['s-atlas'])
    expect(projectsOf(rows).map((p) => p.label)).toEqual(['alpha'])
    expect(localRows(rows)).toEqual([atlas])
  })

  it('builds the drawn list from what each gateway reports of its mesh', () => {
    const report = { gatewayId: 'mac-gw', pairs: [{ gatewayId: 'desk', name: 'Desk' }], rows: [vera, orbit] }
    const rows = meshListRows([atlas, pip], [HOST], { mac: report })
    expect(rows.map((r) => [r.info.id, r.gatewayId, r.leadGateway])).toEqual([
      ['s-atlas', 'mac-gw', undefined],
      ['s-pip', 'mac-gw', 'Desk'],
      ['desk:s-vera', 'desk', undefined],
      ['desk:s-orbit', 'desk', undefined],
    ])
    expect(meshListRows([atlas, pip], [HOST], {})).toEqual([atlas, pip])
  })

  it('keeps a member top-level, naming the gateway, while its remote lead is not reported', () => {
    const clash = [
      { gatewayId: 'desk', name: 'Desk' },
      { gatewayId: 'dusk', name: 'desk' },
    ]
    const rows = meshListRows([atlas, pip], [HOST], { mac: { gatewayId: 'mac-gw', pairs: clash, rows: [] } })
    const groups = groupRows(rows, DEFAULT_VIEW_CONFIG)
    expect(groups.map((g) => g.rows.map((r) => [r.info.id, r.leadGateway]))).toEqual([[['s-atlas', undefined]], [['s-pip', 'Desk (desk)']]])
    const unpaired = meshListRows([pip], [HOST], { mac: { pairs: [], rows: [] } })
    expect(unpaired[0]).toMatchObject({ leadGateway: 'desk' })
    expect(unpaired[0]).not.toHaveProperty('gatewayId')
    const named = { ...pip, info: { ...pip.info, agent: { ...pip.info.agent!, leadGateway: 'Desk' } } }
    expect(meshListRows([named], [HOST], { mac: { pairs: [], rows: [] } })[0]).toMatchObject({ leadGateway: 'Desk' })
    expect(meshListRows([named], [HOST], {})[0]).toMatchObject({ leadGateway: 'Desk' })
    expect(meshListRows([named], [HOST], { mac: { pairs: [{ gatewayId: 'desk', name: 'Studio' }], rows: [] } })[0]).toMatchObject({
      leadGateway: 'Studio',
    })
    expect(meshSessionRows([{ ...vera, online: false, unpaired: true }], HOST)[0]!.remote).toEqual({
      gateway: 'Desk',
      online: false,
      unpaired: true,
    })
  })

  it('resolves a lead on a gateway the client lists to the row it holds', () => {
    const lead = row({
      hostId: 'desk-host',
      hostName: 'Desk',
      gatewayId: 'desk',
      info: info({ id: 's-orbit', cwd: '/srv/far', agent: { id: 'a-orbit', name: 'Orbit', leads: true } }),
    })
    const groups = groupRows([lead, { ...pip, gatewayId: 'mac-gw' }], DEFAULT_VIEW_CONFIG)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.rows[0]).toMatchObject({ hostId: 'desk-host', info: { id: 's-orbit' } })
    expect(groups[0]!.rows[0]!.members?.map((r) => r.info.id)).toEqual(['s-pip'])
  })
})
