import type { Meta, StoryObj } from '@storybook/react-vite'
import type { PermissionRequest } from '@workerdeck/protocol'
import { ApprovalPrompts } from '../src/components/agent/ApprovalPrompts.tsx'

const LONG_PROMPT = [
  'You are scout, a temporary member of the deck team.',
  '',
  'Task: find out why `packages/server/test/registry.test.ts` flakes under load.',
  '',
  '1. Run the file in a loop with `--concurrency=1` and then without.',
  '2. Capture the first failing seed and the timing around it.',
  '3. Read the dormancy timers in `registry.ts` and the parking path.',
  '4. Propose the smallest fix; do not refactor the timers.',
  '5. Commit on a branch named `wd/registry-flake`.',
  '',
  'Constraints:',
  '- Do not touch packages/protocol.',
  '- Keep the test names as they are.',
  '- Stop after two hours of wall time and report what you have.',
  '',
  'When you are done, call agent_done with a summary, your commits and anything still open.',
].join('\n')

function request(id: string, toolName: string, input: Record<string, unknown>, extra: Partial<PermissionRequest> = {}): PermissionRequest {
  return { id, toolName, input, toolUseId: `tu-${id}`, ...extra }
}

const meta: Meta<typeof ApprovalPrompts> = {
  title: 'Agent/ApprovalPrompts',
  component: ApprovalPrompts,
  args: { onApprove: () => {}, onDeny: () => {} },
  decorators: [
    (Story) => (
      <div data-slot="session-panel" style={{ background: 'var(--bg)', padding: 12, maxWidth: 760 }}>
        <Story />
      </div>
    ),
  ],
}
export default meta

type Story = StoryObj<typeof ApprovalPrompts>

export const ShellProposal: Story = {
  args: {
    requests: [
      request('sp', 'mcp__workerdeck__shell_propose', {
        command: 'pnpm --filter @workerdeck/server test',
        description: 'Run the server tests',
      }),
    ],
  },
}

export const ShellProposalSecret: Story = {
  args: {
    requests: [request('sps', 'mcp__workerdeck__shell_propose', { command: 'npm login', description: 'Sign in to npm', secret: true })],
  },
}

export const AgentCreate: Story = {
  args: {
    requests: [
      request('ac', 'mcp__workerdeck__agent_create', {
        name: 'docs-writer',
        cwd: '/Users/me/projects/deck',
        prompt: 'Rewrite docs/GOTCHAS.md § Parking so it matches the new dormancy timers.',
        profile: 'default',
        engine: 'claude',
        model: 'claude-opus-5-5',
        reasoningEffort: 'high',
        permissionMode: 'acceptEdits',
        temporary: false,
      }),
    ],
  },
}

export const AgentCreateTemporaryLongPrompt: Story = {
  args: {
    requests: [
      request('act', 'mcp__workerdeck__agent_create', {
        name: 'scout',
        cwd: '/Users/me/projects/deck/.worktrees/registry-flake',
        prompt: LONG_PROMPT,
        profile: 'silkweave',
        engine: 'codex',
        model: 'gpt-5.5-codex',
        reasoningEffort: 'medium',
        permissionMode: 'default',
        temporary: true,
      }),
    ],
  },
}

export const AgentCreateBypass: Story = {
  args: {
    requests: [
      request('acb', 'agent_create', {
        name: 'janitor',
        cwd: '/Users/me/projects/deck',
        prompt: 'Delete every stale branch older than 30 days.',
        engine: 'claude',
        permissionMode: 'bypassPermissions',
        temporary: true,
      }),
    ],
  },
}

export const AgentCreateDontAsk: Story = {
  args: {
    requests: [
      request('acd', 'agent_create', {
        name: 'linter',
        cwd: '/Users/me/projects/deck',
        prompt: 'Run pnpm lint and fix what it reports.',
        engine: 'gemini',
        permissionMode: 'dontAsk',
        temporary: false,
      }),
    ],
  },
}

export const AgentUpdate: Story = {
  args: {
    requests: [
      request(
        'au',
        'mcp__workerdeck__agent_update',
        {
          id: 'a1',
          agent: 'scout',
          self: false,
          changes: [
            { setting: 'profile', before: 'default', after: 'silkweave' },
            { setting: 'model', before: 'claude-opus-5-5' },
            { setting: 'permissionMode', before: 'default', after: 'bypassPermissions' },
          ],
          name: 'scout-2',
          keep: true,
        },
        { description: "Applies at scout's next conversation." },
      ),
    ],
  },
}

export const AgentUpdateSelf: Story = {
  args: {
    requests: [
      request(
        'aus',
        'agent_update',
        { id: 'l1', agent: 'Nova', self: true, changes: [{ setting: 'reasoningEffort', before: 'medium', after: 'high' }] },
        { description: "Applies at Nova's next conversation." },
      ),
    ],
  },
}
