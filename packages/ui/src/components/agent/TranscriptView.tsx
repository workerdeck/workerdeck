import { useCallback, useMemo, useRef, type ReactNode } from 'react'
import type { TranscriptItem as RowItem } from '@workerdeck/react'
import type {
  CustomItem,
  FileItem,
  MessageItem,
  PromptAnswer,
  ToolItem,
  Transcript,
  TranscriptItem,
  TurnEndItem,
} from '@workerdeck/transcript'
import { personTone } from '../../lib/authors.ts'
import { formatBytes, formatCost, formatDuration, toolInputPreview } from '../../lib/format.ts'
import {
  drawnImage,
  inputSummary,
  modelRows,
  promptTool,
  toolImages,
  toolNote,
  workingLabel,
  type ModelRows,
} from '../../lib/transcript-model.ts'
import { isImageDataUrl, safeLinkUrl } from '../../lib/url-policy.ts'
import { cn } from '../../lib/utils.ts'
import { type TerminalAffordances } from '../terminal/affordances.tsx'
import { isHiddenThinking, terminalBlocks } from '../terminal/blocks.ts'
import { HostRenderProvider, type HostRender } from '../terminal/host-render.tsx'
import { AssistantRow, TerminalImageBox, WorkingRow } from '../terminal/items.tsx'
import { ModelPrompt } from '../terminal/ModelPrompt.tsx'
import { Ink, Row } from '../terminal/row.tsx'
import { TerminalSurface } from '../terminal/surface.tsx'
import { todoPreview } from '../terminal/todos.ts'
import { Conversation, ConversationContent, ConversationScrollButton } from './Conversation.tsx'
import { ImageViewerProvider } from './image-viewer.tsx'
import { type TranscriptRow } from './transcript-rows.ts'
import { TranscriptRows, type TranscriptLane } from './TranscriptRows.tsx'

export type ToolRenderer = {
  // The name the row leads with. Beats the item's own `title` and the built-in table.
  title?: string | ((tool: ToolItem) => string | undefined)
  // The part in parentheses after the name.
  summary?: (tool: ToolItem) => string | undefined
  // The working row's text while this is the latest running tool, unless `live.activity` says otherwise.
  activity?: string | ((tool: ToolItem) => string | undefined)
  // Replaces the output block. `undefined` keeps the built-in output, `null` draws none. A tool with a body never folds into a run.
  body?: (tool: ToolItem, state: { open: boolean }) => ReactNode
}

// What one drawn row holds: a single item, a folded run of tool calls, or a sub-agent's tool followed by its children.
export type TranscriptViewRow = { key: string; items: TranscriptItem[] }

// A host-drawn column beside every row, plus an optional line above and below it. Gets the whole list so it can tell a speaker change.
export type TranscriptViewLane = {
  render: (rows: readonly TranscriptViewRow[], index: number) => ReactNode
  heading?: (rows: readonly TranscriptViewRow[], index: number) => ReactNode
  footer?: (rows: readonly TranscriptViewRow[], index: number) => ReactNode
}

export interface TranscriptViewProps {
  transcript: Transcript
  tools?: Record<string, ToolRenderer>
  renderCustom?: Record<string, (item: CustomItem) => ReactNode>
  // Without it prompts are not drawn.
  onPrompt?: (promptId: string, answer: PromptAnswer) => void
  lane?: TranscriptViewLane
  // False when the host draws the working status itself.
  workingRow?: boolean
  affordances?: TerminalAffordances | boolean
  // The link for a file item that carries no `url` of its own.
  fileUrl?: (path: string) => string
  // Images addressed by http(s) are named by their host and not fetched unless this is set: a transcript is
  // untrusted content, and loading its images tells their servers who read it.
  remoteImages?: boolean
  hideReasoning?: boolean
  stickyPrompt?: boolean
  scrubber?: boolean
  fontSize?: number
  lineHeight?: number
  emptyState?: ReactNode
  className?: string
}

const NO_APPROVALS: never[] = []

function rendererOf(tools: Record<string, ToolRenderer> | undefined, name: string): ToolRenderer | undefined {
  return tools && Object.hasOwn(tools, name) ? tools[name] : undefined
}

function textOf(value: string | ((tool: ToolItem) => string | undefined) | undefined, tool: ToolItem): string | undefined {
  return typeof value === 'function' ? value(tool) : value
}

function TurnEndRow({ item }: { item: TurnEndItem }) {
  const failed = item.error !== undefined
  const parts = [
    failed ? 'failed' : 'done',
    item.durationMs === undefined ? undefined : formatDuration(item.durationMs),
    item.costUsd === undefined ? undefined : formatCost(item.costUsd),
  ].filter(Boolean)
  return (
    <div>
      <Row tone={failed ? 'red' : 'faint'}>{parts.join(' · ')}</Row>
      {failed ? <Row tone="red">{item.error}</Row> : null}
    </div>
  )
}

function isImageType(mediaType: string): boolean {
  return mediaType === 'image' || mediaType.startsWith('image/')
}

