import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState, type ReactNode } from 'react'
import type { PromptAnswer, ToolItem, ToolStatus, Transcript, TranscriptItem } from '@workerdeck/transcript'
import { TranscriptView, type ToolRenderer, type TranscriptViewLane } from '../src/components/agent/TranscriptView.tsx'

const T0 = Date.UTC(2026, 11, 12, 9, 0, 0)

function codingSession(turns: number): TranscriptItem[] {
  const items: TranscriptItem[] = []
  const files = ['src/session/registry.ts', 'src/session/parking.ts', 'src/gateway/routes.ts', 'test/registry.test.ts']
  for (let turn = 0; turn < turns; turn++) {
    const at = T0 + turn * 90_000
    const file = files[turn % files.length]!
    const id = (part: string) => `${part}-${turn}`
    items.push({ kind: 'message', id: id('user'), role: 'user', at, text: PROMPTS[turn % PROMPTS.length]! })
    items.push({ kind: 'reasoning', id: id('think'), at, text: `The change belongs in ${file}; read it first, then check the callers.` })
    items.push({
      kind: 'tool',
      id: id('read'),
      name: 'Read',
      at,
      input: { file_path: file },
      status: 'done',
      output: { text: Array.from({ length: 40 }, (_, line) => `${line + 1}  export const value${line} = ${line}`).join('\n') },
    })
    items.push({
      kind: 'tool',
      id: id('grep'),
      name: 'Grep',
      at,
      input: { pattern: 'parkAfterIdleMs', path: 'src' },
      status: 'done',
      output: { text: `${file}:12\nsrc/config.ts:48\nsrc/gateway/routes.ts:210` },
    })
    items.push({
      kind: 'message',
      id: id('plan'),
      role: 'assistant',
      at,
      text: `\`${file}\` reads the timeout once at construction. I will move it behind a getter so a config reload reaches a live session.\n\n- keep the default at **5 minutes**\n- re-arm the timer when the value changes`,
    })
    items.push({
      kind: 'tool',
      id: id('edit'),
      name: 'Edit',
      at,
      input: { file_path: file },
      status: 'done',
      output: { text: 'The file has been updated.' },
      patch: {
        path: file,
        kind: 'update',
        hunks: [
          {
            oldStart: 10,
            oldLines: 3,
            newStart: 10,
            newLines: 5,
            lines: [
              ' export class Registry {',
              '-  readonly parkAfterIdleMs = config.parkAfterIdleMs',
              '+  get parkAfterIdleMs(): number {',
              '+    return this.config.parkAfterIdleMs',
              '+  }',
              ' }',
            ],
          },
        ],
      },
    })
    if (turn % 3 === 1) {
      const task = id('task')
      items.push({
        kind: 'tool',
        id: task,
        name: 'Task',
        at,
        input: {
          subagent_type: 'Explore',
          description: 'Find every caller of the timeout',
          prompt: 'List the callers of parkAfterIdleMs.',
        },
        status: 'done',
        output: { text: 'Three callers, all in src/session.' },
      })
      items.push({
        kind: 'tool',
        id: id('sub-grep'),
        parentId: task,
        name: 'Grep',
        at,
        input: { pattern: 'parkAfterIdleMs' },
        status: 'done',
        output: { text: '3 matches' },
      })
      items.push({
        kind: 'message',
        id: id('sub-text'),
        parentId: task,
        role: 'assistant',
        at,
        text: 'Three callers, all in `src/session`.',
      })
    }
    const failed = turn % 5 === 3
    items.push({
      kind: 'tool',
      id: id('test'),
      name: 'Bash',
      at,
      input: { command: 'pnpm vitest run test/registry.test.ts' },
      status: failed ? 'error' : 'done',
      output: {
        text: failed ? ' FAIL  test/registry.test.ts > re-arms the timer' : ' Test Files  1 passed (1)\n      Tests  14 passed (14)',
      },
      ...(failed && { error: 'Command failed with exit code 1' }),
    })
    if (turn % 7 === 6) {
      items.push({ kind: 'compaction', id: id('compact'), at, tokensBefore: 182_000, tokensAfter: 24_000 })
    }
    items.push({
      kind: 'message',
      id: id('answer'),
      role: 'assistant',
      at,
      text: failed
        ? 'The timer test fails: the re-arm reads the old value. I will fix the getter order next.'
        : `Done. \`${file}\` now reads the timeout live and the suite passes.`,
    })
    items.push({ kind: 'turn-end', id: id('end'), at: at + 42_000, durationMs: 42_000 + turn * 500, costUsd: 0.03 + turn * 0.002 })
  }
  items.push({ kind: 'file', id: 'file-summary', name: 'CHANGES.md', bytes: 2_140, description: 'what changed and why', url: '#' })
  return items
}

