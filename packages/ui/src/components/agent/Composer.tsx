import {
  memo,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import type { SessionRow, SkillInfo, SlashCommandInfo } from '@workerdeck/protocol'
import type { PeerSessionOption, StagedAttachment, UseAttachmentsResult } from '@workerdeck/react'
import { FileText, RotateCw, SlidersHorizontal, Sparkles, TriangleAlert, Users, X } from 'lucide-react'
import { Spinner } from '../ui/Spinner.tsx'
import { PromptArea } from '../prompt-area/prompt-area.tsx'
import { usePromptAreaState } from '../prompt-area/use-prompt-area-state.ts'
import { plainTextToSegments } from '../prompt-area/prompt-area-engine.ts'
import { commandTrigger, hashtagTrigger, launchTrigger, mentionTrigger } from '../prompt-area/trigger-presets.ts'
import { mergeComposerRows, rankComposerRows, rankPeerSessions, skillTrailingText, type ClientCommand } from './composer-commands.ts'
import type { TerminalAffordances } from '../terminal/affordances.tsx'
import { PROMPT_GLYPH } from '../terminal/items.tsx'
import { TerminalSurface } from '../terminal/surface.tsx'
import type { TriggerSuggestion } from '../prompt-area/types.ts'
import { cn } from '../../lib/utils.ts'
import { AgentAvatar } from './AgentAvatar.tsx'
import { formatBytes } from '../../lib/format.ts'

export type ComposerFileMatch = { path: string; relative: string }

const SHELL_PLACEHOLDER = 'Run a command on the host…'
const SHELL_HINT = '$ shell mode · esc to exit'

export type ComposerHandle = {
  insertText: (text: string) => void
  focus: () => void
}

export interface ComposerProps {
  onSend: (text: string, attachmentIds: string[]) => void
  // Present while a foreground command the engine can background is running: ⌥↵ sends and moves it to the background.
  onSendNow?: (text: string, attachmentIds: string[]) => void
  onInterrupt: () => void
  busy: boolean
  disabled?: boolean
  placeholder?: string
  commands?: SlashCommandInfo[]
  skills?: SkillInfo[]
  // Session controls the host offers as `/` rows. Merged into the same ranked list as the engine's own
  // commands, and suppressed name-for-name by an engine command so the real one always wins.
  clientCommands?: ClientCommand[]
  onSearchFiles?: (query: string, options: { signal: AbortSignal }) => Promise<ComposerFileMatch[]>
  // The other sessions on this gateway, offered on `#`. The token is a hint the gateway resolves at
  // send: it never messages the named session, and an unresolvable name stays ordinary text.
  peers?: readonly PeerSessionOption[]
  // Keyed by peer session id; a row without one keeps the plain icon.
  peerRows?: Readonly<Record<string, SessionRow>>
  // Shell mode: `$` as the first character turns the composer into a host shell prompt. Omit to leave the
  // mode off entirely - the gateway only offers it to an operator on a session whose engine reaches a host cwd.
  onShellCommand?: (command: string) => void
  attachments?: UseAttachmentsResult
  toolbar?: ReactNode
  fontSize?: number
  lineHeight?: number
  affordances?: TerminalAffordances | boolean
  // Where unsent text is remembered between mounts. The composer is remounted on every session switch, so without
  // this a half-written prompt dies with the switch. Omit to keep the composer stateless across mounts.
  draft?: { initialText: string; save: (text: string) => void; clear: () => void }
  // The draft's length after each edit of the ordinary message, never its text; 0 on clear, submit and shell mode.
  onDraftLength?: (length: number) => void
  className?: string
  ref?: Ref<ComposerHandle>
}

export type DraftSeen = { text: string; shellMode: boolean; reported: number }

// Only an ordinary edit reports: the restored draft a composer mounts with is none, and neither is the text shell mode hands back.
export function draftReport(seen: DraftSeen, text: string, shellMode: boolean): { seen: DraftSeen; length?: number } {
  if (seen.text === text && seen.shellMode === shellMode) {
    return { seen }
  }
  if (seen.shellMode && !shellMode) {
    return { seen: { text, shellMode, reported: seen.reported } }
  }
  const length = shellMode ? 0 : text.length
  const next = { text, shellMode, reported: length }
  return length === 0 && seen.reported === 0 ? { seen: next } : { seen: next, length }
}

// Unmounting (a shell terminal or a subagent taking the composer's place) clears a reported draft.
export class DraftTracker {
  #seen: DraftSeen | undefined
  #report: ((length: number) => void) | undefined

  update(text: string, shellMode: boolean, onDraftLength: ((length: number) => void) | undefined): void {
    this.#report = onDraftLength
    if (!onDraftLength) {
      this.#seen = undefined
      return
    }
    if (!this.#seen) {
      this.#seen = { text, shellMode, reported: -1 }
      return
    }
    const next = draftReport(this.#seen, text, shellMode)
    this.#seen = next.seen
    if (next.length !== undefined) {
      onDraftLength(next.length)
    }
  }

  dispose(): void {
    if ((this.#seen?.reported ?? 0) > 0) {
      this.#report?.(0)
    }
    this.#seen = undefined
  }
}

function useDraftLength(text: string, shellMode: boolean, onDraftLength: ((length: number) => void) | undefined): void {
  const [tracker] = useState(() => new DraftTracker())
  useEffect(() => tracker.update(text, shellMode, onDraftLength), [tracker, text, shellMode, onDraftLength])
  useEffect(() => () => tracker.dispose(), [tracker])
}

function ComposerBody({
  onSend,
  onSendNow,
  onInterrupt,
  busy,
  disabled,
  placeholder = 'Message the agent…',
  commands,
  skills,
  clientCommands,
  onSearchFiles,
  peers,
  peerRows,
  onShellCommand,
  attachments,
  toolbar,
  fontSize,
  lineHeight,
  affordances,
  draft,
  onDraftLength,
  className,
  ref,
}: ComposerProps) {
  // Read once, on mount: re-seeding mid-session would fight whatever is being typed.
  const [initialDraft] = useState(() => draft?.initialText ?? '')
  const { bind, plainText, isEmpty, clear, focus } = usePromptAreaState(
    initialDraft === '' ? undefined : { initialValue: plainTextToSegments(initialDraft) },
  )
  const fileInput = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [shellMode, setShellMode] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)

  useImperativeHandle(
    ref,
    () => ({
      insertText: (text: string) => {
        const prefix = plainText.length > 0 && !/\s$/.test(plainText) ? ' ' : ''
        bind.ref.current?.appendText(prefix + text)
        focus()
      },
      focus,
    }),
    [bind.ref, plainText, focus],
  )

  const triggers = useMemo(() => {
    const configured = []
    const rows = mergeComposerRows({ commands, clientCommands, skills })
    if (rows.length > 0) {
      // Keyed by kind as well as name: an engine command and a skill may share one, and a chip's `data`
      // is serialized into the DOM, so the row itself never travels there.
      const byTag = new Map(rows.map((row) => [`${row.kind}:${row.name}`, row]))
      configured.push(
        commandTrigger({
          onSearch: (query: string): TriggerSuggestion[] =>
            rankComposerRows(query, rows).map((row) =>
              row.kind === 'skill'
                ? {
                    value: row.name,
                    label: row.label,
                    description: row.description ? `Skill · ${row.description}` : 'Skill · inserts a message you can edit',
                    icon: <Sparkles className="size-3.5 text-fg-3" />,
                    data: `${row.kind}:${row.name}`,
                  }
                : {
                    value: row.name,
                    label: `/${row.name}${row.argumentHint ? ` ${row.argumentHint}` : ''}`,
                    description: row.description,
                    icon: row.kind === 'client' ? <SlidersHorizontal className="size-3.5 text-fg-3" /> : undefined,
                    data: `${row.kind}:${row.name}`,
                  },
            ),
          insertAsText: (suggestion) => {
            const row = byTag.get(String(suggestion.data))
            return row?.kind === 'client' && row.command.requiresArgs ? `/${row.name} ` : undefined
          },
          // A skill row came off the `/` menu but is codex's `$name` token, so the chip serialises with
          // that sigil and the default prompt's remainder lands after it as editable text.
          chipOptions: (suggestion) => {
            const row = byTag.get(String(suggestion.data))
            return row?.kind === 'skill' ? { sigil: '$', trailingText: skillTrailingText(row.skill) } : undefined
          },
          onSelect: (suggestion) => suggestion.value,
          chipClassName: 'font-mono',
        }),
      )
    }
    if (onSearchFiles) {
      configured.push(
        mentionTrigger({
          searchDebounceMs: 150,
          onSearch: async (query, options) => {
            const matches = await onSearchFiles(query, options)
            return matches.map((match) => ({
              value: match.relative,
              label: match.relative,
              description: match.path,
            }))
          },
          onSelect: (suggestion) => suggestion.value,
          chipStyle: 'inline',
          chipClassName: 'font-mono',
          emptyMessage: 'No matching files',
        }),
      )
    }
    if (peers?.length) {
      const tiled = peers.some((peer) => peerRows?.[peer.id]?.info.agent)
      configured.push(
        hashtagTrigger({
          accessibilityLabel: 'session',
          onSearch: (query: string): TriggerSuggestion[] =>
            rankPeerSessions(query, peers).map((peer) => ({
              value: peer.slug,
              label: peer.label,
              description: [peer.gateway, peer.engine, peer.project, peer.status].filter(Boolean).join(' · '),
              icon: <PeerIcon row={peerRows?.[peer.id]} tiled={tiled} />,
            })),
          onSelect: (suggestion) => suggestion.value,
          chipStyle: 'inline',
          chipClassName: 'font-mono',
          emptyMessage: 'No matching sessions',
        }),
      )
    }
    if (onShellCommand) {
      configured.push(
        launchTrigger({
          char: '$',
          accessibilityLabel: 'shell mode',
          onActivate: () => setShellMode(true),
        }),
      )
    }
    return configured.length > 0 ? configured : undefined
  }, [commands, skills, clientCommands, onSearchFiles, peers, peerRows, onShellCommand])

  const saveDraft = draft?.save
  useEffect(() => {
    saveDraft?.(plainText)
  }, [plainText, saveDraft])

  useDraftLength(plainText, shellMode, onDraftLength)

  const staged = attachments?.items ?? []
  const canSend = !disabled && (!isEmpty || staged.length > 0) && !attachments?.uploading && !attachments?.hasFailure

  const submit = (now = false) => {
    if (!canSend) {
      return
    }
    if (shellMode) {
      const command = plainText.trim()
      if (command === '') {
        return
      }
      onShellCommand?.(command)
      setShellMode(false)
      draft?.clear()
      clear()
      focus()
      return
    }
    const deliver = now && onSendNow ? onSendNow : onSend
    deliver(plainText.trim(), attachments?.readyIds ?? [])
    attachments?.clear()
    draft?.clear()
    clear()
    focus()
  }

  // Escape puts the `$` the trigger swallowed back: the person meant to type it. Backspace does not, because
  // backspace on an empty composer is a delete and leaving nothing behind is what a delete means.
  const leaveShellMode = (restore: boolean) => {
    setShellMode(false)
    if (restore) {
      bind.ref.current?.setText(`$${plainText}`)
    }
    focus()
  }

  const hints = [
    triggers?.some((t) => t.char === '/') ? { key: '/', what: 'commands and skills' } : undefined,
    onSearchFiles ? { key: '@', what: 'mention a file' } : undefined,
    peers?.length ? { key: '#', what: 'refer to another session' } : undefined,
    onShellCommand ? { key: '$', what: 'run a shell command' } : undefined,
    { key: '?', what: 'this list, on an empty composer' },
  ].filter((h) => h !== undefined)
  // Escape and backspace-on-empty both leave, because both are what a person reaches for when the
  // magenta frame was not what they meant. Backspace only when there is nothing left to delete.
  const shellKeys = shellMode
    ? {
        onEscape: () => leaveShellMode(true),
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.key === 'Backspace' && isEmpty) {
            e.preventDefault()
            leaveShellMode(false)
          }
        },
      }
    : {
        onEscape: helpOpen ? () => setHelpOpen(false) : undefined,
        // Only on a genuinely empty composer, so a message that opens with a question mark still types.
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.key === '?' && isEmpty && !e.metaKey && !e.ctrlKey) {
            e.preventDefault()
            setHelpOpen(true)
            return
          }
          if (e.key === 'Enter' && e.altKey && onSendNow && canSend) {
            e.preventDefault()
            submit(true)
            return
          }
          if (helpOpen) {
            setHelpOpen(false)
          }
        },
      }

  const helpHints = helpOpen ? (
    <>
      {hints.map((hint) => (
        <span key={hint.key} className="flex items-center gap-1">
          <kbd className="font-mono text-text">{hint.key}</kbd>
          {hint.what}
        </span>
      ))}
    </>
  ) : null
  const pick = (files: FileList | null) => {
    if (files && files.length > 0) {
      attachments?.add(files)
    }
  }

  const fileField =
    attachments && !attachments.disabled ? (
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={attachments.accept || undefined}
        className="hidden"
        onChange={(e) => {
          pick(e.target.files)
          // Re-picking the same file must fire `change` again.
          e.target.value = ''
        }}
      />
    ) : null
  const canAttach = !!attachments && !attachments.disabled

  const gutter = shellMode ? (
    <GlyphButton gutter label="Leave shell mode" tone="magenta" onClick={() => leaveShellMode(false)}>
      $
    </GlyphButton>
  ) : busy ? (
    <GlyphButton gutter label="Interrupt" tone="yellow" onClick={onInterrupt}>
      ✕
    </GlyphButton>
  ) : canAttach ? (
    <GlyphButton gutter label="Attach files" disabled={disabled} onClick={() => fileInput.current?.click()}>
      +
    </GlyphButton>
  ) : (
    <span aria-hidden className="term-gutter" data-tone="blue">
      {PROMPT_GLYPH}
    </span>
  )

  const sendNow =
    onSendNow && canSend && !shellMode ? (
      <button type="button" className="term-press term-link text-label" onClick={() => submit(true)}>
        ⌥↵ send now - moves the running command to the background
      </button>
    ) : null

  const submitButton = (
    <GlyphButton label="Send" disabled={!canSend} onClick={() => submit()} tone={canSend ? 'blue' : undefined}>
      ↵
    </GlyphButton>
  )

  const dropHandlers = {
    onDragOver: (e: DragEvent) => {
      if (attachments && !attachments.disabled) {
        e.preventDefault()
        setDragging(true)
      }
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: DragEvent) => {
      if (!attachments || attachments.disabled) {
        return
      }
      e.preventDefault()
      setDragging(false)
      pick(e.dataTransfer.files)
    },
  }

  const errorRow = attachments?.error ? (
    <div className={cn('mx-auto mt-1 flex w-full max-w-[var(--wd-transcript-max-width)] items-center gap-2 text-label text-danger')}>
      <TriangleAlert className="size-3 shrink-0" />
      <span className="min-w-0 flex-1">{attachments.error}</span>
      <button type="button" onClick={attachments.dismissError} aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100">
        <X className="size-3" />
      </button>
    </div>
  ) : null

  const stagedStrip = staged.length > 0 && attachments ? <AttachmentStrip attachments={attachments} /> : null

  const field = (minHeight: number, maxHeight: number, fieldClass: string) => (
    <PromptArea
      {...bind}
      triggers={triggers}
      onSubmit={() => submit()}
      disabled={disabled}
      placeholder={disabled ? 'Session ended' : shellMode ? SHELL_PLACEHOLDER : placeholder}
      minHeight={minHeight}
      maxHeight={maxHeight}
      aria-label={shellMode ? 'Run a shell command' : 'Message the agent'}
      className={fieldClass}
      onImagePaste={(file) => attachments?.add([file])}
      {...shellKeys}
    />
  )

  const line = lineHeight ?? 18
  return (
    <div data-slot="composer" className={cn('shrink-0', className)}>
      <TerminalSurface
        {...dropHandlers}
        fontSize={fontSize}
        lineHeight={lineHeight}
        affordances={affordances}
        bleed="1ch"
        data-dragging={dragging || undefined}
        className={cn('term-composer', shellMode && 'term-composer-shell', disabled && 'opacity-60')}
      >
        <div className="term-composer-body">
          {sendNow ? (
            <div className="term-row">
              <span aria-hidden className="term-gutter" />
              {sendNow}
            </div>
          ) : null}
          {stagedStrip}
          <div className="term-row">
            {canAttach && !shellMode ? fileField : null}
            {gutter}
            <div className="flex min-w-0 items-start">
              {field(line, line * 10, 'term-composer-field min-w-0 flex-1')}
              {submitButton}
            </div>
          </div>
          {helpOpen ? (
            <div role="note" aria-label="Composer shortcuts" className="term-row">
              <span aria-hidden className="term-gutter" />
              <div className="flex min-w-0 flex-wrap items-center gap-x-[2ch] text-fg-3">{helpHints}</div>
            </div>
          ) : null}
          {shellMode ? (
            <div className="term-row">
              <span aria-hidden className="term-gutter" />
              <span className="term-composer-shell-hint">{SHELL_HINT}</span>
            </div>
          ) : toolbar ? (
            <div className="term-row">
              <span aria-hidden className="term-gutter" />
              <div className="flex min-w-0 items-center gap-[1ch]">{toolbar}</div>
            </div>
          ) : null}
        </div>
      </TerminalSurface>
      {errorRow}
    </div>
  )
}

