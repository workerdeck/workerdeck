import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import { useStickToBottomContext } from 'use-stick-to-bottom'
import type { PermissionRequest } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'
import { cn } from '../../lib/utils.ts'
import { ActionPlacementProvider, resolveAffordances, type TerminalAffordances } from '../terminal/affordances.tsx'
import { RunRow } from '../terminal/items.tsx'
import { parentOf } from '../terminal/blocks.ts'
import { briefPx, estimateBlockPx } from '../terminal/height.ts'
import { PeerNamesProvider } from '../terminal/peer-names.tsx'
import { TerminalScrubber } from '../terminal/scrubber.tsx'
import type { MarkKind } from './scrubber-marks.ts'
import { gapBefore, keepsRowKeys, positionInRow, rowIndexForItem, sameRow, sameRowKeys, type TranscriptRow } from './transcript-rows.ts'
import { useHeightEpoch } from './use-height-epoch.ts'
import { absorbScrollerResize, useTranscriptJumps } from './use-transcript-jumps.ts'
import { BriefRow, RecapRow, TaskRow, TerminalItemView } from '../terminal/TerminalTranscript.tsx'

function read(boundary: number | undefined, index: number): boolean {
  return boundary !== undefined && index < boundary
}

function nestedClass(item: TranscriptItem, frameParentId?: string): string | undefined {
  const parent = 'parentToolUseId' in item ? item.parentToolUseId : undefined
  const nested = parent != null && parent !== frameParentId
  return nested ? 'border-l-2 border-border pl-3' : undefined
}

type RowContentProps = {
  row: TranscriptRow
  dim: boolean
  flushBelow: boolean
  frameParentId?: string
  since?: number
  fileUrl?: (path: string) => string
  attachmentUrl?: (attachmentId: string) => string
  onOpenSubagent?: (toolUseId: string) => void
}

function sameRowContent(a: RowContentProps, b: RowContentProps): boolean {
  return (
    sameRow(a.row, b.row) &&
    a.dim === b.dim &&
    a.flushBelow === b.flushBelow &&
    a.frameParentId === b.frameParentId &&
    a.since === b.since &&
    a.fileUrl === b.fileUrl &&
    a.attachmentUrl === b.attachmentUrl &&
    a.onOpenSubagent === b.onOpenSubagent
  )
}

const RowContent = memo(function RowContent({
  row,
  dim,
  flushBelow,
  frameParentId,
  since,
  fileUrl,
  attachmentUrl,
  onOpenSubagent,
}: RowContentProps) {
  const view =
    'run' in row ? (
      <div className={cn(dim && 'opacity-45')}>
        <RunRow items={row.run} />
      </div>
    ) : 'item' in row ? (
      <div className={cn(dim && 'opacity-45', nestedClass(row.item, frameParentId))}>
        <TerminalItemView item={row.item} fileUrl={fileUrl} attachmentUrl={attachmentUrl} />
      </div>
    ) : 'text' in row && row.key === 'brief' ? (
      <BriefRow text={row.text} />
    ) : 'line' in row ? (
      <RecapRow line={row.line} since={since} />
    ) : (
      <div className={cn(dim && 'opacity-45')}>
        <TaskRow block={row} fileUrl={fileUrl} attachmentUrl={attachmentUrl} onOpenSubagent={onOpenSubagent} />
      </div>
    )
  return <ActionPlacementProvider value={flushBelow ? 'inline' : 'below'}>{view}</ActionPlacementProvider>
}, sameRowContent)

function StickyPromptLane({
  top,
  height,
  gapClass,
  scrollRoot,
  index,
  measureRef,
  head,
  content,
  band,
}: {
  top: number
  height: number
  gapClass?: string | false
  scrollRoot: HTMLElement | null
  index: number
  measureRef: (element: HTMLDivElement | null) => void
  head: ReactNode
  content: ReactNode
  band?: number
}) {
  const headRef = useRef<HTMLDivElement | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const headElement = headRef.current
    const sentinel = sentinelRef.current
    if (!headElement || !sentinel || !scrollRoot) {
      return
    }
    const evaluate = () => {
      const stuck = sentinel.getBoundingClientRect().top < scrollRoot.getBoundingClientRect().top
      headElement.toggleAttribute('data-stuck', stuck)
    }
    evaluate()
    scrollRoot.addEventListener('scroll', evaluate, { passive: true })
    return () => scrollRoot.removeEventListener('scroll', evaluate)
  }, [scrollRoot, top, height, gapClass])
  return (
    <div data-sticky-lane="terminal" className="absolute inset-x-0" style={{ top, height }}>
      <div data-sticky-headlane="" aria-hidden>
        <div
          ref={headRef}
          data-sticky-head=""
          data-band={band === undefined ? undefined : ''}
          style={bandStyle(band)}
          className={gapClass || undefined}
        >
          {head}
        </div>
      </div>
      <div ref={sentinelRef} aria-hidden className="absolute left-0 w-px" style={{ top: gapClass ? 'var(--term-line)' : 0, height: 1 }} />
      <div ref={measureRef} data-index={index} className={gapClass || undefined}>
        {content}
      </div>
    </div>
  )
}

