import { DEFAULT_VIEW_CONFIG, ENGINE_CAPABILITIES, sessionState, teamState, unseenCount } from '@workerdeck/protocol'
import type {
  AgentInfo,
  HostProject,
  AgentRef,
  ModelOption,
  ProfileUsage,
  SessionGoal,
  SessionInfo,
  SessionRow,
  ShellInfo,
  SubagentInfo,
  ViewConfig,
  Watermark,
} from '@workerdeck/protocol'

export type VmCase = { module: string; name: string; fn: string; calls: unknown[][] }

const T0 = 1_760_000_000_000

const GOAL: SessionGoal = { text: 'Ship the port', state: 'active', setAt: T0, setBy: { kind: 'human' } }

const ada = { key: 'p1', name: 'Ada', hue: 32 }
const bo = { key: 'p2', name: 'Bo', hue: 128.5, picture: 'r1' }
const cy = { key: 'p3', name: 'Cy', hue: 250 }
const di = { key: 'p4', name: 'Di', hue: 355 }
const ed = { key: 'p5', name: 'Ed', hue: 0 }
const fy = { key: 'p6', name: 'Fy', hue: 200 }

function info(id: string, over: Partial<SessionInfo> = {}): SessionInfo {
  return { id, status: 'idle', cwd: '/work/alpha', createdAt: T0, lastSeq: 0, pendingPermissionCount: 0, ...over }
}

function row(hostId: string, inf: SessionInfo, over: Partial<SessionRow> = {}): SessionRow {
  const hosts: Record<string, [string, boolean]> = { mac: ['Mac mini', true], box: ['Build Box', false], pi: ['pibo', false] }
  const [hostName, local] = hosts[hostId] ?? [hostId, false]
  const mark = { itemCount: 0, activity: 0, prose: 2, turns: 0, seenAt: T0 }
  return {
    hostId,
    hostName,
    local,
    adapter: inf.engine ?? 'claude',
    state: sessionState(inf),
    info: inf,
    unseen: unseenCount(mark, inf),
    ...over,
  }
}

function sub(toolUseId: string, over: Partial<SubagentInfo> = {}): SubagentInfo {
  return { toolUseId, status: 'running', startedAt: T0, toolCount: 0, ...over }
}

function shell(id: string, over: Partial<ShellInfo> = {}): ShellInfo {
  return {
    id,
    sessionId: 's-shells',
    ordinal: 1,
    command: 'npm run dev',
    label: 'dev',
    cwd: '/work/alpha',
    owner: 'agent',
    status: 'running',
    startedAt: T0,
    bytes: 120,
    cols: 80,
    rows: 24,
    ...over,
  }
}

const WD = { name: 'WorkerDeck', root: '/work/workerdeck', shortcode: 'WD' }
const API = { name: 'api', root: '/work/api' }
const LINKED = { root: '/wt/workerdeck/feat', main: '/work/workerdeck', name: 'feat', primary: false, branch: 'wd/feat' }

const lead: AgentRef = { id: 'ag-lead', name: 'WD-Lead', leads: true }

const SHELLS = [
  shell('sh-fresh', { startedAt: T0 + 9_000 }),
  shell('sh-dev', { startedAt: T0 }),
  shell('sh-ok', { status: 'exited', startedAt: T0, endedAt: T0 + 5_000, exitCode: 0, endReason: 'exit' }),
  shell('sh-fail', { status: 'exited', startedAt: T0, endedAt: T0 + 5_000, exitCode: 1, endReason: 'exit' }),
  shell('sh-quick-fail', { status: 'exited', startedAt: T0, endedAt: T0 + 500, exitCode: 2, endReason: 'exit' }),
  shell('sh-killed', { status: 'exited', startedAt: T0, endedAt: T0 + 5_000, endReason: 'killed', signal: 15 }),
  shell('sh-restart', { status: 'exited', startedAt: T0, endedAt: T0 + 5_000, endReason: 'server_restarted' }),
]

const ROWS: SessionRow[] = [
  row(
    'mac',
    info('s-lead-0001', {
      title: 'WD-Lead',
      cwd: '/work/workerdeck',
      project: WD,
      agent: lead,
      lastActivityAt: T0 + 5_000,
      proseCount: 12,
      numTurns: 4,
      model: 'opus',
      effort: null,
      permissionMode: 'default',
      statusLabel: { text: 'Reviewing the port', emoji: '🦀', setAt: T0 + 4_000 },
      contextUsage: { totalTokens: 52_000, maxTokens: 200_000, percentage: 26 },
      usageByModel: { 'claude-opus-5-5': { input: 1200, output: 800, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 40_000 } },
    }),
  ),
  row(
    'mac',
    info('s-review-02', {
      title: 'WD-Review',
      status: 'running',
      cwd: '/work/workerdeck/packages/ui',
      project: WD,
      agent: { id: 'ag-review', name: 'WD-Review', lead: 'ag-lead', team: 'WD-Lead', order: 2 },
      lastActivityAt: T0 + 7_000,
      createdAt: T0 + 100,
      engine: 'codex',
      proseCount: 3,
    }),
  ),
  row(
    'mac',
    info('s-art-0003', {
      title: 'WD-Art',
      cwd: '/work/workerdeck',
      project: WD,
      pendingPermissionCount: 1,
      agent: { id: 'ag-art', name: 'WD-Art', lead: 'ag-lead', team: 'WD-Lead', order: 1 },
      lastActivityAt: T0 + 1_000,
      createdAt: T0 + 200,
    }),
  ),
  row('mac', info('s-solo-0004', { title: 'Fix login bug', status: 'closed', cwd: '/work/api', project: API, lastActivityAt: T0 + 9_000 })),
  row('mac', info('job12345abcdef', { status: 'failed', cwd: '/work/api/', meta: { jobId: 'job-7', attempt: 2 }, lastActivityAt: T0 + 2_000 })),
  row(
    'mac',
    info('s-codex-0006', {
      title: 'api refactor',
      engine: 'codex',
      cwd: '/work/api/src',
      project: API,
      subagents: [
        sub('tu-1', { agentType: 'Explore', description: 'find the auth check', toolCount: 4 }),
        sub('tu-2', { status: 'done', description: 'write tests', toolCount: 2 }),
      ],
      lastActivityAt: T0 + 3_000,
      proseCount: 2,
    }),
  ),
  row(
    'box',
    info('s-remote-07', {
      title: 'AC-MagWin',
      cwd: '/srv/magwin',
      agent: { id: 'ag-magwin', name: 'AC-MagWin', lead: 'mini:ag-lead', team: 'WD-Lead', order: 3 },
      lastActivityAt: T0 + 6_000,
    }),
  ),
  row('box', info('s-windows-8', { title: 'Ápi check', cwd: 'C:\\work\\api\\', lastActivityAt: T0 + 6_000 })),
  row('mac', info('s-shells-09', { title: 'dev server', shells: SHELLS, shellAgentWrite: 'gated', lastActivityAt: T0 + 4_000 })),
  row('pi', info('s-provider-10', { title: 'sandbox chat', cwd: '', engine: 'provider', status: 'starting', createdAt: T0 + 50 })),
  row(
    'mac',
    info('s-solo-agent', {
      title: 'Solo agent',
      cwd: '/work/alpha',
      agent: { id: 'ag-solo', name: 'Solo', conversation: 2 },
      engineAsleep: true,
      lastActivityAt: T0 + 4_000,
    }),
  ),
  row(
    'mac',
    info('s-orphan-12', {
      title: 'orphan member',
      cwd: '/work/beta',
      status: 'awaiting_approval',
      agent: { id: 'ag-orphan', name: 'Orphan', lead: 'ag-gone', order: 1 },
      lastActivityAt: T0 + 4_000,
    }),
  ),
  row('mac', info('s-ended-agent', { title: '_underscored', status: 'closed', agent: { id: 'ag-old', name: 'Old' }, lastActivityAt: T0 + 100 })),
]

const BY_ID = new Map(ROWS.map((r) => [r.info.id, r]))
function pick(...ids: string[]): SessionRow[] {
  return ids.map((id) => BY_ID.get(id)!)
}

function quiet(id: string, order: number, over: Partial<SessionInfo> = {}, unseen = 0): SessionRow {
  const agent = { id: `ag-${id}`, name: id, lead: 'ag-lead', team: 'WD-Lead', order }
  return { ...row('mac', info(id, { title: id, agent, lastActivityAt: T0, ...over })), unseen }
}

// A lead with every kind of member: working, approval, unread, failed, blocked, and two quiet ones. Auto draws only the
// approval, failed and blocked ones.
const TEAM: SessionRow = {
  ...BY_ID.get('s-lead-0001')!,
  members: [
    BY_ID.get('s-art-0003')!,
    BY_ID.get('s-review-02')!,
    quiet('s-quiet-a', 3),
    quiet('s-unread', 4, {}, 2),
    quiet('s-failed', 5, { status: 'closed', failure: { message: 'engine exited', at: T0 } }),
    quiet('s-blocked', 6, { status: 'running', statusLabel: { text: 'Need the key', waitingOn: 'human', setAt: T0 } }),
    quiet('s-quiet-b', 7),
  ],
}

const STEPS = [
  { key: 'a1', fold: 'agent', state: 'running' },
  { key: 'a2', fold: 'agent', state: 'done' },
  { key: 't1', fold: 'task', state: 'pending' },
  { key: 'sh_1', fold: 'shell', state: 'running' },
  { key: 'sh_2', fold: 'shell', state: 'failed' },
  { key: 'b1', fold: 'bash', state: 'running' },
]

const GROUPS = [
  { key: 'mac:/work/api', label: 'api', rows: [] },
  { key: 'mac:/work/docs', label: 'docs', rows: [] },
  { key: 'mac:/work/web', label: 'web', rows: [] },
  { key: 'box:C:/work/api', label: 'api', rows: [] },
  { key: 'earlier', label: 'Earlier', rows: [], earlier: true },
]

function config(over: Partial<ViewConfig> = {}): ViewConfig {
  return { ...DEFAULT_VIEW_CONFIG, ...over }
}


