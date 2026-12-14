# @workerdeck/transcript

A stateless render model for agent session transcripts, plus pure adapters for AI SDK `UIMessage[]` and Claude Code `.jsonl` session files. Dependency-free, browser-safe, and framework-agnostic.

Part of [WorkerDeck](https://github.com/workerdeck/workerdeck). Pair it with `TranscriptView` from [`@workerdeck/ui`](https://www.npmjs.com/package/@workerdeck/ui) to render any agent loop with WorkerDeck's terminal transcript renderer, without a WorkerDeck gateway or a fixed message format.

## Install

```bash
npm install @workerdeck/transcript @workerdeck/ui
```

Install `@workerdeck/transcript` alone if you only need the types or adapters.

## Quick start

Pass a plain `Transcript` object to `TranscriptView` on every render. Streaming is simply re-rendering with updated items and stable `id`s:

```tsx
import '@workerdeck/ui/scoped.css'
import type { Transcript } from '@workerdeck/transcript'
import { TranscriptView } from '@workerdeck/ui'

const transcript: Transcript = {
  items: [
    { kind: 'message', id: 'u1', role: 'user', text: 'Run the test suite' },
    { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'pnpm test' }, status: 'done', output: { text: '12 passed' } },
    { kind: 'message', id: 'a1', role: 'assistant', text: 'All 12 tests passed.' },
  ],
  live: { state: 'idle' },
}

export function App() {
  return (
    <div className="wd-root" style={{ height: '100vh' }}>
      <TranscriptView transcript={transcript} />
    </div>
  )
}
```

### From AI SDK `UIMessage[]`

`@workerdeck/transcript/ai-sdk` declares the `UIMessage` shape structurally (zero runtime dependency on `ai`) and turns `approval-requested` tools into `awaiting-approval` items plus approval prompts:

```tsx
import { fromUIMessages } from '@workerdeck/transcript/ai-sdk'
import { TranscriptView } from '@workerdeck/ui'

const transcript = fromUIMessages(messages, { live: { state: status === 'streaming' ? 'working' : 'idle' } })
return <TranscriptView transcript={transcript} onPrompt={(id, answer) => handleApproval(id, answer)} />
```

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

### From Claude Code `.jsonl` files

`@workerdeck/transcript/claude-code` accepts a JSONL string, an array of parsed records, or an array of JSONL strings. Pass the main session file and any sub-agent `.jsonl` files together in one array (in any order) so sidechain work nests under its spawning `Agent`/`Task` tool:

```tsx
import { fromClaudeCode } from '@workerdeck/transcript/claude-code'
import { TranscriptView } from '@workerdeck/ui'

const transcript = fromClaudeCode([mainSessionJsonl, ...subagentJsonlFiles])
return <TranscriptView transcript={transcript} />
```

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

A `Transcript` is `{ items: TranscriptItem[], live?: LiveStatus, prompts?: Prompt[] }`.

Every item in `items` has a stable `id: string`, optional `parentId?: string` (to nest under a spawning `tool` item's `id`), and optional `at?: number` (epoch ms):

| Kind | Key fields | Purpose |
| --- | --- | --- |
| `message` | `role` (`user` \| `assistant`), `text`, `author?`, `streaming?`, `attachments?`, `queued?` | A turn. Assistant `text` is markdown; user `text` is plain text, drawn line by line. |
| `reasoning` | `text`, `streaming?` | Collapsible model thinking block. |
| `tool` | `name`, `title?`, `input`, `status`, `output?`, `error?`, `patch?`, `live?`, `endedAt?`, `answeredBy?` | Tool invocation. `status` is `pending`, `running`, `awaiting-approval`, `done`, `error`, or `denied`. |
| `notice` | `level` (`info` \| `warning` \| `error`), `text` | System or status notice. |
| `turn-end` | `durationMs?`, `costUsd?`, `error?` | End-of-turn summary or failure. |
| `compaction` | `pending?`, `tokensBefore?`, `tokensAfter?` | Context compaction marker. |
| `file` | `name`, `url?`, `bytes?`, `description?` | Produced or referenced file. |
| `custom` | `type`, `data` | Host escape hatch drawn by `TranscriptView`'s `renderCustom[type]`. |

- **`live`**: `{ state: 'idle' | 'starting' | 'working', since?, activity?, tokens? }` drives the bottom working row.
- **`prompts`**: pending `approval` (`{ kind: 'approval', id, toolId?, title?, detail?, options }`) and `question` (`{ kind: 'question', id, questions }`) prompts. Answered through `TranscriptView`'s `onPrompt(promptId, answer)` with a `PromptAnswer` (`option`, `answers`, or `dismiss`). Without `onPrompt`, prompts are not drawn.

## The tool registry

`TranscriptView` accepts `tools?: Record<string, ToolRenderer>` to customize how specific tools render while keeping built-in formatting for Claude and Codex tools and a generic fallback (`key: value` input summary + text output) for unknown tools:

```tsx
import type { ToolRenderer } from '@workerdeck/ui'

const tools: Record<string, ToolRenderer> = {
  sql_query: {
    title: 'SQL',
    summary: (tool) => (tool.input as { table?: string })?.table,
    activity: 'Running query...',
    body: (tool, { open }) => (open ? <pre>{tool.output?.text}</pre> : null),
  },
}

<TranscriptView transcript={transcript} tools={tools} />
```

- `title`: string or `(tool) => string | undefined`. Beats `tool.title`, the built-in table, and `tool.name`.
- `summary`: `(tool) => string | undefined`. Sets the text in parentheses after the title.
- `activity`: string or `(tool) => string | undefined`. Sets the working row text while this tool is the latest running tool (unless `live.activity` overrides it).
- `body`: `(tool, { open }) => ReactNode`. Replaces the output block (`undefined` keeps the built-in output, `null` draws no output at all, images included). A tool with a `body` never folds into a consecutive tool run.

Keep `tools` (and `renderCustom` / `fileUrl`) stable across renders (module constants or `useMemo`) so unchanged rows are not redrawn.

### Layout and untrusted content

`TranscriptView` fills its container, so give the wrapper a height. A transcript is model output and every address in it is treated as untrusted: links and downloads are followed only for `http(s)`, `blob:` and page-relative addresses (anything else, `javascript:` included, draws as text), images also accept `data:image/...`, and an `http(s)` image is named by its host instead of being fetched unless you pass `remoteImages`. Nesting through `parentId` is drawn one level deep: a deeper descendant is listed under its top-level ancestor.

## License

MIT © Tobias Strebitzer -
[LICENSE](https://github.com/workerdeck/workerdeck/blob/master/LICENSE)
