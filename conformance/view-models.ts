import { DEFAULT_VIEW_CONFIG, ENGINE_CAPABILITIES, sessionState, unseenCount } from '@workerdeck/protocol'
import type {
  AgentInfo,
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
  WorkspaceScope,
} from '@workerdeck/protocol'

export type VmCase = { module: string; name: string; fn: string; calls: unknown[][] }

const T0 = 1_760_000_000_000

const GOAL: SessionGoal = { text: 'Ship the port', state: 'active', setAt: T0, setBy: { kind: 'human' } }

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
      owner: 'tobias',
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
      agent: { id: 'ag-magwin', name: 'AC-MagWin', lead: 'mini:ag-lead', leadGateway: 'mini', team: 'WD-Lead', order: 3 },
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
      agent: { id: 'ag-solo', name: 'Solo', shared: true, conversation: 2 },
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

const CUSTOM = [
  { id: 'g-core', name: 'Core', members: ['mac:s-codex-0006', 'box:s-windows-8', 'mac:missing'], color: '#3f8f6b' },
  { id: 'g-ops', name: 'Ops', members: ['mac:s-shells-09', 'mac:s-codex-0006'] },
  { id: 'g-empty', name: 'Empty', members: [], icon: 'data:image/png;base64,AAAA' },
]

const STEPS = [
  { key: 'a1', fold: 'agent', state: 'running' },
  { key: 'a2', fold: 'agent', state: 'done' },
  { key: 't1', fold: 'task', state: 'pending' },
  { key: 'sh_1', fold: 'shell', state: 'running' },
  { key: 'sh_2', fold: 'shell', state: 'failed' },
  { key: 'b1', fold: 'bash', state: 'running' },
]

const GROUPS = [
  { key: 'attention', label: 'Needs you', rows: [] },
  { key: 'working', label: 'Working', rows: [] },
  { key: 'idle', label: 'Idle', rows: [] },
  { key: 'ended', label: 'Ended', rows: [] },
  { key: 'earlier', label: 'Earlier', rows: [], earlier: true },
]

function config(over: Partial<ViewConfig> = {}): ViewConfig {
  return { ...DEFAULT_VIEW_CONFIG, ...over }
}

const SCOPE: WorkspaceScope = { label: 'workerdeck', roots: [{ path: '/work/workerdeck/' }, { hostId: 'BOX', path: 'C:\\work\\api' }] }

function groupCases(): VmCase[] {
  const calls: unknown[][] = []
  const cases: VmCase[] = []
  for (const groupBy of ['none', 'state', 'adapter', 'project', 'custom'] as const) {
    for (const sortBy of ['recent', 'name', 'gateway', 'adapter', 'state', 'project'] as const) {
      calls.push([ROWS, config({ groupBy, sortBy, customGroups: CUSTOM }), { relayHosts: { mini: 'mac' } }])
    }
  }
  cases.push({ module: 'session-list', name: 'group-matrix', fn: 'groupRows', calls })
  const filtered = pick('s-review-02', 's-remote-07', 's-orphan-12', 's-solo-0004')
  cases.push({
    module: 'session-list',
    name: 'group-teams',
    fn: 'groupRows',
    calls: [
      [ROWS, config({ groupBy: 'none' })],
      [filtered, config({ groupBy: 'project' }), { all: ROWS, relayHosts: { mini: 'mac' } }],
      [filtered, config({ groupBy: 'state' }), { all: ROWS }],
      [filtered, config({ groupBy: 'project' }), { all: ROWS, gatewayCount: 1 }],
      [pick('s-art-0003'), config({ groupBy: 'none', sortBy: 'name' }), { all: ROWS }],
      [pick('s-lead-0001', 's-art-0003'), config({ groupBy: 'project' }), { gatewayCount: 3 }],
      [[], config()],
      [[], config({ groupBy: 'custom', customGroups: CUSTOM })],
      [pick('s-codex-0006', 's-windows-8', 's-shells-09'), config({ groupBy: 'custom', customGroups: CUSTOM })],
    ],
  })
  return cases
}