function groupCases(): VmCase[] {
  const calls: unknown[][] = []
  const cases: VmCase[] = []
  for (const sortBy of ['recent', 'name', 'state'] as const) {
    calls.push([ROWS, config({ sortBy })])
  }
  cases.push({ module: 'session-list', name: 'group-matrix', fn: 'groupRows', calls })
  const filtered = pick('s-review-02', 's-remote-07', 's-orphan-12', 's-solo-0004')
  cases.push({
    module: 'session-list',
    name: 'group-teams',
    fn: 'groupRows',
    calls: [
      [ROWS, config()],
      [filtered, config(), { all: ROWS }],
      [filtered, config({ sortBy: 'state' }), { all: ROWS }],
      [filtered, config(), { all: ROWS, gatewayCount: 1 }],
      [pick('s-art-0003'), config({ sortBy: 'name' }), { all: ROWS }],
      [pick('s-lead-0001', 's-art-0003'), config(), { gatewayCount: 3 }],
      [[], config()],
    ],
  })
  cases.push({
    module: 'session-list',
    name: 'group-projects',
    fn: 'groupRows',
    calls: [
      [ROWS, config(), { all: ROWS, projects: PROJECTS }],
      [ROWS, config({ sortBy: 'name' }), { all: ROWS, projects: PROJECTS, gatewayCount: 1 }],
      [pick('s-solo-0004'), config(), { all: ROWS, projects: PROJECTS }],
      [[], config(), { projects: PROJECTS.slice(1, 2) }],
      [[], config(), { projects: PROJECTS }],
    ],
  })
  return cases
}

function project(hostId: string, entry: HostProject['entry']): HostProject {
  const names: Record<string, [string, boolean]> = { mac: ['Mac mini', true], box: ['Build Box', false], pi: ['pibo', false] }
  const [hostName, local] = names[hostId] ?? [hostId, false]
  return { hostId, hostName, local, entry }
}

const PROJECTS: HostProject[] = [
  project('mac', { name: 'WorkerDeck', root: '/work/workerdeck/', shortcode: 'WD' }),
  project('mac', { name: 'Empty', root: '/work/empty', icon: { type: 'glyph', name: 'rocket' } }),
  project('mac', { name: 'Zeta', root: '/work/zeta', shortcode: 'Z', archived: true }),
  project('box', { name: 'Solo', root: 'C:\\work\\solo' }),
  project('pi', { name: 'Gone', root: '/work/gone', missing: true }),
  project('mac', { name: 'api', root: '/work/api' }),
]

const PROJECT_FILTERS: VmCase[] = [
  {
    module: 'session-list',
    name: 'filter-projects',
    fn: 'filterProjects',
    calls: [
      [PROJECTS, config()],
      [PROJECTS, config({ search: ' EMP ' })],
      [PROJECTS, config({ search: 'wd' })],
      [PROJECTS, config({ states: ['working'] })],
      [PROJECTS, config({ adapters: ['codex'] })],
      [PROJECTS, config({ gateways: ['box'] })],
      [PROJECTS, config({ projects: ['mac:/work/empty'] })],
    ],
  },
  { module: 'session-list', name: 'host-project-refs', fn: 'hostProjectRef', calls: PROJECTS.map((p) => [p]) },
]

