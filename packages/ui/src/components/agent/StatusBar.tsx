import { useEffect, useState, type ReactNode } from 'react'
import type { ConnectionState, TranscriptState } from '@workerdeck/react'
import type { ContextUsage, ProfileEngine, RateLimitInfo, SessionTask } from '@workerdeck/protocol'
import { taskCountLabel, taskSummary, usagePercent } from '@workerdeck/protocol'
import { RefreshCw, WifiOff } from 'lucide-react'
import { Badge } from '../ui/Badge.tsx'
import { ProgressRing } from '../ui/ProgressRing.tsx'
import { Spinner } from '../ui/Spinner.tsx'
import { Tip } from '../ui/Tooltip.tsx'
import { cn } from '../../lib/utils.ts'
import { formatCost, formatCountdown, formatTokens } from '../../lib/format.ts'
import { contextNote } from '../../lib/context-note.ts'
import { meterColorClass, SETUP_TOKEN_USAGE_NOTE, usageStatus } from '../../lib/status.ts'
import { cssColor } from '../../lib/css.ts'
import { STATUS_META } from './status.ts'
import { useMotionClock } from './motion-clock.ts'

export interface StatusBarProps {
  state: TranscriptState
  usesSetupToken?: boolean
  rateLimits?: Record<string, RateLimitInfo>
  connection?: ConnectionState
  onOpenStatus?: () => void
  onOpenContext?: () => void
  onOpenUsage?: () => void
  tasks?: readonly SessionTask[]
  onOpenTasks?: () => void
  onOpenQuestions?: () => void
  controls?: ReactNode
  actions?: ReactNode
  placement?: 'top' | 'bottom'
  className?: string
}

const LINK_META: Record<Exclude<ConnectionState, 'live'>, { label: string; variant: 'neutral' | 'warning' | 'danger'; down: boolean }> = {
  connecting: { label: 'Connecting…', variant: 'neutral', down: false },
  reconnecting: { label: 'Reconnecting…', variant: 'warning', down: false },
  offline: { label: 'Offline', variant: 'danger', down: true },
  unreachable: { label: 'Gateway unreachable', variant: 'danger', down: true },
}

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

function ContextMeter({ usage, engine }: { usage: ContextUsage; engine: ProfileEngine | undefined }) {
  const note = contextNote(engine)
  return (
    <Tip
      content={
        <div className="flex max-w-64 min-w-44 flex-col gap-1 py-0.5">
          {usage.categories.map((c) => (
            <div key={c.name} className="flex items-center gap-2">
              <span className="size-2 shrink-0 rounded-full bg-fg-4" style={cssColor(c.color) ? { backgroundColor: c.color } : undefined} />
              <span className="flex-1">{c.name}</span>
              <span className="font-mono text-fg-3">{formatTokens(c.tokens)}</span>
            </div>
          ))}
          <div className="mt-0.5 flex items-center justify-between gap-2 border-t border-border pt-1">
            <span>Total</span>
            <span className="font-mono text-fg-3">
              {formatTokens(usage.totalTokens)} / {formatTokens(usage.maxTokens)} ({usage.percentage.toFixed(0)}%)
            </span>
          </div>
          {note ? (
            <div className="mt-0.5 flex flex-col gap-1 border-t border-border pt-1 text-fg-3">
              <span>{note.summary}</span>
              <span>{note.hint}</span>
            </div>
          ) : null}
        </div>
      }
    >
      <span className={cn('inline-flex cursor-default items-center gap-1 font-mono text-label', meterColorClass(usage.percentage))}>
        Ctx {formatTokens(usage.totalTokens)}
      </span>
    </Tip>
  )
}

function RateLimitMeter({
  label,
  info,
  now,
  usesSetupToken,
}: {
  label: string
  info: RateLimitInfo
  now: number
  usesSetupToken?: boolean
}) {
  const pct = usagePercent(info)
  const resetsAtMs = info.resetsAt !== undefined ? info.resetsAt * 1000 : undefined
  return (
    <Tip
      content={
        <div className="flex min-w-36 flex-col gap-1 py-0.5">
          <div className="flex items-center justify-between gap-2">
            <span>{label} usage</span>
            <span className="font-mono text-fg-3">{pct !== undefined ? `${pct.toFixed(1)}%` : 'Usage unavailable'}</span>
          </div>
          {resetsAtMs !== undefined ? (
            <div className="flex items-center justify-between gap-2">
              <span>Resets in</span>
              <span className="font-mono text-fg-3">{formatCountdown(resetsAtMs, now)}</span>
            </div>
          ) : null}
          {info.isUsingOverage ? <div className="text-warning">Using overage</div> : null}
          {info.status === 'rejected' || pct === undefined ? (
            <div className={cn(info.status === 'rejected' && 'text-danger')}>{usageStatus(info.status)}</div>
          ) : null}
          {usesSetupToken ? <div className="max-w-64">{SETUP_TOKEN_USAGE_NOTE}</div> : null}
        </div>
      }
    >
      <span
        className={cn(
          'cursor-default font-mono text-label whitespace-nowrap',
          info.status === 'rejected' ? 'text-danger' : pct === undefined ? 'text-fg-3' : meterColorClass(pct),
        )}
      >
        {pct !== undefined ? <ProgressRing value={pct} className="mr-1 inline-block align-middle" /> : null}
        {label}
        {pct !== undefined ? ` ${pct.toFixed(0)}%` : ` ${usageStatus(info.status)}`}
        {resetsAtMs !== undefined ? <span className="text-fg-4"> · {formatCountdown(resetsAtMs, now)}</span> : null}
      </span>
    </Tip>
  )
}