function bandStyle(hue: number | undefined): CSSProperties | undefined {
  return hue === undefined ? undefined : ({ '--h': hue } as CSSProperties)
}

// A host-drawn column beside every row: speaker faces, presence. Gets the whole list so it can tell a speaker change.
export type TranscriptLane = {
  render: (rows: readonly TranscriptRow[], index: number) => ReactNode
  heading?: (rows: readonly TranscriptRow[], index: number) => ReactNode
  footer?: (rows: readonly TranscriptRow[], index: number) => ReactNode
  // The hue a row's band is tinted in (a person's prompt); the pinned prompt keeps it.
  band?: (rows: readonly TranscriptRow[], index: number) => number | undefined
  // The hue the scrubber draws a mark in.
  markHue?: (kind: MarkKind, item: TranscriptItem) => number | undefined
}

// The virtualized row lane and its scroll-ownership regime. Two things want to write
// `scrollTop` - the follow spring and the virtualizer's size-change corrections - and they are
// split by regime here: pinned, corrections are suppressed outright; escaped, the virtualizer
// corrects so the scrollback holds still (GOTCHAS "The transcript is virtualized").
export function TranscriptRows({
  rows,
  boundary,
  since,
  replaying,
  stickyPrompt,
  frameParentId,
  onOpenSubagent,
  fontSize,
  lineHeight,
  items,
  pendingApprovals,
  scrubber,
  bookmarks,
  affordances,
  fileUrl,
  attachmentUrl,
  jumpToRecapRef,
  repinRef,
  reveal,
  lane,
  bodyPx,
}: {
  rows: TranscriptRow[]
  boundary: number | undefined
  since: number | undefined
  replaying: boolean
  stickyPrompt: boolean
  fontSize?: number
  lineHeight?: number
  items: readonly TranscriptItem[]
  pendingApprovals: readonly PermissionRequest[]
  scrubber?: boolean
  bookmarks?: readonly string[]
  frameParentId?: string
  onOpenSubagent?: (toolUseId: string) => void
  affordances?: TerminalAffordances | boolean
  fileUrl?: (path: string) => string
  attachmentUrl?: (attachmentId: string) => string
  jumpToRecapRef?: RefObject<(() => void) | null>
  repinRef?: RefObject<(() => void) | null>
  reveal?: { toolUseId: string; nonce: number }
  lane?: TranscriptLane
  // The height of a body the host draws in a tool's row, by the call's id.
  bodyPx?: (itemId: string) => number | undefined
}) {
  const stick = useStickToBottomContext()
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null)
  // Only the human's own prompts pin: a peer's message is team traffic, not the turn's context (the Rust `prompt_rows` rule).
  const promptRows = useMemo(
    () =>
      rows.flatMap((row, index) =>
        'item' in row && row.item.kind === 'user' && parentOf(row.item) === undefined && !row.item.origin ? [index] : [],
      ),
    [rows],
  )
  const pinRef = useRef<{ enabled: boolean; promptRows: readonly number[] }>({
    enabled: false,
    promptRows: [],
  })
  pinRef.current = { enabled: stickyPrompt, promptRows }
  useEffect(() => {
    // A passive effect, not a layout one: the scroll element belongs to an ancestor, so at mount its ref is not attached yet and a layout effect reads null.
    setScrollElement(stick.scrollRef.current)
  }, [stick.scrollRef])

  useEffect(() => {
    if (!scrollElement) {
      return
    }
    let last = scrollElement.clientHeight
    const observer = new ResizeObserver(() => {
      const height = scrollElement.clientHeight
      if (height === last) {
        return
      }
      const difference = height - last
      last = height
      if (stick.state.isAtBottom) {
        absorbScrollerResize(stick, difference)
      }
    })
    observer.observe(scrollElement)
    return () => observer.disconnect()
  }, [scrollElement, stick])

  const wasReplaying = useRef(replaying)
  useLayoutEffect(() => {
    const was = wasReplaying.current
    wasReplaying.current = replaying
    if (!was || replaying) {
      return
    }
    if (!stick.state.isAtBottom) {
      return
    }
    stick.state.scrollTop = stick.state.calculatedTargetScrollTop
  }, [replaying, stick])

  const rowsRef = useRef<HTMLDivElement | null>(null)
  const epoch = useHeightEpoch({ fontSize, lineHeight, rowsRef })

  // A fresh key callback makes the virtualizer rebuild every row's position, so it is handed over only when that is
  // what changed (`keepsRowKeys`); the callback reads the latest rows either way.
  const latestRows = useRef(rows)
  latestRows.current = rows
  const virtualizerRef = useRef<{ itemSizeCache: Map<unknown, number> } | null>(null)
  const keyed = useRef<{ rows: readonly TranscriptRow[]; inputs: readonly unknown[]; getItemKey: (index: number) => string } | null>(null)
  const keyInputs = [epoch]
  const previous = keyed.current
  if (!previous || previous.rows !== rows || previous.inputs.some((input, index) => input !== keyInputs[index])) {
    const keep =
      previous !== null &&
      previous.inputs.every((input, index) => input === keyInputs[index]) &&
      keepsRowKeys(previous.rows, rows, (key) => virtualizerRef.current?.itemSizeCache.has(key) ?? false)
    keyed.current = {
      rows,
      inputs: keyInputs,
      getItemKey: keep ? previous.getItemKey : (index) => latestRows.current[index]!.key,
    }
  }
  const getItemKey = keyed.current!.getItemKey
  const structure = useRef<{ rows: readonly TranscriptRow[] }>({ rows })
  if (structure.current.rows !== rows && !sameRowKeys(structure.current.rows, rows)) {
    structure.current = { rows }
  }

  const virtualizer = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    // The return type is annotated because the body reads `virtualizer` back: without it the inference is circular and tsgo gives up on the hook.
    getScrollElement: (): HTMLElement | null => {
      if (scrollElement && virtualizer.scrollElement !== scrollElement) {
        // On adopting a scroll element the virtualizer replays its remembered offset into the DOM, so syncing here keeps a remembered 0 from yanking a pinned transcript to the top.
        virtualizer.scrollOffset = scrollElement.scrollTop
      }
      return scrollElement
    },
    estimateSize: (index) => {
      if (epoch) {
        const row = rows[index]
        const gapPx = index > 0 && gapBefore(rows, index) ? epoch.line : 0
        if (row && 'text' in row && row.key === 'brief') {
          return briefPx(row.text, epoch) + gapPx
        }
        const call = row && 'run' in row ? row.run[0] : row && 'item' in row ? row.item : undefined
        const body = call && bodyPx?.(call.id)
        if (body !== undefined) {
          return epoch.line + body + gapPx
        }
        if (row && !('line' in row)) {
          return estimateBlockPx(row, epoch) + gapPx
        }
        return epoch.line + gapPx
      }
      return 54
    },
    overscan: 8,
    getItemKey,
    rangeExtractor: useCallback((range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range))
      const { enabled, promptRows: prompts } = pinRef.current
      if (enabled) {
        const offset = virtualizer.scrollOffset ?? 0
        let pinned = -1
        for (const index of prompts) {
          if ((virtualizer.measurementsCache[index]?.start ?? Infinity) <= offset) {
            pinned = index
          } else {
            break
          }
        }
        if (pinned >= 0) {
          indexes.add(pinned)
        }
      }
      return [...indexes].sort((a, b) => a - b)
    }, []),
    useFlushSync: true,
  })
  virtualizerRef.current = virtualizer
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    if (stick.state.isAtBottom) {
      return false
    }
    const fold = (instance.scrollOffset ?? 0) + instance.scrollAdjustments
    return instance.itemSizeCache.has(item.key) ? item.end <= fold && instance.scrollDirection !== 'backward' : item.start < fold
  }

  useEffect(() => {
    if (!epoch) {
      return
    }
    virtualizer.measure()
    const container = rowsRef.current
    if (!container) {
      return
    }
    virtualizer.getTotalSize()
    for (const element of container.querySelectorAll<HTMLElement>('[data-index]')) {
      const index = Number(element.getAttribute('data-index'))
      if (Number.isInteger(index) && index >= 0) {
        virtualizer.resizeItem(index, element.getBoundingClientRect().height)
      }
    }
  }, [epoch, virtualizer])

  const jumpToRow = useTranscriptJumps({
    rows,
    stickyPrompt,
    epoch,
    promptRows,
    scrollElement,
    rowsRef,
    virtualizer,
    stick,
    jumpToRecapRef,
    repinRef,
  })

  const revealNonce = reveal?.nonce
  const revealId = reveal?.toolUseId
  useEffect(() => {
    if (revealId === undefined) {
      return
    }
    const itemIndex = items.findIndex((item) => item.kind === 'tool_call' && item.id === revealId)
    if (itemIndex < 0) {
      return
    }
    jumpToRow(rowIndexForItem(rows, itemIndex), 'start')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the nonce IS the trigger
  }, [revealNonce])

  const scrubInteractive = resolveAffordances(affordances).hover
  // Hosts hand bookmarks over as item ids (stable across replays); the mark model positions by
  // index, so the translation lives here where the items are. Ids not in this transcript (another
  // frame, a truncated replay) simply draw nothing.
  const bookmarkIndexes = useMemo(() => {
    if (!bookmarks?.length) {
      return []
    }
    const indexById = new Map(items.map((item, index) => [item.id, index]))
    return bookmarks.map((id) => indexById.get(id)).filter((index): index is number => index !== undefined)
  }, [bookmarks, items])
  const recapIndex = rows.findIndex((row) => row.key === 'recap')
  const recapRow = recapIndex >= 0 ? { rowIndex: recapIndex, label: (rows[recapIndex] as { line: string }).line } : undefined
  useEffect(() => {
    if (!scrubber || !scrubInteractive || !scrollElement) {
      return
    }
    scrollElement.setAttribute('data-term-scrubber-host', '')
    return () => scrollElement.removeAttribute('data-term-scrubber-host')
  }, [scrubber, scrubInteractive, scrollElement])

  const measurements = virtualizer.measurementsCache

  return (
    <div ref={rowsRef} data-slot="transcript-rows" className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
      <PeerNamesProvider items={items}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index]
          const gapClass = virtualRow.index > 0 && gapBefore(rows, virtualRow.index) ? 'term-row-gap' : undefined
          const flushBelow = virtualRow.index < rows.length - 1 && !gapBefore(rows, virtualRow.index + 1)
          const body = (
            <RowContent
              row={row}
              dim={read(boundary, 'index' in row ? row.index : 0)}
              flushBelow={flushBelow}
              frameParentId={frameParentId}
              since={since}
              fileUrl={fileUrl}
              attachmentUrl={attachmentUrl}
              onOpenSubagent={onOpenSubagent}
            />
          )
          const heading = lane?.heading?.(rows, virtualRow.index)
          const footer = lane?.footer?.(rows, virtualRow.index)
          const band = lane?.band?.(rows, virtualRow.index)
          const content = lane ? (
            <div
              className="term-lane-row"
              data-heading={heading ? '' : undefined}
              data-band={band === undefined ? undefined : ''}
              style={bandStyle(band)}
            >
              <div className="term-lane">{lane.render(rows, virtualRow.index)}</div>
              <div className="min-w-0">
                {heading ? <div className="term-lane-heading">{heading}</div> : null}
                {body}
                {footer ? <div className="term-lane-footer">{footer}</div> : null}
              </div>
            </div>
          ) : (
            body
          )
          if (stickyPrompt && 'item' in row && row.item.kind === 'user' && promptRows.includes(virtualRow.index)) {
            const next = promptRows.find((index) => index > virtualRow.index)
            const laneEnd = next === undefined ? virtualizer.getTotalSize() : (measurements[next]?.start ?? virtualRow.start)
            return (
              <StickyPromptLane
                key={row.key}
                top={virtualRow.start}
                height={Math.max(laneEnd - virtualRow.start, 0)}
                gapClass={gapClass}
                scrollRoot={scrollElement}
                index={virtualRow.index}
                measureRef={virtualizer.measureElement}
                head={content}
                content={content}
                band={band}
              />
            )
          }
          return (
            <div
              key={row.key}
              ref={virtualizer.measureElement}
              data-index={virtualRow.index}
              className={cn('absolute inset-x-0 top-0', gapClass)}
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              {content}
            </div>
          )
        })}
      </PeerNamesProvider>
      {scrubber && scrollElement?.parentElement
        ? createPortal(
            <TerminalScrubber
              items={items}
              rowStructure={structure.current}
              pendingApprovals={pendingApprovals}
              recapRow={recapRow}
              bookmarks={bookmarkIndexes}
              frameParentId={frameParentId}
              markHue={lane?.markHue}
              rowIndexFor={(itemIndex) => rowIndexForItem(rows, itemIndex)}
              positionInRow={(itemIndex) => positionInRow(rows, itemIndex)}
              offsetOfRow={(rowIndex) => virtualizer.measurementsCache[rowIndex]?.start ?? 0}
              sizeOfRow={(rowIndex) => virtualizer.measurementsCache[rowIndex]?.size ?? 0}
              totalSize={virtualizer.getTotalSize()}
              scrollOffset={virtualizer.scrollOffset ?? 0}
              viewportH={virtualizer.scrollRect?.height ?? 0}
              onJumpToRow={(rowIndex) => jumpToRow(rowIndex, 'start')}
              interactive={scrubInteractive}
              fontSize={fontSize}
              lineHeight={lineHeight}
            />,
            scrollElement.parentElement,
          )
        : null}
    </div>
  )
}
