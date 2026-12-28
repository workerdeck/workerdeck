import type { HTMLAttributes } from 'react'
import { Archive, ArchiveRestore, GitBranch, Plus, X } from 'lucide-react'
import { isWorktreesOpen, toggleGroupCollapsed, toggleWorktreesOpen } from '@workerdeck/protocol'
import type { ProjectEntry, ProjectIcon as ProjectIconInfo, ProjectRef, SessionGroup, ViewConfig } from '@workerdeck/protocol'
import type { WorktreeSource } from '../worktree/WorktreeRollout.tsx'
import { ProjectIcon } from './ProjectIcon.tsx'
import { humanProjectName } from '../../lib/project-name.ts'
import { HeadingAction, ProjectGroupHeader } from './SessionGroups.tsx'

function worktreeHoldsProject(main: string | undefined, root: string): boolean {
  if (!main) {
    return false
  }
  const base = main.replace(/\/+$/, '')
  return root === base || root.startsWith(`${base}/`)
}

export function worktreeProject(group: SessionGroup): string | undefined {
  const root = group.rows[0]?.info.project?.root
  return group.ref && root && group.rows.some((row) => worktreeHoldsProject(row.info.worktree?.main, root)) ? root : undefined
}

function iconSrcOf(icon: ProjectIconInfo | undefined, icons: Record<string, string> | undefined): string | undefined {
  return icon?.type === 'image' ? icons?.[icon.hash] : undefined
}

export function ProjectHeading({
  group,
  config,
  onConfigChange,
  entry,
  worktreeSource,
  onCreateInGroup,
  onArchiveGroup,
  onRemoveGroup,
  projectIcons,
  dragProps,
  draggable,
  collapsed,
}: {
  group: SessionGroup
  config: ViewConfig
  onConfigChange: (config: ViewConfig) => void
  entry: ProjectEntry | undefined
  worktreeSource?: (hostId: string) => WorktreeSource | undefined
  onCreateInGroup?: (ref: ProjectRef) => void
  onArchiveGroup?: (ref: ProjectRef, archived: boolean) => void
  onRemoveGroup?: (ref: ProjectRef) => void
  projectIcons?: Record<string, string>
  dragProps: HTMLAttributes<HTMLElement>
  draggable: boolean
  collapsed: boolean
}) {
  const ref = group.ref
  const label = humanProjectName(group.project ?? group.label ?? '', ref?.root, group.rows[0]?.info.project?.shortcode ?? entry?.shortcode)
  const worktrees = worktreeSource && ref && worktreeProject(group) ? worktreeSource(ref.hostId) : undefined
  const rolledOut = isWorktreesOpen(config, group)
  const archived = group.rows[0] ? group.rows[0].info.projectArchived === true : entry?.archived === true
  const empty = group.rows.length === 0
  const missing = empty && entry?.missing === true
  return (
    <ProjectGroupHeader
      group={group}
      label={label}
      badge={group.gateway}
      title={missing ? `${ref?.root} (folder missing)` : ref?.root}
      icon={
        <ProjectIcon
          icon={group.rows[0]?.info.project?.icon ?? entry?.icon}
          src={iconSrcOf(group.rows[0]?.info.project?.icon ?? entry?.icon, projectIcons)}
          name={label}
        />
      }
      actions={
        <>
          {worktrees ? (
            <HeadingAction
              label={`Worktrees of ${label}`}
              title={`${rolledOut ? 'Hide' : 'Show'} worktrees of ${label}`}
              pressed={rolledOut}
              onClick={() => onConfigChange(toggleWorktreesOpen(config, group))}
            >
              <GitBranch className="size-3" />
            </HeadingAction>
          ) : null}
          {ref && onCreateInGroup && !missing ? (
            <HeadingAction label={`New agent in ${label}`} onClick={() => onCreateInGroup(ref)}>
              <Plus className="size-3" />
            </HeadingAction>
          ) : null}
          {ref?.root && onArchiveGroup ? (
            <HeadingAction label={archived ? `Restore ${label}` : `Archive ${label}`} onClick={() => onArchiveGroup(ref, !archived)}>
              {archived ? <ArchiveRestore className="size-3" /> : <Archive className="size-3" />}
            </HeadingAction>
          ) : null}
          {empty && ref?.root && onRemoveGroup ? (
            <HeadingAction label={`Remove ${label}`} onClick={() => onRemoveGroup(ref)}>
              <X className="size-3" />
            </HeadingAction>
          ) : null}
        </>
      }
      dragProps={dragProps}
      draggable={draggable}
      collapsed={collapsed}
      onToggleCollapsed={() => onConfigChange(toggleGroupCollapsed(config, group))}
    />
  )
}