// Memoized: the panel re-renders on every streamed event, and none of that reaches the composer.
export const Composer = memo(ComposerBody)

function GlyphButton({
  tone,
  label,
  disabled,
  onClick,
  gutter,
  className,
  children,
}: {
  tone?: 'blue' | 'yellow' | 'magenta'
  label: string
  disabled?: boolean
  onClick: () => void
  gutter?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      data-tone={tone}
      data-gutter={gutter || undefined}
      className={cn('term-glyph', className)}
    >
      {children}
    </button>
  )
}

function AttachmentStrip({ attachments }: { attachments: UseAttachmentsResult }) {
  return (
    <div className="flex gap-2 overflow-x-auto term-attachments">
      {attachments.items.map((item) => (
        <AttachmentChip
          key={item.key}
          item={item}
          onRetry={() => attachments.retry(item.key)}
          onRemove={() => attachments.remove(item.key)}
        />
      ))}
    </div>
  )
}

function AttachmentChip({ item, onRetry, onRemove }: { item: StagedAttachment; onRetry: () => void; onRemove: () => void }) {
  const failed = item.status === 'failed'
  return (
    <div className="group relative shrink-0" title={failed ? `${item.name} - ${item.error}` : `${item.name} · ${formatBytes(item.bytes)}`}>
      <div
        className={cn(
          'flex size-14 items-center justify-center overflow-hidden bg-surface',
          'term-attachment',
          failed && 'border-danger/50',
        )}
        data-failed={failed ? '' : undefined}
      >
        {item.previewUrl ? (
          <img src={item.previewUrl} alt={item.name} className="size-full object-cover" />
        ) : (
          <div className="flex flex-col items-center gap-0.5 text-fg-3">
            <FileText className="size-4" />
            <span className="max-w-12 truncate text-[9px] font-semibold uppercase">{extensionOf(item.name)}</span>
          </div>
        )}
      </div>
      {item.status === 'uploading' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-black/35">
          <Spinner className="size-4 text-white" />
        </div>
      ) : null}
      {failed ? (
        <button
          type="button"
          onClick={onRetry}
          aria-label={`Retry ${item.name}`}
          className="absolute inset-0 flex items-center justify-center bg-black/45 text-warning"
        >
          <RotateCw className="size-4" />
        </button>
      ) : null}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${item.name}`}
        className="absolute flex size-4 items-center justify-center bg-surface text-fg-3 hover:text-fg-1 term-attachment-remove"
      >
        <X className="size-2.5" />
      </button>
    </div>
  )
}

function extensionOf(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : 'FILE'
}

function PeerIcon({ row, tiled }: { row?: SessionRow; tiled: boolean }) {
  if (row?.info.agent) {
    return <AgentAvatar row={row} size={20} title="" className="-mt-0.5" />
  }
  const icon = <Users className="size-3.5 text-fg-3" />
  return tiled ? <span className="-mt-0.5 flex size-5 items-center justify-center">{icon}</span> : icon
}