const PROMPTS = [
  'Make the park timeout reloadable without restarting the session.',
  'Check who else reads the timeout before we change it.',
  'Run the registry tests and fix whatever breaks.',
  'Now do the same for the dormancy timeout.',
]

const LONG = codingSession(40)

const STATUSES: ToolStatus[] = ['pending', 'running', 'awaiting-approval', 'done', 'error', 'denied']

function statusItems(): TranscriptItem[] {
  const items: TranscriptItem[] = [{ kind: 'message', id: 'user', role: 'user', text: 'Show me every tool state.' }]
  for (const status of STATUSES) {
    items.push({ kind: 'message', id: `label-${status}`, role: 'assistant', text: `A call that is \`${status}\`:` })
    items.push({
      kind: 'tool',
      id: `tool-${status}`,
      name: 'Bash',
      input: { command: 'pnpm build' },
      status,
      at: status === 'running' ? Date.now() - 12_000 : undefined,
      ...(status === 'running' && { live: 'packages/protocol built in 1.2s\npackages/core built in 4.8s\npackages/ui …' }),
      ...((status === 'done' || status === 'error') && {
        output: { text: 'packages/protocol built in 1.2s\npackages/core built in 4.8s' },
      }),
      ...(status === 'error' && { error: 'Command failed with exit code 2' }),
      ...(status === 'denied' && {
        error: 'Not on the release machine.',
        answeredBy: { author: { name: 'Ana' }, decision: 'deny' as const },
      }),
    })
  }
  items.push({ kind: 'message', id: 'label-truncated', role: 'assistant', text: 'A result the host cut short:' })
  items.push({
    kind: 'tool',
    id: 'tool-truncated',
    name: 'Read',
    input: { file_path: 'pnpm-lock.yaml' },
    status: 'done',
    at: T0,
    endedAt: T0 + 1_400,
    output: { text: "lockfileVersion: '9.0'\nimporters:\n  .:", truncated: true, totalChars: 412_800 },
  })
  items.push({ kind: 'notice', id: 'warning', level: 'warning', text: 'The lockfile is larger than the read limit.' })
  return items
}

const UNKNOWN: TranscriptItem[] = [
  { kind: 'message', id: 'user', role: 'user', text: 'Which accounts renewed last week?' },
  {
    kind: 'tool',
    id: 'crm',
    name: 'crm_lookup',
    input: { segment: 'enterprise', renewedAfter: '2026-12-05', limit: 20 },
    status: 'done',
    output: {
      text: 'Northwind Traders  renewed 2026-12-07  42 seats\nContoso Ltd        renewed 2026-12-09  18 seats\nFabrikam Inc       renewed 2026-12-10  7 seats',
    },
  },
  { kind: 'message', id: 'answer', role: 'assistant', text: 'Three enterprise accounts renewed. Checking the startup segment next.' },
  {
    kind: 'tool',
    id: 'crm-2',
    name: 'crm_lookup',
    input: { segment: 'startup', renewedAfter: '2026-12-05' },
    status: 'running',
    at: Date.now() - 8_000,
  },
]

type Weather = { city: string; high: number; low: number; sky: string }

const WEATHER_TOOLS: Record<string, ToolRenderer> = {
  get_weather: {
    title: 'Weather',
    summary: (tool) => (tool.input as { city: string }).city,
    activity: (tool) => `Checking the weather in ${(tool.input as { city: string }).city}…`,
    body: (tool) => {
      if (tool.status !== 'done') {
        return undefined
      }
      const weather = JSON.parse(tool.output?.text ?? '{}') as Weather
      return (
        <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '4px 10px', display: 'inline-block' }}>
          <strong>{weather.city}</strong> · {weather.sky} · {weather.high}° / {weather.low}°
        </div>
      )
    },
  },
}

