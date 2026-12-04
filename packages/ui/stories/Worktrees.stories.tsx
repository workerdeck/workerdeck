import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import type { WorktreeArchivePreflight, WorktreeEntry, WorktreeInventory } from '@workerdeck/protocol'
import { WorktreeList } from '../src/components/worktree/WorktreeList.tsx'
import { WorktreesDialog } from '../src/components/worktree/WorktreesDialog.tsx'
import { WorktreeRollout, type WorktreeSource } from '../src/components/worktree/WorktreeRollout.tsx'

const MAIN = '/Users/me/projects/workerdeck'
const CENTRAL = '/Users/me/.workerdeck/worktrees/workerdeck'

const WORKTREES: WorktreeEntry[] = [
  {
    path: MAIN,
    name: 'workerdeck',
    primary: true,
    branch: 'master',
    status: { dirty: true, untracked: false, upstream: { ahead: 2, behind: 0 } },
    homes: [{ state: 'live', sessionId: 'a', agent: { id: 'lead', name: 'WD-Lead' } }],
    shells: [],
  },
  {
    path: `${CENTRAL}/server`,
    name: 'server',
    primary: false,
    branch: 'wd/server',
    status: { dirty: false, untracked: false },
    inPrimary: false,
    homes: [{ state: 'live', sessionId: 'b', agent: { id: 'work', name: 'WD-Work' } }],
    shells: [{ id: 's1', sessionId: 'b', label: 'vitest', cwd: `${CENTRAL}/server` }],
  },
  { path: `${CENTRAL}/docs`, name: 'docs', primary: false, branch: 'wd/docs', status: { dirty: false, untracked: false }, inPrimary: true, homes: [], shells: [] },
  { path: `${CENTRAL}/spike`, name: 'spike', primary: false, head: '3f2a91c', inPrimary: false, homes: [], shells: [], locked: { reason: 'claude agent' } },
  { path: `${CENTRAL}/gone`, name: 'gone', primary: false, branch: 'wd/gone', prunable: true, homes: [], shells: [] },
]

const CONFIRM: WorktreeArchivePreflight = {
  path: `${CENTRAL}/docs`,
  refusals: [],
  ignored: ['_docs/', 'node_modules/', 'packages/web/dist/'],
  branch: 'wd/docs',
  unmergedCommits: 3,
}

const meta: Meta<typeof WorktreeList> = {
  title: 'Worktrees/WorktreeList',
  component: WorktreeList,
  decorators: [
    (Story) => (
      <div className="w-[320px] p-4">
        <Story />
      </div>
    ),
  ],
  args: { worktrees: WORKTREES, onArchive: () => {} },
}

export default meta
type Story = StoryObj<typeof WorktreeList>

export const List: Story = {}

export const Confirm: Story = { args: { step: { kind: 'confirm', preflight: CONFIRM } } }

export const Refused: Story = {
  args: { step: { kind: 'refused', preflight: { path: `${CENTRAL}/server`, refusals: ['home', 'running-shell'], ignored: [] } } },
}

export const Failed: Story = {
  args: { step: { kind: 'failed', path: `${CENTRAL}/docs`, error: "fatal: working trees containing submodules cannot be moved or removed" } },
}

function fakeSource(): WorktreeSource {
  let entries = WORKTREES
  return {
    worktrees: async (project) => ({ project, main: MAIN, worktrees: entries }) satisfies WorktreeInventory,
    worktreeArchivePreflight: async (_, path) => {
      const entry = entries.find((e) => e.path === path)
      return entry?.homes.length || entry?.shells.length ? { path, refusals: ['home'], ignored: [] } : { ...CONFIRM, path, branch: entry?.branch }
    },
    archiveWorktree: async (_, path) => {
      entries = entries.filter((e) => e.path !== path)
      return undefined
    },
  }
}

export const Dialog: StoryObj = {
  render: () => {
    const [open, setOpen] = useState(true)
    const [source] = useState(fakeSource)
    return <WorktreesDialog source={source} project={MAIN} label="WorkerDeck" open={open} onOpenChange={setOpen} />
  },
}

export const Rollout: StoryObj = {
  render: () => {
    const [source] = useState(fakeSource)
    return <WorktreeRollout source={source} project={MAIN} />
  },
}
