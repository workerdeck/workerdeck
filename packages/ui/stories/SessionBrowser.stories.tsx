import { resolveAgentFace } from '@workerdeck/protocol'
import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { DEFAULT_VIEW_CONFIG, meshSessionRows } from '@workerdeck/protocol'
import type { MeshRow, SessionRow, ViewConfig } from '@workerdeck/protocol'
import { SessionBrowser } from '../src/components/agent/SessionBrowser.tsx'
import { MenuItem, MenuSeparator } from '../src/components/ui/Menu.tsx'
import { AgentHeading } from '../src/components/agent/AgentAvatar.tsx'
import type { TeamMove } from '../src/lib/team-drop.ts'
import { AGENTS, SHELLS, makeRow } from './session-fixtures.ts'

const meta: Meta<typeof SessionBrowser> = {
  title: 'Sessions/SessionBrowser',
  component: SessionBrowser,
  decorators: [
    (Story) => (
      <div className="w-[310px] text-body-sm">
        <Story />
      </div>
    ),
  ],
}
export default meta

type Story = StoryObj<typeof SessionBrowser>

const ROWS = [
  makeRow({ id: '1', title: 'Continue session load optimization', subagents: AGENTS } as never, 5),
  makeRow({ id: '2', title: 'Terminal fold audit', status: 'idle' } as never, 3),
  makeRow(
    {
      id: '3',
      title: 'Codex parity sweep',
      status: 'awaiting_approval',
      engine: 'codex',
      model: 'gpt-5-codex',
      pendingPermissionCount: 1,
    } as never,
    12,
  ),
  makeRow({ id: '4', title: 'Launch preparation', status: 'idle', totalCostUsd: 4.2 } as never),
  makeRow({ id: '5', title: 'Grid layout exploration', status: 'closed' } as never),
]

const DECK = { name: 'WorkerDeck', root: '/work/deck' }

const GATEWAY_ROWS = [
  makeRow({ id: '1', title: 'Continue session load optimization', cwd: '/work/deck/packages/ui', project: DECK } as never, 2),
  makeRow({ id: '2', title: 'Terminal fold audit', status: 'idle', cwd: '/work/deck', project: DECK } as never),
  {
    ...makeRow({
      id: '3',
      title: 'Codex parity sweep',
      status: 'idle',
      cwd: '/srv/deck',
      project: { ...DECK, root: '/srv/deck' },
    } as never),
    hostId: 'pi',
    hostName: 'pi',
    local: false,
  },
  makeRow({ id: '4', title: 'Launch preparation', status: 'idle', cwd: '/work/site', project: undefined } as never),
]

function Browser({
  initial,
  activeId: initialActive = '1',
  ...props
}: Partial<React.ComponentProps<typeof SessionBrowser>> & { initial?: Partial<ViewConfig> }) {
  const [config, setConfig] = useState<ViewConfig>({ ...DEFAULT_VIEW_CONFIG, scoped: false, ...initial })
  const [activeId, setActiveId] = useState(initialActive)
  return (
    <SessionBrowser
      rows={ROWS}
      config={config}
      onConfigChange={setConfig}
      activeId={activeId}
      onSelect={(row) => setActiveId(row.info.id)}
      onSelectSubagent={() => {}}
      onRename={() => {}}
      rowMenu={(row) => (
        <>
          <MenuItem>{row.info.agent ? 'Rename agent' : 'Rename session'}</MenuItem>
          <MenuItem>Set status</MenuItem>
          <MenuSeparator />
          <MenuItem>New conversation</MenuItem>
          <MenuItem>Sleep</MenuItem>
          <MenuSeparator />
          <MenuItem destructive>{row.info.agent ? 'Delete agent…' : 'Close session'}</MenuItem>
        </>
      )}
      {...props}
    />
  )
}

export const Default: Story = { render: () => <Browser showControls={false} /> }

export const WithControls: Story = { render: () => <Browser showControls /> }

export const Empty: Story = { render: () => <Browser rows={[]} showControls={false} /> }

export const ByGatewayAndProject: Story = {
  render: () => <Browser rows={GATEWAY_ROWS} showControls={false} onCreateInGroup={() => {}} />,
}

const SHUTTLE = { name: 'Shuttle Browser', root: '/work/shuttle' }

export const LongProjectHeadings: Story = {
  render: () => (
    <Browser
      rows={[
        { ...makeRow({ id: '1', title: 'Tab leases', cwd: '/work/shuttle', project: SHUTTLE } as never), hostName: 'MacBookToby' },
        {
          ...makeRow({ id: '2', title: 'Installer', cwd: '/srv/x', project: { name: 'Shuttle Browser Distribution Tools', root: '/srv/x' } } as never),
          hostId: 'pi',
          hostName: 'sw-toby-desktop',
          local: false,
        },
      ]}
      showControls={false}
      onCreateInGroup={() => {}}
      onArchiveGroup={() => {}}
      worktreeSource={() => undefined}
    />
  ),
}

