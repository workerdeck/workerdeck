import type { ReactNode } from 'react'
import { cn } from '../../lib/utils.ts'
import { Button } from './Button.tsx'

export function Empty({
  icon,
  dimIcon = true,
  title,
  description,
  action,
  onAction,
}: {
  icon: ReactNode
  dimIcon?: boolean
  title: string
  description?: ReactNode
  action?: string
  onAction?: () => void
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-5 py-8 text-center">
      <div className={cn('text-fg-4 [&_svg]:size-7', dimIcon && 'opacity-60')}>{icon}</div>
      <p className="text-body-sm font-medium text-fg-2">{title}</p>
      {description ? <p className="max-w-[26ch] text-balance text-label leading-relaxed text-fg-4">{description}</p> : null}
      {action && onAction ? (
        <Button variant="outline" size="sm" className="mt-1" onClick={onAction}>
          {action}
        </Button>
      ) : null}
    </div>
  )
}

export function EmptyKey({ children }: { children: ReactNode }) {
  return <span className="rounded border border-border px-1 font-mono text-fg-3">{children}</span>
}
