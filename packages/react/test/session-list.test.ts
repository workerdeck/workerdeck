import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VIEW_CONFIG,
  UNGROUPED_KEY,
  relayHostsOf,
  addCustomGroup,
  adaptersOf,
  clearFilters,
  displayedTasks,
  facetFilterCount,
  filterRows,
  groupRows,
  hasFacetFilter,
  inScope,
  isTeamExpanded,
  moveCustomGroup,
  moveToCustomGroup,
  normalizeViewConfig,
  projectKey,
  projectLabel,
  projectName,
  projectSubpath,
  projectsOf,
  promotedShells,
  removeCustomGroup,
  scopeActive,
  sessionKey,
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
  isGroupCollapsed,
  toggleGroupCollapsed,
  toggleStepsExpanded,
  expandedStepsOf,
  moveGroup,
  orderGroups,
  resetGroupOrder,
  visibleShells,
  splitArchived,
} from '@workerdeck/protocol'
import type { SessionInfo, SessionRow, ShellInfo, SubagentInfo, ViewConfig, WorkspaceScope } from '@workerdeck/protocol'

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
    expect(sessionState(info({ status: 'parked' }))).toBe('idle')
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
  const attention = row({
    info: info({ id: 'x', title: 'Zebra', status: 'awaiting_approval', lastActivityAt: 5 }),
  })
  const idle = row({ info: info({ id: 'y', title: 'Apple', lastActivityAt: 9 }) })

  it('orders groups by facet rank even when rows sort by name', () => {
    const groups = groupRows([idle, attention], config({ groupBy: 'state', sortBy: 'name' }))
    expect(groups.map((g) => g.key)).toEqual(['attention', 'idle'])
  })

  it('falls back to recency as the universal tiebreak', () => {
    const same = [
      row({ info: info({ id: 'old', title: 'Same', lastActivityAt: 1 }) }),
      row({ info: info({ id: 'new', title: 'Same', lastActivityAt: 2 }) }),
    ]
    const [group] = groupRows(same, config({ groupBy: 'none', sortBy: 'name' }))
    expect(group?.rows.map((r) => r.info.id)).toEqual(['new', 'old'])
  })

  it('returns no groups at all for an empty list', () => {
    expect(groupRows([], config({ groupBy: 'none' }))).toEqual([])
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
    const next = clearFilters(config({ search: 'x', states: ['idle'], groupBy: 'custom', sortBy: 'name' }))
    expect(hasFacetFilter(next)).toBe(false)
    expect(next.scoped).toBe(false)
    expect(next.groupBy).toBe('custom')
    expect(next.sortBy).toBe('name')
  })

  it('does not count scope as a facet filter', () => {
    expect(hasFacetFilter(config({ scoped: true }))).toBe(false)
  })

  it('keeps what the reader folded, which is layout too', () => {
    const next = clearFilters(config({ search: 'x', expandedTeams: ['mac:A'], collapsedGroups: ['custom:g'], earlierOpen: true }))
    expect(next.expandedTeams).toEqual(['mac:A'])
    expect(next.collapsedGroups).toEqual(['custom:g'])
    expect(next.earlierOpen).toBe(true)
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
    expect(projectKey(declaredUi)).toBe(projectKey(declaredWeb))
    expect(projectKey(declaredUi)).not.toBe(projectKey(remoteTwin))
    expect(projectKey(undeclared)).toBe('mac:/work/alpha')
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
    expect(projectKey(coded)).toBe(projectKey(declaredUi))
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
    expect(projectSubpath(row({ info: info({ id: 'w1', cwd: '/wt/deck/feat/packages/ui', project, worktree: linked }) }))).toBe('packages/ui')
    expect(projectSubpath(row({ info: info({ id: 'w2', cwd: '/wt/deck/feat', project, worktree: linked }) }))).toBeUndefined()
    const nested = { name: 'App', root: '/work/deck/app' }
    expect(projectSubpath(row({ info: info({ id: 'w3', cwd: '/wt/deck/feat/app/src', project: nested, worktree: linked }) }))).toBe('src')
    const primary = { ...linked, root: '/work/deck', primary: true }
    expect(projectSubpath(row({ info: info({ id: 'w4', cwd: '/work/deck/packages/web', project, worktree: primary }) }))).toBe('packages/web')
  })

  it('does not mistake a sibling directory for a child of the project', () => {
    expect(projectSubpath(row({ info: info({ id: 's1', cwd: '/work/deck-two/pkg', project }) }))).toBeUndefined()
  })

  it('offers one filter entry per project, keyed by root and labelled by name', () => {
    const options = projectsOf([declaredUi, declaredWeb, undeclared, remoteTwin, nowhere])
    expect(options).toEqual([
      { key: projectKey(undeclared), label: 'alpha' },
      { key: projectKey(nowhere), label: 'No project' },
      { key: projectKey(declaredUi), label: 'WorkerDeck' },
      { key: projectKey(remoteTwin), label: 'WorkerDeck' },
    ])
  })

  it('groups declared and undeclared rows side by side, alphabetically by label', () => {
    const groups = groupRows([undeclared, declaredUi, declaredWeb], config({ groupBy: 'project', sortBy: 'recent' }))
    expect(groups.map((g) => g.label)).toEqual(['alpha', 'WorkerDeck'])
    expect(groups[1]?.rows.map((r) => r.info.id)).toEqual(['p1', 'p2'])
  })

  it('names the gateway on project groups once there is more than one', () => {
    const both = groupRows([declaredUi, remoteTwin], config({ groupBy: 'project' }))
    expect(both.map((g) => g.label)).toEqual(['Mac mini WorkerDeck', 'Pi WorkerDeck'])
    expect(both[0]).toMatchObject({ gateway: 'Mac mini', project: 'WorkerDeck' })
    expect(groupRows([declaredUi], config({ groupBy: 'project' }))[0]?.gateway).toBeUndefined()
    expect(groupRows([declaredUi], config({ groupBy: 'project' }))[0]?.label).toBe('WorkerDeck')
    expect(groupRows([declaredUi], config({ groupBy: 'project' }), { gatewayCount: 2 })[0]?.label).toBe('Mac mini WorkerDeck')
  })

  it('carries where a session started from a project heading runs', () => {
    const [group] = groupRows([declaredUi], config({ groupBy: 'project' }))
    expect(group).toMatchObject({ hostId: 'mac', cwd: '/work/deck' })
    expect(groupRows([undeclared], config({ groupBy: 'project' }))[0]).toMatchObject({ hostId: 'mac', cwd: '/work/alpha' })
    expect(groupRows([nowhere], config({ groupBy: 'project' }))[0]?.cwd).toBeUndefined()
  })

  it('filters by project key, and a config predating the field filters nothing', () => {
    const rows = [declaredUi, undeclared]
    const filtered = filterRows(rows, config({ scoped: false, projects: [projectKey(declaredUi)] }))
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

describe('promotedShells', () => {
  it('keeps a running shell hidden until the debounce elapses', () => {
    const running = shell({ status: 'running', startedAt: 1000 })
    expect(promotedShells(info({ shells: [running] }), 1000 + 2999)).toEqual([])
    expect(promotedShells(info({ shells: [running] }), 1000 + 3000)).toEqual([running])
  })

  it('vanishes a zero exit immediately, even long after it ran', () => {
    const clean = shell({ status: 'exited', startedAt: 0, endedAt: 10_000, exitCode: 0 })
    expect(promotedShells(info({ shells: [clean] }), 10_000)).toEqual([])
    expect(promotedShells(info({ shells: [clean] }), 10_001)).toEqual([])
  })

  it('lingers a non-zero exit for SHELL_LINGER_MS, then drops it', () => {
    const failed = shell({ status: 'exited', startedAt: 0, endedAt: 3000, exitCode: 1 })
    expect(promotedShells(info({ shells: [failed] }), 3000)).toEqual([failed])
    expect(promotedShells(info({ shells: [failed] }), 3000 + 60_000 - 1)).toEqual([failed])
    expect(promotedShells(info({ shells: [failed] }), 3000 + 60_000)).toEqual([])
  })

  // A killed shell and one reconciled from a restart report no exit code at all, and the linger is for a failure the
  // operator has not been told about yet. Both of these they already know.
  it('does not linger a killed shell, which has no exit code', () => {
    const killed = shell({ status: 'exited', startedAt: 0, endedAt: 3000, endReason: 'killed' })
    expect(promotedShells(info({ shells: [killed] }), 3000)).toEqual([])
    expect(promotedShells(info({ shells: [killed] }), 3001)).toEqual([])
  })

  it('does not linger a shell reconciled from a gateway restart', () => {
    const stale = shell({ status: 'exited', startedAt: 0, endedAt: 3000, endReason: 'server_restarted' })
    expect(promotedShells(info({ shells: [stale] }), 3000)).toEqual([])
  })
})

describe('normalizeViewConfig', () => {
  it('reads a grouping it does not know as the default', () => {
    expect(normalizeViewConfig({ groupBy: 'gateway' as never }).groupBy).toBe(DEFAULT_VIEW_CONFIG.groupBy)
    expect(normalizeViewConfig({ groupBy: 'bogus' as never }).groupBy).toBe(DEFAULT_VIEW_CONFIG.groupBy)
    expect(normalizeViewConfig(undefined)).toEqual(DEFAULT_VIEW_CONFIG)
  })
})

describe('custom groups', () => {
  const a = row({ info: info({ id: 'a', lastActivityAt: 3 }) })
  const b = row({ info: info({ id: 'b', lastActivityAt: 2 }) })
  const c = row({ hostId: 'pi', hostName: 'Pi', info: info({ id: 'a', lastActivityAt: 1 }) })
  const groups = [
    { id: 'g1', name: 'Review', members: [sessionKey(b), sessionKey(c)] },
    { id: 'g2', name: 'Empty', members: [] },
  ]

  it('draws groups in stored order, members in member order, the rest ungrouped by the sort', () => {
    const out = groupRows([a, b, c], config({ groupBy: 'custom', customGroups: groups }))
    expect(out.map((g) => g.key)).toEqual(['custom:g1', 'custom:g2', UNGROUPED_KEY])
    expect(out[0]?.rows).toEqual([b, c])
    expect(out[1]?.rows).toEqual([])
    expect(out[2]?.rows).toEqual([a])
  })

  it('keys members per gateway, since session ids are unique only per gateway', () => {
    expect(sessionKey(a)).not.toBe(sessionKey(c))
  })

  it('omits the ungrouped bucket when every session is placed, and ignores members that are gone', () => {
    const out = groupRows([b], config({ groupBy: 'custom', customGroups: groups }))
    expect(out.map((g) => g.key)).toEqual(['custom:g1', 'custom:g2'])
    expect(out[0]?.rows).toEqual([b])
  })

  it('moves a session between groups, above a member or at the end, and out to ungrouped', () => {
    const into = moveToCustomGroup(groups, sessionKey(a), 'g1', sessionKey(c))
    expect(into[0]?.members).toEqual([sessionKey(b), sessionKey(a), sessionKey(c)])
    const across = moveToCustomGroup(into, sessionKey(a), 'g2')
    expect(across[0]?.members).toEqual([sessionKey(b), sessionKey(c)])
    expect(across[1]?.members).toEqual([sessionKey(a)])
    expect(moveToCustomGroup(across, sessionKey(a), undefined).every((g) => !g.members.includes(sessionKey(a)))).toBe(true)
  })

  it('adds, reorders and removes groups', () => {
    const added = addCustomGroup(groups, 'Later', 'g3')
    expect(added.map((g) => g.id)).toEqual(['g1', 'g2', 'g3'])
    expect(moveCustomGroup(added, 'g3', 'g1').map((g) => g.id)).toEqual(['g3', 'g1', 'g2'])
    expect(moveCustomGroup(added, 'g1', undefined).map((g) => g.id)).toEqual(['g2', 'g3', 'g1'])
    expect(removeCustomGroup(added, 'g2').map((g) => g.id)).toEqual(['g1', 'g3'])
  })

  it('survives clearFilters', () => {
    expect(clearFilters(config({ groupBy: 'custom', customGroups: groups, search: 'x' })).customGroups).toBe(groups)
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
    const [group] = groupRows(all, { ...DEFAULT_VIEW_CONFIG, groupBy: 'none' })
    expect(group!.rows.map((r) => r.info.id)).toEqual(['s-lead', 's-solo'])
    expect(group!.rows[0]!.members?.map((r) => r.info.id)).toEqual(['s-juno', 's-pip'])
  })

  it('places a team by its most urgent state', () => {
    const groups = groupRows(all, { ...DEFAULT_VIEW_CONFIG, groupBy: 'state' })
    expect(groups[0]!.key).toBe('attention')
    expect(groups[0]!.rows.map((r) => r.info.id)).toEqual(['s-lead'])
    expect(groups[0]!.rows[0]!.teamState).toBe('attention')
  })

  it('keeps the lead as a dimmed context row when a filter matches only a member', () => {
    const working = { ...DEFAULT_VIEW_CONFIG, groupBy: 'none' as const, states: ['working' as const] }
    const [group] = groupRows(filterRows(all, working), working, { all })
    expect(group!.rows).toHaveLength(1)
    expect(group!.rows[0]).toMatchObject({ context: true, info: { id: 's-lead' } })
    expect(group!.rows[0]!.members?.map((r) => r.info.id)).toEqual(['s-juno'])
  })

  it('leaves a member top-level when its lead is not in the list at all', () => {
    const [group] = groupRows([pip, solo], { ...DEFAULT_VIEW_CONFIG, groupBy: 'none' })
    expect(group!.rows.map((r) => r.info.id).sort()).toEqual(['s-pip', 's-solo'])
  })

  it('draws a member on another gateway under its lead when that gateway is configured, top-level otherwise', () => {
    const remote = {
      ...agentRow('s-win', { id: 'W', name: 'MagWin', lead: 'sw-mac:A', leadGateway: 'sw-mac', team: 'Atlas' }),
      hostId: 'win',
    }
    const rows = [lead, remote]
    const relayHosts = relayHostsOf({ mac: { gateway: 'sw-mac', online: true, features: ['teams'] }, win: undefined })
    const [joined] = groupRows(rows, { ...DEFAULT_VIEW_CONFIG, groupBy: 'none' }, { relayHosts })
    expect(joined!.rows.map((r) => r.info.id)).toEqual(['s-lead'])
    expect(joined!.rows[0]!.members?.map((r) => `${r.hostId}:${r.info.id}`)).toEqual(['win:s-win'])
    const [apart] = groupRows(rows, { ...DEFAULT_VIEW_CONFIG, groupBy: 'none' })
    expect(apart!.rows.map((r) => r.info.id).sort()).toEqual(['s-lead', 's-win'])
  })

  it('folds ended one-off sessions into a trailing Earlier group, except under state and custom grouping', () => {
    const groups = groupRows(all, { ...DEFAULT_VIEW_CONFIG, groupBy: 'project' })
    expect(groups.at(-1)).toMatchObject({ key: 'earlier', earlier: true })
    expect(groups.at(-1)!.rows.map((r) => r.info.id)).toEqual(['s-old'])
    expect(groupRows(all, { ...DEFAULT_VIEW_CONFIG, groupBy: 'state' }).some((g) => g.earlier)).toBe(false)
  })

  it('toggles expansion per team key and sums the members for the summary', () => {
    const [group] = groupRows(all, { ...DEFAULT_VIEW_CONFIG, groupBy: 'none' })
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

  it('shows only members that need a person in Auto; working and unread members sit in the tray', () => {
    const view = teamView(lead, DEFAULT_VIEW_CONFIG, undefined)
    expect(view.expanded).toBe(false)
    expect(ids(view.shown)).toEqual(['s-asks', 's-failed', 's-blocked'])
    expect(ids(view.tray)).toEqual(['s-busy', 's-unread', 's-quiet', 's-gone'])
  })

  it('keeps the selected member in the list', () => {
    const view = teamView(lead, DEFAULT_VIEW_CONFIG, 'mac:s-quiet')
    expect(ids(view.tray)).toEqual(['s-busy', 's-unread', 's-gone'])
  })

  it('shows every member when expanded or under a filter', () => {
    const expanded = teamView(lead, toggleTeamExpanded(DEFAULT_VIEW_CONFIG, lead), undefined)
    expect(expanded).toMatchObject({ expanded: true, tray: [] })
    expect(expanded.shown).toHaveLength(7)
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

  it('drives the Needs attention filter and the state group, and keeps a failed one-off out of Earlier', () => {
    const rows = [failed, blocked, plain]
    expect(filterRows(rows, config({ states: ['attention'] })).map((r) => r.info.id)).toEqual([failed.info.id, blocked.info.id])
    const groups = groupRows(rows, { ...DEFAULT_VIEW_CONFIG, groupBy: 'state' })
    expect(groups.find((g) => g.key === 'attention')!.rows).toHaveLength(2)
    expect(groupRows(rows, { ...DEFAULT_VIEW_CONFIG, groupBy: 'project' }).some((g) => g.earlier)).toBe(false)
  })
})

describe('custom group collapse', () => {
  it('toggles per group key and sums every session, members included, for the folded header', () => {
    const lead = row({ state: 'working', unseen: 2, members: [row({ state: 'attention' }), row({ state: 'working', unseen: 1 })] })
    const group = { key: 'custom:g1', rows: [lead, row({ state: 'idle' })] }
    const folded = toggleGroupCollapsed(DEFAULT_VIEW_CONFIG, group)
    expect(folded.collapsedGroups).toEqual(['custom:g1'])
    expect(isGroupCollapsed(folded, group)).toBe(true)
    expect(isGroupCollapsed(folded, { key: 'custom:ungrouped' })).toBe(false)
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

describe('facet group order', () => {
  const g = (key: string, earlier = false) => ({ key, rows: [], ...(earlier ? { earlier: true as const } : {}) })
  const byState: ViewConfig = { ...DEFAULT_VIEW_CONFIG, groupBy: 'state' }
  const keys = (groups: { key: string }[]) => groups.map((group) => group.key)

  it('keeps the ranked order until the operator moves a group, and keeps Earlier last', () => {
    const ranked = [g('attention'), g('working'), g('idle'), g('earlier', true)]
    expect(keys(orderGroups(ranked, byState))).toEqual(['attention', 'working', 'idle', 'earlier'])
    const down = moveGroup(byState, ranked, 'attention', 'idle')
    expect(down.groupOrder?.state).toEqual(['working', 'idle', 'attention'])
    expect(keys(orderGroups(ranked, down))).toEqual(['working', 'idle', 'attention', 'earlier'])
    const up = moveGroup(down, orderGroups(ranked, down), 'attention', 'working')
    expect(up.groupOrder?.state).toEqual(['attention', 'working', 'idle'])
  })

  it('slots a group the stored order never named after its ranked predecessor', () => {
    const config = { ...byState, groupOrder: { state: ['idle', 'attention'] } }
    expect(keys(orderGroups([g('attention'), g('working'), g('idle')], config))).toEqual(['idle', 'attention', 'working'])
    expect(keys(orderGroups([g('ended'), g('idle')], config))).toEqual(['ended', 'idle'])
  })

  it('stores one order per grouping, keeps hidden keys, and resets only the current one', () => {
    const config: ViewConfig = { ...byState, groupOrder: { state: ['idle', 'ended', 'working'], adapter: ['codex', 'claude'] } }
    const moved = moveGroup(config, [g('idle'), g('working')], 'working', 'idle')
    expect(moved.groupOrder).toEqual({ state: ['working', 'idle', 'ended'], adapter: ['codex', 'claude'] })
    expect(resetGroupOrder(moved).groupOrder).toEqual({ adapter: ['codex', 'claude'] })
    expect(moveGroup({ ...moved, groupBy: 'custom' }, [g('a'), g('b')], 'a', 'b')).toEqual({ ...moved, groupBy: 'custom' })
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
  const agentRow = (id: string, agent: Record<string, unknown>, hostId = 'mac') =>
    row({ hostId, info: info({ id, agent: { id, name: id.toUpperCase(), ...agent } as SessionInfo['agent'] }) })

  it('moves an archived lead and its members on the same gateway, and nothing else', () => {
    const rows = [
      agentRow('lead', { archived: true, leads: true }),
      agentRow('member', { lead: 'lead', team: 'LEAD' }),
      agentRow('remote', { lead: 'lead', leadGateway: 'box', team: 'LEAD' }),
      agentRow('other', {}, 'pi'),
      agentRow('solo', {}),
      row({ info: info({ id: 'plain' }) }),
    ]
    const { active, archived } = splitArchived(rows)
    expect(archived.map((r) => r.info.id)).toEqual(['lead', 'member'])
    expect(active.map((r) => r.info.id)).toEqual(['remote', 'other', 'solo', 'plain'])
  })

  it('does not follow a lead of the same id on another gateway', () => {
    const rows = [agentRow('lead', { archived: true }), agentRow('member', { lead: 'lead' }, 'pi')]
    expect(splitArchived(rows).active.map((r) => r.info.id)).toEqual(['member'])
  })
})