const SESSION_LIST: VmCase[] = [
  ...groupCases(),
  ...PROJECT_FILTERS,
  { module: 'session-list', name: 'session-state', fn: 'sessionState', calls: ROWS.map((r) => [r.info]) },
  {
    module: 'session-list',
    name: 'attention-of',
    fn: 'attentionOf',
    calls: [
      ...ROWS.map((r) => [r.info]),
      [info('a1', { status: 'idle', pendingPermissionCount: 2 })],
      [info('a2', { status: 'awaiting_approval', pendingPermissionCount: 0 })],
      [info('a3', { status: 'failed', failure: { message: 'engine exited', at: T0, conversation: 3 } })],
      [info('a4', { status: 'failed' })],
      [info('a5', { status: 'closed' })],
      [info('a6', { status: 'running', statusLabel: { text: 'Need the key', waitingOn: 'human', setAt: T0 } })],
      [info('q1', { openQuestions: 1 })],
      [info('q2', { openQuestions: 2, statusLabel: { text: 'Needs Input', waitingOn: 'human', setAt: T0 } })],
      [info('q3', { openQuestions: 1, failure: { message: 'stopped', at: T0 } })],
      [info('q4', { openQuestions: 0, statusLabel: { text: 'Needs Input', waitingOn: 'human', setAt: T0 } })],
      [info('a7', { status: 'idle', statusLabel: { text: 'Waiting on CI', setAt: T0 } })],
      [
        info('a8', {
          openQuestions: 2,
          status: 'awaiting_approval',
          pendingPermissionCount: 1,
          failure: { message: 'x', at: T0 },
          statusLabel: { text: 'stuck', waitingOn: 'human', setAt: T0 },
        }),
      ],
    ],
  },
  {
    module: 'session-list',
    name: 'session-state-edges',
    fn: 'sessionState',
    calls: [
      [info('a', { status: 'closed', subagents: [sub('x')] })],
      [info('b', { status: 'failed', pendingPermissionCount: 2 })],
      [info('d', { status: 'idle', subagents: [sub('x', { status: 'done' })] })],
      [info('e', { status: 'running', subagents: [sub('x')], pendingPermissionCount: 1 })],
    ],
  },
  {
    module: 'session-list',
    name: 'card-status',
    fn: 'cardStatus',
    calls: [
      ...ROWS.map((r) => [r.info]),
      [info('l1', { statusLabel: { text: 'Porting', emoji: '🦀', setAt: T0 }, title: 'x' })],
      [info('l2', { statusLabel: { text: '', emoji: '🦀', setAt: T0 }, title: '  Fix the list  ' })],
      [info('l3', { statusLabel: { text: 'Plain', emoji: '', setAt: T0 } })],
      [
        info('t1', {
          checklist: [
            { text: 'done', status: 'completed' },
            { text: '   ', status: 'in_progress' },
            { text: ' port badge ', status: 'in_progress' },
          ],
          title: 'title',
        }),
      ],
      [info('t2', { checklist: [{ text: 'next', status: 'pending' }], title: '   ' })],
      [info('s1', { status: 'starting' })],
      [info('s2', { status: 'running' })],
      [info('s3', { status: 'idle', engineAsleep: true })],
      [info('s4', { status: 'failed' })],
      [info('s5', { status: 'closed' })],
      [info('s6', { pendingPermissionCount: 1 })],
      [info('s7', { status: 'idle' }), 'working'],
      [info('g1', { goal: GOAL, title: 'title', checklist: [{ text: 'task', status: 'in_progress' }] })],
      [info('g2', { goal: GOAL, statusLabel: { text: 'Label wins', setAt: T0 } })],
      [info('g3', { goal: { ...GOAL, state: 'met' }, title: 'Back to the title' })],
      [info('g4', { goal: { ...GOAL, state: 'limited', limit: 'usage' } })],
      [info('g5', { goal: { ...GOAL, state: 'paused' } })],
    ],
  },
  { module: 'session-list', name: 'running-subagents', fn: 'runningSubagents', calls: ROWS.map((r) => [r.info]) },
  {
    module: 'session-list',
    name: 'subagent-labels',
    fn: 'subagentLabel',
    calls: [
      [sub('a', { agentType: 'Explore', description: 'find the auth check' })],
      [sub('b', { agentType: '  Plan  ' })],
      [sub('c', { description: ' write tests ' })],
      [sub('d', { agentType: '  ', description: '' })],
      [sub('e')],
    ],
  },
  {
    module: 'session-list',
    name: 'agent-records',
    fn: 'isAgentRecord',
    calls: [[sub('a', { agentType: 'Explore' })], [sub('b', { isAgent: true })], [sub('c', { agentType: '   ' })], [sub('d', { description: 'x' })]],
  },
  { module: 'session-list', name: 'session-keys', fn: 'sessionKey', calls: ROWS.slice(0, 4).map((r) => [r]) },
  {
    module: 'session-list',
    name: 'normalize-view-config',
    fn: 'normalizeViewConfig',
    calls: [
      [undefined],
      [{}],
      [{ sortBy: 'project' }],
      [{ sortBy: 'gateway' }],
      [{ sortBy: 'name', groupOrder: ['mac:/work/api', 'box:C:/work/api'] }],
      [{ groupOrder: { project: ['mac:/work/api'] } }],
      [{ groupOrder: ['mac:/work/api', 7] }],
      [{ collapsedGroups: ['mac:/work/api'], earlierOpen: true }],
      [{ search: 'api', gateways: ['mac'], states: ['working'], scoped: false, expandedTeams: ['mac:ag-x'] }],
      [{ sortBy: 'name', groupBy: 'project', customGroups: [{ id: 'g1' }] } as Partial<ViewConfig>],
    ],
  },
  { module: 'session-list', name: 'adapters', fn: 'adaptersOf', calls: [[ROWS], [[]]] },
  { module: 'session-list', name: 'projects', fn: 'projectsOf', calls: [[ROWS], [[]]] },
  { module: 'session-list', name: 'session-labels', fn: 'sessionLabel', calls: ROWS.map((r) => [r.info]) },
  { module: 'session-list', name: 'project-refs', fn: 'projectRefOf', calls: ROWS.map((r) => [r]) },
  { module: 'session-list', name: 'project-labels', fn: 'projectLabel', calls: ROWS.map((r) => [r]) },
  { module: 'session-list', name: 'project-names', fn: 'projectName', calls: ROWS.map((r) => [r]) },
  {
    module: 'session-list',
    name: 'project-subpaths',
    fn: 'projectSubpath',
    calls: [
      ...ROWS.map((r) => [r]),
      [row('mac', info('x', { cwd: '/work/workerdeck-2/src', project: WD }))],
      [row('mac', info('y', { cwd: '/work/workerdeck/', project: WD }))],
      [row('mac', info('z', { cwd: 'C:\\work\\workerdeck\\apps\\ios', project: { name: 'WD', root: 'C:/work/workerdeck/' } }))],
      [row('mac', info('w1', { cwd: '/wt/workerdeck/feat/packages/ui', project: WD, worktree: LINKED }))],
      [row('mac', info('w2', { cwd: '/wt/workerdeck/feat/', project: WD, worktree: LINKED }))],
      [row('mac', info('w3', { cwd: '/wt/workerdeck/feat/app/src', project: { name: 'App', root: '/work/workerdeck/app' }, worktree: LINKED }))],
      [row('mac', info('w4', { cwd: '/work/workerdeck/apps/ios', project: WD, worktree: { ...LINKED, root: '/work/workerdeck', primary: true } }))],
      [row('mac', info('w5', { cwd: '/elsewhere/src', project: { name: 'X', root: '/elsewhere' }, worktree: LINKED }))],
    ],
  },
  {
    module: 'session-list',
    name: 'visible-shells',
    fn: 'visibleShells',
    calls: [10_000, 12_000].map((at) => [BY_ID.get('s-shells-09')!.info, T0 + at]),
  },
  {
    module: 'session-list',
    name: 'filter-rows',
    fn: 'filterRows',
    calls: [
      [ROWS, config()],
      [ROWS, config({ search: '  WD  ' })],
      [ROWS, config({ search: 'build box' })],
      [ROWS, config({ search: 'codex' })],
      [ROWS, config({ search: 's-solo' })],
      [ROWS, config({ search: 'olo-0004' })],
      [ROWS, config({ search: 'orphan' })],
      [ROWS, config({ search: 'workerdeck' })],
      [ROWS, config({ gateways: ['mac'], adapters: ['codex'] })],
      [ROWS, config({ states: ['working', 'attention'] })],
      [ROWS, config({ projects: ['mac:/work/api'] })],
      [ROWS, config({ projects: undefined })],
    ],
  },
  {
    module: 'session-list',
    name: 'team-keys',
    fn: 'teamKey',
    calls: ROWS.map((r) => [r]),
  },
  {
    module: 'session-list',
    name: 'team-state',
    fn: 'teamState',
    calls: [[ROWS], [pick('s-lead-0001', 's-review-02')], [pick('s-solo-0004')], [[]]],
  },
  {
    module: 'session-list',
    name: 'team-expand',
    fn: 'toggleTeamExpanded',
    calls: [
      [config(), BY_ID.get('s-lead-0001')],
      [config({ expandedTeams: ['mac:ag-lead', 'box:ag-x'] }), BY_ID.get('s-lead-0001')],
      [config(), BY_ID.get('s-solo-0004')],
    ],
  },
  {
    module: 'session-list',
    name: 'team-expanded',
    fn: 'isTeamExpanded',
    calls: [
      [config({ expandedTeams: ['mac:ag-lead'] }), BY_ID.get('s-lead-0001')],
      [config(), BY_ID.get('s-lead-0001')],
      [config({ expandedTeams: ['mac:ag-lead'] }), BY_ID.get('s-solo-0004')],
    ],
  },
  {
    module: 'session-list',
    name: 'team-view',
    fn: 'teamView',
    calls: [
      [TEAM, config(), undefined],
      [TEAM, config(), 'mac:s-quiet-a'],
      [TEAM, config(), 'mac:s-failed'],
      [TEAM, config({ expandedTeams: ['mac:ag-lead'] }), undefined],
      [TEAM, config({ search: 'quiet' }), undefined],
      [TEAM, config({ pinnedMembers: ['mac:s-quiet-a'] }), undefined],
      [TEAM, config({ pinnedMembers: ['mac:s-quiet-a'], expandedTeams: ['mac:ag-lead'] }), undefined],
      [BY_ID.get('s-solo-0004'), config(), undefined],
    ],
  },
  {
    module: 'session-list',
    name: 'member-pin',
    fn: 'toggleMemberPinned',
    calls: [
      [config(), BY_ID.get('s-review-02')],
      [config({ pinnedMembers: ['mac:s-review-02', 'box:s-x'] }), BY_ID.get('s-review-02')],
    ],
  },
  {
    module: 'session-list',
    name: 'member-pinned',
    fn: 'isMemberPinned',
    calls: [
      [config({ pinnedMembers: ['mac:s-review-02'] }), BY_ID.get('s-review-02')],
      [config(), BY_ID.get('s-review-02')],
    ],
  },
  {
    module: 'session-list',
    name: 'group-collapse',
    fn: 'toggleGroupCollapsed',
    calls: [
      [config(), { key: 'mac:/work/api' }],
      [config({ collapsedGroups: ['mac:/work/api', 'mac:/work/web'] }), { key: 'mac:/work/api' }],
    ],
  },
  {
    module: 'session-list',
    name: 'group-collapsed',
    fn: 'isGroupCollapsed',
    calls: [
      [config({ collapsedGroups: ['mac:/work/api'] }), { key: 'mac:/work/api' }],
      [config(), { key: 'mac:/work/api' }],
    ],
  },
  {
    module: 'session-list',
    name: 'summaries',
    fn: 'groupSummary',
    calls: [[{ rows: ROWS }], [{ rows: [] }], [{ rows: [{ ...BY_ID.get('s-lead-0001')!, members: pick('s-review-02', 's-art-0003') }] }]],
  },
  {
    module: 'session-list',
    name: 'team-summaries',
    fn: 'teamSummary',
    calls: [[{ ...BY_ID.get('s-lead-0001')!, members: pick('s-review-02', 's-art-0003', 's-remote-07') }], [BY_ID.get('s-solo-0004')], [TEAM]],
  },
  {
    module: 'session-list',
    name: 'team-summary-text',
    fn: 'teamSummaryText',
    calls: [
      [TEAM],
      [{ ...BY_ID.get('s-lead-0001')!, members: pick('s-review-02') }],
      [{ ...BY_ID.get('s-lead-0001')!, members: pick('s-art-0003', 's-remote-07') }],
      [BY_ID.get('s-solo-0004')],
    ],
  },
  {
    module: 'session-list',
    name: 'attention-title',
    fn: 'attentionTitle',
    calls: [
      ['failed', info('t1', { failure: { message: 'engine exited', at: T0 } })],
      ['failed', info('t2', { failure: { message: '', at: T0 } })],
      ['question', info('q1', { openQuestions: 1 })],
      ['question', info('q2', { openQuestions: 3 })],
      ['blocked', info('t3', { statusLabel: { text: 'Need the key', waitingOn: 'human', setAt: T0 } })],
      ['blocked', info('t4')],
      ['approval', info('t5', { pendingPermissionCount: 1 })],
      ['approval', info('t6', { pendingPermissionCount: 3 })],
      ['approval', info('t7', { status: 'awaiting_approval' })],
    ],
  },
  {
    module: 'session-list',
    name: 'lead-fleet',
    fn: 'leadFleet',
    calls: [
      [BY_ID.get('s-lead-0001'), [...ROWS, ...TEAM.members!.slice(2)]],
      [
        BY_ID.get('s-lead-0001'),
        [
          quiet('s-start', 2, { status: 'closed', failure: { message: 'could not start', at: T0, conversation: 3, start: true } }),
          { ...quiet('s-other-host', 1, { pendingPermissionCount: 1 }), hostId: 'box' },
          quiet('s-both', 1, { pendingPermissionCount: 2, statusLabel: { text: 'Need the key', waitingOn: 'human', setAt: T0 } }),
        ],
      ],
      [TEAM.members![0], [...ROWS, ...TEAM.members!.slice(2)]],
      [BY_ID.get('s-solo-0004'), [...ROWS, ...TEAM.members!.slice(2)]],
    ],
  },
  {
    module: 'session-list',
    name: 'list-state',
    fn: 'listState',
    calls: [...ROWS.map((r) => [r]), ...TEAM.members!.map((r) => [r])],
  },
  {
    module: 'session-list',
    name: 'attention-groups',
    fn: 'groupRows',
    calls: [
      [TEAM.members!, config({ sortBy: 'state' })],
      [[TEAM], config({ sortBy: 'state' })],
    ],
  },
  {
    module: 'session-list',
    name: 'attention-filter',
    fn: 'filterRows',
    calls: [
      [TEAM.members!, config({ states: ['attention'] })],
      [[...TEAM.members!, ...ROWS], config({ states: ['ended'] })],
    ],
  },
  {
    module: 'session-list',
    name: 'folded-rows',
    fn: 'foldedRows',
    calls: [
      [{ rows: ROWS }],
      [{ rows: [] }],
      [{ rows: pick('s-solo-0004') }],
      [{ rows: [{ ...BY_ID.get('s-lead-0001')!, members: pick('s-review-02', 's-art-0003'), teamState: teamState(pick('s-review-02', 's-art-0003')) }] }],
    ],
  },
  {
    module: 'session-list',
    name: 'group-fold-summary',
    fn: 'groupFoldSummary',
    calls: [
      [{ rows: ROWS }],
      [{ rows: [] }],
      [{ rows: pick('s-solo-0004') }],
      [{ rows: [{ ...BY_ID.get('s-lead-0001')!, members: pick('s-review-02', 's-art-0003') }] }],
    ],
  },
  {
    module: 'session-list',
    name: 'step-chips',
    fn: 'stepChips',
    calls: [
      [STEPS, []],
      [STEPS, ['shell', 'agent']],
      [STEPS, [], 'sh_1'],
      [STEPS, ['shell'], 'sh_1'],
      [[{ key: 'b', fold: 'bash', state: 'done' }], []],
      [[], ['task']],
    ],
  },
  {
    module: 'session-list',
    name: 'expanded-steps',
    fn: 'expandedStepsScript',
    calls: [
      [config(), [['mac', 's1', 'shell'], ['mac', 's1', 'agent'], ['mac', 's2', 'task'], ['mac', 's1', 'shell'], ['mac', 's1', 'agent']]],
      [config({ expandedSteps: { 'mac:s1': ['bash'] } }), [['mac', 's1', 'bash']]],
    ],
  },
  {
    module: 'session-list',
    name: 'order-groups',
    fn: 'orderGroups',
    calls: [
      [GROUPS, config()],
      [GROUPS, config({ groupOrder: ['mac:/work/web', 'mac:/work/api'] })],
      [GROUPS, config({ groupOrder: ['box:C:/work/api', 'gone', 'mac:/work/docs'] })],
      [GROUPS, config({ groupOrder: [] })],
    ],
  },
  {
    module: 'session-list',
    name: 'place-group',
    fn: 'placeGroup',
    calls: [
      [config(), GROUPS, 'mac:/work/api', 'mac:/work/web'],
      [config(), GROUPS, 'box:C:/work/api', 'mac:/work/docs'],
      [config(), GROUPS, 'mac:/work/web', undefined],
      [config(), GROUPS, 'mac:/work/web', 'earlier'],
      [config(), GROUPS, 'earlier', 'mac:/work/web'],
      [config({ groupOrder: ['hidden-a', 'mac:/work/docs'] }), GROUPS, 'mac:/work/docs', 'box:C:/work/api'],
    ],
  },
  {
    module: 'session-list',
    name: 'reset-group-order',
    fn: 'resetGroupOrder',
    calls: [
      [config()],
      [config({ groupOrder: ['mac:/work/web'] })],
    ],
  },
  {
    module: 'session-list',
    name: 'subset-summary',
    fn: 'subsetSummary',
    calls: [
      [config(), undefined, 5, 5],
      [config({ search: 'x', gateways: ['mac'], states: ['idle'] }), undefined, 2, 9],
      [config({ scoped: false, adapters: ['codex'] }), undefined, 2, 9],
      [config({ projects: ['mac:/work/api'] }), undefined, 1, 9],
      [config({ search: '   ' }), undefined, 1, 9],
    ],
  },
  {
    module: 'session-list',
    name: 'filter-engagement',
    fn: 'filterEngagement',
    calls: [
      [config()],
      [config({ search: ' x ' })],
      [config({ gateways: ['mac'], projects: ['mac:/w'] })],
      [config({ scoped: true })],
    ],
  },
  {
    module: 'session-list',
    name: 'clear-filters',
    fn: 'clearFilters',
    calls: [
      [config()],
      [
        config({
          search: 'api',
          gateways: ['mac'],
          adapters: ['codex'],
          states: ['idle'],
          projects: ['mac:/work/api'],
          sortBy: 'name',
          expandedTeams: ['mac:ag-lead'],
          collapsedGroups: ['mac:/work/web'],
          earlierOpen: true,
          groupOrder: ['mac:/work/web', 'mac:/work/api'],
          openWorktrees: ['mac:/work/api'],
        }),
      ],
    ],
  },
]