function Slot({ onClick, hint, children }: { onClick?: () => void; hint: string; children: ReactNode }) {
  if (!onClick) {
    return <>{children}</>
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={hint}
      className="rounded-md py-0.5 leading-4 transition-colors outline-none hover:bg-surface-hover focus-visible:bg-surface-hover"
    >
      {children}
    </button>
  )
}

export function StatusBar({
  state,
  rateLimits,
  usesSetupToken,
  connection,
  onOpenStatus,
  onOpenContext,
  onOpenUsage,
  tasks,
  onOpenTasks,
  onOpenQuestions,
  controls,
  actions,
  placement = 'top',
  className,
}: StatusBarProps) {
  const meta = STATUS_META[state.status]
  const now = useNow()
  const windows = rateLimits ?? state.rateLimits
  const session = windows?.five_hour
  const weekly = windows?.seven_day
  const link: ConnectionState = connection ?? 'live'
  useMotionClock(link !== 'live' && !LINK_META[link].down)
  const taskCount = tasks && tasks.length > 0 ? taskSummary(tasks) : undefined
  return (
    <div
      data-slot="status-bar"
      className={cn(
        'flex h-[var(--wd-status-bar-height)] items-baseline gap-2 overflow-x-auto overflow-y-hidden border-border bg-surface p-1.5 whitespace-nowrap [scrollbar-width:none] [&>*]:shrink-0',
        placement === 'bottom' ? undefined : 'border-b',
        className,
      )}
    >
      <Slot onClick={onOpenStatus} hint="Session info">
        {link === 'live' ? (
          <Badge variant={meta.variant} dot={!meta.busy} className="items-baseline">
            {meta.busy ? <Spinner className="size-3 self-center text-current" /> : null}
            {meta.label}
          </Badge>
        ) : (
          <Badge variant={LINK_META[link].variant} dot={false} className="items-baseline">
            {LINK_META[link].down ? (
              <WifiOff className="size-3 self-center text-current" />
            ) : (
              <span className="inline-flex size-3 animate-spin self-center text-current">
                <RefreshCw className="size-full" />
              </span>
            )}
            {LINK_META[link].label}
          </Badge>
        )}
      </Slot>
      {state.capabilities.contextUsage && state.contextUsage ? (
        <Slot onClick={onOpenContext} hint="Context breakdown">
          <ContextMeter usage={state.contextUsage} engine={state.engine} />
        </Slot>
      ) : null}
      {session || weekly ? (
        <Slot onClick={onOpenUsage} hint="Plan usage">
          <span className="inline-flex items-baseline gap-2">
            {session ? <RateLimitMeter usesSetupToken={usesSetupToken} label="Session" info={session} now={now} /> : null}
            {weekly ? <RateLimitMeter usesSetupToken={usesSetupToken} label="Weekly" info={weekly} now={now} /> : null}
          </span>
        </Slot>
      ) : null}
      {taskCount ? (
        <Slot onClick={onOpenTasks} hint="Tasks">
          <span className="text-label text-fg-3">
            <span className={cn('tabular-nums', taskCount.running > 0 ? 'text-info' : undefined)}>{taskCountLabel(taskCount)}</span> tasks
          </span>
        </Slot>
      ) : null}
      {controls ? <span className="self-center">{controls}</span> : null}
      <span className="flex-1" />
      <span className="font-mono text-label text-fg-3">{formatCost(state.costUsd ?? (state.totalCostUsd || undefined))}</span>
      {onOpenQuestions && state.questions?.length ? (
        <button
          type="button"
          onClick={onOpenQuestions}
          title="Open parked questions"
          aria-label={`Open parked questions (${state.questions.length})`}
          className="sticky right-0 rounded-md bg-surface px-1 font-mono text-label font-semibold text-warning tabular-nums hover:bg-surface-hover"
        >
          ? {state.questions.length}
        </button>
      ) : null}
      {actions ? <span className="self-center">{actions}</span> : null}
    </div>
  )
}