const REGISTRY: TranscriptItem[] = [
  { kind: 'message', id: 'user', role: 'user', text: 'What is the weather in Vienna and Lisbon?' },
  {
    kind: 'tool',
    id: 'vienna',
    name: 'get_weather',
    input: { city: 'Vienna' },
    status: 'done',
    output: { text: JSON.stringify({ city: 'Vienna', high: 3, low: -2, sky: 'snow' } satisfies Weather) },
  },
  { kind: 'tool', id: 'lisbon', name: 'get_weather', input: { city: 'Lisbon' }, status: 'running', at: Date.now() - 6_000 },
]

type Chart = { title: string; values: number[] }

const CUSTOM: TranscriptItem[] = [
  { kind: 'message', id: 'user', role: 'user', text: 'Plot the weekly signups.' },
  { kind: 'message', id: 'intro', role: 'assistant', text: 'Signups by week, most recent last:' },
  { kind: 'custom', id: 'chart', type: 'bar-chart', data: { title: 'Weekly signups', values: [12, 18, 9, 24, 31, 27] } satisfies Chart },
  { kind: 'custom', id: 'unknown', type: 'not-registered', data: {} },
  {
    kind: 'message',
    id: 'outro',
    role: 'assistant',
    text: 'Week five was the launch. The `not-registered` item before this line has no renderer, so it is not drawn.',
  },
]

function BarChart({ chart }: { chart: Chart }) {
  const max = Math.max(...chart.values)
  return (
    <div style={{ padding: '4px 0 4px 2ch' }}>
      <div style={{ color: 'var(--fg-3)' }}>{chart.title}</div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 80 }}>
        {chart.values.map((value, index) => (
          <div key={index} title={String(value)} style={{ width: 24, height: `${(value / max) * 100}%`, background: 'var(--accent)' }} />
        ))}
      </div>
    </div>
  )
}

