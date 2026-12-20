import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { peerShortId, type MessageOrigin } from '@workerdeck/protocol'
import type { ShellItem, TranscriptItem } from '@workerdeck/react'
import { compactionText, formatBytes, formatCost, formatDuration, toolInputPreview } from '../../lib/format.ts'
import { isMutatingTool } from '../../lib/tool-icon.ts'
import { safeImageUrl, safeLinkUrl } from '../../lib/url-policy.ts'
import { personTone } from '../../lib/authors.ts'
import { Pulse, usePulse } from '../agent/pulse.tsx'
import { PromptTokenText } from '../agent/PromptTokenText.tsx'
import { ActionPlacementProvider, BackgroundAction, BookmarkAction, CopyAction, WithActions } from './affordances.tsx'
import { canBackground, elapsedLabel, liveTailLines, runStartedAt, runTailLines } from './live-tool.ts'
import { TerminalDiff } from './diff.tsx'
import { TerminalMarkdown } from './markdown.tsx'
import { usePeerNames, useSelfName, useSpeakerHeadings, useSpeakerName } from './peer-names.tsx'
import { Pressable, useRevealOnOpen, type PressModifiers } from './press.tsx'
import { IMAGE_BOX_LINES, IMAGE_UNAVAILABLE, baseName, hostImagePathOf, imagePlaceholder, resultImageName } from './image-box.ts'
import { collapsedResult } from './result-preview.ts'
import { useToolResultFetcher } from '../agent/tool-result-fetch.tsx'
import { parkedTitle } from '../../lib/parked-questions.ts'
import { useToolTitle } from '../agent/tool-titles.tsx'
import { useHostImageSrc, useToolResultImageSrc, type ToolResultImageState } from '../agent/tool-result-image.tsx'
import { ViewableImage, useOpenImage } from '../agent/image-viewer.tsx'
import { useAttachmentImageLoader } from '../agent/attachment-image.tsx'
import { isPeerSend, peerName, peerOneLine, peerSendTarget, peerSendText, planRun, runFailed, runSummary } from './tool-run.ts'
import { todoLine, todoPreview, type TodoEntry, type TodoPreview, type TodoStatus } from './todos.ts'
import { ShellItemActions, useShellActions, useVerifyRunning } from '../agent/shell-actions.tsx'
import { SHELL_GLYPH, shellBodyLines, shellFailed, shellFooterText, shellLabel, shellStatusText } from './shell-row.ts'
import { type ToolCallItem } from './blocks.ts'
import { UrlText } from './url-text.tsx'
import { Band, Blank, Ink, Row, type Tone } from './row.tsx'
import { DrawnMark, RowMark, todoMarkName, toolMarkName, useDrawnMarks, useLiveThought, type RowMarkName } from './row-mark.tsx'
import { useToolDrawing } from './host-render.tsx'

export const PROMPT_GLYPH = '❯'

export const RESULT_PREVIEW_CHARS = 2000

function clipToChars(lines: string[], maxChars: number): string[] {
  const out: string[] = []
  let chars = 0
  for (const line of lines) {
    if (out.length > 0 && chars + line.length > maxChars) {
      break
    }
    out.push(line)
    chars += line.length + 1
  }
  return out
}

export function peerLabel(origin: MessageOrigin): string {
  const who = origin.name ? `${origin.name} (${peerShortId(origin.sessionId)})` : peerShortId(origin.sessionId)
  return `message from ${origin.engine ? `${origin.engine} session ` : 'session '}${who}`
}

const RESULT_MARK = <RowMark name="result">⎿</RowMark>

export function ToolMark({ busy, failed, waiting }: { busy: boolean; failed: boolean; waiting?: boolean }) {
  const name: RowMarkName = toolMarkName({ busy, failed, waiting })
  return <RowMark name={name}>{busy ? <Pulse /> : '●'}</RowMark>
}

