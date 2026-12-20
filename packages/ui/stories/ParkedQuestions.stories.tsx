import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ParkedQuestion, PermissionRequest, QuestionAnswer } from '@workerdeck/protocol'
import { initialTranscriptState } from '@workerdeck/react'
import { ApprovalPrompts } from '../src/components/agent/ApprovalPrompts.tsx'
import { ParkedQuestions } from '../src/components/agent/ParkedQuestions.tsx'
import { StatusBar } from '../src/components/agent/StatusBar.tsx'

const single: ParkedQuestion = {
  id: 'q1',
  state: 'open',
  askedBy: { sessionId: 's1', name: 'Builder' },
  askedAt: 1,
  updatedAt: 1,
  context: 'The cache is **local to this workspace**. I can keep building the import job meanwhile.',
  items: [
    {
      header: 'Database',
      question: 'Where should I store the import cache?',
      options: [
        { label: 'SQLite', description: 'Keep everything in one file.' },
        { label: 'Postgres', description: 'Share the cache between workers.' },
      ],
    },
  ],
}

const pack: ParkedQuestion = {
  ...single,
  id: 'q3',
  context: 'I can prepare the release while you review these details.',
  items: [
    {
      header: 'Channels',
      question: 'Where should we announce the release?',
      multiSelect: true,
      options: [{ label: 'Changelog' }, { label: 'Team chat' }, { label: 'Newsletter' }],
    },
    { header: 'Timing', question: 'When should the announcement go out?', options: [{ label: 'After rollout' }, { label: 'Tomorrow' }] },
    { header: 'Headline', question: 'What headline should we use?', options: [] },
    { header: 'Sign-off', question: 'Who should review the draft?', options: [{ label: 'Lead' }, { label: 'Writer' }] },
  ],
}

const approval: PermissionRequest = { id: 'p1', toolUseId: 't1', toolName: 'Bash', input: { command: 'pnpm test' } }

type DemoProps = { questions: ParkedQuestion[]; minimized?: boolean; blocking?: boolean }

function Demo({ questions, minimized, blocking }: DemoProps) {
  const [open, setOpen] = useState(questions)
  const [collapsed, setCollapsed] = useState(minimized)
  const [pending, setPending] = useState(blocking)
  const [answer, setAnswer] = useState<QuestionAnswer>()
  const resolve = () => setPending(false)
  return (
    <div data-slot="session-panel" className="mx-auto max-w-2xl bg-bg p-3 text-fg">
      <ParkedQuestions
        open={open}
        hidden={pending || collapsed}
        onMinimize={() => setCollapsed(true)}
        onAnswer={(id, value) => {
          setAnswer(value)
          setOpen(open.filter((question) => question.id !== id))
        }}
      />
      {pending ? <ApprovalPrompts requests={[approval]} onApprove={resolve} onDeny={resolve} /> : null}
      <StatusBar
        state={{ ...initialTranscriptState, questions: open, status: pending ? 'awaiting_approval' : 'running' }}
        placement="bottom"
        onOpenQuestions={() => setCollapsed(false)}
      />
      {answer ? <pre className="mt-3 text-label whitespace-pre-wrap">{JSON.stringify(answer, null, 2)}</pre> : null}
    </div>
  )
}

const meta: Meta<typeof Demo> = { title: 'Agent/ParkedQuestions', component: Demo }
export default meta
type Story = StoryObj<typeof Demo>

export const Single: Story = { args: { questions: [single] } }
export const Pack: Story = { args: { questions: [pack] } }
export const MinimizedChip: Story = { args: { questions: [single, pack], minimized: true } }
export const EditedByTeammate: Story = {
  args: { questions: [{ ...single, updatedBy: { sessionId: 's2', name: 'Astra-Review' }, updatedAt: 2 }] },
}
export const BlockingApproval: Story = { args: { questions: [single, pack], blocking: true } }
