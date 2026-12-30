import type { ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { FACE_ANIMALS, FACE_SWATCHES } from '@workerdeck/protocol'
import { SessionItem } from '../src/components/agent/SessionItem.tsx'
import { makeRow } from './session-fixtures.ts'

const meta: Meta = { title: 'Sessions/Context fill' }
export default meta
const levels = [0, 19, 20, 30, 50, 92, 100]
const names = ['Astra', 'Orbit', 'Clover', 'Ember', 'Pixel', 'Relay', 'Fern']

export const Rows: StoryObj = {
  render: () => (
    <div data-face-paused className="grid w-max grid-cols-4 gap-4 text-body-sm">
      {['Rest', 'Hover', 'Selected', 'Needs you'].map((mode) => (
        <section className="grid w-[244px] gap-2" key={mode}>
          <h2 className="font-medium text-fg-1">{mode}</h2>
          {levels.map((percentage, i) => {
            const id = names[i]!
            const attention = mode === 'Needs you'
            const row = makeRow({
              id,
              title: id,
              activity: { kind: 'reading', text: 'Reading', since: Date.now() },
              agent: i === 5 ? undefined : { id, name: id, face: { v: 2, animal: FACE_ANIMALS[i]!, color: FACE_SWATCHES[i]! } },
              status: attention ? 'awaiting_approval' : 'running',
              pendingPermissionCount: attention ? 1 : 0,
              contextUsage: { percentage, totalTokens: percentage * 2000, maxTokens: 200000 },
            })
            return (
              <div className="flex min-w-0 items-center gap-2" key={id}>
                <span className="w-9 shrink-0 text-right text-label text-fg-3 tabular-nums">{percentage}%</span>
                <SessionItem
                  row={row}
                  liveStatus
                  className={mode === 'Hover' ? 'min-w-0 bg-row-hover' : 'min-w-0'}
                  active={mode === 'Selected'}
                />
              </div>
            )
          })}
        </section>
      ))}
    </div>
  ),
}

const CODEX = { maxTokens: 872_000, autoCompactAt: 244_800 }
const CLAUDE = { maxTokens: 1_000_000, autoCompactAt: 967_000 }

function Card({
  i,
  tokens,
  window,
  codex,
  mode,
}: {
  i: number
  tokens: number
  window: { maxTokens: number; autoCompactAt?: number }
  codex: boolean
  mode?: string
}) {
  const id = names[i % names.length]!
  const attention = mode?.startsWith('Needs you')
  const row = makeRow({
    id,
    title: id,
    engine: codex ? 'codex' : 'claude',
    model: codex ? 'gpt-6.3-astra' : 'claude-opus-5-6',
    statusLabel: { text: 'Completed Review', setAt: Date.now() },
    agent: { id, name: id, face: { v: 2, animal: FACE_ANIMALS[i]!, color: FACE_SWATCHES[i]! } },
    status: attention ? 'awaiting_approval' : 'idle',
    pendingPermissionCount: attention ? 1 : 0,
    contextUsage: { ...window, totalTokens: tokens, percentage: (tokens / window.maxTokens) * 100 },
  })
  return (
    <SessionItem
      row={row}
      className={mode === 'Hover' ? 'min-w-0 bg-row-hover' : 'min-w-0'}
      active={mode?.toLowerCase().endsWith('selected')}
    />
  )
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-28 shrink-0 text-right text-label text-fg-3 tabular-nums">{label}</span>
      <div className="w-[300px]">{children}</div>
    </div>
  )
}

function kilo(tokens: number): string {
  return `${Math.round(tokens / 1000)}k`
}

export const CompactionMarker: StoryObj = {
  render: () => (
    <div data-face-paused className="flex w-max flex-col gap-6 text-body-sm">
      <section className="grid gap-2">
        <h2 className="font-medium text-fg-1">SH-Review at 155k: today, then the real window</h2>
        <Labelled label="Today, of 258k">
          <Card i={0} codex tokens={155_000} window={{ maxTokens: 258_400 }} />
        </Labelled>
        <Labelled label="New, of 872k">
          <Card i={0} codex tokens={155_000} window={CODEX} />
        </Labelled>
      </section>
      <section className="grid gap-2">
        <h2 className="font-medium text-fg-1">Codex, auto-compact on (245k of 872k)</h2>
        {[10_000, 60_000, 120_000, 180_000, 200_000, 240_000].map((tokens, i) => (
          <Labelled key={tokens} label={kilo(tokens)}>
            <Card i={i} codex tokens={tokens} window={CODEX} />
          </Labelled>
        ))}
      </section>
      <section className="grid gap-2">
        <h2 className="font-medium text-fg-1">Claude, auto-compact on (967k of 1M)</h2>
        {[100_000, 500_000, 800_000, 940_000].map((tokens, i) => (
          <Labelled key={tokens} label={kilo(tokens)}>
            <Card i={i} codex={false} tokens={tokens} window={CLAUDE} />
          </Labelled>
        ))}
      </section>
      <section className="grid gap-2">
        <h2 className="font-medium text-fg-1">Claude, auto-compact off (unchanged)</h2>
        {[100_000, 250_000, 350_000, 600_000].map((tokens, i) => (
          <Labelled key={tokens} label={kilo(tokens)}>
            <Card i={i} codex={false} tokens={tokens} window={{ maxTokens: CLAUDE.maxTokens }} />
          </Labelled>
        ))}
      </section>
      <section className="grid gap-2">
        <h2 className="font-medium text-fg-1">Codex row states at 155k</h2>
        {['Rest', 'Hover', 'Selected', 'Needs you', 'Needs you, selected'].map((mode, i) => (
          <Labelled key={mode} label={mode}>
            <Card i={i} codex tokens={155_000} window={CODEX} mode={mode} />
          </Labelled>
        ))}
      </section>
    </div>
  ),
}