function Frame({ children, height = '100vh' }: { children: ReactNode; height?: string }) {
  return (
    <div style={{ height: `calc(${height} - 16px)`, display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>{children}</div>
  )
}

const meta: Meta<typeof TranscriptView> = {
  title: 'Agent/TranscriptView',
  component: TranscriptView,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <Frame>
        <Story />
      </Frame>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof TranscriptView>

export const LongCodingSession: Story = {
  args: { transcript: { items: LONG }, className: 'flex-1', stickyPrompt: true, scrubber: true },
}

export const EveryToolStatus: Story = {
  args: {
    transcript: { items: statusItems(), live: { state: 'working', since: Date.now() - 12_000, tokens: 18_400 } },
    className: 'flex-1',
  },
}

export const UnknownTool: Story = {
  args: { transcript: { items: UNKNOWN, live: { state: 'working' } }, className: 'flex-1' },
}

export const ToolRegistry: Story = {
  args: { transcript: { items: REGISTRY, live: { state: 'working' } }, tools: WEATHER_TOOLS, className: 'flex-1' },
}

export const CustomItem: Story = {
  args: {
    transcript: { items: CUSTOM },
    renderCustom: { 'bar-chart': (item) => <BarChart chart={item.data as Chart} /> },
    className: 'flex-1',
  },
}

const GATED: ToolItem = { kind: 'tool', id: 'deploy', name: 'Bash', input: { command: 'pnpm deploy --prod' }, status: 'awaiting-approval' }

function PromptSession() {
  const [items, setItems] = useState<TranscriptItem[]>([
    { kind: 'message', id: 'user', role: 'user', text: 'Ship it.' },
    { kind: 'message', id: 'plan', role: 'assistant', text: 'The build is green. Deploying needs your approval.' },
    GATED,
  ])
  const [step, setStep] = useState<'approval' | 'question' | 'done'>('approval')

  const transcript: Transcript = {
    items,
    live: step === 'done' ? { state: 'idle' } : { state: 'working' },
    prompts:
      step === 'approval'
        ? [
            {
              kind: 'approval',
              id: 'approve-deploy',
              toolId: 'deploy',
              title: 'Run this command?',
              detail: 'It publishes to production.',
              options: [
                { id: 'allow', label: 'Allow', tone: 'allow' },
                { id: 'always', label: 'Always allow pnpm deploy' },
                { id: 'deny', label: 'Deny', tone: 'deny' },
              ],
            },
          ]
        : step === 'question'
          ? [
              {
                kind: 'question',
                id: 'ask-region',
                questions: [
                  {
                    header: 'Region',
                    question: 'Which region goes first?',
                    options: [{ label: 'eu-central', description: 'Most of the traffic' }, { label: 'us-east' }],
                  },
                  {
                    header: 'Checks',
                    question: 'Which checks run after?',
                    options: [{ label: 'Smoke' }, { label: 'Load' }],
                    multiSelect: true,
                  },
                ],
              },
            ]
          : [],
  }

  const onPrompt = (promptId: string, answer: PromptAnswer) => {
    if (promptId === 'approve-deploy' && answer.kind === 'option') {
      const denied = answer.optionId === 'deny'
      setItems((current) =>
        current.map((item) =>
          item.id === 'deploy' && item.kind === 'tool'
            ? {
                ...item,
                status: denied ? 'denied' : 'done',
                ...(denied ? { error: answer.note } : { output: { text: 'Deployed 3 services.' } }),
                answeredBy: { author: { name: 'You' }, decision: denied ? 'deny' : 'allow' },
              }
            : item,
        ),
      )
      setStep(denied ? 'done' : 'question')
      return
    }
    if (answer.kind === 'answers') {
      setItems((current) => [
        ...current,
        { kind: 'notice', id: 'answers', level: 'info', text: `onPrompt(${promptId}): ${JSON.stringify(answer.answers)}` },
      ])
      setStep('done')
    }
    if (answer.kind === 'dismiss') {
      setItems((current) => [...current, { kind: 'notice', id: 'dismissed', level: 'warning', text: `onPrompt(${promptId}): dismissed` }])
      setStep('done')
    }
  }

  return <TranscriptView transcript={transcript} onPrompt={onPrompt} className="flex-1" />
}

export const Prompt: Story = {
  render: () => <PromptSession />,
}

const REPLY =
  'Parking tears the engine down and keeps a snapshot in memory. Dormancy writes that snapshot to disk and drops it from memory, so a server can hold hundreds of idle sessions. Waking reads it back and replays nothing.'

function StreamingSession() {
  const [length, setLength] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setLength((current) => (current >= REPLY.length + 40 ? 0 : current + 3)), 40)
    return () => clearInterval(timer)
  }, [])
  const streaming = length < REPLY.length
  const transcript: Transcript = {
    items: [
      ...LONG.slice(0, 30),
      { kind: 'message', id: 'ask', role: 'user', text: 'What is the difference between parking and dormancy?' },
      ...(length > 0
        ? [{ kind: 'message' as const, id: 'reply', role: 'assistant' as const, text: REPLY.slice(0, length), streaming }]
        : []),
    ],
    live: streaming ? { state: 'working' } : { state: 'idle' },
  }
  return <TranscriptView transcript={transcript} className="flex-1" />
}

export const Streaming: Story = {
  render: () => <StreamingSession />,
}

const SPEAKER_LANE: TranscriptViewLane = {
  render: (rows, index) => {
    const speaker = speakerOf(rows[index]?.items[0])
    return speaker === speakerOf(rows[index - 1]?.items[0]) ? null : <span style={{ color: 'var(--fg-3)' }}>{speaker}</span>
  },
}

function speakerOf(item: TranscriptItem | undefined): string | undefined {
  if (!item) {
    return undefined
  }
  return item.kind === 'message' && item.role === 'user' ? 'you' : 'bot'
}

export const Lane: Story = {
  args: { transcript: { items: LONG.slice(0, 24) }, lane: SPEAKER_LANE, workingRow: false, affordances: false, className: 'flex-1' },
}
