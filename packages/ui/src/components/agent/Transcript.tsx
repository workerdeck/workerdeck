import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { recapLine, summarizeSince, type TranscriptState } from '@workerdeck/react'
import { cn } from '../../lib/utils.ts'
import { othersAuthors } from '../../lib/authors.ts'
import type { MessageAuthor } from '@workerdeck/protocol'
import { Conversation, ConversationContent, ConversationScrollButton } from './Conversation.tsx'
import { SessionEmptyState } from './SessionEmptyState.tsx'
import { type TerminalAffordances } from '../terminal/affordances.tsx'
import { WorkingRow } from '../terminal/items.tsx'
import { isHiddenThinking, subagentItems, terminalBlocks, type ToolCallItem } from '../terminal/blocks.ts'
import { taskBrief, taskBusy } from '../terminal/tool-run.ts'
import { type TranscriptRow } from './transcript-rows.ts'
import { TranscriptRows, type TranscriptLane } from './TranscriptRows.tsx'
import { SessionNamesProvider, SkillNamesProvider } from './PromptTokenText.tsx'
import { TerminalSurface } from '../terminal/surface.tsx'
import { HostImageProvider } from './tool-result-image.tsx'
import { HostRenderProvider, type HostRender } from '../terminal/host-render.tsx'
import { widgetRows, type WidgetHost, type WidgetRows } from '../../lib/widget-calls.ts'

function useRunStart(status: TranscriptState['status']): number | undefined {
  const running = status === 'running' || status === 'starting'
  const [startedAt, setStartedAt] = useState<number | undefined>(undefined)
  useEffect(() => {
    setStartedAt((previous) => (running ? (previous ?? Date.now()) : undefined))
  }, [running])
  return running ? startedAt : undefined
}

function showLoader(state: TranscriptState): boolean {
  if (state.status !== 'running' && state.status !== 'starting') {
    return false
  }
  const last = state.items.at(-1)
  if (!last) {
    return true
  }
  if (last.kind === 'assistant_text' && last.streaming) {
    return false
  }
  if (last.kind === 'thinking' && last.id === 'streaming-thinking') {
    return false
  }
  return last.kind !== 'turn_result' || state.status === 'running'
}

export { rowIndexForItem, type TranscriptRow } from './transcript-rows.ts'

export interface TranscriptProps {
  state: TranscriptState
  fileUrl?: (path: string) => string
  attachmentUrl?: (attachmentId: string) => string
  canBrowseFiles?: boolean
  hostImage?: (path: string) => Promise<string | undefined>
  fontSize?: number
  lineHeight?: number
  affordances?: TerminalAffordances | boolean
  stickyPrompt?: boolean
  hideThinking?: boolean
  scrubber?: boolean
  bookmarks?: readonly string[]
  // Folded peer slugs, so a `#Name` this client can name draws as a token.
  sessionNames?: readonly string[]
  replaying?: boolean
  catchUp?: { from: number; since?: number }
  jumpToRecapRef?: RefObject<(() => void) | null>
  repinRef?: RefObject<(() => void) | null>
  reveal?: { toolUseId: string; nonce: number }
  frame?: { parentToolUseId: string }
  onOpenSubagent?: (toolUseId: string) => void
  emptyState?: ReactNode
  className?: string
  // Who this client is: a user row by anyone else draws their name.
  you?: MessageAuthor
  lane?: TranscriptLane
  // False when the host draws the working status itself.
  workingRow?: boolean
  // A host that names every speaker keeps your own authorship on the rows too.
  keepAuthors?: boolean
  widgets?: WidgetHost
}

const SETTLE_MAX_MS = 300

// The same object while no widget call changed: it feeds a context every mounted row reads.
function useWidgetRows(items: TranscriptState['items'], widgets: WidgetHost | undefined): WidgetRows | undefined {
  const found = useMemo(() => (widgets ? widgetRows(items) : undefined), [items, widgets])
  const key = found && JSON.stringify(found.calls)
  const rows = useMemo(
    () => found,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key says what the rows hold
    [key],
  )
  const onCalls = widgets?.onCalls
  useEffect(() => {
    if (rows && onCalls) {
      onCalls(rows.calls)
    }
  }, [rows, onCalls])
  useEffect(() => () => onCalls?.([]), [onCalls])
  return rows
}