function agent(id: string, name: string, team: { lead?: string; team?: string; leads?: true; order?: number } = {}) {
  return { id, name, face: resolveAgentFace({ color: 'blue' }, id), ...team }
}

const TEAM_ROWS = [
  makeRow({
    id: 't1',
    title: 'Agent Teams: protocol and list',
    status: 'idle',
    statusLabel: { text: 'Waiting on CI', setAt: 1 },
    agent: agent('atlas', 'Atlas', { leads: true }),
  } as never),
  makeRow(
    {
      id: 't2',
      title: 'Test suite repair',
      status: 'awaiting_approval',
      statusLabel: { text: 'Running Tests', setAt: 1 },
      pendingPermissionCount: 1,
      agent: agent('pip', 'Pip', { lead: 'atlas', team: 'Atlas', order: 0 }),
    } as never,
    2,
  ),
  makeRow({
    id: 't3',
    title: 'peers.ts: team visibility',
    statusLabel: { text: 'Needs Relay Key', setAt: 1 },
    engine: 'codex',
    model: 'gpt-6-sol',
    agent: agent('juno', 'Juno', { lead: 'atlas', team: 'Atlas', order: 1 }),
  } as never),
  makeRow({
    id: 't4',
    title: 'iOS mirror review',
    status: 'idle',
    engineAsleep: true,
    agent: agent('rook', 'Rook', { lead: 'atlas', team: 'Atlas', order: 2 }),
  } as never),
  makeRow(
    {
      id: 't11',
      title: 'Release notes',
      status: 'idle',
      statusLabel: { text: 'Drafted Notes', setAt: 1 },
      agent: agent('wren', 'Wren', { lead: 'atlas', team: 'Atlas', order: 3 }),
    } as never,
    7,
  ),
  makeRow({ id: 't5', title: 'Relay follow-ups', status: 'running', agent: agent('marlow', 'Marlow') } as never, 3),
  makeRow(
    {
      id: 't6',
      title: 'Docs site refresh',
      status: 'idle',
      engine: 'codex',
      model: 'gpt-6-sol',
      agent: agent('orbit', 'Orbit', { leads: true }),
    } as never,
    1,
  ),
  makeRow(
    {
      id: 't7',
      title: 'Changelog draft',
      status: 'running',
      engine: 'provider',
      model: 'kimi-k3',
      agent: agent('fern', 'Fern', { lead: 'orbit', team: 'Orbit' }),
    } as never,
    1,
  ),
  makeRow({ id: 't8', title: 'Weekly dependency bump', status: 'idle' } as never),
  makeRow({ id: 't12', title: 'Lockfile audit', status: 'idle', engine: 'codex', model: 'gpt-6-sol' } as never),
  makeRow({ id: 't9', title: 'One-off grep', status: 'closed' } as never),
  makeRow({ id: 't10', title: 'Old spike', status: 'failed' } as never),
]

export const Teams: Story = {
  render: () => (
    <Browser
      rows={TEAM_ROWS}

      activeId="t3"
      showControls={false}
      onRenameAgent={() => {}}
    />
  ),
}

export const TeamsExpanded: Story = {
  render: () => <Browser rows={TEAM_ROWS} activeId="t3" showControls={false} initial={{ expandedTeams: ['local:atlas'] }} />,
}

const AUTO_ROWS = [
  TEAM_ROWS[0],
  TEAM_ROWS[1],
  makeRow({
    id: 't3',
    title: 'peers.ts: team visibility',
    status: 'closed',
    failure: { message: 'Claude Code process exited with code 1', at: 1 },
    agent: agent('juno', 'Juno', { lead: 'atlas', team: 'Atlas', order: 1 }),
  } as never),
  makeRow({
    id: 't4',
    title: 'iOS mirror review',
    status: 'idle',
    engineAsleep: true,
    statusLabel: { text: 'Needs Team ID', setAt: 1, waitingOn: 'human' },
    checklist: [
      { text: 'Mirror teamView in the Rust core', status: 'completed' },
      { text: 'Check the build on a device', status: 'in_progress' },
    ],
    agent: agent('rook', 'Rook', { lead: 'atlas', team: 'Atlas', order: 2 }),
  } as never),
  makeRow({
    id: 't5',
    title: 'Relay follow-ups',
    status: 'running',
    agent: agent('marlow', 'Marlow', { lead: 'atlas', team: 'Atlas', order: 3 }),
  } as never),
]

// Juno failed and Rook waits on the human, so both draw with a reason chip; Marlow is working and stays in the tray.
// The lead's count and tray tooltip read "2 need you · 1 working · 1 idle"; hover a tray avatar for its card.
export const TeamsAuto: Story = {
  render: () => <Browser rows={AUTO_ROWS} showControls={false} />,
}