const RELAYS = {
  mac: { gateway: 'mini', owner: 'tobias', online: true, features: ['owners', 'teams'] },
  box: undefined,
  pi: { gateway: 'pibo', owners: ['dan', 'ruli'], ownersDefaulted: true, online: false, features: [] },
}

const SESSION_LIST: VmCase[] = [
  ...groupCases(),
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
      [info('a7', { status: 'idle', statusLabel: { text: 'Waiting on CI', setAt: T0 } })],
      [
        info('a8', {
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
      [info('c', { status: 'parked' })],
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
  { module: 'session-list', name: 'relay-hosts', fn: 'relayHostsOf', calls: [[RELAYS], [{}]] },
  { module: 'session-list', name: 'session-keys', fn: 'sessionKey', calls: ROWS.slice(0, 4).map((r) => [r]) },
  {
    module: 'session-list',
    name: 'normalize-view-config',
    fn: 'normalizeViewConfig',
    calls: [
      [undefined],
      [{}],
      [{ groupBy: 'gateway' }],
      [{ groupBy: 'banana', sortBy: 'name' }],
      [{ groupBy: 'custom', customGroups: CUSTOM, collapsedGroups: ['custom:g-ops'], earlierOpen: true }],
      [{ search: 'api', gateways: ['mac'], states: ['working'], scoped: false, expandedTeams: ['mac:ag-x'] }],
    ],
  },
  { module: 'session-list', name: 'adapters', fn: 'adaptersOf', calls: [[ROWS], [[]]] },
  { module: 'session-list', name: 'projects', fn: 'projectsOf', calls: [[ROWS], [[]]] },
  { module: 'session-list', name: 'session-labels', fn: 'sessionLabel', calls: ROWS.map((r) => [r.info]) },
  { module: 'session-list', name: 'project-keys', fn: 'projectKey', calls: ROWS.map((r) => [r]) },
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
  { module: 'session-list', name: 'job-runs', fn: 'isJobRun', calls: [...ROWS.map((r) => [r.info]), [info('j', { meta: { jobId: 7 } })]] },
  {
    module: 'session-list',
    name: 'promoted-shells',
    fn: 'promotedShells',
    calls: [10_000, 12_000, 64_000, 66_000].map((at) => [BY_ID.get('s-shells-09')!.info, T0 + at]),
  },
  {
    module: 'session-list',
    name: 'visible-shells',
    fn: 'visibleShells',
    calls: [10_000, 12_000].map((at) => [BY_ID.get('s-shells-09')!.info, T0 + at]),
  },
  {
    module: 'session-list',
    name: 'in-scope',
    fn: 'inScope',
    calls: [
      ...ROWS.map((r) => [r, SCOPE]),
      [row('mac', info('w', { cwd: '/work/workerdeck-2' })), SCOPE],
      [row('mac', info('v', { cwd: '/work/workerdeck\\sub' })), SCOPE],
    ],
  },
  {
    module: 'session-list',
    name: 'scope-active',
    fn: 'scopeActive',
    calls: [
      [config(), SCOPE],
      [config(), undefined],
      [config({ scoped: false }), SCOPE],
    ],
  },
  {
    module: 'session-list',
    name: 'filter-rows',
    fn: 'filterRows',
    calls: [
      [ROWS, config()],
      [ROWS, config(), SCOPE],
      [ROWS, config({ scoped: false }), SCOPE],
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
      [config(), { key: 'custom:g-core' }],
      [config({ collapsedGroups: ['custom:g-core', 'custom:g-ops'] }), { key: 'custom:g-core' }],
    ],
  },
  {
    module: 'session-list',
    name: 'group-collapsed',
    fn: 'isGroupCollapsed',
    calls: [
      [config({ collapsedGroups: ['custom:g-core'] }), { key: 'custom:g-core' }],
      [config(), { key: 'custom:g-core' }],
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
      [TEAM.members!, config({ groupBy: 'state' })],
      [[TEAM], config({ groupBy: 'state' })],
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
      [GROUPS, config({ groupOrder: { state: ['idle', 'attention'] } })],
      [GROUPS, config({ groupOrder: { state: ['ended', 'gone', 'working'] } })],
      [GROUPS, config({ groupBy: 'none', groupOrder: { state: ['idle'] } })],
      [GROUPS, config({ groupBy: 'adapter', groupOrder: { state: ['idle'], adapter: [] } })],
    ],
  },
  {
    module: 'session-list',
    name: 'move-group',
    fn: 'moveGroup',
    calls: [
      [config(), GROUPS, 'attention', 'idle'],
      [config(), GROUPS, 'ended', 'working'],
      [config(), GROUPS, 'idle', 'idle'],
      [config(), GROUPS, 'idle', 'earlier'],
      [config({ groupOrder: { state: ['hidden-a', 'working'], project: ['p'] } }), GROUPS, 'working', 'ended'],
      [config({ groupBy: 'custom' }), GROUPS, 'attention', 'idle'],
    ],
  },
  {
    module: 'session-list',
    name: 'reset-group-order',
    fn: 'resetGroupOrder',
    calls: [
      [config()],
      [config({ groupOrder: { state: ['idle'], project: ['p'] } })],
      [config({ groupBy: 'project', groupOrder: { project: ['p'] } })],
      [config({ groupBy: 'custom', groupOrder: { state: ['idle'] } })],
    ],
  },
  {
    module: 'session-list',
    name: 'custom-group-edits',
    fn: 'customGroupScript',
    calls: [
      [CUSTOM, ['add', 'Fresh', 'g-new']],
      [CUSTOM, ['rename', 'g-ops', 'Operations']],
      [CUSTOM, ['rename', 'g-missing', 'Nope']],
      [CUSTOM, ['remove', 'g-core']],
      [CUSTOM, ['moveTo', 'mac:s-shells-09', 'g-core', 'box:s-windows-8']],
      [CUSTOM, ['moveTo', 'mac:s-shells-09', 'g-core', 'mac:nowhere']],
      [CUSTOM, ['moveTo', 'mac:s-codex-0006', undefined]],
      [CUSTOM, ['moveTo', 'mac:s-lead-0001', 'g-empty']],
      [CUSTOM, ['move', 'g-empty', 'g-core']],
      [CUSTOM, ['move', 'g-core', undefined]],
      [CUSTOM, ['move', 'g-core', 'g-core']],
      [CUSTOM, ['move', 'g-missing', 'g-core']],
      [CUSTOM, ['move', 'g-ops', 'g-missing']],
      [CUSTOM, ['style', 'g-core', { color: null }]],
      [CUSTOM, ['style', 'g-ops', { color: '#a85a6e', icon: 'data:image/png;base64,QUJD' }]],
      [CUSTOM, ['style', 'g-empty', { icon: null }]],
      [CUSTOM, ['style', 'g-ops', { icon: 'https://example.com/x.png' }]],
      [CUSTOM, ['style', 'g-ops', { icon: `data:image/png;base64,${'A'.repeat(48_000)}` }]],
    ],
  },
  { module: 'session-list', name: 'custom-group-colors', fn: 'customGroupColor', calls: CUSTOM.map((g) => [g]) },
  {
    module: 'session-list',
    name: 'subset-summary',
    fn: 'subsetSummary',
    calls: [
      [config(), SCOPE, 5, 5],
      [config({ search: 'x', gateways: ['mac'], states: ['idle'] }), SCOPE, 2, 9],
      [config({ scoped: false, adapters: ['codex'] }), SCOPE, 2, 9],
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
          groupBy: 'custom',
          sortBy: 'name',
          customGroups: CUSTOM,
          expandedTeams: ['mac:ag-lead'],
          collapsedGroups: ['custom:g-ops'],
          earlierOpen: true,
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
  shared: { id: 'SH', name: 'Shared', shared: true },
  sharedOther: { id: 'SH2', name: 'Shared two', shared: true },
  sharedMember: { id: 'SM', name: 'Shared member', shared: true, lead: 'L' },
}

function partyMatrix(): unknown[][] {
  const owners = [undefined, 'tobias', 'dan']
  const modes = [undefined, 'default', 'bypassPermissions', 'dontAsk']
  const calls: unknown[][] = []
  const keys = Object.keys(REFS)
  for (const from of keys) {
    for (const to of keys) {
      calls.push([{ owner: 'tobias', agent: REFS[from] }, { owner: 'tobias', agent: REFS[to] }, true])
      calls.push([{ owner: 'tobias', agent: REFS[from] }, { owner: 'dan', agent: REFS[to] }, true])
    }
  }
  for (const a of owners) {
    for (const b of owners) {
      for (const mode of modes) {
        for (const multi of [false, true]) {
          calls.push([{ owner: a, agent: REFS.shared }, { owner: b, agent: REFS.sharedOther, permissionMode: mode }, multi])
          calls.push([{ owner: a, agent: REFS.lead }, { owner: b, agent: REFS.member, permissionMode: mode }, multi])
        }
      }
    }
  }
  return calls
}

const REF_PAIRS = Object.keys(REFS).flatMap((a) => Object.keys(REFS).map((b) => [REFS[a], REFS[b]]))

const AGENTS: VmCase[] = [
  {
    module: 'agents',
    name: 'agent-ref',
    fn: 'agentRef',
    calls: [
      [agentInfo('ag-1', { sharing: 'shared', order: 4 }), {}],
      [agentInfo('ag-2', { lead: 'ag-1', sharing: 'shared', order: 0 }), { leadName: 'Lead', leadGateway: 'mini' }],
      [agentInfo('ag-3', { lead: 'ag-1' }), { leadName: 'Lead' }],
      [agentInfo('ag-4', { sharing: 'private', owner: 'dan' }), { leads: true, leadName: 'ignored' }],
      [agentInfo('ag-5', { config: { model: 'opus', permissionMode: 'plan' }, remoteMembers: [{ agent: 'x', state: 'invited', at: T0 }] }), { leads: false }],
    ],
  },
  { module: 'agents', name: 'team-role', fn: 'teamRole', calls: Object.values(REFS).map((r) => [r]) },
  { module: 'agents', name: 'team-reaches', fn: 'teamReaches', calls: REF_PAIRS },
  { module: 'agents', name: 'team-related', fn: 'teamRelated', calls: REF_PAIRS },
  { module: 'agents', name: 'peer-ops', fn: 'peerOps', calls: partyMatrix() },
  {
    module: 'agents',
    name: 'owner-names',
    fn: 'isOwnerName',
    calls: [['tobias'], ['ruli-2'], [''], ['Tobias'], ['a'.repeat(32)], ['a'.repeat(33)], ['dan_x'], ['dän']],
  },
  {
    module: 'agents',
    name: 'qualify',
    fn: 'qualifyAgent',
    calls: [[undefined, 'mini'], [REFS.lead, 'mini'], [REFS.member, 'mini'], [{ id: 'box:M', name: 'm', lead: 'box:L', order: 2 }, 'mini']],
  },
  {
    module: 'agents',
    name: 'project-accent',
    fn: 'projectAccent',
    calls: [['mac:/work/workerdeck'], ['box:C:/work/api'], [''], ['group:g-core'], ['ünïcödé 🦀'], ['pi:']],
  },
  {
    module: 'agents',
    name: 'new-agent-defaults',
    fn: 'newAgentDefaults',
    calls: [
      [undefined, undefined],
      [{ owner: 'tobias', sharing: 'shared', allowShared: true }, undefined],
      [{ owner: 'tobias', sharing: 'shared', allowShared: false }, { name: 'p', owner: 'dan', defaults: { sharing: 'shared' } }],
      [{ sharing: 'private', allowShared: true, multiOwner: true }, { name: 'p', defaults: { sharing: 'shared' } }],
      [{ sharing: 'shared', allowShared: true }, { name: 'p', defaults: { sharing: 'private' } }],
      [undefined, { name: 'p', owner: 'ruli' }],
    ],
  },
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
    name: 'token-usage-from-wire',
    fn: 'tokenUsageFromWire',
    calls: [
      [{ input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 7, cache_read_input_tokens: 3 }],
      [{ input_tokens: 10, cache_creation_input_tokens: 7, cache_creation: { ephemeral_5m_input_tokens: 2, ephemeral_1h_input_tokens: 5 } }],
      [{ input_tokens: -4, output_tokens: 'x', cache_creation: null, cache_creation_input_tokens: 9 }],
      [null],
      ['junk'],
      [{ cache_creation: 0, cache_creation_input_tokens: 4 }],
    ],
  },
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
  { module: 'pricing', name: 'merge-by-model', fn: 'mergeByModel', calls: [[BY_MODEL, { 'claude-opus-5-5': USAGE, 'new-model': USAGE }], [{}, BY_MODEL]] },
  { module: 'pricing', name: 'totals', fn: 'byModelTotalTokens', calls: [[BY_MODEL], [{}]] },
  { module: 'pricing', name: 'unknown-basis', fn: 'unknownBasisModels', calls: [[BY_MODEL]] },
  { module: 'pricing', name: 'unpriced-models', fn: 'unpricedModels', calls: [[BY_MODEL]] },
  { module: 'pricing', name: 'worse-basis', fn: 'worseBasis', calls: [[undefined, 'list'], ['managed', undefined], ['list', 'unknown'], ['unknown', 'managed'], [undefined, undefined]] },
  { module: 'pricing', name: 'metered', fn: 'meteredCostOf', calls: [[BY_MODEL]] },
  {
    module: 'pricing',
    name: 'subscription',
    fn: 'subscriptionComparison',
    calls: [[120, 200], [0, 100], [50, 0], [-1, 100], [10, -5]],
  },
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

const USAGE_CASES: VmCase[] = [
  {
    module: 'usage',
    name: 'merge',
    fn: 'mergeUsage',
    calls: [
      [{ rateLimits: { five_hour: { status: 'allowed', utilization: 0.1 }, seven_day: { status: 'allowed', utilization: 0.2 } }, updatedAt: T0 + 5 }, PROFILE_USAGE],
      [{ rateLimits: { five_hour: { status: 'allowed', utilization: 0.1 } } }, undefined],
      [{}, PROFILE_USAGE],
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
  { module: 'usage', name: 'order', fn: 'orderUsageWindows', calls: [[PROFILE_USAGE], [undefined], [{}]] },
  { module: 'usage', name: 'infos', fn: 'usageInfos', calls: [[PROFILE_USAGE], [undefined]] },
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
  { module: 'peer-mentions', name: 'scan', fn: 'scanPeerMentions', calls: MENTION_TEXTS.map((t) => [t]) },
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
    name: 'parse-todo-write',
    fn: 'parseTodoWriteInput',
    calls: [
      [{ todos: [{ content: ' Read ', status: 'completed', activeForm: 'Reading' }, { content: 'Port', status: 'in_progress', activeForm: ' Porting ' }, { content: 'Ship', status: 'pending' }] }],
      [{ todos: [{ content: 'Port', status: 'in_progress', activeForm: '   ' }] }],
      [{ todos: [] }],
      [{ todos: [{ content: 'Port', status: 'blocked' }] }],
      [{ todos: [{ content: '   ', status: 'pending' }] }],
      [{ todos: [{ content: 'ok', status: 'pending' }, 'junk'] }],
      [{ todos: 'nope' }],
      [null],
      [{}],
    ],
  },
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
      ['fs_read'],
      ['Bash'],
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
  { module: 'tool-titles', name: 'peer-send', fn: 'isPeerSendTool', calls: [['peers_send'], ['mcp__workerdeck__peers_send'], ['peers_list'], ['']] },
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

const STATUS_LABEL: VmCase[] = [
  {
    module: 'status-label',
    name: 'read-input',
    fn: 'readStatusLabelInput',
    calls: [
      [null],
      [],
      ['text'],
      [[]],
      [{ text: 5 }],
      [{ text: 'ok', emoji: 3 }],
      [{ text: '   ' }],
      [{ text: '  Porting \n the   list ' }],
      [{ text: 'x'.repeat(80) }],
      [{ text: 'x'.repeat(81) }],
      [{ text: 'Shipping', emoji: ' 🚀 ' }],
      [{ text: 'Shipping', emoji: '   ' }],
      [{ text: 'Shipping', emoji: '🦀'.repeat(9) }],
      [{ text: 'Shipping', emoji: '🦀'.repeat(8) }],
      [{ text: ' Need a key ', waitingOn: 'human' }],
      [{ text: 'Need a key', emoji: '🔑', waitingOn: 'human' }],
      [{ text: 'Need a key', waitingOn: 'lead' }],
      [{ text: '', waitingOn: 'lead' }],
      [{ text: '  ', waitingOn: 'human' }],
    ],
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
    name: 'archived-view',
    fn: 'archivedView',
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
      [info('a', { status: 'parked' })],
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
      faceCall(FACE_STEEL, 'attention', 40, { project: 'copper', context: 0.4, threshold: 0.5 }),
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
  {
    module: 'goal',
    name: 'holds-engine',
    fn: 'goalHoldsEngine',
    calls: [
      [info('h1', { goal: GOAL, capabilities: ENGINE_CAPABILITIES.codex })],
      [info('h2', { goal: GOAL, capabilities: ENGINE_CAPABILITIES.claude })],
      [info('h3', { goal: { ...GOAL, state: 'paused' }, capabilities: ENGINE_CAPABILITIES.codex })],
      [info('h4', { capabilities: ENGINE_CAPABILITIES.codex })],
    ],
  },
]

const DRAG_ROWS = [
  { key: 'head:a', lane: 'a', kind: 'heading', top: 0, height: 20 },
  { key: 'lead', lane: 'a', kind: 'row', top: 20, height: 36 },
  { key: 'm1', lane: 'team:lead', kind: 'row', top: 60, height: 36 },
  { key: 'm2', lane: 'team:lead', kind: 'row', top: 100, height: 36 },
  { key: 'm3', lane: 'team:lead', kind: 'row', top: 140, height: 36 },
  { key: 'solo', lane: 'a', kind: 'row', top: 180, height: 36 },
  { key: 'plain', lane: 'a', kind: 'row', top: 220, height: 36 },
  { key: 'earlier', lane: 'a', kind: 'pinned', top: 260, height: 20 },
  { key: 'head:b', lane: 'b', kind: 'heading', top: 290, height: 20 },
  { key: 'empty:b', lane: 'b', kind: 'empty', top: 310, height: 36 },
]
const DRAG_YS = [-10, 5, 25, 38, 52, 65, 110, 150, 175, 185, 198, 215, 230, 250, 265, 295, 330, 400]
const TEAM_BLOCK = { lane: 'team:lead', lead: 'lead', leadLane: 'a', top: 20, bottom: 176 }
const DRAG_CONTEXTS = [
  { dragged: 'm1', origin: { lane: 'team:lead', before: 'm2' }, reorder: false, joinable: { solo: true, plain: 'only an agent can lead a team' }, team: TEAM_BLOCK },
  { dragged: 'm1', origin: { lane: 'team:lead', before: 'm2' }, reorder: true, joinable: { solo: true }, team: TEAM_BLOCK },
  { dragged: 'plain', origin: { lane: 'a', before: 'earlier' }, reorder: false, joinable: { lead: true, solo: 'Solo is a member of a team; teams are one level deep' } },
  { dragged: 'plain', origin: { lane: 'a', before: 'earlier' }, reorder: true, joinable: { lead: true } },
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
      [5, 175, 400].map((y) => [DRAG_ROWS.filter((drag) => drag.kind !== 'heading'), y, { slot: { lane: 'a', before: 'solo' }, leave: true }, ctx]),
    ),
  },
  {
    module: 'list-drag',
    name: 'group-slot',
    fn: 'groupSlot',
    calls: DRAG_YS.map((y) => [DRAG_ROWS.map((drag) => ({ ...drag, lane: 'groups' })), y, { lane: 'groups' }, 'head:a']),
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

export const VM_CORPUS: VmCase[] = [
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
  ...STATUS_LABEL,
  ...TRANSCRIPT,
  ...PROMPT,
  ...CONVERSATIONS,
  ...FACES,
]