function HostImageBox({ url, name, imageKey, remoteImages }: { url: string; name: string; imageKey: string; remoteImages: boolean }) {
  const image = drawnImage(url, name, imageKey, remoteImages)
  return (
    <TerminalImageBox
      state={{ src: image.src, failed: image.src === undefined && image.placeholder === undefined }}
      name={image.name}
      placeholder={image.placeholder ?? image.name}
    />
  )
}

// A file whose address is the picture itself (a generated image as a `data:image` URL) cannot be a link, so it is shown.
function FileItemRow({ item, href: rawHref, remoteImages }: { item: FileItem; href?: string; remoteImages: boolean }) {
  const href = safeLinkUrl(rawHref)
  if (rawHref !== undefined && isImageDataUrl(rawHref)) {
    return (
      <div>
        <FileItemRow item={item} remoteImages={remoteImages} />
        <HostImageBox url={rawHref} name={item.name} imageKey={rawHref} remoteImages={remoteImages} />
      </div>
    )
  }
  return (
    <Row glyph="⤓" glyphTone="blue" tone="dim">
      {href ? (
        <a className="term-link" data-tone="blue" href={href} download>
          {item.name}
        </a>
      ) : (
        <Ink tone="blue">{item.name}</Ink>
      )}
      {item.bytes === undefined ? null : <Ink tone="faint"> · {formatBytes(item.bytes)}</Ink>}
      {item.description ? <Ink tone="faint"> · {item.description}</Ink> : null}
    </Row>
  )
}

type AssistantRowItem = Extract<RowItem, { kind: 'assistant_text' }>

// The reducer's assistant row has no author and no attachments, so an assistant message that carries either is drawn here.
function AssistantMessageRow({ row, item, remoteImages }: { row: AssistantRowItem; item: MessageItem; remoteImages: boolean }) {
  return (
    <div>
      {item.author ? (
        <Row tone="dim">
          <Ink tone={personTone({ name: item.author.name, ...(item.author.id !== undefined && { login: item.author.id }) })} bold>
            {item.author.name}
          </Ink>
        </Row>
      ) : null}
      {item.text ? <AssistantRow item={row} /> : null}
      {item.attachments?.map((attachment, index) => {
        const name = attachment.name ?? attachment.mediaType
        if (attachment.url && (isImageType(attachment.mediaType) || isImageDataUrl(attachment.url))) {
          const imageKey = `${index}:${attachment.url}`
          return <HostImageBox key={imageKey} url={attachment.url} name={name} imageKey={imageKey} remoteImages={remoteImages} />
        }
        const href = safeLinkUrl(attachment.url)
        return (
          <Row key={index} glyph="⤓" glyphTone="blue" tone="dim">
            {href ? (
              <a className="term-link" data-tone="blue" href={href} download>
                {name}
              </a>
            ) : (
              <Ink tone="blue">{name}</Ink>
            )}
            {attachment.bytes === undefined ? null : <Ink tone="faint"> · {formatBytes(attachment.bytes)}</Ink>}
          </Row>
        )
      })}
    </div>
  )
}

function viewRows(rows: readonly TranscriptRow[], sources: ReadonlyMap<string, TranscriptItem>): TranscriptViewRow[] {
  return rows.map((row) => {
    const members =
      'item' in row
        ? [row.item]
        : 'run' in row
          ? row.run
          : 'task' in row
            ? [row.task, ...row.children.flatMap((child) => ('run' in child ? child.run : [child.item]))]
            : []
    return { key: row.key, items: members.flatMap((member) => sources.get(member.id) ?? []) }
  })
}