// After the replay lands the rows still trade estimated heights for measured ones; the panel stays covered until the content height holds for two frames.
function useSettledReveal(replaying: boolean): { hidden: boolean; holdRef: RefObject<HTMLDivElement | null> } {
  const holdRef = useRef<HTMLDivElement | null>(null)
  const [settling, setSettling] = useState(false)
  const was = useRef(replaying)
  useLayoutEffect(() => {
    if (was.current && !replaying) {
      setSettling(true)
    }
    was.current = replaying
  }, [replaying])
  useEffect(() => {
    if (!settling) {
      return
    }
    const content = holdRef.current?.parentElement?.querySelector<HTMLElement>('[data-slot="conversation-content"]')
    const deadline = performance.now() + SETTLE_MAX_MS
    let last = -1
    let steady = 0
    let frame = 0
    const check = () => {
      const height = content?.getBoundingClientRect().height ?? 0
      steady = height === last ? steady + 1 : 0
      last = height
      if (!content || steady >= 2 || performance.now() > deadline) {
        setSettling(false)
        return
      }
      frame = requestAnimationFrame(check)
    }
    frame = requestAnimationFrame(check)
    return () => cancelAnimationFrame(frame)
  }, [settling])
  return { hidden: replaying || settling, holdRef }
}

export function Transcript({
  state,
  fileUrl,
  attachmentUrl,
  canBrowseFiles,
  hostImage,
  fontSize,
  lineHeight,
  affordances,
  stickyPrompt = false,
  hideThinking = false,
  scrubber,
  bookmarks,
  sessionNames,
  replaying = false,
  catchUp,
  jumpToRecapRef,
  repinRef,
  reveal,
  frame,
  onOpenSubagent,
  emptyState,
  className,
  you,
  lane,
  workingRow = true,
  keepAuthors = false,
  widgets,
}: TranscriptProps) {
  const { hidden, holdRef } = useSettledReveal(replaying)
  const items = useMemo(() => {
    const shown = frame ? subagentItems(state.items, frame.parentToolUseId) : state.items
    return keepAuthors ? shown : othersAuthors(shown, you)
  }, [state.items, frame, you, keepAuthors])
  const frameTask = useMemo(
    () =>
      frame ? state.items.find((item): item is ToolCallItem => item.kind === 'tool_call' && item.id === frame.parentToolUseId) : undefined,
    [state.items, frame],
  )
  const runStartedAt = useRunStart(state.status)
  const resetNotice = !frame && emptyState === undefined ? freshResetNotice(items) : undefined
  const boundary = !frame && catchUp && catchUp.from > 0 && catchUp.from < state.items.length ? catchUp.from : undefined
  const recap = useMemo(() => (boundary === undefined ? undefined : recapLine(summarizeSince(state, boundary))), [state, boundary])
  const brief = useMemo(
    () => (frame && frameTask && !items.some((item) => item.kind === 'user') ? taskBrief(frameTask) : undefined),
    [frame, frameTask, items],
  )
  const widgetCalls = useWidgetRows(items, widgets)
  const hostRender = useMemo<HostRender | undefined>(
    () =>
      widgets &&
      widgetCalls && {
        tool: (item) => {
          const call = widgetCalls.drawn.get(item.id)
          if (call) {
            return { title: 'Widget', summary: call.title, body: () => widgets.render(call) }
          }
          const update = widgetCalls.calls.find((other) => other.callId === item.id)
          return update && { title: 'Widget', summary: update.title, note: 'updated', body: (open) => (open ? undefined : null) }
        },
      },
    [widgets, widgetCalls],
  )
  const bodyPx = useCallback(
    (itemId: string) => {
      const call = widgetCalls?.drawn.get(itemId)
      return call && widgets?.height(call)
    },
    [widgets, widgetCalls],
  )
  const rows = useMemo<TranscriptRow[]>(() => {
    const fold = (from: number, to: number) =>
      terminalBlocks(
        items.slice(from, to),
        from,
        hideThinking ? isHiddenThinking : undefined,
        widgetCalls && ((call) => widgetCalls.drawn.has(call.id)),
      )
    const lead: TranscriptRow[] = brief ? [{ key: 'brief' as const, text: brief }] : []
    if (boundary === undefined || !recap) {
      return [...lead, ...fold(0, items.length)]
    }
    return [...fold(0, boundary), { key: 'recap' as const, line: recap }, ...fold(boundary, items.length)]
  }, [items, boundary, recap, brief, hideThinking, widgetCalls])
  const skillNames = useMemo(() => state.skills?.map((skill) => skill.name), [state.skills])
  return (
    <HostRenderProvider value={hostRender}>
      <HostImageProvider value={hostImage}>
        <SkillNamesProvider names={skillNames}>
          <SessionNamesProvider names={sessionNames}>
            <Conversation className={cn(hidden && 'invisible', className)}>
              <ConversationContent className="gap-0 p-0">
                <TerminalSurface
                  fontSize={fontSize}
                  lineHeight={lineHeight}
                  affordances={affordances}
                  bleed="1ch"
                  className="term-transcript"
                >
                  {frame ? (
                    frameTask === undefined && !replaying ? (
                      <div className="term-row text-fg-4">This sub-agent's work is not in this transcript.</div>
                    ) : null
                  ) : (items.length === 0 || resetNotice !== undefined) && state.status !== 'starting' ? (
                    emptyState !== undefined ? (
                      emptyState
                    ) : (
                      <SessionEmptyState
                        cwd={state.cwd}
                        hasCommands={!!state.commands?.length}
                        hasSkills={!!state.skills?.some((s) => s.enabled)}
                        canBrowseFiles={canBrowseFiles}
                        notice={resetNotice}
                      />
                    )
                  ) : null}
                  {(frame && frameTask === undefined && !replaying) || resetNotice !== undefined ? null : (
                    <TranscriptRows
                      bodyPx={bodyPx}
                      lane={frame ? undefined : lane}
                      rows={rows}
                      boundary={boundary}
                      since={catchUp?.since}
                      replaying={hidden}
                      stickyPrompt={!frame && stickyPrompt}
                      fontSize={fontSize}
                      lineHeight={lineHeight}
                      items={items}
                      pendingApprovals={state.pendingApprovals}
                      scrubber={scrubber}
                      bookmarks={frame ? undefined : bookmarks}
                      affordances={affordances}
                      fileUrl={fileUrl}
                      attachmentUrl={attachmentUrl}
                      jumpToRecapRef={jumpToRecapRef}
                      repinRef={repinRef}
                      reveal={frame ? undefined : reveal}
                      frameParentId={frame?.parentToolUseId}
                      onOpenSubagent={frame ? undefined : onOpenSubagent}
                    />
                  )}
                  {(frame ? frameTask !== undefined && taskBusy(frameTask, items) : workingRow && showLoader(state)) ? (
                    <>
                      {state.items.length > 0 ? <div className="term-blank" aria-hidden /> : null}
                      <WorkingRow
                        label={state.status === 'starting' ? 'Starting…' : 'Working…'}
                        startedAt={runStartedAt}
                        tokens={state.contextUsage?.totalTokens}
                      />
                    </>
                  ) : null}
                </TerminalSurface>
              </ConversationContent>
              <ConversationScrollButton />
              {hidden ? (
                <div
                  ref={holdRef}
                  data-slot="transcript-hold"
                  aria-hidden
                  className="wd-hold-appear visible pointer-events-none absolute inset-0 overflow-hidden"
                >
                  <div className="mx-auto w-full max-w-[var(--wd-transcript-max-width)]">
                    <TerminalSurface
                      fontSize={fontSize}
                      lineHeight={lineHeight}
                      affordances={false}
                      bleed="1ch"
                      className="term-transcript"
                    >
                      <WorkingRow label="Loading…" />
                    </TerminalSurface>
                  </div>
                </div>
              ) : null}
            </Conversation>
          </SessionNamesProvider>
        </SkillNamesProvider>
      </HostImageProvider>
    </HostRenderProvider>
  )
}

export interface TerminalTranscriptProps {
  state: TranscriptState
  fileUrl?: (path: string) => string
  fontSize?: number
  lineHeight?: number
  affordances?: TerminalAffordances | boolean
  className?: string
}

export function TerminalTranscript(props: TerminalTranscriptProps) {
  return <Transcript {...props} />
}

function freshResetNotice(items: TranscriptState['items']): string | undefined {
  const only = items.length === 1 ? items[0] : undefined
  return only?.kind === 'notice' && only.id.startsWith('reset-') ? only.text : undefined
}