function agentInfo(id: string, over: Partial<AgentInfo> = {}): AgentInfo {
  return { id, name: id.toUpperCase(), createdAt: T0, updatedAt: T0, config: {}, ...over }
}

const REFS: Record<string, AgentRef | undefined> = {
  none: undefined,
  lead: { id: 'L', name: 'Lead', leads: true },
  member: { id: 'M1', name: 'One', lead: 'L' },
  sibling: { id: 'M2', name: 'Two', lead: 'L' },
  stranger: { id: 'M3', name: 'Three', lead: 'X' },
  solo: { id: 'S', name: 'Solo' },
  soloOther: { id: 'S2', name: 'Solo two' },
}

function partyMatrix(): unknown[][] {
  const keys = Object.keys(REFS)
  return keys.flatMap((from) => keys.map((to) => [{ agent: REFS[from] }, { agent: REFS[to] }]))
}

const REF_PAIRS = Object.keys(REFS).flatMap((a) => Object.keys(REFS).map((b) => [REFS[a], REFS[b]]))

const AGENTS: VmCase[] = [
  { module: 'agents', name: 'team-reaches', fn: 'teamReaches', calls: REF_PAIRS },
  { module: 'agents', name: 'peer-ops', fn: 'peerOps', calls: partyMatrix() },
]

const USAGE = { input: 1_000_000, output: 200_000, cacheWrite5m: 50_000, cacheWrite1h: 10_000, cacheRead: 3_000_000 }

const BY_MODEL = {
  'claude-opus-5-5': USAGE,
  'claude-sonnet-4-5-20250929': { input: 12_345, output: 678, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 99_999, costBasis: 'list' as const },
  'mystery-model': { input: 500, output: 20, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, costBasis: 'unknown' as const },
  'us.anthropic.claude-haiku-4-5-20251001-v1:0': { input: 777, output: 333, cacheWrite5m: 11, cacheWrite1h: 0, cacheRead: 5, costBasis: 'managed' as const },
}

const PRICING: VmCase[] = [
  { module: 'pricing', name: 'default-table', fn: 'defaultPricing', calls: [[]] },
  {
    module: 'pricing',
    name: 'canonical-model',
    fn: 'canonicalModel',
    calls: [
      'claude-opus-4-7[1m]',
      'claude-sonnet-4-5-20250929',
      'claude-sonnet-4-5@20250929',
      'anthropic/claude-opus-4-6',
      'us.anthropic.claude-haiku-4-5-20251001-v1:0',
      'anthropic.claude-opus-4-5-v2:1',
      'eu.west.anthropic.anthropic.x',
      'Bedrock.Anthropic.Claude-Opus-5',
      'claude-opus-4-7-1m',
      'GPT-5.6-Sol',
      'openai/gpt-6-luna',
      'a[x[y]',
      'model]',
      '',
      'anthropic.',
      '9us.anthropic.claude',
    ].map((m) => [m]),
  },
  {
    module: 'pricing',
    name: 'rate-for',
    fn: 'rateFor',
    calls: [['claude-fable-5-1'], ['claude-opus-5-5[1m]'], ['gpt-5.2'], ['claude-haiku-5-5'], ['unknown-model'], [undefined], ['']],
  },
  {
    module: 'pricing',
    name: 'cost-of',
    fn: 'costOf',
    calls: [[USAGE, 'claude-opus-5-5'], [USAGE, 'gpt-6-sol'], [USAGE, 'nobody'], [{ ...USAGE, input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 }, 'nobody'], [USAGE, undefined]],
  },
  { module: 'pricing', name: 'cost-of-by-model', fn: 'costOfByModel', calls: [[BY_MODEL], [{}], [{ 'mystery-model': BY_MODEL['mystery-model'] }]] },
  {
    module: 'pricing',
    name: 'accumulation',
    fn: 'addTokenUsage',
    calls: [
      [USAGE, USAGE],
      [{ ...USAGE, costBasis: 'list' }, { ...USAGE, costBasis: 'unknown' }],
      [{ ...USAGE, costBasis: 'managed' }, USAGE],
    ],
  },
  { module: 'pricing', name: 'unknown-basis', fn: 'unknownBasisModels', calls: [[BY_MODEL]] },
  { module: 'pricing', name: 'worse-basis', fn: 'worseBasis', calls: [[undefined, 'list'], ['managed', undefined], ['list', 'unknown'], ['unknown', 'managed'], [undefined, undefined]] },
  {
    module: 'pricing',
    name: 'age',
    fn: 'pricingAge',
    calls: [
      [Date.parse('2026-10-08T12:00:00Z')],
      [Date.parse('2027-01-06T00:00:00Z')],
      [Date.parse('2027-01-07T00:00:00Z')],
      [Date.parse('2027-03-01T00:00:00Z'), '2026-02-28'],
      [Date.parse('2027-03-01T00:00:00Z'), 'not a date'],
      [Date.parse('2026-01-01T00:00:00Z'), '2026-10-08'],
    ],
  },
  {
    module: 'pricing',
    name: 'merge-pricing',
    fn: 'mergePricing',
    calls: [
      [{ 'claude-opus-5-5': { input: 1, output: 2, cacheWrite5m: 3, cacheWrite1h: 4, cacheRead: 0.5 } }],
      [{ 'anthropic/claude-sonnet-4-5-20250929': { input: 1, output: 2, cacheWrite5m: 3, cacheWrite1h: 4, cacheRead: 0 }, 'new/model[1m]': { input: 9, output: 9, cacheWrite5m: 9, cacheWrite1h: 9, cacheRead: 9 } }],
      [{ 'gpt-5': { input: 1, output: 2, cacheWrite5m: 3, cacheRead: 0 }, 'gpt-6-sol': { input: -1, output: 2, cacheWrite5m: 3, cacheWrite1h: 4, cacheRead: 0 }, '': USAGE, x: null }],
      [null],
      [[1, 2]],
    ],
  },
]

const PROFILE_USAGE: ProfileUsage = {
  seven_day_sonnet: { info: { status: 'allowed', utilization: 0.31, resetsAt: T0 + 86_400_000 }, updatedAt: T0 },
  five_hour: { info: { status: 'allowed', utilization: 0.72, rateLimitType: 'five_hour', resetsAt: T0 + 3_600_000 }, updatedAt: T0 - 1_000_000 },
  seven_day_opus: { info: { status: 'allowed_warning', utilization: 0.9 }, updatedAt: T0, inferredReset: true },
  seven_day: { info: { status: 'allowed', utilization: 0.44, isUsingOverage: false }, updatedAt: T0 },
  overage: { info: { status: 'rejected' }, updatedAt: T0 },
  'seven_day_oauth-apps': { info: { status: 'allowed', utilization: 0 }, updatedAt: T0 },
}

const RESET_ONLY: ProfileUsage = {
  seven_day: { info: { status: 'unknown', resetsAt: T0 / 1000 + 3600 }, updatedAt: T0 },
  seven_day_fable: { info: { status: 'rejected' }, updatedAt: T0 },
}

const USAGE_CASES: VmCase[] = [
  {
    module: 'usage',
    name: 'merge',
    fn: 'mergeUsage',
    calls: [
      [{ rateLimits: { five_hour: { status: 'allowed', utilization: 0.1 }, seven_day: { status: 'allowed', utilization: 0.2 } }, updatedAt: T0 + 5 }, PROFILE_USAGE],
      [{ rateLimits: { five_hour: { status: 'allowed', utilization: 0.1 } } }, undefined],
      [{}, PROFILE_USAGE],
      [{ rateLimits: { seven_day: { status: 'rejected', resetsAt: T0 / 1000 + 3600, isUsingOverage: true } }, updatedAt: T0 - 1000 }, RESET_ONLY],
      [{ rateLimits: { seven_day: { status: 'allowed_warning', resetsAt: T0 / 1000 } } }, RESET_ONLY],
    ],
  },
  {
    module: 'usage',
    name: 'stale',
    fn: 'usageIsStale',
    calls: [
      [{ updatedAt: T0 }, T0 + 15 * 60_000],
      [{ updatedAt: T0 }, T0 + 15 * 60_000 + 1],
      [{ updatedAt: T0, inferredReset: true }, T0 + 99 * 60_000],
      [{}, T0 + 99 * 60_000],
    ],
  },
  { module: 'usage', name: 'order', fn: 'orderUsageWindows', calls: [[PROFILE_USAGE], [RESET_ONLY], [undefined], [{}]] },
]