function TodoLine({ todo }: { todo: TodoEntry }) {
  if (!useDrawnMarks()) {
    return todoLine(todo)
  }
  return (
    <>
      <span className="term-rowmark-cell">
        <DrawnMark name={todoMarkName(todo.status)} />
      </span>
      {todo.text}
    </>
  )
}

export const PEER_IN_GLYPH = '↦'
export const PEER_OUT_GLYPH = '↤'

// The row peer traffic draws on, both directions. Never folded into a tool run and never summarised
// away: one agent talking to another is the transcript's headline, not its evidence.
function PeerRow({
  glyph,
  who,
  body,
  tone = 'peer',
  clip,
}: {
  glyph: ReactNode
  who: string
  body: ReactNode
  tone?: Tone
  clip?: boolean
}) {
  const line = (
    <>
      <Ink tone={tone} bold>
        {who}
      </Ink>
      {': '}
      {body}
    </>
  )
  return (
    <Row glyph={glyph} glyphTone={tone} tone={tone}>
      {clip ? <span className="term-clip-1">{line}</span> : line}
    </Row>
  )
}

// Peer traffic under a host that draws speaker headings: "from to to" on its own line, the message below in plain ink.
function PeerHeading({ from, to, tone = 'peer' }: { from?: string; to?: string; tone?: Tone }) {
  const name = useSpeakerName()
  const draw = (who: string) =>
    name && tone === 'peer' ? (
      name(who)
    ) : (
      <Ink tone={tone} bold>
        {who}
      </Ink>
    )
  return (
    <Row tone={tone}>
      {from ? draw(from) : null}
      {to ? (
        <>
          {from ? ' ' : null}
          <Ink tone="dim">to</Ink> {draw(to)}
        </>
      ) : null}
    </Row>
  )
}

function unsigned(text: string, who: string | undefined): string {
  return who && text.startsWith(`${who}: `) ? text.slice(who.length + 2) : text
}

export function PeerSendRow({ item }: { item: ToolCallItem }) {
  const self = useSelfName()
  const headings = useSpeakerHeadings()
  const [open, setOpen] = useState(false)
  const names = usePeerNames()
  const reveal = useRevealOnOpen(open)
  const lines = (headings ? unsigned(peerSendText(item), self) : peerSendText(item)).split('\n')
  const failed = item.status === 'failed' || item.result?.isError === true
  const tone: Tone = failed ? 'red' : 'peer'
  const first = open ? lines[0] || ' ' : peerOneLine(lines.join(' '))

  return (
    <WithActions actions={<BookmarkAction id={item.id} />}>
      <div ref={reveal} className={open ? 'term-open' : undefined}>
        <Pressable onPress={() => setOpen((v) => !v)} expanded={open}>
          {headings ? (
            <>
              <PeerHeading from={self} to={peerSendTarget(item, names)} tone={tone} />
              <Row tone="fg">{open ? first : <span className="term-clip-1">{first}</span>}</Row>
            </>
          ) : (
            <PeerRow
              glyph={<RowMark name="peer-out">{PEER_OUT_GLYPH}</RowMark>}
              who={peerSendTarget(item, names)}
              tone={tone}
              clip={!open}
              body={first}
            />
          )}
        </Pressable>
        {open ? (
          <div>
            {lines.slice(1).map((line, index) => (
              <Row key={index} tone={headings ? 'fg' : tone}>
                {line || ' '}
              </Row>
            ))}
            {item.result ? <Row tone="faint">{peerOneLine(item.result.text)}</Row> : null}
          </div>
        ) : null}
      </div>
    </WithActions>
  )
}

