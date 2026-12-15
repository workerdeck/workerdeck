import { useEffect, useState } from 'react'
import { usageIsStale, usagePercent, type UsageWindowRow } from '@workerdeck/protocol'
import { RotateCcw } from 'lucide-react'
import { cn } from '../../lib/utils.ts'
import { formatAgoPrecise, formatCountdown, formatRateLimitWindowLong, rateLimitWindowSeconds } from '../../lib/format.ts'
import { meterTintClass, SETUP_TOKEN_USAGE_NOTE, usageStatus } from '../../lib/status.ts'

export function useMinuteClock(active = true): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

type UsageMetersProps = {
  windows: UsageWindowRow[]
  now?: number
  className?: string
  usesSetupToken?: boolean
}

export function UsageMeters({ windows, now, className, usesSetupToken }: UsageMetersProps) {
  const ownClock = useMinuteClock(now === undefined)
  const clock = now ?? ownClock
  return (
    <div className={cn('flex flex-col gap-5', className)}>
      {windows.map((window) => (
        <UsageMeter key={window.key} window={window} now={clock} />
      ))}
      {usesSetupToken ? <p className="text-body-sm text-fg-4">{SETUP_TOKEN_USAGE_NOTE}</p> : null}
    </div>
  )
}

function UsageMeter({ window, now }: { window: UsageWindowRow; now: number }) {
  const { key: windowKey, info, updatedAt, inferredReset } = window
  const utilization = usagePercent(info)
  // Drawn differently rather than hidden: this is still the best answer anyone has, it is just not a claim about
  // right now, and a stale reading asserted as current is how a number from two days ago passes for the truth.
  const stale = usageIsStale(window, now)
  const resetsAtMs = info.resetsAt !== undefined ? info.resetsAt * 1000 : undefined
  const duration = rateLimitWindowSeconds(windowKey)
  const remaining = resetsAtMs !== undefined ? (resetsAtMs - now) / 1000 : undefined
  const pace =
    duration !== undefined && remaining !== undefined && remaining > 0 && remaining < duration
      ? (duration - remaining) / duration
      : undefined
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate text-body-sm text-fg-1">{formatRateLimitWindowLong(windowKey)}</span>
        <span
          className={cn(
            'shrink-0 font-mono text-body-sm font-medium',
            info.status === 'rejected' ? 'text-danger' : stale ? 'text-fg-4' : 'text-fg-1',
          )}
        >
          {utilization === undefined ? 'Usage unavailable' : `${utilization.toFixed(0)}% used`}
        </span>
      </div>
      {utilization !== undefined ? (
        <div className="relative mt-2 h-2 rounded-full bg-border">
          <div
            className={cn('h-full rounded-full', meterTintClass(utilization), stale && 'opacity-40')}
            style={{ width: `${Math.min(100, Math.max(2, utilization))}%` }}
          />
          {pace !== undefined ? (
            <span
              aria-hidden
              title="Spent evenly, usage would be here by now"
              className="absolute -top-1 h-4 w-0.5 -translate-x-1/2 rounded-full bg-fg-1"
              style={{ left: `${Math.min(100, Math.max(0, pace * 100))}%` }}
            />
          ) : null}
        </div>
      ) : null}
      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-label text-fg-4">
        {resetsAtMs !== undefined ? (
          <span className="inline-flex items-center gap-1">
            <RotateCcw className="size-3" /> Resets in {formatCountdown(resetsAtMs, now)}
          </span>
        ) : null}
        {info.isUsingOverage ? <span className="text-warning">overage</span> : null}
        {utilization === undefined || info.status === 'rejected' ? (
          <span className={cn(info.status === 'rejected' && 'text-danger', info.status === 'allowed_warning' && 'text-warning')}>
            {usageStatus(info.status)}
          </span>
        ) : null}
        {inferredReset ? <span>window reset · nothing reported since</span> : null}
        {updatedAt && !inferredReset ? (
          <span className={cn(stale && 'text-warning')}>
            {stale ? 'last reported ' : ''}
            {formatAgoPrecise(updatedAt, now)}
          </span>
        ) : null}
      </div>
    </div>
  )
}
