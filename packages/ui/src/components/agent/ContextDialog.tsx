import type { ContextUsage, ProfileEngine } from '@workerdeck/protocol'
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ui/Dialog.tsx'
import { cn } from '../../lib/utils.ts'
import { formatTokens } from '../../lib/format.ts'
import { cssColor } from '../../lib/css.ts'
import { contextNote } from '../../lib/context-note.ts'
import { meterTintClass } from '../../lib/status.ts'

export interface ContextDialogProps {
  usage?: ContextUsage
  engine?: ProfileEngine
  open: boolean
  onOpenChange: (open: boolean) => void
  className?: string
}

export interface ContextPanelProps {
  usage?: ContextUsage
  engine?: ProfileEngine
}

export function ContextDialog({ usage, engine, open, onOpenChange, className }: ContextDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={className}>
        <DialogHeader title="Context" description={usage?.model} />
        <DialogBody>
          <ContextPanel usage={usage} engine={engine} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

export function ContextPanel({ usage, engine }: ContextPanelProps) {
  const note = contextNote(engine)
  return (
    <>
      {!usage ? (
        <p className="py-6 text-center text-body-sm text-fg-4">No reading yet - the context window is measured after a turn completes.</p>
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-label text-fg-3">Used</span>
            <span className="font-mono text-body-sm text-fg-1">
              {formatTokens(usage.totalTokens)} / {formatTokens(usage.maxTokens)} · {usage.percentage.toFixed(0)}%
            </span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-border">
            <div
              className={cn('h-full rounded-full', meterTintClass(usage.percentage))}
              style={{ width: `${Math.min(100, Math.max(2, usage.percentage))}%` }}
            />
          </div>
          {usage.autoCompactAt === undefined ? null : (
            <div className="mt-2 flex items-baseline justify-between gap-4">
              <span className="text-label text-fg-3">Compacts by itself at</span>
              <span className="font-mono text-body-sm text-fg-1">{formatTokens(usage.autoCompactAt)}</span>
            </div>
          )}
          {usage.categories.length > 0 ? (
            <div className="mt-5">
              <h3 className="text-label font-medium text-fg-3">Breakdown</h3>
              <div className="mt-2 flex flex-col gap-3">
                {usage.categories.map((category) => {
                  const share = (category.tokens / Math.max(usage.maxTokens, 1)) * 100
                  const color = cssColor(category.color)
                  return (
                    <div key={category.name}>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="size-2 shrink-0 rounded-full bg-fg-4" style={color ? { backgroundColor: color } : undefined} />
                          <span className="truncate text-body-sm text-fg-1">{category.name}</span>
                        </span>
                        <span className="shrink-0 font-mono text-label text-fg-3">{formatTokens(category.tokens)}</span>
                      </div>
                      <div className="mt-1 h-1 overflow-hidden rounded-full bg-border">
                        <div
                          className="h-full rounded-full bg-fg-4"
                          style={{
                            width: `${Math.min(100, share)}%`,
                            backgroundColor: color,
                          }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : null}
        </>
      )}
      {note ? (
        <div className="mt-5 border-t border-border pt-4">
          <h3 className="text-label font-medium text-fg-3">How Codex uses this window</h3>
          <p className="mt-2 text-body-sm text-fg-2">{note.summary}</p>
          {note.detail.map((line) => (
            <p key={line} className="mt-2 text-body-sm text-fg-3">
              {line}
            </p>
          ))}
          <p className="mt-2 text-body-sm text-warning">{note.caveat}</p>
        </div>
      ) : null}
    </>
  )
}