export function UserRow({
  item,
  attachmentUrl,
}: {
  item: Extract<TranscriptItem, { kind: 'user' }>
  attachmentUrl?: (attachmentId: string) => string
}) {
  const headings = useSpeakerHeadings()
  const text = headings && item.origin ? unsigned(item.text, peerName(item.origin)) : item.text
  return (
    <WithActions actions={<BookmarkAction id={item.id} />}>
      <div className="term-user" data-peer={item.origin ? '' : undefined}>
        {item.attachments?.length ? (
          <Row glyph={<RowMark name="prompt">{PROMPT_GLYPH}</RowMark>} glyphTone="dim" tone="dim">
            {item.attachments.map((attachment, index) => (
              <Fragment key={attachment.id}>
                {index > 0 ? ', ' : null}
                <AttachmentName attachment={attachment} href={attachmentUrl?.(attachment.id)} />
              </Fragment>
            ))}
          </Row>
        ) : null}
        {text
          ? text.split('\n').map((line, index) =>
              item.origin && index === 0 && !headings ? (
                <PeerRow
                  key={index}
                  glyph={<RowMark name="peer-in">{PEER_IN_GLYPH}</RowMark>}
                  who={peerName(item.origin)}
                  body={line ? <PromptTokenText text={line} /> : ' '}
                />
              ) : (
                <Row
                  key={index}
                  glyph={!item.origin && index === 0 ? <RowMark name="prompt">{PROMPT_GLYPH}</RowMark> : undefined}
                  glyphTone="dim"
                  tone={item.origin && !headings ? 'peer' : 'fg'}
                >
                  {item.author && index === 0 && !headings ? (
                    <>
                      <Ink tone={personTone(item.author)} bold>
                        {item.author.name}
                      </Ink>
                      {': '}
                    </>
                  ) : null}
                  {line ? <PromptTokenText text={line} /> : ' '}
                </Row>
              ),
            )
          : null}
      </div>
    </WithActions>
  )
}

export function AssistantRow({ item }: { item: Extract<TranscriptItem, { kind: 'assistant_text' }> }) {
  return (
    <WithActions
      actions={
        <>
          <BookmarkAction id={item.id} />
          {item.streaming ? null : <CopyAction text={item.text} label="Copy message" />}
        </>
      }
    >
      <Row glyph={<RowMark name="text">●</RowMark>} glyphTone="fg" tone="fg">
        <TerminalMarkdown streaming={item.streaming}>{item.text}</TerminalMarkdown>
      </Row>
    </WithActions>
  )
}

export function addressedText(item: Extract<TranscriptItem, { kind: 'thinking' }>): Extract<TranscriptItem, { kind: 'assistant_text' }> {
  return { kind: 'assistant_text', id: item.id, text: item.text.trim(), streaming: false, parentToolUseId: item.parentToolUseId }
}

export function ThinkingRow({ item }: { item: Extract<TranscriptItem, { kind: 'thinking' }> }) {
  const [open, setOpen] = useState(false)
  const reveal = useRevealOnOpen(open)
  const live = useLiveThought(item.id)
  if (item.addressed) {
    return <AssistantRow item={addressedText(item)} />
  }
  const text = item.text.trim()
  return (
    <div ref={reveal} className={open ? 'term-open' : undefined}>
      <Pressable onPress={() => setOpen((v) => !v)} expanded={open}>
        <Row glyph={<RowMark name={live ? 'thinking-live' : 'thinking'}>✻</RowMark>} glyphTone="dim" tone="dim">
          <span className={open ? 'term-em' : 'term-em term-clip-1'}>{open ? text : text.split('\n', 1)[0]}</span>
        </Row>
      </Pressable>
    </div>
  )
}

const TOOL_TONE: Record<string, Tone> = {
  running: 'blue',
  pending: 'blue',
  settled: 'dim',
  failed: 'red',
}

