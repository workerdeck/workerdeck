import { cn } from '../../lib/utils.ts'

export interface SessionEmptyStateProps {
  cwd?: string
  hasCommands?: boolean
  hasSkills?: boolean
  canBrowseFiles?: boolean
  notice?: string
  className?: string
}

const LOGO = ['█ █ █ █▀▀▄', '█ █ █ █  █', '▀▄▀▄▀ █▄▄▀']

export function SessionEmptyState({ cwd, hasCommands, hasSkills, canBrowseFiles, notice, className }: SessionEmptyStateProps) {
  const hints = [
    { key: '›', text: 'tell the agent what to do' },
    ...(hasCommands ? [{ key: '/', text: 'slash commands' }] : []),
    ...(hasSkills ? [{ key: '$', text: 'draft a message for one of the agent’s skills' }] : []),
    ...(canBrowseFiles ? [{ key: '@', text: 'search this project’s files' }] : []),
  ]
  return (
    <div className={cn('flex flex-col gap-3 px-[2ch] py-4', className)}>
      <div className="flex items-center gap-[2ch]">
        <pre aria-hidden className="m-0 font-[inherit] leading-none whitespace-pre text-accent">
          {LOGO.join('\n')}
        </pre>
        <div className="flex min-w-0 flex-col">
          <span className="font-semibold text-fg">WorkerDeck</span>
          {cwd ? <span className="truncate text-fg-4">{cwd}</span> : null}
        </div>
      </div>
      {notice ? (
        <div className="flex gap-[1ch] text-fg-3">
          <span className="text-fg-4">↺</span>
          <span>{notice}</span>
        </div>
      ) : null}
      <ul className="flex flex-col text-fg-3">
        {hints.map((hint) => (
          <li key={hint.key} className="flex gap-[1ch]">
            <span className="text-fg-4">{hint.key}</span>
            <span>{hint.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
