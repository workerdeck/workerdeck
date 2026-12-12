---
title: Render any agent transcript
description: Render any agent loop with TranscriptView and @workerdeck/transcript - plain data in, terminal transcript out, with adapters for AI SDK UIMessages and Claude Code session files.
order: 16
---

`TranscriptView` (`@workerdeck/ui`) draws any agent transcript with WorkerDeck's
[terminal renderer](/workerdeck/docs/guides/terminal-theme/) without a WorkerDeck gateway, a
WebSocket, or a fixed wire protocol. Your app passes a plain `Transcript` object
(`@workerdeck/transcript`) on every render; optional pure adapters convert AI SDK `UIMessage[]` or
Claude Code `.jsonl` session files into that same shape.

## Install and styling

```bash
npm install @workerdeck/transcript @workerdeck/ui
```

If your app already has its own stylesheet or design system, import `@workerdeck/ui/scoped.css` once
and wrap the view in `.wd-root`. If WorkerDeck is the app's design system, use the Tailwind v4
`theme.css` wiring instead. Both paths are covered in
[Embedding the UI](/workerdeck/docs/guides/embedding/#tailwind-v4-wiring-for-workerdeckui).

## Render a plain `Transcript`

A `Transcript` is `{ items, live?, prompts? }`. Pass it straight to `TranscriptView`:

```tsx
import '@workerdeck/ui/scoped.css'
import type { Transcript } from '@workerdeck/transcript'
import { TranscriptView } from '@workerdeck/ui'

const transcript: Transcript = {
  items: [
    { kind: 'message', id: 'u1', role: 'user', text: 'Check why the build failed' },
    { kind: 'reasoning', id: 'r1', text: 'Inspecting the TypeScript error in src/index.ts.' },
    {
      kind: 'tool',
      id: 't1',
      name: 'Bash',
      input: { command: 'pnpm typecheck' },
      status: 'done',
      output: { text: 'src/index.ts(14,5): error TS2322' },
    },
    { kind: 'message', id: 'a1', role: 'assistant', text: 'Found a type mismatch on line 14.' },
  ],
  live: { state: 'idle' },
}

export function TranscriptPane() {
  return (
    <div className="wd-root" style={{ height: '100%' }}>
      <TranscriptView transcript={transcript} />
    </div>
  )
}
```

`TranscriptView` fills its container (`h-full`), so the wrapper's height is what bounds the virtual scroller. Give
the wrapper a height, or put it in a flex column and pass `className="flex-1"`.

Two rules hold everything together:

1. **Keep item `id`s stable and unique across renders.** A repeated `id` is tolerated (the first item keeps it, a
   later one is tracked as `id~2`, `id~3`), but its row state then depends on its position in the list.
   `TranscriptView` compares each item by value per `id`
   and reuses the previous row object while it has not changed. Changing an `id` forces a row redraw
   and resets its expand/collapse state.
2. **Streaming is re-rendering with updated items.** There is no reducer or event stream to drive.
   Re-render with updated `text` and `streaming: true` on a `message` or `reasoning` item, or
   updated `live` tail text on a running `tool` item. While the last item is a streaming assistant
   message or streaming reasoning block, `TranscriptView` hides the bottom working row because the
   streaming tail already shows activity.

## Use an adapter

`@workerdeck/transcript` ships two pure, dependency-free adapters at subpath exports. Neither
mutates its input, and both skip unknown or malformed entries instead of throwing.

### AI SDK `UIMessage[]`

`@workerdeck/transcript/ai-sdk` declares the `UIMessage` shape structurally (no runtime dependency
on `ai`) and works directly with `useChat` messages:

```tsx
import { fromUIMessages } from '@workerdeck/transcript/ai-sdk'
import { TranscriptView } from '@workerdeck/ui'

const transcript = fromUIMessages(messages, {
  live: { state: status === 'streaming' ? 'working' : 'idle' },
})

return (
  <TranscriptView
    transcript={transcript}
    onPrompt={(promptId, answer) => {
      if (answer.kind === 'option') {
        addToolApprovalResponse({ id: promptId, approved: answer.optionId === 'allow', reason: answer.note })
      }
    }}
  />
)
```

What `fromUIMessages` maps:

- `text`, `reasoning`, `file`, `reasoning-file`, `source-url`, `source-document`, and
  `steering-message` parts (system text becomes an `info` `notice`; user files fold onto the first
  user message's `attachments`).
- `tool-*` and `dynamic-tool` parts across every state (`input-streaming` -> `pending`,
  `input-available` -> `running`, `approval-requested` -> `awaiting-approval` plus a matching
  `ApprovalPrompt` linked by `toolId`, `approval-responded` / `output-denied` -> `denied` when
  rejected, `output-available` -> `live` while `preliminary` and `done` when final, `output-error`
  -> `error`).
- `data-*` and `custom` parts into `custom` items so you can draw them with `renderCustom`.

The adapter skips malformed messages and parts, `step-start`, unknown part types and unknown
tool states. Only `tool-*` and `dynamic-tool` become tools. A `data-*` part becomes a custom item.

Both adapters reserve a leading `~` for generated ids. A tool keeps its raw `toolCallId`
(Claude `tool_use.id`) unless it begins with `~`, in which case the adapter prepends `~t:`.
Repeated tool ids get a prefix of `~2:`, `~3:` and so on in input order, applied after
escaping. The approval prompt keeps its original approval id. Its `toolId` points to the
specific tool item, including the occurrence prefix.

For other AI SDK items, start with `~m:<messageId>`. Escape `%` as `%25` and `:` as `%3A`
in the message id, in that order. Repeated message bases use the same occurrence prefixes.
Append `:<index>` using the zero-based position in the original parts array, including
skipped positions. For example, part 2 of message `m` gets `~m:m:2`. If it is a steering
message, its first text child gets `~m:m:2:0`. User files and assistant image files attach to the first text
part in the message. A bare `image` media type becomes `image/*` on attachments. Other
assistant files remain `file` items. Without text, attachments produce a message of the same
role with suffix `:files` instead of a part index, so `~m:m:files` or `~m:m:2:files` for that
steering message.

### Claude Code `.jsonl` session files

`@workerdeck/transcript/claude-code` reads Claude Code session logs from a JSONL string, an array of
parsed record objects, or an array of JSONL strings:

```tsx
import { fromClaudeCode } from '@workerdeck/transcript/claude-code'
import { TranscriptView } from '@workerdeck/ui'

const transcript = fromClaudeCode([mainSessionJsonl, ...subagentJsonlFiles])
return <TranscriptView transcript={transcript} />
```

Pass the main session `.jsonl` and any sub-agent `.jsonl` files together in one array, in any order.
The adapter matches `tool_use` calls with their `tool_result`s (including `structuredPatch` diffs
and base64/URL images), maps `compact_boundary` and `turn_duration` system records to `compaction`
and `turn-end` items, skips malformed lines and `isMeta: true` text, and links sidechain sub-agent
records back to their spawning `Agent`/`Task` tool via `parentId`.

Identical strings in the input array are read once. The adapter skips malformed and unknown
records and orphaned results. For each raw tool id it pairs calls and results by occurrence,
even when a result appears first. Failed result text appears only in `error`, with any images
in `output.images`.

Claude record bases use `~c:<uuid>` with the same escaping and occurrence prefixes as AI
SDK messages. Without a UUID, the base is `~l:<index>` using the zero-based line position
across the combined input, including blank and malformed lines. System items use the base
alone. Text and thinking append `:<index>` for the zero-based block position after filtering
out non-object entries. A string counts as block 0. Image-only messages append `:images`.

## The model at a glance

Every `TranscriptItem` has `id: string`, optional `parentId?: string`, and optional `at?: number`
(epoch ms):

| Kind | Fields | Notes |
| --- | --- | --- |
| `message` | `role` (`user` \| `assistant`), `text`, `author?`, `streaming?`, `attachments?`, `queued?` | Assistant `text` is markdown. User `text` is plain text, drawn line by line (with `/command`, `@file` and `#name` tokens highlighted), never parsed as markdown. An assistant's `author` draws as a name line and its `attachments` below the text. |
| `reasoning` | `text`, `streaming?` | Collapsible thinking row; hide all with `hideReasoning`. |
| `tool` | `name`, `title?`, `input`, `status`, `output?`, `error?`, `patch?`, `live?`, `endedAt?`, `answeredBy?` | `status`: `pending`, `running`, `awaiting-approval`, `done`, `error`, `denied`. |
| `notice` | `level` (`info` \| `warning` \| `error`), `text` | Standalone status or system line. |
| `turn-end` | `durationMs?`, `costUsd?`, `error?` | Prints only the fields you provide. |
| `compaction` | `pending?`, `tokensBefore?`, `tokensAfter?` | Context compaction boundary. |
| `file` | `name`, `url?`, `bytes?`, `description?` | Download link using `url` or `TranscriptView`'s `fileUrl(name)`. |
| `custom` | `type`, `data` | Rendered by `renderCustom[type](item)`. |

**Nesting with `parentId`:** `items` is flat. Set `parentId` to a `tool` item's `id` to nest
sub-agent rows under that tool call. Nesting is drawn **one level deep**: a deeper descendant is listed
under its top-level ancestor, in order, and a `parentId` that names no tool in the transcript is
ignored. `notice`, `turn-end`, and `file` have no parent slot in the renderer, so `parentId` on those
three kinds is ignored. A tool with children draws as one collapsible row; opened, it lists the
children and then the tool's own row with its output, images and registry `body`.

## Customize tools with the tool registry

Built-in Claude and Codex tools already have tailored titles and summaries, and any unknown tool
gets a generic fallback (its name, a `key: value` one-line input summary, and text output). Pass
`tools` to override or add renderers per tool name:

```tsx
import type { ToolRenderer } from '@workerdeck/ui'

const tools: Record<string, ToolRenderer> = {
  search_docs: {
    title: 'Docs',
    summary: (tool) => (tool.input as { query?: string })?.query,
    activity: 'Searching docs...',
    body: (tool, { open }) => (open ? <pre>{tool.output?.text}</pre> : null),
  },
}

<TranscriptView transcript={transcript} tools={tools} />
```

Precedence and behavior:

- `title`: registry `title` -> item's `title` -> built-in table -> `tool.name`.
- `summary`: registry `summary` -> built-in todo preview -> generic `key: value` input summary ->
  default input preview.
- `activity`: drives the working row while this tool is the latest running tool, unless
  `transcript.live.activity` is set.
- `body`: replaces the tool's output block (`undefined` keeps the built-in output, `null` draws no
  output at all: no text, no images, no live tail). A tool with a `body` never folds into a consecutive tool run.

Keep `tools`, `renderCustom`, and `fileUrl` stable across renders (module constants or `useMemo`):
`TranscriptView` passes them through a context, so new object references on every render redraw
every visible row.

## Custom items and prompts

### `custom` items

Add `{ kind: 'custom', id, type, data }` to `items` and map each `type` in `renderCustom`:

```tsx
const renderCustom = {
  'data-progress': (item: CustomItem) => {
    const { percent } = item.data as { percent: number }
    return <div>Progress: {percent}%</div>
  },
}

<TranscriptView transcript={transcript} renderCustom={renderCustom} />
```

A `custom` item can nest under a tool via `parentId`. A `custom` item whose `type` has no matching
entry in `renderCustom` is dropped silently.

### Prompts and `onPrompt`

Put pending `ApprovalPrompt` or `QuestionPrompt` entries in `transcript.prompts` and wire
`onPrompt(promptId, answer)` to render them under the scroll area:

```tsx
<TranscriptView
  transcript={transcript}
  onPrompt={(promptId, answer) => {
    // answer.kind is 'option' | 'answers' | 'dismiss'
    submitPromptAnswer(promptId, answer)
  }}
/>
```

Prompts draw **only** when `onPrompt` is passed. When several prompts are queued, `TranscriptView`
draws the first one and prints a `+N more waiting` line underneath. For an `approval` prompt with a
`toolId`, the prompt header shows the gated tool's title and one-line summary, and a
"show full input" disclosure under it prints the tool's whole input: two writes to one path look
the same in one line. A key held down does not carry over to the next prompt: a repeated Enter,
Space or digit is ignored, so one long press answers one prompt. Tab moves between a question
prompt's tabs and leaves the prompt at either end.

## Untrusted content

A transcript is model output, so `TranscriptView` treats every address in it as untrusted:

- **Links and downloads** (`file` items and non-image attachments) are followed only for `http(s)`,
  `blob:` and page-relative addresses. Anything else, `javascript:` included, draws as plain text.
  An address is judged, and written into the page, as the browser resolves it; a web scheme without
  its slashes (`https:host/x`), which is a path on one page and another host on the next, is refused.
- **Images** (tool output, attachments, the image viewer and its download button) additionally accept
  `data:` addresses that carry an image type. A `file` item or attachment whose address is a
  `data:image/...` URL is drawn as an image, since it cannot be a link.
- **Remote images are not fetched by default.** An image that would be loaded from another origin
  draws as a placeholder naming its host, because loading it tells that server who is reading. That
  covers `http(s)` and protocol-relative addresses, and relative ones when the page's `<base>` points
  elsewhere. Pass `remoteImages` to load them. `blob:` and `data:` images, and ones served by the
  page's own origin, always load.
- **A click is consent.** A user message lists its attachments by name; clicking an image
  attachment's name opens it in the viewer, and that loads it even when it is remote. Nothing remote
  loads without that click.
- Tool `input` may hold anything: a value JSON cannot write (a `BigInt`, a cycle) is summarised
  instead of throwing.

## Display knobs

`TranscriptView` exposes the same terminal display props as `SessionPanel`:

| Prop | What it does |
| --- | --- |
| `workingRow` | Set `false` when your host draws the working status itself (default `true`). |
| `hideReasoning` | Hide `reasoning` items (default `false`). |
| `stickyPrompt` | Pin the current user prompt at the top of the scroller (default `false`). |
| `scrubber` | Show the right-edge jump rail. |
| `affordances` | Hover fill and copy/action overlays; `false` for none. |
| `fontSize` / `lineHeight` | Character cell in whole pixels (see [The terminal theme](/workerdeck/docs/guides/terminal-theme/)). |
| `remoteImages` | Load `http(s)` images instead of naming their host (default `false`, see Untrusted content). |
| `fileUrl` | Fallback `(path) => url` for `file` items that carry no `url` of their own. |
| `lane` | `TranscriptViewLane` (`render`, `heading?`, `footer?`) for a host-drawn side column per row. |
| `emptyState` | Shown when `items` is empty. |
