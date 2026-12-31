import type { ContextUsage, ContextUsageCategory, ProfileEngine } from '@workerdeck/protocol'
import { ChevronRight } from 'lucide-react'
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ui/Dialog.tsx'
import { cn } from '../../lib/utils.ts'
import { formatTokens } from '../../lib/format.ts'
import { cssColor } from '../../lib/css.ts'
import { contextNote, inWindow } from '../../lib/context-note.ts'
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
          <Breakdown
            title={usage.estimated ? 'Breakdown (estimated)' : 'Breakdown'}
            categories={inWindow(usage.categories)}
            maxTokens={usage.maxTokens}
          />
          <Breakdown
            title="Loaded on demand, not in the window"
            categories={usage.categories.filter((category) => category.kind === 'deferred')}
          />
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

function Breakdown({ title, categories, maxTokens }: { title: string; categories: ContextUsageCategory[]; maxTokens?: number }) {
  if (categories.length === 0) {
    return null
  }
  return (
    <div className="mt-5">
      <h3 className="text-label font-medium text-fg-3">{title}</h3>
      <div className="mt-2 flex flex-col gap-3">
        {categories.map((category) => (
          <CategoryRow key={category.name} category={category} maxTokens={maxTokens} />
        ))}
      </div>
    </div>
  )
}

function CategoryRow({ category, maxTokens }: { category: ContextUsageCategory; maxTokens?: number }) {
  const color = cssColor(category.color)
  const row = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <span className="size-2 shrink-0 rounded-full bg-fg-4" style={color ? { backgroundColor: color } : undefined} />
          <span className="truncate text-body-sm text-fg-1">{category.name}</span>
          {category.items?.length ? (
            <ChevronRight aria-hidden className="size-3 shrink-0 text-fg-3 transition-transform group-open:rotate-90" />
          ) : null}
        </span>
        <span className="shrink-0 font-mono text-label text-fg-3">{formatTokens(category.tokens)}</span>
      </div>
      {maxTokens === undefined ? null : (
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-border">
          <div
            className="h-full rounded-full bg-fg-4"
            style={{ width: `${Math.min(100, (category.tokens / Math.max(maxTokens, 1)) * 100)}%`, backgroundColor: color }}
          />
        </div>
      )}
    </>
  )
  if (!category.items?.length) {
    return <div>{row}</div>
  }
  return (
    <details className="group">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">{row}</summary>
      <ul className="mt-2 flex flex-col gap-1 pl-4">
        {category.items.map((item) => (
          <li key={item.name} className="flex items-baseline justify-between gap-3 text-label text-fg-3">
            <span className="min-w-0 truncate" title={item.name}>
              {item.name}
            </span>
            <span className="shrink-0 font-mono">{formatTokens(item.tokens)}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}
