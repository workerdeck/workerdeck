import { useState } from 'react'
import { flushSync } from 'react-dom'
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
        blocking={pending}
        minimized={collapsed}
        onReopen={() => setCollapsed(false)}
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

export const KeyboardSubmission: Story = {
  args: { questions: [{ ...single, items: [...single.items, pack.items[2]!] }] },
  play: ({ canvasElement }) => {
    const button = (label: string) => {
      const match = Array.from(canvasElement.querySelectorAll('button')).find((element) => element.textContent.includes(label))
      if (!match) {
        throw new Error(`Missing button: ${label}`)
      }
      return match
    }
    const press = (key: string) => {
      const target = canvasElement.ownerDocument.activeElement
      if (!target || !canvasElement.contains(target)) {
        throw new Error(`No focused control for ${key}`)
      }
      flushSync(() => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
    }
    const first = button('SQLite')
    const second = button('Postgres')
    first.focus()
    press('ArrowDown')
    if (!second.matches(':focus')) {
      throw new Error('ArrowDown did not focus Postgres')
    }
    press('ArrowUp')
    if (!first.matches(':focus')) {
      throw new Error('ArrowUp did not focus SQLite')
    }
    press('2')
    press('Escape')
    if (canvasElement.querySelector('[data-slot="parked-questions"]')) {
      throw new Error('Escape did not minimize the card')
    }
    flushSync(() => button('? 1 question').click())
    flushSync(() => button('Next').click())
    flushSync(() => button('Skip').click())
    flushSync(() => button('Submit answers').click())
    const expected = { updatedAt: single.updatedAt, items: [{ choices: ['Postgres'] }, { choices: [], skipped: true }] }
    const actual = canvasElement.querySelector('pre')?.textContent
    if (actual !== JSON.stringify(expected, null, 2)) {
      throw new Error(`Unexpected submitted answer: ${actual}`)
    }
  },
}
