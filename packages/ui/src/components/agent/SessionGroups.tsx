import type { HTMLAttributes, ReactNode } from 'react'
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react'
import { groupFoldSummary } from '@workerdeck/protocol'
import type { SessionGroup } from '@workerdeck/protocol'
import { Button } from '../ui/Button.tsx'
import { cn } from '../../lib/utils.ts'

// A folded group that holds a session needing a person says so with one icon; the counts are its tooltip.
function FoldAttention({ group, collapsed }: { group: SessionGroup; collapsed: boolean }) {
  const summary = collapsed ? groupFoldSummary(group) : undefined
  if (!summary?.attention) {
    return null
  }
  return (
    <span title={summary.text} aria-label={summary.text} className="flex size-4 shrink-0 items-center justify-center text-warning">
      <CircleAlert className="size-3.5" />
    </span>
  )
}

export function FoldButton({ name, collapsed, onToggle }: { name: string; collapsed: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      aria-label={collapsed ? `Expand ${name}` : `Collapse ${name}`}
      className="-mr-0.5 flex size-5 shrink-0 items-center justify-center rounded-[4px] text-fg-4 outline-none hover:bg-row-hover hover:text-fg-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
    </button>
  )
}

// A project heading: folds, drags to reorder, and names the project's gateway as a badge after it.
export function ProjectGroupHeader({
  group,
  label,
  icon,
  badge,
  title,
  actions,
  dragProps,
  draggable,
  collapsed,
  onToggleCollapsed,
}: {
  group: SessionGroup
  label: string
  icon?: ReactNode
  badge?: string
  title?: string
  actions?: ReactNode
  dragProps: HTMLAttributes<HTMLElement>
  draggable: boolean
  collapsed: boolean
  onToggleCollapsed: () => void
}) {
  return (
    <GroupHeading
      {...dragProps}
      label={label}
      title={title}
      caps={false}
      className={cn(draggable && 'cursor-grab')}
      leading={icon}
      fold={
        <>
          <FoldAttention group={group} collapsed={collapsed} />
          <FoldButton name={label} collapsed={collapsed} onToggle={onToggleCollapsed} />
        </>
      }
      badge={badge}
      actions={actions}
    />
  )
}

// At rest the actions take no width, so the name gets it; they stay focusable, and always show where nothing can hover.
const ACTIONS_AT_REST = '-mr-2 w-0 overflow-hidden opacity-0 transition-opacity'
const ACTIONS_SHOWN = [
  'group-hover/heading:mr-0 group-hover/heading:w-auto group-hover/heading:overflow-visible group-hover/heading:opacity-100',
  'focus-within:mr-0 focus-within:w-auto focus-within:overflow-visible focus-within:opacity-100',
  'has-[[aria-pressed=true]]:mr-0 has-[[aria-pressed=true]]:w-auto has-[[aria-pressed=true]]:overflow-visible has-[[aria-pressed=true]]:opacity-100',
  '[@media(hover:none)]:mr-0 [@media(hover:none)]:w-auto [@media(hover:none)]:overflow-visible [@media(hover:none)]:opacity-100',
]

export function GroupHeading({
  label,
  badge,
  after,
  leading,
  actions,
  fold,
  caps = true,
  className,
  ...rest
}: {
  label: ReactNode
  badge?: string
  after?: ReactNode
  leading?: ReactNode
  actions?: ReactNode
  // The fold chevron, last on the line so it shares the team caret's column.
  fold?: ReactNode
  // Off for a name the operator typed, which keeps its own case.
  caps?: boolean
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cn('group/heading flex min-h-5 items-center gap-2 px-2 text-label font-medium text-fg-4', className)}>
      {leading}
      <span className={cn('min-w-0 truncate', caps ? 'uppercase tracking-wide' : 'text-fg-3')}>{label}</span>
      {badge ? (
        <span title={badge} className="min-w-10 shrink-[9999] truncate rounded-sm border border-border px-1 leading-4 font-normal text-fg-4">
          {badge}
        </span>
      ) : null}
      {after}
      <span className="flex-1" />
      {actions ? (
        <span className={cn('flex shrink-0 items-center gap-0.5', ACTIONS_AT_REST, ACTIONS_SHOWN)}>{actions}</span>
      ) : null}
      {fold}
    </div>
  )
}

export function HeadingAction({
  label,
  title,
  pressed,
  onClick,
  children,
}: {
  label: string
  title?: string
  pressed?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
      className={cn('size-5 text-fg-3', pressed && 'bg-row-active text-fg-1')}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {children}
    </Button>
  )
}
