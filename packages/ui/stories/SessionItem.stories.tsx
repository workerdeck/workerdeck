import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { MoreHorizontal } from 'lucide-react'
import { ENGINE_CAPABILITIES } from '@workerdeck/protocol'
import { SessionItem } from '../src/components/agent/SessionItem.tsx'
import { AGENTS, MIXED, SHELLS, makeRow } from './session-fixtures.ts'

const meta: Meta<typeof SessionItem> = {
  title: 'Sessions/SessionItem',
  component: SessionItem,
  decorators: [
    (Story) => (
      // Every story is framed at the shipping width, because this card's whole difficulty is what truncates first when the row runs out of room.
      <div className="w-[310px] text-body-sm">
        <Story />
      </div>
    ),
  ],
  args: {
    onSelect: () => {},
    onSelectSubagent: () => {},
    onSelectShell: () => {},
    onKillShell: () => {},
    onRename: () => {},
    actions: (
      <button
        type="button"
        aria-label="Session actions"
        className="flex shrink-0 items-center rounded-[4px] p-0.5 text-fg-4 outline-none hover:bg-row-hover hover:text-fg-1"
      >
        <MoreHorizontal className="size-4" />
      </button>
    ),
  },
}
export default meta

type Story = StoryObj<typeof SessionItem>

export const Collapsed: Story = {
  args: { row: makeRow({ id: '1', title: 'Session 1 Title', subagents: AGENTS }, 5) },
}

export const SelectionNone: Story = {
  name: 'Selection · nothing selected',
  args: { row: makeRow({ id: 'sel-0', title: 'Session Title', subagents: MIXED }) },
}

export const SelectionSession: Story = {
  name: 'Selection · session selected',
  args: {
    row: makeRow({ id: 'sel-1', title: 'Session Title', subagents: MIXED }),
    active: true,
  },
}

export const SelectionSubagent: Story = {
  name: 'Selection · sub-agent selected',
  args: {
    row: makeRow({ id: 'sel-2', title: 'Session Title', subagents: MIXED }),
    active: true,
    activeStepKey: 'a',
  },
}

export const SelectionTaskKeyIgnored: Story = {
  name: 'Selection · task key is ignored',
  args: {
    row: makeRow({ id: 'sel-3', title: 'Session Title', subagents: MIXED }),
    active: true,
    activeStepKey: 't1',
  },
}

export const SelectionInteractive: Story = {
  name: 'Selection · interactive',
  render: (args) => <SelectionPlayground {...args} />,
  args: { row: makeRow({ id: 'sel-4', title: 'Session Title', subagents: MIXED }) },
}

function SelectionPlayground(args: React.ComponentProps<typeof SessionItem>) {
  const [selected, setSelected] = useState(false)
  const [agentKey, setAgentKey] = useState<string | undefined>(undefined)
  const [log, setLog] = useState('nothing selected')
  return (
    <div className="flex flex-col gap-2">
      <SessionItem
        {...args}
        active={selected}
        activeStepKey={agentKey}
        onSelect={() => {
          const next = !(selected && agentKey === undefined)
          setSelected(next)
          setAgentKey(undefined)
          setLog(next ? 'select session' : 'nothing selected')
        }}
        onSelectSubagent={(toolUseId) => {
          setSelected(true)
          setAgentKey(toolUseId)
          setLog(`select session + open agent ${toolUseId}`)
        }}
      />
      <p className="px-1 text-micro text-fg-4">
        host received: <span className="text-fg-2">{log}</span>
      </p>
    </div>
  )
}

export const Shells: Story = {
  name: 'Shells · the running one',
  args: {
    row: makeRow({ id: 'sh', title: 'Shell sessions', shells: SHELLS } as never),
  },
}

export const ShellsWithAgents: Story = {
  name: 'Shells · under the agents',
  args: {
    row: makeRow({ id: 'sha', title: 'Shell sessions', subagents: AGENTS, shells: SHELLS } as never),
  },
}

export const ShellsReadOnly: Story = {
  name: 'Shells · no kill offered',
  args: {
    row: makeRow({ id: 'shr', title: 'Shell sessions', shells: SHELLS } as never),
    onKillShell: undefined,
  },
}

export const ShellSelected: Story = {
  name: 'Shells · one drilled into',
  args: {
    row: makeRow({ id: 'shs', title: 'Shell sessions', subagents: AGENTS, shells: SHELLS } as never),
    active: true,
    activeStepKey: 'sh1',
  },
}

export const Ended: Story = {
  args: {
    row: makeRow({
      id: '5',
      title: 'Session 5 Title',
      status: 'idle',
    }),
  },
}