const WATERMARKS: VmCase[] = [
  {
    module: 'watermarks',
    name: 'script',
    fn: 'watermarkScript',
    calls: [
      [
        {
          'mac:old': { itemCount: 1, activity: 1, prose: 1, seenAt: T0 - 40 * 86_400_000 },
          'mac:legacy': { itemCount: 4, activity: 9, seenAt: T0 - 1_000 } as unknown as Watermark,
        },
        [
          ['mark', 'mac', 's1', { itemCount: 3, conversation: 1, activity: 5, prose: 2 }, T0],
          ['mark', 'mac', 's1', { itemCount: 3, conversation: 1, activity: 5, prose: 2 }, T0 + 30_000],
          ['mark', 'mac', 's1', { itemCount: 1, conversation: 1, activity: 2 }, T0 + 30_000],
          ['mark', 'mac', 's1', {}, T0 + 61_000],
          ['mark', 'mac', 's1', { prose: 1 }, T0 + 62_000],
          ['mark', 'mac', 's1', { prose: 4 }, T0 + 62_500],
          ['mark', 'mac', 'legacy', { activity: 9 }, T0],
          ['mark', 'mac', 'legacy', { prose: 0 }, T0 + 10],
          ['mark', 'mac', 'legacy', { itemCount: 2, conversation: 3 }, T0 + 20],
          ['forget', 'mac', 'nobody'],
          ['forget', 'mac', 's1'],
          ['mark', 'box', 's2', { prose: 7 }, T0 + 31 * 86_400_000],
        ],
      ],
    ],
  },
  {
    module: 'watermarks',
    name: 'cut',
    fn: 'watermarkScript',
    calls: [
      [
        {},
        [
          ['mark', 'mac', 's1', { itemCount: 200, conversation: 1, activity: 400, prose: 100 }, T0],
          ['mark', 'mac', 's1', { itemCount: 5, conversation: 2, activity: 410, prose: 102 }, T0 + 1_000],
          ['mark', 'mac', 's1', { itemCount: 200, conversation: 1, activity: 400, prose: 100 }, T0 + 2_000],
          ['mark', 'mac', 's1', { itemCount: 3, conversation: 2 }, T0 + 70_000],
          ['mark', 'mac', 's1', { itemCount: 9, conversation: 2, prose: 104 }, T0 + 71_000],
          ['mark', 'mac', 's1', { itemCount: 90 }, T0 + 140_000],
          ['mark', 'mac', 's1', { itemCount: 1, conversation: 3 }, T0 + 141_000],
        ],
      ],
    ],
  },
  {
    module: 'watermarks',
    name: 'unseen',
    fn: 'unseenCount',
    calls: [
      [undefined, { proseCount: 5 }],
      [{ itemCount: 0, activity: 0, prose: 2, seenAt: T0 }, { proseCount: 5 }],
      [{ itemCount: 0, activity: 0, prose: 9, seenAt: T0 }, { proseCount: 5 }],
      [{ itemCount: 0, activity: 0, prose: 2, seenAt: T0 }, {}],
      [{ itemCount: 0, activity: 0, prose: 2, seenAt: T0 }, { proseCount: 5, proseBase: 4 }],
      [{ itemCount: 0, activity: 0, prose: 4, seenAt: T0 }, { proseCount: 5, proseBase: 1 }],
    ],
  },
  {
    module: 'watermarks',
    name: 'catch-up',
    fn: 'catchUpItems',
    calls: [
      [{ itemCount: 200, conversation: 1 }, 1],
      [{ itemCount: 200, conversation: 1 }, 2],
      [{ itemCount: 200, conversation: 3 }, 2],
      [{ itemCount: 200 }, 2],
      [{ itemCount: 200, conversation: 1 }, undefined],
    ],
  },
]

const MENTION_TEXTS = [
  'ask #astra about it',
  '#WD-Review, please look. And #wd_lead!',
  'issue#42 is not a mention, # heading neither, nor #-x',
  '(#Fix-login-bug) and "#quoted" and #trailing...',
  'unicode #Über-Agent and #日本語 and #emoji🦀x',
  '#a #b #c #d #e',
  `#${'x'.repeat(64)} #${'y'.repeat(65)}`,
  'tabs\t#tab\nnew line #line',
  '',
  Array.from({ length: 40 }, (_, i) => `#m${i}`).join(' '),
]

const PEER_MENTIONS: VmCase[] = [
  {
    module: 'peer-mentions',
    name: 'slug',
    fn: 'peerMentionSlug',
    calls: [
      ['Fix login bug', 's-1'],
      ['  --WD Review!!  ', 's-2'],
      [undefined, '1234567890abcdef'],
      ['', 'mini:abcdef0123456789'],
      ['!!!', 'abc'],
      ['Über Agent 日本語', 'x'],
      [`${'word '.repeat(20)}`, 'x'],
      [`${'a'.repeat(63)} b`, 'x'],
    ],
  },
  {
    module: 'peer-mentions',
    name: 'key',
    fn: 'peerMentionKey',
    calls: [['Fix_login_bug'], ['  Astra  '], ['WD--Review'], ['-lead-'], ['Über Agent'], ['a _ - b'], ['']].map((c) => c),
  },
  {
    module: 'peer-mentions',
    name: 'body',
    fn: 'isPeerMentionBody',
    calls: [['astra'], ['-x'], ['_x'], ['x-_y'], [''], ['a'.repeat(64)], ['a'.repeat(65)], ['日本'], ['a.b'], ['9lives']],
  },
]

const SUBS = [
  sub('tu-run', { description: 'write tests', toolCount: 3, stoppable: true }),
  sub('tu-done', { status: 'done', description: '  ', toolCount: 0, stoppable: true }),
  sub('tu-fail', { status: 'failed', description: 'deploy', toolCount: 1 }),
  sub('tu-agent', { agentType: 'Explore', description: 'look around' }),
  sub('tu-codex', { isAgent: true }),
  sub('tu-nostop', { description: 'background', stoppable: false }),
]

const CHECKLIST_ITEMS = [
  { text: 'Read the plan', status: 'completed' as const },
  { text: 'Port the session list', status: 'in_progress' as const },
  { text: 'Write goldens', status: 'pending' as const },
]

const CHECKLIST: VmCase[] = [
  {
    module: 'checklist',
    name: 'session-tasks',
    fn: 'sessionTasks',
    calls: [[{ checklist: CHECKLIST_ITEMS, subagents: SUBS }], [{}], [{ subagents: SUBS }]],
  },
  {
    module: 'checklist',
    name: 'displayed-tasks',
    fn: 'displayedTasks',
    calls: [[{ checklist: CHECKLIST_ITEMS, subagents: SUBS }], [{}]],
  },
  {
    module: 'checklist',
    name: 'summaries',
    fn: 'taskScript',
    calls: [[{ checklist: CHECKLIST_ITEMS, subagents: SUBS }], [{}]],
  },
]

const TOOL_TITLES: VmCase[] = [
  {
    module: 'tool-titles',
    name: 'tool-title',
    fn: 'toolTitle',
    calls: [
      ['question_ask'],
      ['question_list'],
      ['question_update'],
      ['question_withdraw'],
      ['mcp__workerdeck__question_ask'],
      ['mcp__workerdeck__question_list'],
      ['mcp__workerdeck__question_update'],
      ['mcp__workerdeck__question_withdraw'],
      ['fs_read'],
      ['Bash'],
      ['agent_create'],
      ['agent_update'],
      ['agent_remove'],
      ['agent_done'],
      ['profiles_list'],
      ['mcp__workerdeck__agent_create'],
      ['mcp__workerdeck__agent_update'],
      ['mcp__workerdeck__agent_remove'],
      ['mcp__workerdeck__agent_done'],
      ['mcp__workerdeck__profiles_list'],
      ['mcp__workerdeck__peers_send'],
      ['custom', { custom: 'Custom tool' }],
      ['fs_read', { fs_read: 'Reading carefully' }],
      ['echo', { echo: 'echo' }],
      ['x', { x: '\u0000\u0007  \n' }],
    ],
  },
  {
    module: 'tool-titles',
    name: 'sanitize',
    fn: 'sanitizeToolTitle',
    calls: [
      ['  Multi\nline\ttitle  '],
      ['Delete\u007fall', 'del'],
      ['same', 'same'],
      [undefined, 'x'],
      [''],
      ['x'.repeat(64)],
      ['y'.repeat(65)],
      [`${'🦀'.repeat(70)}`],
      ['café  au   lait'],
    ],
  },
]