export function ToolRow({ item }: { item: ToolCallItem }) {
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState(false)
  const [fetching, setFetching] = useState(false)
  const fetchResult = useToolResultFetcher()
  const headings = useSpeakerHeadings()
  const reveal = useRevealOnOpen(open)
  const status = item.status ?? (item.result === undefined ? 'running' : 'settled')
  const busy = status === 'running' || status === 'pending'
  const isError = status === 'failed' || item.result?.isError === true
  const now = useTicker(busy && item.ts !== undefined)
  const elapsed = busy ? elapsedLabel(item.ts, now) : undefined
  const tail = liveTailLines(item)

  const text = item.result?.text ?? ''
  const lines = text.trimEnd().split('\n')
  const collapsed = collapsedResult(lines, item.result?.totalChars)
  const preview = open ? (full ? lines : clipToChars(lines, RESULT_PREVIEW_CHARS)) : collapsed.shown
  const hidden = lines.length - preview.length
  const clipped = open && !full && hidden > 0
  const truncated = item.result?.truncated === true
  const missing = truncated ? (item.result?.totalChars ?? 0) - text.length : 0

  const tone: Tone = isError ? 'red' : status === 'settled' && isMutatingTool(item.name) ? 'green' : (TOOL_TONE[status] ?? 'dim')

  const command = (item.input as { command?: unknown } | null)?.command
  const copyable = typeof command === 'string' ? command : text
  const todos = todoPreview(item.name, item.input)
  const drawing = useToolDrawing(item)
  const builtInTitle = useToolTitle(item.name)
  const parked = drawing ? undefined : parkedTitle(item)
  const title = drawing?.title ?? parked ?? builtInTitle
  const body = drawing?.body?.(open)
  const hostPath = hostImagePathOf(item)

  return (
    <div ref={reveal} className={open ? 'term-open' : undefined}>
      <WithActions
        actions={
          <>
            {canBackground(item) ? <BackgroundAction toolUseId={item.id} /> : null}
            <BookmarkAction id={item.id} />
            {copyable ? <CopyAction text={copyable} label="Copy" /> : null}
          </>
        }
      >
        <Pressable onPress={() => setOpen((v) => !v)} expanded={open}>
          <Row
            glyph={<ToolMark busy={busy} failed={isError} waiting={status === 'pending'} />}
            glyphTone={tone}
            tone="fg"
            title={title ? item.name : undefined}
          >
            <Ink bold tone="bright" className={busy ? 'term-shimmer' : undefined}>
              {title ?? item.name}
            </Ink>
            {parked ? null : <Ink tone="dim">({drawing?.summary ?? (todos ? todos.summary : toolInputPreview(item.input))})</Ink>}
            {elapsed ? (
              <Ink tone="faint">
                {' '}
                ·{'\u00a0'}
                {elapsed}
              </Ink>
            ) : null}
            {item.answeredBy && !headings ? (
              <Ink tone="faint">
                {' '}
                · {item.answeredBy.behavior === 'allow' ? 'allowed' : 'denied'} by{' '}
                <Ink tone={personTone(item.answeredBy.author)}>{item.answeredBy.author.name}</Ink>
              </Ink>
            ) : null}
            {drawing?.note ? <Ink tone="faint"> · {drawing.note}</Ink> : null}
            {title && open ? <Ink tone="faint"> · {item.name}</Ink> : null}
            {item.backend && item.backend !== 'server' ? <Ink tone="faint"> · {item.backend}</Ink> : null}
          </Row>
        </Pressable>
        {body === null ? null : (
          <>
            <LiveTail lines={tail} />
            {hostPath !== undefined ? <TerminalHostImage path={hostPath} /> : null}
            {drawing?.images
              ? drawing.images.map((image) => (
                  <TerminalImageBox
                    key={image.key}
                    state={{ src: image.src, failed: image.src === undefined && image.placeholder === undefined }}
                    name={image.name}
                    placeholder={image.placeholder ?? image.name}
                  />
                ))
              : item.result?.images?.map((image) => (
                  <TerminalImage key={image.partIndex} toolUseId={item.id} name={resultImageName(item.name, image)} image={image} />
                ))}
          </>
        )}
        {body !== undefined ? (
          body === null ? null : (
            <Row indent={1} columns={3} glyph={RESULT_MARK} tone="dim">
              {body}
            </Row>
          )
        ) : item.patch && !open ? (
          <TerminalDiff patch={item.patch} />
        ) : todos && !open ? (
          <TerminalTodos preview={todos} />
        ) : text ? (
          <>
            {preview.map((line, index) => (
              <Row key={index} indent={1} columns={3} glyph={index === 0 ? RESULT_MARK : undefined} tone={isError ? 'red' : 'dim'}>
                {line || ' '}
              </Row>
            ))}
            {!open ? (
              collapsed.more ? (
                <Row indent={1} columns={3} tone="faint">
                  {collapsed.more}
                </Row>
              ) : null
            ) : clipped || truncated ? (
              <Row indent={1} columns={3} tone="faint">
                {fetching ? (
                  <>… fetching {(item.result?.totalChars ?? 0).toLocaleString()} chars</>
                ) : clipped || truncated ? (
                  <button
                    type="button"
                    className="term-press term-link"
                    onClick={() => {
                      setFull(true)
                      if (!truncated) {
                        return
                      }
                      setFetching(true)
                      void fetchResult(item.id).finally(() => setFetching(false))
                    }}
                  >
                    {truncated
                      ? `… +${missing.toLocaleString()} chars - fetch the rest`
                      : `… +${hidden} line${hidden === 1 ? '' : 's'} - show all ${text.length.toLocaleString()} chars`}
                  </button>
                ) : (
                  <>
                    … +{hidden} line{hidden === 1 ? '' : 's'}
                  </>
                )}
              </Row>
            ) : hidden > 0 ? (
              <Row indent={1} columns={3} tone="faint">
                … +{hidden} line{hidden === 1 ? '' : 's'}
              </Row>
            ) : null}
          </>
        ) : null}
      </WithActions>
    </div>
  )
}

