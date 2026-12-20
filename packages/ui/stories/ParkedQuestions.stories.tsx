import { useQuestionSplit } from '../src/components/agent/use-question-split.tsx'
import { useRef, useState } from 'react'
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

const longPack: ParkedQuestion = {
  ...pack,
  items: [
    {
      ...pack.items[0]!,
      options: pack.items[0]!.options.map((option) => ({
        ...option,
        description: 'Include release highlights, the migration timeline, and links to the upgrade guide. '.repeat(4),
      })),
    },
    pack.items[1]!,
  ],
}
const askRequest: PermissionRequest = { id: 'ask', toolUseId: 'ask', toolName: 'AskUserQuestion', input: { questions: longPack.items } }
const approval: PermissionRequest = { id: 'p1', toolUseId: 't1', toolName: 'Bash', input: { command: 'pnpm test' } }

type DemoProps = { width?: number; ask?: boolean; questions: ParkedQuestion[]; minimized?: boolean; blocking?: boolean }

function Demo({ width, ask, questions, minimized, blocking }: DemoProps) {
  const [open, setOpen] = useState(questions)
  const [collapsed, setCollapsed] = useState(minimized)
  const [pending, setPending] = useState(blocking || ask)
  const [answer, setAnswer] = useState<QuestionAnswer>()
  const panel = useRef<HTMLDivElement>(null)
  const split = useQuestionSplit(panel, !!width && (pending ? !!ask : !!open.length && !collapsed))
  const resolve = () => setPending(false)
  return (
    <div
      ref={panel}
      data-slot="session-panel"
      style={{ width, paddingRight: split.width }}
      className={width ? 'relative mx-auto flex h-[540px] flex-col overflow-hidden bg-bg text-fg' : 'mx-auto max-w-2xl bg-bg p-3 text-fg'}
    >
      {width ? (
        <div className="flex-1 overflow-auto p-3 font-mono">
          {Array.from({ length: 40 }, (_, i) => (
            <p key={i}>Checked release candidate {i + 1}.</p>
          ))}
        </div>
      ) : null}
      {split.divider}
      <ParkedQuestions
        width={split.width}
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
      {pending ? (
        <ApprovalPrompts width={split.width} requests={[ask ? askRequest : approval]} onApprove={resolve} onDeny={resolve} />
      ) : null}
      {width ? <input className="m-2 border p-2" placeholder="Send a message" /> : null}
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
    flushSync(() => button('? 1 question pack').click())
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

export const LongPack: Story = { args: { questions: [longPack], width: 670 } }
export const WideSplit: Story = { args: { questions: [longPack, single], width: 1050 } }
export const NarrowStacked: Story = { args: { questions: [longPack], width: 360 } }
function checkShiftTab(canvas: HTMLElement, split: boolean) {
  const choice = canvas.querySelector('[data-slot="question-prompt"] [role="group"] button')
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
  if (!choice || choice.dispatchEvent(event) !== split) {
    throw new Error('Shift+Tab should leave the first question only in the split layout')
  }
}

export const AskWide: Story = {
  args: { questions: [], ask: true, width: 1050 },
  play: ({ canvasElement }) => checkShiftTab(canvasElement, true),
}
export const AskNarrow: Story = {
  args: { questions: [], ask: true, width: 360 },
  play: ({ canvasElement }) => checkShiftTab(canvasElement, false),
}