function applyMove(rows: SessionRow[], move: TeamMove): SessionRow[] {
  const lead = move.lead?.info.agent
  const orders = new Map((move.siblings ?? []).map((s) => [s.row.info.id, s.order]))
  return rows.map((row) => {
    const own = row.info.agent
    if (row.info.id === move.row.info.id) {
      const base = own ?? { id: row.info.id, name: row.info.title ?? row.info.id }
      const next = lead ? { ...base, lead: lead.id, team: lead.name, order: move.order } : { ...base, lead: undefined, team: undefined }
      return { ...row, info: { ...row.info, agent: next } }
    }
    if (own && orders.has(row.info.id)) {
      return { ...row, info: { ...row.info, agent: { ...own, order: orders.get(row.info.id) } } }
    }
    if (own && lead && own.id === lead.id) {
      return { ...row, info: { ...row.info, agent: { ...own, leads: true } } }
    }
    return row
  })
}

function DraggableTeams() {
  const [rows, setRows] = useState(TEAM_ROWS)
  return (
    <Browser
      rows={rows}
      showControls={false}
      onTeamMove={(move) => {
        if (move.row.info.id === 't5') {
          throw new Error('Marlow is busy; try again when the turn ends')
        }
        setRows((held) => applyMove(held, move))
      }}
    />
  )
}

export const TeamsDrag: Story = { render: () => <DraggableTeams /> }

function meshRow(
  gatewayId: string,
  gateway: string,
  online: boolean,
  id: string,
  over: Partial<MeshRow['session']>,
  team: MeshRow['agent'],
): MeshRow {
  return {
    gatewayId,
    gateway,
    online,
    session: { id: `${gatewayId}:${id}`, status: 'idle', cwd: '/srv/deck', pendingPermissionCount: 0, lastActivityAt: Date.now(), ...over },
    agent: team,
  }
}

const MESH: MeshRow[] = [
  meshRow(
    'desk',
    'Desk',
    true,
    'm1',
    { status: 'running', engine: 'codex', model: 'gpt-6-sol' },
    {
      ...agent('desk:vera', 'Vera', { lead: 'atlas', team: 'Atlas', order: 4 }),
    },
  ),
  meshRow(
    'studio',
    'Studio',
    false,
    'm2',
    { status: 'running' },
    { ...agent('studio:ines', 'Ines', { lead: 'atlas', team: 'Atlas', order: 5 }) },
  ),
  meshRow('desk', 'Desk', true, 'm3', { status: 'idle', title: 'Release train' }, { ...agent('desk:quill', 'Quill', { leads: true }) }),
  meshRow('desk', 'Desk', true, 'm4', { status: 'idle' }, { ...agent('desk:solo', 'Solo') }),
]

const MESH_ROWS = [
  ...TEAM_ROWS.slice(0, 5),
  makeRow({
    id: 'm5',
    title: 'Mirror the release notes',
    status: 'running',
    statusLabel: { text: 'Syncing Notes', setAt: 1 },
    agent: agent('marlow', 'Marlow', { lead: 'desk:quill', team: 'Quill' }),
  } as never),
  {
    ...makeRow({
      id: 'm6',
      title: 'Nightly index',
      status: 'idle',
      agent: agent('tansy', 'Tansy', { lead: 'studio:ada', team: 'Ada' }),
    } as never),
    leadGateway: 'Studio',
  },
  ...meshSessionRows(MESH, { hostId: 'local', hostName: 'local', local: true }),
]

// Vera (Desk, online) and Ines (Studio, offline, drawn unavailable) are members of the local lead Atlas; Marlow is a
// local member of Quill, a lead on Desk. Solo is exposed but in no team with this gateway, so it never draws. Drag a
// local card onto Quill to join it; remote cards have no menu, no selection and no grip. Tansy's lead runs on Studio,
// which reports nothing while offline, so Tansy stays top-level with a "Lead unavailable" chip.
function PairedTeams() {
  const [rows, setRows] = useState(MESH_ROWS)
  return (
    <Browser
      rows={rows}
      activeId="t1"
      showControls={false}
      initial={{ expandedTeams: ['local:atlas', 'local:desk:quill'] }}
      onRenameAgent={() => {}}
      onTeamMove={(move) => setRows((held) => applyMove(held, move))}
    />
  )
}

export const PairedGateways: Story = { render: () => <PairedTeams /> }

export const ProjectsDrag: Story = {
  render: () => <Browser rows={GATEWAY_ROWS} showControls={false} />,
}

export const Heading: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <AgentHeading row={TEAM_ROWS[0]!} conversation={3} />
      <AgentHeading row={TEAM_ROWS[2]!} conversation={1} />
      <AgentHeading row={TEAM_ROWS[4]!} />
    </div>
  ),
}

const BUILD = { ...SHELLS[0]!, id: 'sh9', ordinal: 9, command: 'pnpm build', label: 'pnpm build', owner: 'agent' as const, keepAwake: true }

export const KeepAwake: Story = {
  render: () => (
    <Browser
      showControls={false}
      keepAwake={{ [ROWS[0]!.hostId]: true }}
      rows={[
        ...ROWS.slice(0, 2),
        makeRow({ id: 'ka', title: 'Shells: a dev server and a build', status: 'idle', shells: [SHELLS[0]!, BUILD] } as never),
      ]}
    />
  ),
}