const TODO_TONE: Record<TodoStatus, Tone> = {
  pending: 'dim',
  in_progress: 'blue',
  completed: 'faint',
}

function TerminalTodos({ preview }: { preview: TodoPreview }) {
  return (
    <>
      {preview.shown.map((todo, index) => (
        <Row key={index} indent={1} columns={3} glyph={index === 0 ? RESULT_MARK : undefined} tone={TODO_TONE[todo.status]}>
          <TodoLine todo={todo} />
        </Row>
      ))}
      {preview.more ? (
        <Row indent={1} columns={3} tone="faint">
          {preview.more}
        </Row>
      ) : null}
    </>
  )
}

function AttachmentName({ attachment, href }: { attachment: { id: string; name: string; mediaType: string }; href?: string }) {
  const open = useOpenImage()
  const load = useAttachmentImageLoader()
  const src = safeImageUrl(href)
  if (!open || (!load && !src) || !attachment.mediaType.startsWith('image/')) {
    return <>{attachment.name}</>
  }
  return (
    <button
      type="button"
      className="term-press term-link"
      onClick={(event) => {
        event.stopPropagation()
        void (load?.(attachment.id) ?? Promise.resolve(undefined)).then((loaded) => {
          const shown = loaded ?? src
          if (shown) {
            open({ src: shown, name: attachment.name })
          }
        })
      }}
    >
      {attachment.name}
    </button>
  )
}

type ToolResultImage = NonNullable<NonNullable<ToolCallItem['result']>['images']>[number]

function TerminalImage({ toolUseId, name, image }: { toolUseId: string; name: string; image: ToolResultImage }) {
  const state = useToolResultImageSrc({ toolUseId, ...image })
  return <TerminalImageBox state={state} name={name} placeholder={imagePlaceholder(image)} />
}

function TerminalHostImage({ path }: { path: string }) {
  const state = useHostImageSrc(path)
  return <TerminalImageBox state={state} name={baseName(path)} placeholder={baseName(path)} />
}