const MODELS: ModelOption[] = [
  { value: 'default', displayName: 'Default (recommended)' },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'Most capable' },
  { value: 'claude-opus-4-7', displayName: 'Opus 4.7' },
  { value: 'claude-fable-5-1', displayName: 'Fable 5.1', primary: true },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5[1m]', displayName: 'Sonnet 5.5', reasoningEfforts: ['low', 'high'] },
  { value: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6' },
  { value: 'gpt-6-astra', displayName: 'GPT-6 Astra' },
  { value: 'gpt-5.6-astra', displayName: 'GPT-5.6 Astra' },
  { value: 'gpt-5.6-sol', displayName: 'GPT-5.6 Sol' },
  { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4-5 (2025-10-01)' },
]

const MODEL_MENU: VmCase[] = [
  { module: 'model-menu', name: 'lines', fn: 'modelLine', calls: [...MODELS.map((m) => [m]), [{ value: 'x', displayName: 'v2 Model-3 x.4 9' }], [{ value: 'y', displayName: '  Big   Model  ' }]] },
  {
    module: 'model-menu',
    name: 'badges',
    fn: 'modelBadge',
    calls: [
      ...MODELS.map((m) => [m.displayName]),
      ['Opus 5.5 (1M context)'],
      ['GPT-6.1 Sol'],
      ['gpt-6.1-sol'],
      ['Haiku 4-5 (2025-10-01)'],
      ['  Big   Model  '],
      ['claude-opus-5-5'],
      ['v2 Model-3 x.4 9'],
      ['Model 3 9b'],
      ['Sonnet 5.5.1 lite'],
      ['éclair 2 ß'],
      ['   '],
      [''],
    ],
  },
  {
    module: 'model-menu',
    name: 'matches',
    fn: 'modelMatches',
    calls: [
      [MODELS[1], 'opus'],
      [MODELS[1], 'opus[1m]'],
      [MODELS[1], 'claude-opus-5-5'],
      [MODELS[4], 'claude-sonnet-5-5'],
      [MODELS[4], 'claude-sonnet-5-5[1m]'],
      [MODELS[2], 'claude-opus-4-7[1m]'],
      [MODELS[2], 'opus'],
    ],
  },
  {
    module: 'model-menu',
    name: 'menu',
    fn: 'modelMenu',
    calls: [[MODELS], [MODELS, 'claude-opus-4-7'], [MODELS, 'claude-sonnet-5-5[1m]'], [MODELS, 'nonexistent'], [MODELS, 'opus'], [[]]],
  },
]

const SNAPSHOT = info('s1', {
  status: 'running',
  cwd: '/work/snapshot',
  engine: 'codex',
  model: 'gpt-6-sol',
  effort: 'high',
  permissionMode: 'acceptEdits',
  sdkSessionId: 'sdk-snapshot',
  totalCostUsd: 4.5,
  costUsd: 1.25,
  usageByModel: { 'gpt-6-sol': { input: 10, output: 20, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 5 } },
  engineAsleep: true,
  lastSeq: 9,
})

const SHELL_RECORD: ShellInfo = {
  id: 'sh_abc',
  sessionId: 's1',
  ordinal: 3,
  command: 'npm test',
  label: 'npm test',
  cwd: '/work/acme',
  status: 'exited',
  exitCode: 0,
  endReason: 'exit',
  startedAt: T0,
  endedAt: T0 + 2000,
  owner: 'user',
  bytes: 120,
  cols: 120,
  rows: 40,
}

const TRANSCRIPT: VmCase[] = [
  {
    module: 'transcript',
    name: 'seed',
    fn: 'transcriptScript',
    calls: [
      [[['seed', SNAPSHOT]]],
      [[['seed', SNAPSHOT], ['events', 'basic-turn']]],
      [[['events', 'basic-turn'], ['seed', SNAPSHOT]]],
      [[['effort', null], ['seed', SNAPSHOT]]],
      [[['effort', 'low'], ['seed', SNAPSHOT]]],
      [[['seed', info('s2', { status: 'idle' })]]],
      [[['seed', info('s3', { goal: GOAL })]]],
      [[['seed', info('s3', { goal: GOAL })], ['events', 'basic-turn']]],
      [[['events', 'goals'], ['seed', info('s3', { goal: GOAL })]]],
      [[['events', 'goal-reset'], ['seed', info('s3', { goal: GOAL })]]],
      [[['events', 'basic-turn'], ['seed', info('s3', { goal: GOAL })]]],
    ],
  },
  {
    module: 'transcript',
    name: 'hydrate',
    fn: 'transcriptScript',
    calls: [
      [[['events', 'tool-result-truncated-and-images'], ['hydrateResult', 'toolu_big', 'the whole log']]],
      [[['events', 'tool-result-truncated-and-images'], ['hydrateResult', 'toolu_shot', 'not truncated, untouched']]],
      [[['events', 'shell-running'], ['hydrateShell', 'sh_abc', SHELL_RECORD]]],
      [[['events', 'shell-running'], ['hydrateShell', 'sh_abc', null]]],
      [[['events', 'shell-running'], ['hydrateShell', 'sh_abc', null], ['hydrateShellOutput', 'sh_abc', 'listening on :5173\nready']]],
      [[['events', 'shell-running'], ['hydrateShellOutput', 'sh_nope', 'nothing']]],
    ],
  },
]

const PROMPT_REQUESTS = [
  { toolName: 'Bash', input: { command: 'ls' }, title: 'Claude wants to run ls', displayName: 'Run command' },
  { toolName: 'Read', input: { file_path: '/a' }, displayName: 'Read file', description: 'Reads a file', decisionReason: 'not in allow list' },
  { toolName: 'Edit', input: {} },
  { toolName: 'ExitPlanMode', input: { plan: '## Steps\n\n1. Do it' }, description: 'plan time' },
  { toolName: 'ExitPlanMode', input: { plan: '  \n ' }, title: 'Exit plan mode?' },
  { toolName: 'ExitPlanMode', input: null },
  { toolName: 'shell_run', input: { command: 'npm run dev\nsecond' } },
  { toolName: 'mcp__workerdeck__shell_write', input: { shellId: 'sh_1', data: 'yes\r\x1b\x03\t\x7f', keys: ['enter', 3, 'ctrl-c'] } },
  { toolName: 'mcp__workerdeck__shell_write', input: { shellId: 'sh_1', keys: [] } },
  { toolName: 'mcp__workerdeck__shell_kill', input: { shellId: 'sh_2' } },
  { toolName: 'mcp__workerdeck__shell_request_write', input: { shellId: 'sh_3', reason: 'fix\nit' } },
  { toolName: 'mcp__other__shell_run', input: [] },
  { toolName: 'mcp_shell_run', input: { command: 'x' } },
  { toolName: 'mcp__workerdeck__shell_propose', input: { command: 'gh auth login\n--web', description: 'Sign in to GitHub' }, decisionReason: 'ask' },
  { toolName: 'shell_propose', input: { command: 'op read x', description: 'Read the token', secret: true, interactive: false } },
  { toolName: 'shell_propose', input: { command: 'make', description: '', interactive: false } },
  { toolName: 'shell_propose', input: { secret: 'yes' }, description: 'ignored' },
]

const PROMPT: VmCase[] = [
  { module: 'prompt', name: 'permission-model', fn: 'permissionPromptModel', calls: PROMPT_REQUESTS.map((r) => [r]) },
  {
    module: 'prompt',
    name: 'shell-lines',
    fn: 'shellRequestLines',
    calls: [
      [{ kind: 'run', command: 'a\nb' }],
      [{ kind: 'write', shellId: 's', data: 'x\ny', keys: ['enter', 'tab'] }],
      [{ kind: 'write', shellId: 's' }],
      [{ kind: 'kill', shellId: 's' }],
      [{ kind: 'grant', shellId: 's', reason: 'r\x1b' }],
      [{ kind: 'propose', command: 'a\nb', description: 'd', secret: true, noInput: false }],
      [{ kind: 'propose', command: 'c', description: '', secret: false, noInput: true }],
    ],
  },
  {
    module: 'prompt',
    name: 'proposal-input',
    fn: 'shellProposalInput',
    calls: [
      ['ls', 'ls', ''],
      ['ls', 'ls -la', ''],
      ['ls', '   ', 'pw'],
      ['ls', 'ls', 'pw'],
      ['ls', 'ls -a', ' '],
    ],
  },
  {
    module: 'prompt',
    name: 'parked-answers',
    fn: 'packAnswer',
    calls: [
      [
        { updatedAt: T0, items: [{}, {}, {}] },
        [{ choices: ['a', 'b'], text: ' note ' }, { choices: [], text: ' typed ' }, { choices: ['ignore'], skipped: true }],
      ],
      [{ updatedAt: T0, items: [{}] }, [{ choices: ['a'], text: '  ' }]],
      [{ updatedAt: T0, items: [{}] }, [{ choices: [], text: '  ' }]],
      [{ updatedAt: T0, items: [{}] }, []],
    ],
  },
  {
    module: 'prompt',
    name: 'selections',
    fn: 'selectionScript',
    calls: [
      [false, [['label', 'a'], ['label', 'b'], ['other'], ['label', 'c'], ['other']]],
      [true, [['label', 'a'], ['label', 'b'], ['label', 'a'], ['other'], ['type', '  mine  '], ['label', 'c']]],
      [true, [['other'], ['type', '   ']]],
    ],
  },
  {
    module: 'prompt',
    name: 'questions',
    fn: 'parseUserQuestions',
    calls: [
      [{}],
      [{ questions: 'nope' }],
      [
        {
          questions: [
            { question: 'Which?', header: 'Pick', options: [{ label: 'a', description: 'first' }, { label: 'b', preview: 'b preview' }] },
            { question: 'Many?', multiSelect: true, options: [{ label: 'x' }, { nope: 1 }] },
            { question: 'Empty?', header: 'E', options: [] },
            { header: 'no question', options: [{ label: 'z' }] },
            { question: 'Flag?', header: 'F', multiSelect: 'yes', options: [{ label: 'q' }] },
          ],
        },
      ],
    ],
  },
]

const FOLLOWER: AgentRef = { id: 'ag', name: 'WD-Test' }

const SLEEPER: SessionInfo['capabilities'] = { ...ENGINE_CAPABILITIES.claude, engineSleep: true }

const CONVERSATIONS: VmCase[] = [
  {
    module: 'conversations',
    name: 'past-view',
    fn: 'pastView',
    calls: [
      [{ id: 'a' }, info('a', { agent: FOLLOWER }), { conversation: 2 }],
      [{ id: 'a', conversation: 1 }, info('a', { agent: FOLLOWER, lastActivityAt: 5000 }), { conversation: 3 }],
      [{ id: 'a', conversation: 3 }, info('a', { agent: FOLLOWER }), { conversation: 3 }],
      [{ id: 'a', conversation: 1 }, info('a', { agent: FOLLOWER }), { retired: true }],
      [{ id: 'a', conversation: 1 }, info('a', { agent: FOLLOWER, transcript: 'unavailable' })],
      [{ id: 'p', conversation: 2 }, info('p')],
    ],
  },
  {
    module: 'conversations',
    name: 'new-conversation-gate',
    fn: 'newConversationGate',
    calls: [
      [info('a', { status: 'idle' })],
      [info('a', { status: 'running' })],
      [info('a', { status: 'starting' })],
      [info('a', { status: 'awaiting_approval' })],
      [info('a', { status: 'idle', sdkSessionId: 'sdk' })],
      [info('a', { status: 'idle', numTurns: 2 })],
    ],
  },
  {
    module: 'conversations',
    name: 'can-sleep',
    fn: 'canSleep',
    calls: [
      [info('a', { capabilities: SLEEPER, sdkSessionId: 'sdk' })],
      [info('a', { capabilities: SLEEPER })],
      [info('a', { capabilities: SLEEPER, sdkSessionId: 'sdk', engineAsleep: true })],
      [info('a', { capabilities: SLEEPER, sdkSessionId: 'sdk', status: 'running' })],
      [info('a', { sdkSessionId: 'sdk' })],
    ],
  },
  {
    module: 'conversations',
    name: 'clear-context-offered',
    fn: 'clearContextOffered',
    calls: [[info('p')], [info('a', { agent: FOLLOWER })], [info('b', { status: 'closed' })]],
  },
]

const FACE_STEEL = {
  v: 1,
  backdrop: { color: 'project/base' },
  tile: { shape: 'boxy', color: 'steel' },
  antenna: { kind: 'diamond', color: 'teal' },
  visor: { kind: 'none' },
  eyes: { kind: 'segments', color: 'teal' },
  mouth: { kind: 'vent', color: 'project' },
}
const FACE_NATIVE = {
  v: 1,
  tile: { shape: 'soft' },
  antenna: { kind: 'ball', color: 'amber' },
  visor: { kind: 'band' },
  eyes: { kind: 'bar', color: 'amber' },
  mouth: { kind: 'grill', color: 'amber' },
}
const FACE_ODD = {
  v: 1,
  backdrop: { color: 'rose/glow' },
  tile: { shape: 'squircle', color: 'mint/deep' },
  antenna: { kind: 'twin', color: 'coral/soft' },
  visor: { kind: 'inset', color: 'indigo' },
  eyes: { kind: 'split' },
  mouth: { kind: 'speaker', color: 'olive' },
}
const FACE_SLIT = {
  v: 1,
  tile: { shape: 'soft' },
  antenna: { kind: 'triangle', color: 'project' },
  eyes: { kind: 'slit', color: 'violet/screen' },
  mouth: { kind: 'none' },
}
const FACE_SQUARE = { v: 1, antenna: { kind: 'square', color: 'green' }, eyes: { kind: 'bar' }, mouth: { kind: 'grill' } }
const FACE_NEWER = { v: 1, tile: { shape: 'blob' }, antenna: { kind: 'dish' }, eyes: { kind: 'heart', color: 'nope' }, mouth: 'x' }

function faceCall(face: unknown, state: string, size: number, over: Record<string, unknown> = {}): unknown[] {
  return [{ face, project: 'blue', state, size, id: 'f', phase: 'mac:agent-1', theme: 'dark', ...over }]
}

const FACES: VmCase[] = [
  {
    module: 'face',
    name: 'resolve',
    fn: 'resolveAgentFace',
    calls: [[undefined], [FACE_STEEL], [FACE_ODD], [FACE_SLIT], [FACE_NEWER], [{ v: 1 }], ['junk']],
  },
  {
    module: 'face',
    name: 'project-swatch',
    fn: 'projectSwatch',
    calls: [['/work/workerdeck'], ['C:/work/api'], [''], ['ünïcödé 🦀'], ['s-1']],
  },
  {
    module: 'face',
    name: 'state',
    fn: 'faceStateOf',
    calls: [
      [row('mac', info('a', { status: 'idle' }))],
      [row('mac', info('a', { status: 'idle', engineAsleep: true }))],
      [row('mac', info('a', { status: 'starting' }))],
      [row('mac', info('a', { status: 'running' }))],
      [row('mac', info('a', { status: 'failed' }))],
      [row('mac', info('a', { status: 'closed' }))],
      [row('mac', info('a', { status: 'running', pendingPermissionCount: 1 }))],
      [row('mac', info('a', { status: 'idle' })), 'attention'],
      [row('mac', info('a', { status: 'starting' })), 'working'],
    ],
  },
  {
    module: 'face',
    name: 'tree',
    fn: 'faceTree',
    calls: [
      faceCall(undefined, 'idle', 32),
      faceCall(FACE_NATIVE, 'idle', 40, { context: 0.22 }),
      faceCall(FACE_NATIVE, 'working', 40, { context: 0.55, theme: 'light' }),
      faceCall(FACE_STEEL, 'working', 32),
      faceCall(FACE_STEEL, 'attention', 40, { project: 'copper', context: 0.4 }),
      faceCall(FACE_ODD, 'asleep', 40, { theme: 'light', context: 1.3 }),
      faceCall(FACE_ODD, 'starting', 32, { project: 'olive' }),
      faceCall(FACE_SLIT, 'failed', 40, { context: -0.2 }),
      faceCall(FACE_SLIT, 'closed', 32, { theme: 'light' }),
      faceCall(FACE_SQUARE, 'attention', 20),
      faceCall(FACE_SQUARE, 'working', 16, { phase: undefined }),
      faceCall(FACE_NEWER, 'idle', 44, { project: 'teal' }),
      faceCall(FACE_NATIVE, 'working', 24, { project: 'rose', theme: 'light', phase: 'box:x' }),
    ],
  },
]

const CODEX_GOALS = { pause: true, budget: true }
const CLAUDE_GOALS = { pause: false, budget: false }
const AGENT_GOAL: SessionGoal = { ...GOAL, setBy: { kind: 'agent', sessionId: 'sess-lead-0001', name: 'WD-Lead' }, lastReason: '  not yet  ' }
const NOTICES = ['set', 'check_failed', 'met', 'failed', 'limited', 'blocked', 'paused', 'resumed', 'cleared'] as const

const GOALS: VmCase[] = [
  {
    module: 'goal',
    name: 'state-text',
    fn: 'goalStateText',
    calls: [
      ...(['active', 'paused', 'blocked', 'met', 'failed'] as const).map((state) => [{ state }]),
      [{ state: 'limited', limit: 'budget' }],
      [{ state: 'limited', limit: 'usage' }],
      [{ state: 'limited' }],
    ],
  },
  {
    module: 'goal',
    name: 'card-text',
    fn: 'goalCardText',
    calls: [[GOAL], [{ ...GOAL, state: 'met' }], [{ ...GOAL, state: 'limited', limit: 'budget' }], [{ ...GOAL, state: 'failed' }], [null]],
  },
  {
    module: 'goal',
    name: 'notice-row',
    fn: 'goalNoticeRow',
    calls: [
      ...NOTICES.map((notice) => [notice, GOAL]),
      ...NOTICES.map((notice) => [notice, AGENT_GOAL]),
      ['set', { ...AGENT_GOAL, setBy: { kind: 'agent', sessionId: 'sess-lead-0001' } }],
      ['limited', { ...GOAL, state: 'limited', limit: 'budget' }],
      ['limited', null],
      ['cleared', null],
      ['set', null],
    ],
  },
  {
    module: 'goal',
    name: 'read-input',
    fn: 'readGoalInput',
    calls: [
      [{ text: '  Ship it  ' }, CLAUDE_GOALS],
      [{ text: 'Ship it' }, undefined],
      ['Ship it', CODEX_GOALS],
      [{ text: 3 }, CODEX_GOALS],
      [{ text: '   ' }, CODEX_GOALS],
      [{ text: 'x'.repeat(4001) }, CODEX_GOALS],
      [{ text: 'x'.repeat(4000) }, CODEX_GOALS],
      [{ text: ' Cancel ' }, CODEX_GOALS],
      [{ text: 'Ship it', tokenBudget: 60000 }, CLAUDE_GOALS],
      [{ text: 'Ship it', tokenBudget: 60000 }, CODEX_GOALS],
      [{ text: 'Ship it', tokenBudget: null }, CODEX_GOALS],
      [{ text: 'Ship it', tokenBudget: 0 }, CODEX_GOALS],
      [{ text: 'Ship it', tokenBudget: 1.5 }, CODEX_GOALS],
      [{ text: 'Ship it', tokenBudget: '100' }, CODEX_GOALS],
    ],
  },
  {
    module: 'goal',
    name: 'budget-change',
    fn: 'goalBudgetChangeOf',
    calls: [['20000', 20000], ['', 20000], [' 60000 ', null], ['', null], ['60000', 20000]],
  },
]

const DRAG_ROWS = [
  { key: 'lead', lane: 'a', kind: 'row', top: 20, height: 36 },
  { key: 'm1', lane: 'team:lead', kind: 'row', top: 60, height: 36 },
  { key: 'm2', lane: 'team:lead', kind: 'row', top: 100, height: 36 },
  { key: 'm3', lane: 'team:lead', kind: 'row', top: 140, height: 36 },
  { key: 'solo', lane: 'a', kind: 'row', top: 180, height: 36 },
  { key: 'plain', lane: 'a', kind: 'row', top: 220, height: 36 },
  { key: 'earlier', lane: 'a', kind: 'pinned', top: 260, height: 20 },
]
const DRAG_YS = [-10, 5, 25, 38, 52, 65, 110, 150, 175, 185, 198, 215, 230, 250, 265, 295, 330, 400]
const TEAM_BLOCK = { lane: 'team:lead', lead: 'lead', top: 20, bottom: 176 }
const DRAG_CONTEXTS = [
  { dragged: 'm1', origin: { lane: 'team:lead', before: 'm2' }, joinable: { solo: true, plain: 'only an agent can lead a team' }, team: TEAM_BLOCK },
  { dragged: 'plain', origin: { lane: 'a', before: 'earlier' }, joinable: { lead: true, solo: 'Solo is a member of a team; teams are one level deep' } },
]
const LIST_DRAG: VmCase[] = [
  {
    module: 'list-drag',
    name: 'session-target',
    fn: 'sessionTargetOf',
    calls: DRAG_CONTEXTS.flatMap((ctx) => DRAG_YS.map((y) => [DRAG_ROWS, y, { slot: ctx.origin }, ctx])),
  },
  {
    module: 'list-drag',
    name: 'session-target-held',
    fn: 'sessionTargetOf',
    calls: DRAG_CONTEXTS.flatMap((ctx) =>
      [5, 175, 400].map((y) => [DRAG_ROWS, y, { slot: { lane: 'a', before: 'solo' }, leave: true }, ctx]),
    ),
  },
  { module: 'list-drag', name: 'origin-slot', fn: 'originSlot', calls: [[DRAG_ROWS, 'm1'], [DRAG_ROWS, 'm3'], [DRAG_ROWS, 'plain'], [DRAG_ROWS, 'gone']] },
  {
    module: 'list-drag',
    name: 'place-member',
    fn: 'placeMemberOf',
    calls: [
      [[0, 1, 2], 0],
      [[0, 1, 2], 1],
      [[0, 1, 2], 3],
      [[null, null], 1],
      [[0, 2, 5], 2],
      [[], 0],
    ],
  },
]

const activity = { text: 'Editing x.ts…', since: T0 }
const statusCalls = [
  info('i'),
  info('a', { status: 'starting' }),
  info('b', { status: 'running' }),
  info('c', { status: 'running', activity }),
  info('d', { status: 'awaiting_approval', activity }),
  info('e', { pendingPermissionCount: 2 }),
  info('ask', { status: 'awaiting_approval', pendingPermissionCount: 2, pendingQuestionCount: 2, openQuestions: 1, activity }),
  info('mixed', { pendingPermissionCount: 2, pendingQuestionCount: 1 }),
  info('parked', { status: 'running', openQuestions: 2 }),
  info('f', { status: 'idle', activity, statusLabel: { text: 'Waiting on CI', setAt: T0 } }),
  info('g', { status: 'running', activity: { text: '', since: 0 } }),
].map((session) => [session])
const tool = { type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/x/y.ts' } }
function assistant(content: unknown, parentToolUseId?: string) {
  return { type: 'assistant_message', message: { role: 'assistant', content }, uuid: 'a', parentToolUseId }
}
const running = { type: 'status_changed', status: 'running' }
const events = [
  assistant([tool]),
  running,
  assistant([tool]),
  assistant('  '),
  assistant([{ type: 'text', text: '' }]),
  assistant([tool], 'sub'),
  assistant([{ type: 'thinking' }, tool]),
  { type: 'status_changed', status: 'awaiting_approval' },
  running,
  { ...running, fresh: true },
  assistant([tool, { type: 'thinking' }]),
  assistant([tool]),
  assistant('answer'),
  ...['thinking_delta', 'text_delta'].map(type => ({ type: 'stream_delta', uuid: 'delta', parentToolUseId: null, event: { type: 'content_block_delta', delta: { type } } })),
  ...['CodexCommand', 'write_file', 'web_fetch', 'mcp__workerdeck__shell_run', 'Agent'].map(name => assistant([{ ...tool, name }])),
  { type: 'engine_sleep', asleep: true },
  running,
  { type: 'conversation_reset' },
  running,
  { type: 'session_closed', reason: 'done' },
  running,
  { type: 'status_changed', status: 'idle' },
].map((event, seq) => ({ ...event, seq: seq + 1, ts: T0 + seq }))

const meshHost = { hostId: 'mac', hostName: 'Mac mini', local: true }
const meshSessions = [
  { agent: { id: 'far:a', name: 'Member', lead: 'lead', temporary: true }, online: false },
  { agent: { id: 'far:a', name: 'Member', lead: 'lead', exposure: 'peek' }, online: true },
  { agent: { id: 'far:b', name: 'Lost', lead: 'lead' }, online: false, unpaired: true },
  { agent: { id: 'far:l', name: 'Leader' }, online: true },
  { agent: { id: 'far:solo', name: 'Solo' }, online: true },
  { online: true },
].map((entry, i) => ({
  ...entry,
  gateway: 'Linux',
  gatewayId: 'far',
  session: {
    id: 'far:s' + i, status: 'running', pendingPermissionCount: 1, cwd: '/far', project: 'Remote', engine: 'codex', model: 'm', lastActivityAt: T0,
    fresh: true,
  },
}))
const meshLocal = [
  row('mac', info('s1', { agent: { id: 'lead', name: 'Lead' } })),
  row('mac', info('s2', { agent: { id: 'member', name: 'Member', lead: 'far:l' } })),
  row('mac', info('s3', { agent: { id: 'other', name: 'Other', lead: 'lost:l', leadGateway: 'Retired' } })),
]
const meshMac = { gatewayId: 'mac-id', pairs: [{ gatewayId: 'far', name: 'Linux' }, { gatewayId: 'other', name: 'linux' }], rows: meshSessions }

export const VM_CORPUS: VmCase[] = [
  {
    module: 'prompt',
    name: 'agent-create',
    fn: 'agentPromptScript',
    calls: [
      [{
        id: 'c', toolName: 'agent_create', description: 'duplicate prompt', decisionReason: 'approval required',
        input: {
          name: 'Build', cwd: '/src', temporary: true, prompt: '  ship\nthis  \n', engine: 'codex',
          profile: 'team', model: 'm', reasoningEffort: 'high', permissionMode: 'dontAsk',
        },
      }],
      [{ id: 'c2', toolName: 'mcp__team__agent_create', input: { profile: ' ', permissionMode: 'unknown', name: 42, prompt: null } }],
      [{ id: 'c3', toolName: 'agent_create', input: { permissionMode: 'acceptEdits', prompt: 'x\n'.repeat(15) } }],
      [{ id: 'c4', toolName: 'other', input: {} }],
    ],
  },
  {
    module: 'prompt',
    name: 'agent-update',
    fn: 'agentPromptScript',
    calls: [
      [{
        id: 'u', toolName: 'agent_update', description: 'Changes on restart', decisionReason: 'requested by lead',
        input: {
          id: 'id', agent: 'Build', self: true, name: 'Ship', avatar: { seed: 'x' }, keep: true,
          changes: [
            { setting: 'cwd', before: '/work', after: '/other' },
            { setting: 'profile', after: 'team' },
            { setting: 'model', before: 'm' },
            { setting: 'reasoningEffort', after: 'high' },
            { setting: 'permissionMode', before: 'plan', after: 'bypassPermissions' },
            { setting: 'unknown' }, null,
          ],
        },
      }],
      [{ id: 'u2', toolName: 'mcp__team__agent_update', input: { avatar: [], keep: 'yes', changes: [{ setting: 'model', before: ' ' }] } }],
      [{ id: 'u3', toolName: 'agent_update', input: null }],
    ],
  },
  {
    module: 'activity',
    name: 'watch',
    fn: 'watchActivityScript',
    calls: [[info('s', { status: 'running', lastSeq: 2, activity }), [running, assistant([tool]), assistant('ok'), assistant([tool])]
      .map((event, i) => ({ ...event, seq: i + 1, ts: T0 + i }))]],
  },
  {
    module: 'session-list',
    name: 'mesh',
    fn: 'meshScript',
    calls: [
      [meshLocal, [meshHost], { mac: meshMac }],
      [meshLocal, [meshHost], {}],
      [[...meshLocal, row('box', info('s4', { agent: { id: 'l', name: 'Held' } }))],
        [meshHost, { hostId: 'box', hostName: 'Build Box', local: false }], { mac: meshMac, box: { gatewayId: 'far', pairs: [], rows: [] } }],
    ],
  },
  {
    module: 'session-list',
    name: 'human-project-names',
    fn: 'humanProjectName',
    calls: [
      ['workerdeck-native', '/work/workerdeck-native/'],
      ['some_API.ui', 'C:\\work\\some_API.ui'],
      ['custom-label', '/x/other'],
      ['wd', '/wd', 'wd'],
      ['...','/...'],
      ['no-root'],
      ['über  iOS', '/über  iOS'],
    ],
  },
  {
    module: 'session-list',
    name: 'card-chips',
    fn: 'cardChips',
    calls: [[info('a')], ...[true, false].map(primary => [info('b', {
      worktree: { name: 'feature', root: '/x', main: '/y', primary },
      agent: { name: 'B', id: 'b', temporary: true },
    })])],
  },
  { module: 'face', name: 'agent-hue', fn: 'agentHue', calls: [undefined, FACE_STEEL, FACE_NATIVE, FACE_ODD,
    { tile: { color: 'steel/deep' }, backdrop: { color: 'amber/base' } }, { tile: { color: 'rose' } }
  ].map(face => [{ ...info('a'), agent: { name: 'A', id: 'a', face } }]) },
  { module: 'face', name: 'name-hue', fn: 'nameHue', calls: [['A'], ['Ada'], ['🦀']] },
  { module: 'authors', name: 'person-hue', fn: 'personHue', calls: [[], [{ name: 'Ada' }], [{ name: '🦀', login: '' }],
    [{ name: 'A', login: 'TEST' }], [{ name: 'B', login: 'test' }]] },
  { module: 'presence', name: 'has-company', fn: 'hasCompany', calls: [[[], 'p1'], [[ada], 'p1'], [[ada, bo], 'p1'], [[ada], undefined], [[bo], 'p1']] },
  { module: 'presence', name: 'live-bar-viewers', fn: 'liveBarViewers', calls: [[[]], [[ada, bo]], [[ada, bo, cy, di, ed, fy]], [[ada, bo, cy], 2]] },
  { module: 'presence', name: 'typists', fn: 'typists', calls: [
    [[ada, bo, cy], [{ key: 'p2', length: 40, ttlMs: 6000 }, { key: 'p1', length: 9, ttlMs: 6000 }, { key: 'p3', length: 0, ttlMs: 6000 }, { key: 'zz', length: 5, ttlMs: 6000 }], 'p1'],
    [[ada, bo], [{ key: 'p1', length: 3, ttlMs: 100 }], undefined],
    [[], [{ key: 'p1', length: 3, ttlMs: 100 }], undefined],
  ] },
  { module: 'presence', name: 'viewers-label', fn: 'viewersLabel', calls: [[[]], [[ada]], [[ada, bo, cy]]] },
  { module: 'presence', name: 'typing-bar-ch', fn: 'typingBarCh', calls: [[0], [1], [11], [12], [100], [252], [253], [4096]] },
  { module: 'presence', name: 'card-viewers', fn: 'cardViewers', calls: [
    [info('a')],
    [{ ...info('a'), viewers: [ada], viewerSelfKey: 'p1' }],
    [{ ...info('a'), viewers: [ada, bo], viewerSelfKey: 'p1' }],
    [{ ...info('a'), viewers: [ada, bo, cy, di], viewerSelfKey: 'p1' }],
    [{ ...info('a'), viewers: [bo, cy, di] }],
    [{ ...info('a'), viewers: [ada, bo, cy, di], viewerSelfKey: 'p1' }, 3],
  ] },
  { module: 'presence', name: 'picture-type', fn: 'pictureType', calls: [
    [[137, 80, 78, 71, 13, 10, 26, 10, 0]], [[137, 80, 78, 71]], [[255, 216, 255, 224]], [[255, 216]],
    [[...'GIF89a!'].map((c) => c.charCodeAt(0))], [[...'GIF87a'].map((c) => c.charCodeAt(0))], [[...'GIF90a'].map((c) => c.charCodeAt(0))],
    [[...'RIFF\0\0\0\0WEBP'].map((c) => c.charCodeAt(0))], [[...'RIFF\0\0\0\0WEBPVP8 '].map((c) => c.charCodeAt(0))],
    [[...'RIFF\0\0\0\0WAVE'].map((c) => c.charCodeAt(0))], [[...'RIFF'].map((c) => c.charCodeAt(0))], [[]],
  ] },
  { module: 'presence', name: 'draft', fn: 'draftScript', calls: [
    [[['', false, true], ['h', false, true], ['hi', false, true], ['hi', false, true], ['', false, true], ['', false, true]]],
    [[['seed', false, true], ['seed!', false, true], ['dispose']]],
    [[['x', false, true], ['!ls', true, true], ['!ls -la', true, true], ['ls', false, true], ['l', false, true]]],
    [[['a', false, true], ['ab', false, false], ['abc', false, true], ['abcd', false, true]]],
    [[['', false, true], ['dispose']]],
    [[['', false, true], ['😀 é', false, true]]],
  ] },
  { module: 'face', name: 'identity-color', fn: 'identityColor', calls: [32, 128, 250, 355].flatMap(h =>
    ['light', 'dark'].flatMap(theme => ['name', 'faceWash', 'band'].map(role => [h, theme, role]))) },
  {
    module: 'agent-status',
    name: 'status',
    fn: 'agentStatus',
    calls: [...statusCalls, [info('z', { status: 'running', activity }), { pendingPermissionCount: 1, activity: null }]],
  },
  { module: 'agent-status', name: 'card', fn: 'liveCardStatus', calls: statusCalls },
  { module: 'activity', name: 'fold', fn: 'activityScript', calls: [[events]] },
  {
    module: 'activity',
    name: 'tools',
    fn: 'toolActivity',
    calls: [
      ...[
        'Read',
        'Edit',
        'Write',
        'MultiEdit',
        'NotebookEdit',
        'Bash',
        'Grep',
        'Glob',
        'WebFetch',
        'WebSearch',
        'Task',
        'Agent',
        'TodoWrite',
        'ToolSearch',
        'Skill',
        'fs_read',
        'mcp__workerdeck__peers_send',
        'mcp__other__custom__tool',
        'unusual\x7f  name',
        '  ',
      ].map((name) => [name, { file_path: 'C:\\src\\a.ts/' }]),
      ['NotebookEdit', { notebook_path: '/x/book' }],
      ['Read', { file_path: null, notebook_path: 'ignored' }],
      ['Write', { file_path: '🦀'.repeat(100) }],
    ],
  },

  ...LIST_DRAG,
  ...GOALS,
  ...SESSION_LIST,
  ...AGENTS,
  ...PRICING,
  ...USAGE_CASES,
  ...WATERMARKS,
  ...PEER_MENTIONS,
  ...CHECKLIST,
  ...TOOL_TITLES,
  ...MODEL_MENU,
  ...TRANSCRIPT,
  ...PROMPT,
  ...CONVERSATIONS,
  ...FACES,
]
