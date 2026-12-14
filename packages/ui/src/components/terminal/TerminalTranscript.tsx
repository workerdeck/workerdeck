import { Fragment, useMemo, useState } from 'react'
import type { TranscriptItem } from '@workerdeck/react'
import { cn } from '../../lib/utils.ts'
import { formatRelativeTime } from '../../lib/format.ts'
import { ActionPlacementProvider, OpenSubagentAction, WithActions } from './affordances.tsx'
import {
  AssistantRow,
  CompactionRow,
  FileRow,
  NoticeRow,
  PeerSendRow,
  RunRow,
  ShellRow,
  ThinkingRow,
  ToolRow,
  TurnResultRow,
  UserRow,
  ToolMark,
} from './items.tsx'
import { blockNeedsBlank, taskChildItems, type TaskBlock } from './blocks.ts'
import { RowMark } from './row-mark.tsx'
import { Pressable, useRevealOnOpen } from './press.tsx'
import { isPeerSend, taskBrief, taskBusy, taskFailed, taskIdentity, taskSummary } from './tool-run.ts'
import { BRIEF_LINES } from './height.ts'
import { Blank, Row } from './row.tsx'
import { useHostItem, useToolDrawing } from './host-render.tsx'

export function TerminalItemView({
  item,
  fileUrl,
  attachmentUrl,
}: {
  item: TranscriptItem
  fileUrl?: (path: string) => string
  attachmentUrl?: (attachmentId: string) => string
}) {
  const hosted = useHostItem(item)
  if (hosted !== undefined) {
    return hosted
  }
  switch (item.kind) {
    case 'user': {
      return <UserRow item={item} attachmentUrl={attachmentUrl} />
    }
    case 'assistant_text': {
      return <AssistantRow item={item} />
    }
    case 'thinking': {
      return <ThinkingRow item={item} />
    }
    case 'tool_call': {
      return isPeerSend(item) ? <PeerSendRow item={item} /> : <ToolRow item={item} />
    }
    case 'turn_result': {
      return <TurnResultRow item={item} />
    }
    case 'notice': {
      return <NoticeRow item={item} />
    }
    case 'compaction': {
      return <CompactionRow item={item} />
    }
    case 'file_delivered': {
      return <FileRow item={item} href={fileUrl?.(item.path)} />
    }
    case 'shell': {
      return <ShellRow item={item} />
    }
    default: {
      return null
    }
  }
}

export function BriefRow({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-slot="brief">
      <Pressable onPress={() => setOpen((v) => !v)} expanded={open}>
        <Row glyph={<RowMark name="brief">{'>'}</RowMark>} glyphTone="blue" tone="dim">
          <span
            className={cn('whitespace-pre-wrap', !open && 'term-brief-clip')}
            style={open ? undefined : { WebkitLineClamp: BRIEF_LINES }}
          >
            {text}
          </span>
        </Row>
      </Pressable>
    </div>
  )
}

export function RecapRow({ line, since }: { line: string; since?: number }) {
  const away = since === undefined ? undefined : formatRelativeTime(since)
  const text = away ? `${line} · last here ${away}` : line
  return (
    <div data-slot="recap">
      <Row glyph={<RowMark name="fold">※</RowMark>} glyphTone="faint" tone="faint">
        recap: {text}
      </Row>
    </div>
  )
}

export function TaskRow({
  block,
  fileUrl,
  attachmentUrl,
  onOpenSubagent,
}: {
  block: TaskBlock
  fileUrl?: (path: string) => string
  attachmentUrl?: (attachmentId: string) => string
  onOpenSubagent?: (toolUseId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const reveal = useRevealOnOpen(open)
  const children = useMemo(() => taskChildItems(block), [block])
  const brief = children.some((item) => item.kind === 'user') ? undefined : taskBrief(block.task)
  const busy = taskBusy(block.task, children)
  const failed = taskFailed(block.task)
  // Only a host that draws tools itself has a drawing; it then also gets the parent call's own row when the task is open.
  const drawing = useToolDrawing(block.task)
  const label =
    drawing?.title !== undefined || drawing?.summary !== undefined
      ? `${drawing.title ?? block.task.name}(${drawing.summary ?? taskIdentity(block.task)})`
      : undefined
  const summary = taskSummary(block.task, children, label)

  const row = (
    <div ref={reveal} className={open ? 'term-open' : undefined}>
      <Pressable onPress={() => setOpen((v) => !v)} expanded={open}>
        <Row
          glyph={<ToolMark busy={busy} failed={failed} />}
          glyphTone={failed ? 'red' : busy ? 'mark' : 'dim'}
          tone={failed ? 'red' : 'green'}
        >
          {busy ? <span className="term-shimmer">{summary}</span> : summary}
        </Row>
      </Pressable>
      {open ? (
        <div className="term-nested">
          {brief ? <BriefRow text={brief} /> : null}
          {block.children.map((leaf, index) => {
            const next = block.children[index + 1]
            const view =
              'run' in leaf ? (
                <RunRow items={leaf.run} />
              ) : (
                <TerminalItemView item={leaf.item} fileUrl={fileUrl} attachmentUrl={attachmentUrl} />
              )
            return (
              <Fragment key={leaf.key}>
                {index > 0 && blockNeedsBlank(block.children[index - 1]!, leaf) ? <Blank /> : null}
                {next && !blockNeedsBlank(leaf, next) ? <ActionPlacementProvider value="inline">{view}</ActionPlacementProvider> : view}
              </Fragment>
            )
          })}
          {drawing ? (
            <>
              {block.children.length > 0 ? <Blank /> : null}
              <ToolRow item={block.task} />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
  return onOpenSubagent === undefined ? (
    row
  ) : (
    <WithActions actions={<OpenSubagentAction onOpen={() => onOpenSubagent(block.task.id)} />}>{row}</WithActions>
  )
}