export function TerminalImageBox({ state, name, placeholder }: { state: ToolResultImageState; name: string; placeholder: string }) {
  const src = safeImageUrl(state.src)
  const failed = state.failed || (state.src !== undefined && src === undefined)
  return (
    <Row indent={1} columns={3}>
      <div
        className="term-image"
        data-state={src ? 'loaded' : failed ? 'failed' : 'pending'}
        style={{ height: `calc(var(--term-line) * ${IMAGE_BOX_LINES})` }}
      >
        {src ? (
          <ViewableImage image={{ src, name }}>
            <img src={src} alt={name} />
          </ViewableImage>
        ) : (
          <Ink tone="faint">{failed ? IMAGE_UNAVAILABLE : placeholder}</Ink>
        )}
      </div>
    </Row>
  )
}

export function ToolRunRow({ items }: { items: ToolCallItem[] }) {
  const [open, setOpen] = useState(false)
  const reveal = useRevealOnOpen(open)
  const busy = items.some((item) => {
    const status = item.status ?? (item.result === undefined ? 'running' : 'settled')
    return status === 'running' || status === 'pending'
  })
  const failed = runFailed(items)
  const startedAt = runStartedAt(items)
  const now = useTicker(startedAt !== undefined)
  const elapsed = elapsedLabel(startedAt, now)

  return (
    <div ref={reveal} className={open ? 'term-open' : undefined}>
      <Pressable onPress={() => setOpen((v) => !v)} expanded={open}>
        <Row
          glyph={busy ? <ToolMark busy failed={false} /> : undefined}
          glyphTone={busy ? 'mark' : undefined}
          tone={failed ? 'red' : 'dim'}
        >
          {busy ? <span className="term-shimmer">{runSummary(items, busy)}</span> : runSummary(items, busy)}
          {elapsed ? (
            <Ink tone="faint">
              {' '}
              ·{'\u00a0'}
              {elapsed}
            </Ink>
          ) : null}
        </Row>
      </Pressable>
      {open ? null : <LiveTail lines={runTailLines(items)} />}
      {open ? (
        <div>
          {items.map((item, index) => (
            <Fragment key={item.id}>
              {index > 0 ? <Blank /> : null}
              {index < items.length - 1 ? (
                <ActionPlacementProvider value="below">
                  <ToolRow item={item} />
                </ActionPlacementProvider>
              ) : (
                <ToolRow item={item} />
              )}
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function RunRow({ items }: { items: ToolCallItem[] }) {
  const plan = planRun(items)
  if (plan.kind === 'summary') {
    return <ToolRunRow items={plan.items} />
  }
  return isPeerSend(plan.item) ? <PeerSendRow item={plan.item} /> : <ToolRow item={plan.item} />
}

export function TurnResultRow({ item }: { item: Extract<TranscriptItem, { kind: 'turn_result' }> }) {
  return (
    <div>
      <Row tone={item.isError ? 'red' : 'faint'}>
        {item.isError ? item.subtype : 'done'} · {formatDuration(item.durationMs)} · {formatCost(item.costUsd ?? item.totalCostUsd)}
      </Row>
      {item.errors?.map((message, index) => (
        <Row key={index} tone="red">
          {message}
        </Row>
      ))}
    </div>
  )
}

export function CompactionRow({ item }: { item: Extract<TranscriptItem, { kind: 'compaction' }> }) {
  const failed = item.error !== undefined
  return (
    <Row
      glyph={<RowMark name={item.pending ? 'fold-pending' : 'fold'}>{item.pending ? '⋯' : '≡'}</RowMark>}
      glyphTone={failed ? 'red' : 'yellow'}
      tone={failed ? 'red' : 'faint'}
    >
      {compactionText(item)}
    </Row>
  )
}

export function NoticeRow({ item }: { item: Extract<TranscriptItem, { kind: 'notice' }> }) {
  const error = item.level === 'error'
  return (
    <Row glyph={<RowMark name="notice">!</RowMark>} glyphTone={error ? 'red' : 'yellow'} tone={error ? 'red' : 'dim'}>
      {item.text}
    </Row>
  )
}

export function ShellRow({ item }: { item: ShellItem }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const actions = useShellActions()
  const reveal = useRevealOnOpen(open)
  const running = item.shell.status === 'running'
  const failed = shellFailed(item)
  const tone: Tone = failed ? 'red' : running ? 'magenta' : 'dim'
  const lines = shellBodyLines(item, open)
  const footer = shellFooterText(item, open, lines.length)

  const shellId = item.shell.id
  useVerifyRunning(item)

  const press = (modifiers: PressModifiers) => {
    if ((modifiers.meta || modifiers.ctrl) && actions.open) {
      actions.open(shellId)
      return
    }
    const next = !open
    setOpen(next)
    if (!next || !item.truncated || item.expanded !== undefined || item.missing) {
      return
    }
    setBusy(true)
    void actions.loadOutput(shellId).finally(() => setBusy(false))
  }

  return (
    <div ref={reveal} className={open ? 'term-open' : undefined}>
      <WithActions actions={<ShellItemActions item={item} />}>
        <Pressable onPress={press} expanded={open}>
          <Row glyph={<RowMark name="shell">{SHELL_GLYPH}</RowMark>} glyphTone={tone} tone="fg">
            <Ink bold tone="bright">
              {shellLabel(item)}
            </Ink>
            <Ink tone={failed ? 'red' : 'faint'}>
              {' · '}
              {shellStatusText(item)}
            </Ink>
          </Row>
        </Pressable>
        {lines.map((line, index) => (
          <Row key={index} tone={failed ? 'red' : 'dim'}>
            {line ? <UrlText text={line} /> : ' '}
          </Row>
        ))}
        {footer || busy ? <Row tone="faint">{busy ? '… fetching the full output' : footer}</Row> : null}
      </WithActions>
    </div>
  )
}

export function FileRow({ item, href: rawHref }: { item: Extract<TranscriptItem, { kind: 'file_delivered' }>; href?: string }) {
  const href = safeLinkUrl(rawHref)
  return (
    <Row glyph={<RowMark name="file">⤓</RowMark>} glyphTone="blue" tone="dim">
      {href ? (
        <a className="term-link" data-tone="blue" href={href} download>
          {item.path}
        </a>
      ) : (
        <Ink tone="blue">{item.path}</Ink>
      )}
      <Ink tone="faint"> · {formatBytes(item.bytes)}</Ink>
      {item.description ? <Ink tone="faint"> · {item.description}</Ink> : null}
    </Row>
  )
}

function LiveTail({ lines }: { lines: string[] }) {
  return lines.map((line, index) => (
    <Row key={index} indent={1} columns={3} glyph={index === 0 ? RESULT_MARK : undefined} tone="faint">
      {line || ' '}
    </Row>
  ))
}

export function useTicker(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  const [wasOn, setWasOn] = useState(on)
  if (wasOn !== on) {
    setWasOn(on)
    setNow(Date.now())
  }
  useEffect(() => {
    if (!on) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return now
}

export function WorkingRow({ label, startedAt, tokens }: { label: string; startedAt?: number; tokens?: number }) {
  const pulse = usePulse(true)
  const now = useTicker(startedAt !== undefined)
  const elapsed = startedAt === undefined ? undefined : formatDuration(now - startedAt)
  const readings = [elapsed, tokens ? `↓ ${(tokens / 1000).toFixed(1)}k tokens` : undefined].filter(Boolean)
  return (
    <Row glyph={pulse} glyphTone="mark" tone="mark">
      <span className="term-shimmer">{label}</span>
      {readings.length ? <Ink tone="faint"> ({readings.join(' · ')})</Ink> : null}
    </Row>
  )
}

export { Band, Blank }