export function TranscriptView({
  transcript,
  tools,
  renderCustom,
  onPrompt,
  lane,
  workingRow = true,
  affordances,
  fileUrl,
  remoteImages = false,
  hideReasoning = false,
  stickyPrompt = false,
  scrubber,
  fontSize,
  lineHeight,
  emptyState,
  className,
}: TranscriptViewProps) {
  const previous = useRef<ModelRows | undefined>(undefined)
  const model = useMemo(
    () => modelRows(transcript.items, (type) => renderCustom !== undefined && Object.hasOwn(renderCustom, type), previous.current),
    [transcript.items, renderCustom],
  )
  previous.current = model
  const latest = useRef(model)
  latest.current = model

  const items = model.items
  const rows = useMemo<TranscriptRow[]>(
    () =>
      terminalBlocks(items, 0, hideReasoning ? isHiddenThinking : undefined, (call) => rendererOf(tools, call.name)?.body !== undefined),
    [items, hideReasoning, tools],
  )

  // Reads the sources through a ref: a context value that changed with every render would re-draw every row.
  const hostRender = useMemo<HostRender>(
    () => ({
      item: (row) => {
        const source = latest.current.sources.get(row.id)
        if (source?.kind === 'custom') {
          return renderCustom?.[source.type]?.(source) ?? null
        }
        if (source?.kind === 'message' && row.kind === 'assistant_text' && (source.author || source.attachments?.length)) {
          return <AssistantMessageRow row={row} item={source} remoteImages={remoteImages} />
        }
        if (source?.kind === 'notice' && source.level === 'warning') {
          return (
            <Row glyph="!" glyphTone="yellow" tone="yellow">
              {source.text}
            </Row>
          )
        }
        if (source?.kind === 'turn-end') {
          return <TurnEndRow item={source} />
        }
        if (source?.kind === 'file') {
          return <FileItemRow item={source} href={source.url ?? fileUrl?.(source.name)} remoteImages={remoteImages} />
        }
        return undefined
      },
      tool: (call) => {
        const source = latest.current.sources.get(call.id)
        if (source?.kind !== 'tool') {
          return undefined
        }
        const renderer = rendererOf(tools, source.name)
        const body = renderer?.body
        return {
          title: textOf(renderer?.title, source) ?? source.title,
          summary: renderer?.summary?.(source) ?? (todoPreview(source.name, source.input) ? undefined : inputSummary(source.input)),
          note: toolNote(source),
          images: toolImages(source, remoteImages),
          ...(body && { body: (open: boolean) => body(source, { open }) }),
        }
      },
    }),
    [tools, renderCustom, fileUrl, remoteImages],
  )

  const viewLane = useMemo<TranscriptLane | undefined>(() => {
    if (!lane) {
      return undefined
    }
    const cache = new WeakMap<readonly TranscriptRow[], TranscriptViewRow[]>()
    const translate = (list: readonly TranscriptRow[]) => {
      let translated = cache.get(list)
      if (!translated) {
        translated = viewRows(list, latest.current.sources)
        cache.set(list, translated)
      }
      return translated
    }
    const { heading, footer } = lane
    return {
      render: (list, index) => lane.render(translate(list), index),
      ...(heading && { heading: (list, index) => heading(translate(list), index) }),
      ...(footer && { footer: (list, index) => footer(translate(list), index) }),
    }
  }, [lane])

  const attachmentUrl = useCallback((attachmentId: string) => latest.current.attachmentUrls.get(attachmentId) ?? '', [])

  const working = workingRow
    ? workingLabel(transcript, (tool) => textOf(rendererOf(tools, tool.name)?.activity, tool), hideReasoning)
    : undefined
  const prompt = onPrompt ? transcript.prompts?.[0] : undefined
  const waiting = (transcript.prompts?.length ?? 0) - 1
  const gated = prompt?.kind === 'approval' ? promptTool(model, prompt.toolId) : undefined
  const subject =
    gated !== undefined
      ? `${textOf(rendererOf(tools, gated.name)?.title, gated) ?? gated.title ?? gated.name}(${rendererOf(tools, gated.name)?.summary?.(gated) ?? inputSummary(gated.input) ?? toolInputPreview(gated.input)})`
      : undefined

  return (
    <ImageViewerProvider>
      <HostRenderProvider value={hostRender}>
        <div data-slot="transcript-view" className={cn('flex h-full min-h-0 flex-col', className)}>
          <Conversation className="min-h-0">
            <ConversationContent className="gap-0 p-0">
              <TerminalSurface
                fontSize={fontSize}
                lineHeight={lineHeight}
                affordances={affordances}
                bleed="1ch"
                className="term-transcript"
              >
                {items.length === 0 ? (
                  (emptyState ?? null)
                ) : (
                  <TranscriptRows
                    lane={viewLane}
                    rows={rows}
                    boundary={undefined}
                    since={undefined}
                    replaying={false}
                    stickyPrompt={stickyPrompt}
                    fontSize={fontSize}
                    lineHeight={lineHeight}
                    items={items}
                    pendingApprovals={NO_APPROVALS}
                    scrubber={scrubber}
                    affordances={affordances}
                    attachmentUrl={attachmentUrl}
                  />
                )}
                {working === undefined ? null : (
                  <>
                    {items.length > 0 ? <div className="term-blank" aria-hidden /> : null}
                    <WorkingRow label={working} startedAt={transcript.live?.since} tokens={transcript.live?.tokens} />
                  </>
                )}
              </TerminalSurface>
            </ConversationContent>
            <ConversationScrollButton />
          </Conversation>
          {prompt && onPrompt ? (
            <div className="mx-auto w-full max-w-[var(--wd-transcript-max-width)] shrink-0">
              <TerminalSurface fontSize={fontSize} lineHeight={lineHeight} affordances={affordances} bleed="1ch">
                <ModelPrompt
                  key={prompt.id}
                  prompt={prompt}
                  subject={subject}
                  input={gated?.input}
                  onAnswer={(answer) => onPrompt(prompt.id, answer)}
                />
                {waiting > 0 ? (
                  <Row tone="faint">
                    +{waiting} more prompt{waiting === 1 ? '' : 's'} waiting
                  </Row>
                ) : null}
              </TerminalSurface>
            </div>
          ) : null}
        </div>
      </HostRenderProvider>
    </ImageViewerProvider>
  )
}