export const NeedsAttention: Story = {
  args: {
    row: makeRow({ id: '6', title: 'Session 6 Title', status: 'awaiting_approval', pendingPermissionCount: 1 }, 12),
  },
}

export const Crowded: Story = {
  args: {
    row: makeRow(
      {
        id: '7',
        title: 'Rework the transcript reducer so replay holds across reconnects',
        profile: 'staging',
        totalCostUsd: 12.4,
        subagents: AGENTS,
        contextUsage: { percentage: 88, totalTokens: 176_000, maxTokens: 200_000 },
      } as never,
      3,
    ),
    showGateway: true,
  },
}

export const Codex: Story = {
  args: {
    row: makeRow({
      id: '8',
      title: 'Codex parity sweep',
      engine: 'codex',
      model: 'gpt-5-codex',
      contextUsage: { percentage: 41, totalTokens: 105_944, maxTokens: 258_400 },
    } as never),
  },
}

export const InLinkedWorktree: Story = {
  args: {
    row: makeRow({
      id: 'wt',
      title: 'Worktree inventory route',
      agent: { id: 'wt1', name: 'WD-Work' },
      cwd: '/Users/me/.workerdeck/worktrees/workerdeck/server',
      project: { name: 'WorkerDeck', root: '/Users/me/projects/workerdeck' },
      worktree: { root: '/Users/me/.workerdeck/worktrees/workerdeck/server', main: '/Users/me/projects/workerdeck', name: 'server', primary: false, branch: 'wd/server' },
    } as never),
  },
}

export const TemporaryMember: Story = {
  args: {
    variant: 'member',
    row: makeRow({ id: 'tmp', title: 'Registry flake', agent: { id: 't1', name: 'scout', lead: 'lead1', temporary: true } } as never),
  },
}

export const Fresh: Story = {
  name: 'Fresh · card',
  args: { row: makeRow({ id: 'fresh-card', title: 'Release prep', fresh: true, agent: { id: 'f1', name: 'Opus-Builder' } } as never) },
}

export const FreshMember: Story = {
  name: 'Fresh · member',
  args: {
    variant: 'member',
    row: makeRow({ id: 'fresh-member', title: 'Review', fresh: true, agent: { id: 'f2', name: 'Astra-Review', lead: 'lead1' } } as never),
  },
}

export const TheList: Story = {
  args: { row: makeRow({ id: 'x', title: 'unused' }) },
  render: (args) => (
    <div className="flex flex-col">
      <SessionItem {...args} row={makeRow({ id: 'a', title: 'Session 1 Title', subagents: AGENTS }, 5)} activeStepKey="a" />
      <SessionItem {...args} row={makeRow({ id: 'b', title: 'Session 2 Title', status: 'idle' }, 3)} />
      <SessionItem {...args} row={makeRow({ id: 'c', title: 'Session 3 Title', subagents: AGENTS }, 5)} active />
      <SessionItem {...args} row={makeRow({ id: 'd', title: 'Session 4 Title', subagents: AGENTS }, 5)} />
      <SessionItem {...args} row={makeRow({ id: 'e', title: 'Session 5 Title', subagents: AGENTS }, 5)} />
    </div>
  ),
}

const GOAL = { text: 'All tests in packages/core pass', state: 'active', setAt: 0, setBy: { kind: 'human' } } as const

export const GoalActive: Story = {
  name: 'Goal · active (codex: holds the engine awake)',
  args: {
    row: makeRow({
      id: 'goal-1',
      title: 'Goal session',
      agent: { id: 'g1', name: 'WD-Codex' },
      capabilities: { ...ENGINE_CAPABILITIES.codex },
      goal: GOAL,
    }),
  },
}

export const GoalPaused: Story = {
  name: 'Goal · paused',
  args: {
    row: makeRow({ id: 'goal-2', title: 'Goal session', agent: { id: 'g2', name: 'WD-Codex' }, goal: { ...GOAL, state: 'paused' } }),
  },
}

export const GoalUnderLabel: Story = {
  name: 'Goal · hidden by a status label',
  args: {
    row: makeRow({
      id: 'goal-3',
      title: 'Goal session',
      agent: { id: 'g3', name: 'WD-Lead' },
      statusLabel: { text: 'Waiting on CI', setAt: 0 },
      goal: GOAL,
    }),
  },
}

export const ParkedQuestions: Story = {
  args: { row: makeRow({ id: 'questions', agent: { id: 'builder', name: 'Builder' }, title: 'Import cache', openQuestions: 3 }) },
}
