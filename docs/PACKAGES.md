# Packages

The per-package rules that don't follow from the types. Dispatched from `AGENTS.md`;
the package map and the dependency rule live there.

## `packages/protocol`

**Parked questions.** `questions.ts` defines `ParkedQuestion` and `QuestionAnswer`. The `questions` event replaces
the open set. Both `logCoalesceKey` and `replayCoalesceKey` keep the latest set, including an empty one.
`answer_question` carries the pack id and answer. `sameTeam` requires a defined shared team key.

**Human pictures.** `Person.picture?` is a short content hash. `PresenceFrame.pictureVersion?` invalidates
picture lookups even for absent people. Both are optional at protocol 1. `personPictureType` checks the raster
signature on both sides of an upload. The byte limit is `PERSON_PICTURE_MAX` (512 KiB).

wire types (events/commands/REST). One session is **one ordered stream of `SessionEvent`s**, each
stamped with a monotonic `seq`, plus a small command set (`SessionCommand`); clients attach over
WebSocket, optionally replaying from a known `seq`, and drive the session with commands. API
message content is modelled structurally (`ApiMessage`) so a client can render a transcript without
the Agent SDK. Dependency-free, browser-safe, depends
on nothing and everything depends on it.

`worktrees.ts` owns the inventory, removal request/preflight and refusal types.
`SessionInfo.worktree` is additive (`root`, `main`, `name`, `primary`, optional
`branch`); it does not bump `PROTOCOL_VERSION`. `projectSubpath` reads a linked worktree's cwd
against that worktree, so a subfolder marker keeps its position.

Two helpers ride along because every client needs them to agree:
`errorMessage(e, fallback?)` (an `Error`'s message, else the fallback, else `String(e)`) and
`resolvePosix(target, cwd)` (a file link's normalized absolute path, or nothing for a relative one
before the cwd is known; the dashboard's file links and the extension's both resolve through it). `chunkShellInput(data)` splits shell input into frames the gateway accepts (`SHELL_INPUT_MAX`, measured in UTF-8 bytes so it never undercounts the gateway's UTF-16 check, never inside a grapheme); `SessionHandle.writeShell` sends one `shell_input` per chunk, which is what lets a large paste reach a shell. iOS's `SessionHandle.chunk` is the same rule. Breaking → bump `PROTOCOL_VERSION`, now **1** (reset in 5.0, before the official launch). **It is locked**: a bump is a real
promise to someone else's build, and the version-mismatch banner (`use-session.ts`, `SessionPanel`,
iOS's `protocolMismatch`) is what makes it visible. An *additive* field never earns a bump (see
`proseCount`, `contextUsage`, `project`, `epoch`, sub-agents): bumping for one warns every operator
whose gateway is merely a release behind, about nothing. It also owns the
few *rules* both sides must agree on rather than each guess: `transcriptActivity(event)` is
the row-count rule the react reducer renders by and the runners count with
(`SessionInfo.activityCount`) - change one, change both. `transcriptProse(event)` is the
**narrower** door beside it, and the one the unread badge counts through
(`SessionInfo.proseCount`): assistant `text` blocks, a *failed* `turn_result`, a
`session_error`, a `file_delivered` - output addressed to the human, not evidence of work.
A `user_message` scores zero *unless* it carries an `origin`: the human cannot have an unread
prompt of their own, but a peer session's message is news to them like any other.
`thinking` and `tool_use` score zero there, which is the whole point: a session that tool-loops
for a minute was ticking a badge 6, 7, 8 with nothing yet said. A successful `turn_result`
scores zero too - it already carried its own prose, and counting both double-counts every
answer. The two numbers are **not interchangeable**: `activityCount` stays "has anything
happened at all", which is what sorting and dormancy read; `proseCount` is "is there something
to read". Purely additive - an optional field an older client ignores - so deliberately
**no `PROTOCOL_VERSION` bump**, the 0.18.0 precedent. `SessionInfo.epoch`
is the third rule of this kind, and the shortest: **a `seq` only means anything in the log it was
numbered in.** A dormant wake starts the log again from zero, so anything that keeps a seq across
one - a deep link, a cached tool-result address - must carry the epoch beside it and
refuse a mismatch; absent on either side means "same log", which is what keeps the field additive.
`context_compacted` is the fourth: the **same uuid is emitted twice**, once with `pending` while
the engine summarises and once without it when the boundary lands, and a reader upserts on it
rather than appends - one compaction is one row, whatever the engine underneath. `unseenCount`
diffs prose alone (`proseCount` is in every 1.x gateway, so there is no rows or turns fallback; a
record without it badges nothing), and reads a watermark persisted with no `prose` as *caught up* -
the alternative badges every previously-visited session with its entire history the first time it polls. A **subagent's own messages score
zero** (any event carrying a `parentToolUseId`): they render *inside* the `Task` call that
spawned them, which is itself a counted row, and one Task can outnumber everything a person
typed that day - a badge is a promise about what is on screen. It is deliberately not the
claim `transcriptContent` makes, which still counts them: a nested item mutates `items` and
must replay. `transcriptContent(event)` sits
beside it and is a *different* rule - does the reducer mutate items, which is broader than
"counts a row" (deltas and tool results count zero and still mutate): it is what
`SessionRunner.subscribe` skips below a `conversation_reset` (`/clear`) so a re-attach doesn't
resurrect a cleared conversation while state events still replay. A client attach
(`coalesceReplay`) goes further: below the reset only the latest of each session-state event
survives (`resetResidueSeqs` in core `replay.ts`: model, effort, mode, status, init,
capabilities, skills, plan, rate limits, produced files, tool titles), so a long-lived session
that is cleared often opens as fast as a fresh one; internal subscribers still get every
state event. `activityCount` stays
monotonic across the reset, because it is an unread cursor, not an item count.
`snapshotRetains(event)` is the fourth of the same family and the same shape of claim as the
coalescer: which events a *store* may drop without any client being able to tell. A
`RunnerSnapshot` embeds the whole event log and a log is mostly stream deltas - a four-character
token rides a ~180-byte envelope, sitting on disk beside the `assistant_message` that respells
it - which is not affordable written after every turn. So
everything is retained except `stream_delta`, safe because a delta is superseded by construction
(both stream exits flush, the error path included) and because `transcriptActivity` scores it 0,
so the `activityCount` a restore recomputes is bit-identical and no unread cursor moves. That
last property is why this is *not* a cap on the log, which would have moved it. **Provider engine
only**: a Claude log's thinking blocks arrive empty and are backfilled from the delta stream, so
the same rule there would erase every thought - unreachable today (only that engine snapshots)
but an obligation any engine inherits with `snapshot()`. Proof in
`packages/react/test/snapshot-retain.test.ts`, the same fold-equality property as the coalescer.
`logCoalesceKey(event)` is the store-side claim pointed at the **live log** rather than at a
snapshot, and it is a declared subset of `replayCoalesceKey`: for the events it keys, `EventLog`
drops the event the new one supersedes at append time (and on restore, so a snapshot written
before the rule collapses on resume), where the replay would only have skipped it on the way out.
Today it keys exactly one thing, the shell row: a running `$` re-emits its `user_message` under
one `uuid` every notify tick for as long as it runs, and unlike a stream delta that pile has no
turn to end it, so the log, every attached socket's replay and every parking snapshot were
growing by a row per tick for the life of a dev server. The other coalesced kinds are bounded by
turn count and deliberately stay in the log, since a server-side subscriber replaying without
`coalesceReplay` may act on a *transition* (`parking.ts` on `status_changed`), where a fresh
transcript reader only needs the final state. The property, pinned in
`packages/react/test/replay-coalesce.test.ts`: a coalescing replay from the coalesced log and
from the full log deliver the same events for **every** `afterSeq`, so no client, resuming or
cold, can tell; the log's `seq` stays monotonic and its last event is still its highest, which
the replay hold depends on; `eventAt(seq)` of a superseded row answers `undefined`, which only
the tool-result route reads and a shell row never carries a `tool_result`; and the row is
synthetic, so the `activityCount`/`proseCount` a restore recomputes are bit-identical. The live
path is untouched: an attached socket still receives every tick.
`replayCoalesceKey(event)` is the third of the same family and the same shape of claim: which
events are **last-write-wins on replay**, so the gateway can drop the fifty stale context and
rate-limit polls a long session accumulates instead of shipping them all and having the client
render each - the usage meters used to visibly count up through the session's history on every
attach. Keyed per *window* for rate limits, because the reducer stores them that way. It lives
in protocol for the usual reason (only core coalesces, only react can prove it right, neither
may import the other), and the property is testable rather than argued: folding the full log
and the coalesced log must yield identical state. It grew one case beyond the polls: an
`sdk_event` carrying the CLI's transient `system`/`status` chatter, which is the single most
numerous thing in a real log - 1,363 frames over 388 KB in one measured session, a ninth of the
whole attach, describing what the runner was doing an hour ago. Narrow on purpose, because
`sdk_event` is the escape hatch for SDK messages this version does not model and the family's
standing rule is that the safe failure is a stale row, never withheld state. A second transient
payload joined it in 4.0: `system`/`thinking_tokens`, the SDK's running thinking estimate for
spinners, which measured 11,007 frames over 3.6 MB in one session; it is also the one `sdk_event`
`logCoalesceKey` folds, so the gateway's log holds only the newest.
`replayRetains(event)` is the **fifth** of the family and the closest relative of
`snapshotRetains` - the same "no client can tell" claim pointed at the wire instead of at a
store, and *not* last-write-wins: these are events the reducer reads and discards, so a replay
that ships them spends the reader's network on frames whose whole effect is `return base`.
Today that is exactly one thing and it is the second-largest item in an attach: the
`stream_delta`s the reducer does not model. Measured over one 1,270-row session the delta run
was 774 KB and **~85% of it was thrown away on arrival** - `input_json_delta` (a tool call's
arguments, streamed character by character, 383 KB), `signature_delta` (153 KB) and the
`message_start`/`content_block_*` scaffolding (244 KB). `thinking_delta` is deliberately kept:
the Claude SDK sends thinking blocks whose text is `''` and the reducer backfills them from the
accumulated stream, so dropping those erases every thought - the same carve-out `snapshotRetains`
documents, which is why *that* rule is provider-engine-only. `supersededDeltaSeqs(events, afterSeq)` is that lookahead: walking back, a `text_delta` or
`thinking_delta` is dropped when the next event to touch its agent's streaming row (keyed by
`parentToolUseId`) is an `assistant_message` that discards it, which for thinking means one with no
empty thinking block to backfill. A `turn_result` or `conversation_reset` in between keeps
everything, since `turn_result` finalizes a leftover stream into a permanent row. Measured over one
session it took the attach from 24,772 frames (8.9 MB) to about 2,800; proof in
`packages/react/test/replay-superseded.test.ts`, which also folds the bench session from every tenth
`afterSeq`. Proof in
`packages/react/test/replay-retain.test.ts`, the family's usual fold-equality property, and the
caller must never drop the log's highest-seq event whatever the rule says - a client's replay
hold waits for it. Two more joined it, both lifted
out of the VS Code extension once a second client needed them. `ToolResultBlock.truncated`/`total_chars` and
`TOOL_RESULT_HEAD_CHARS` are the family's **sixth** rule and the only one that changes an
event's *content* rather than deciding whether to send it: a `tool_result` over 2,500 characters
replays as its head, with the rest one fetch away. Measured, three frames of 641/463/396 KB were
68% of one session's 3.1 MB attach, and the cut is *structural* - proportional to whatever is
actually large, wherever it sits, which a row window is not. On the **block**, never the event,
because `user_message.patch` already has to caveat "only when the message carries exactly one
`tool_result`" and a message answering three calls truncates whichever of them is large. The
constant lives here so `packages/ui` can assert the relationship that matters: at 2,500 it
exceeds both clients' own budgets (~400 collapsed, 2,000 open), so both un-pressed states are
byte-identical to an untruncated attach and only the uncapped press fetches. Additive at
protocol **7** rather than a bump, and that is sound only because it is opt-in *and the opt-in
is issued by the unit that renders*: a client that never asked cannot receive one.
`ImageRefPart`/`imagePartRef` are the **seventh** and the first written *after* its measurement
rather than before it - which is the point, since the sixth's own 68% projection turned out to be
0.3% on the wire. Measured across 214 local sessions, **91% of all tool-result payload is base64
no client renders** (489 MB against 44 MB of text), present in 189 of them, and two thirds of it
from `Read` looking at a PNG rather than from any browser tool. So a base64 `image` part replays
as an *address* - media type, decoded size, and the index it holds in the **stored** block - and
its bytes come back from the same `/events/:seq/result` route the sixth rule built, now with
`?part=N`. On the wire that is **4,548 KB → 1,275 KB** on a real session, with the control (no
pictures in it) byte-identical and the text char-identical in both: the fold does not move, which
is the justification measured rather than argued. A **new part type, never a hollowed-out
`image`** - a head is a valid shorter text, but an image with no bytes is not a smaller image,
and an unfamiliar type falls through every existing fold exactly as the CLI's own
`tool_reference` does. It is **narrow on purpose**: `image` with a base64 source, never
"non-text", because the only other non-text part in the corpus is `tool_reference` and every
instance of it totals 122 KB. `part_index` is a stamped field rather than the position it arrived
at, and that is load-bearing: `headOf` drops non-text parts while building a head, so the two
rules composed renumber a block - which is also why refs are applied **before** truncation and
why `headOf` now keeps an `image_ref`. Its **own** opt-in (`imageRefs`) rather than a widening of
`truncateResults`, because this family's additive-at-**7** argument rests on "a client that never
asked cannot receive one" holding by construction, and a flag whose meaning grew after shipping
is the fact a later reader cannot recover. The one place it departs from the sixth: it applies to
**live events as well as replays**, since the render path is ref-then-fetch and bytes arriving
live would only be discarded or pinned in `TranscriptState` - which is what `SubscriberSet`
(`packages/core/src/lib/subscribers.ts`) exists for, the live half of what `replaySlice` did for
the replay.
`FilePatch`/`PatchHunk` joined
them for the same reason: a diff's line numbers are the *engine's*, carried on
`user_message.patch`, because no client has read the file and one that computed them would point
confidently at the wrong line. What rides there is only the hunks - the Claude SDK's
`FileEditOutput` also carries `originalFile`, the entire pre-edit file, and this log is replayed
on every attach and captured into parking snapshots, so that is the attachment-bytes rule again.
`SubagentInfo` + `SessionInfo.subagents` are the same family and the same trade: sub-agent work
is otherwise **attach-only** (it exists on the wire only as `parentToolUseId`, reconstructed by
the reducer), and a sessions list never attaches, so a list could not know a session was running
six agents inside one turn. A **runner-owned rollup computed at read time**, exactly
`pendingPermissionCount`'s shape - which is what puts it on the REST list, the attach snapshot
and parking snapshots for free - folded in the claude runner's `RunnerCore` `observe` hook, the one chokepoint, so a
dormant rebuild reconstructs it from the resume backfill with no second path. Three rules that
are bugs if dropped: `status` is the sub-agent's **own** `tool_result.is_error`, which is now also
what `taskFailed` draws the `Task` row with - it had been "or any child's", and the argument made
here (a nothing-matched grep must not read as a failed run beside a session name) turned out to
hold just as well beside the row: an agent that ran a hundred calls, one of them that grep, came
back red claiming it had failed. Two surfaces, one rule, one spelling;
an interrupted turn **sweeps to `failed`** on `turn_result`/`session_closed`/the status coming to
rest, because a resume backfill replays no `turn_result` and a woken mid-Task session would
otherwise read `running` forever - **except a background agent**, which is *designed* to outlive
its turn: a real session ended three turns while three `Agent`s ran and the sweep re-branded all
three as failures. So the turn and idle sweeps spare a record the **live** stream marked
background (`task_started`, or the async spawn's "Async agent launched" receipt, which is a
receipt and never a verdict - settling on it reads "0 of 3 running" while three agents burn
tokens); `session_closed` and the terminal statuses still settle everything, because the process
hosting those agents is gone, and evidence that is merely *replayed* is never spared for the same
reason. A background agent's real verdict is the CLI's `task_notification` (`completed` → `done`,
any other stop → `failed`), which on a resume survives only as the `<task-notification>` wrapper
text - the `SYNTHETIC_USER_PREFIXES` argument again. A `task_started` record also keeps the CLI's `task_id`, which is
what makes it **stoppable** (`SubagentInfo.stoppable`, `Runner.stopTask` → `Query.stopTask`, `POST
sessions/:id/tasks/:toolUseId/stop`), and the CLI's `background_tasks_changed` level signal settles
any such record missing from the live set as `done`: that is what clears a background task the
agent never reported on. Records without a task id are never judged by it, so an older CLI that
sends no level changes nothing. The spawner name is **not** the rule
(`Task` and `Agent` are both observed, and a third spelling is caught by `task_started`, the
receipt, or the nested-event fallback); and it is **bounded** - every running record plus the newest
`SUBAGENT_HISTORY` settled, evicted by settle order and not insertion order, because this rides
every row of a 1.2s poll and lands in live snapshots (the attachment-bytes rule again). Absent
and empty mean the same thing. `sessionState` grows **no** fifth bucket for it - a new state
would split `working` for every client that has not shipped this, and sub-agents are an
*annotation* on a working row, the call the scrubber makes about errors - but it does **count**
them, and the difference between counting and assuming was a real bug. The rule used to read "a
session with agents running is already `working`", which is true of a synchronous `Task` (the
turn is in flight, so the *status* carries it) and false of the **background** agent
`SubagentTracker` goes out of its way to spare (`if (!final && record.background === 'live')
continue`): the turn ends, the status comes to rest at `idle`, and the row read Idle while an
agent burned tokens. So `working` is a disjunction - the running statuses **or** any running
sub-agent - with the terminal statuses moved *above* it defensively, since a stale `running`
record on a closed session must read `ended`; `attention` still outranks everything, a pending
approval being the one thing a person has to act on. What makes this worth reading twice is how
it survived: **no existing test built a row with `subagents` at all**, on either platform, so
the premise had a hole exactly where nothing looked - and on iOS the field had never been
mirrored, so the phone could not have been right whatever it computed.
`contextReading(event)` is the newest of the family and the smallest: which events move
`SessionInfo.contextUsage`, the three-number context-window reading that rides `GET /sessions` so
a **list row** can show where a session is bloating without attaching to it. Three numbers and
not the full `ContextUsage`, because the category breakdown belongs to a dialog with a live
session behind it and this field is on every row of a list polled at 1.2s - the same
attachment-bytes discipline as `SessionInfo.subagents`. Two halves to the rule and they live in
different places: this function says what an event claims the reading *is*, and **clearing on
`conversation_reset` is the runner's half** - a reset says nothing about the window, it retires
the conversation the window described. Purely additive, so **no `PROTOCOL_VERSION` bump**: an
older client ignores the field and a newer one already has to treat absent as "no reading", which
is a real state (a promptless session, a stored record from before the field existed) and is
never zero. Bumping for an additive field would raise a mismatch banner on every client that had
done nothing wrong.
`EngineCapabilities.backgroundTasks` and the `background_task` command are the same argument applied
one level up, and they are the precedent to copy for the next capability-gated *operation*. A new
optional capability field plus a new `SessionCommand` variant is additive: an older
client never sends the command (the field is absent, and absent means false by construction, so
the control is hidden rather than broken), and an older gateway that somehow receives it answers
with its existing unknown-command error rather than doing something surprising. The three
engines each reach the same state by a different route - claude sends the `/clear` its CLI
already lists, codex starts a fresh thread, the provider drops an in-process message array - and
that is exactly why the capability record names the *power* and not the mechanism.
**`context_compacted` is deliberately not any of this.** An engine that summarises its history in
place - codex auto-compacts, and Claude may join it - emits `context_compacted`, which is a
*marker* in the transcript and nothing more. It does **not** take a reset seq, because the reset's
replay rule (skip strictly below) would throw away exactly the history compaction preserved; it
does not clear `contextUsage`, because the engine reports the post-compaction occupancy itself and
a guess here would put a number on the ring no `context_usage` event ever said; and it scores 0 in
both `transcriptActivity` and `transcriptProse`, because engine housekeeping is not news and must
not badge a session nobody needs to open. Additive, so **no `PROTOCOL_VERSION` bump** - verified
against the strictest reader, iOS's hand-written mirror, which degrades an unknown event type to
`.unknown` rather than failing the stream. One event for every engine, so no client draws the same
row twice.

**And any engine that can emit `conversation_reset` must track its seq and pass it to
`subscribe`** (`#resetSeq` → `replaySlice`'s rule 2). This was Claude's alone for exactly as long
as Claude's was the only engine that could produce the event, and codex and the provider shipped
the event without the mark - a failure that is invisible from the outside, because the end state
is correct for a current reducer while every attach re-sends the whole cleared conversation for
the process's lifetime. The provider's `restore` recomputes it from the log for the same reason it
recomputes `activityCount`: a rehydrated session that forgot where its last reset was would replay
the cleared conversation to the first client that attached.
`peer-mentions.ts` is the `#Name` rule both sides fold with - `peerMentionSlug` (what a composer
writes for a session, falling back to the short id an untitled one already draws),
`peerMentionKey` (the comparison fold, so `#astra` finds `Astra`) and `scanPeerMentions` (the
boundary, sharing `PROMPT_SENTENCE_TAIL` with `scanPromptTokens` so one rule answers for every
sigil). It is here rather than in `core` because a browser writes the token and a server resolves
it, and two foldings would mean a name picked off a list that does not match itself.
`session-list.ts` is the
**sessions-list view model** (the `attention/working/idle/ended` buckets, the
gateway/adapter/state/**project** facets, `filterRows`/`groupRows`/`subsetSummary`/`clearFilters`
- which preserves `sortBy` and the folding state, those being layout preferences rather than
facets, so "clear filters" never silently re-draws the list a different shape -
`runningSubagents`,
`projectLabel` and its companion `projectSubpath` - what a row shows *instead of* the project
name inside its project group, i.e. where in the project the session sits, and
nothing at all at the root, and
the scope-containment rule where a gateway-tagged root scopes only that gateway and an
untagged one only loopback; `orderGroups`/`moveGroup`/`resetGroupOrder` apply the operator's dragged
project order from `ViewConfig.groupOrder` (a plain list of group keys) *after* `groupRows`, so the
Rust core's `group_rows` goldens never see it, and a group the order never named lands after its
ranked predecessor; `collapsedGroups` folds project headings), and `watermarks.ts` is the **unread model** (marks
behind a `WatermarkStore` seam: lifetime `activity`/`prose` take the max, `itemCount` is scoped to its
`conversation`; `unseenCount`'s prose arithmetic, `catchUpFrom`/`catchUpItems` for the recap start). They are
rules, not preferences: the extension's unread status-bar item counts the *same* rows its
list shows, so a client that filtered differently would announce work it is hiding. Tests live
in `packages/react/test/session-list.test.ts` + `watermarks.test.ts` (protocol has no
vitest of its own); Rust ports in `crates/core` (`vm/`). `usage.ts` joined them with the plan
meters: `mergeUsage` is **which reading a client renders** - the gateway's per-profile state
(`ProfileInfo.usage`) wins unless it only has a reset time and the session has a reading
for that same reset. The session's transcript fills gaps -
and the reason it is not a timestamp comparison is the rule worth keeping: the reducer stores
**one** clock for the whole map, so this session's morning `five_hour` is dated with the
afternoon's `seven_day` event and would beat a genuinely fresher profile entry, while the
tracker (fed from every session on the profile, by event `ts`) is never behind what one
transcript holds. The session half is coverage, not correctness - an in-memory map is empty
after a restart, and a session with no profile has no account state at all.
`orderUsageWindows` orders the reported session, weekly and per-model windows. The panel
uses a merged transcript and the dashboard uses `ProfileInfo.usage`. A window can carry
only a status or reset time. Keep it visible with "Usage unavailable" and omit the bar.
`usagePercent` treats a literal null from older gateways or replays as missing. Tests in
`packages/react/test/usage.test.ts`, native mirror in `crates/core` (`vm/usage`).
`isJobRun` is the third of these rules and the one a client gets wrong silently. A job run is an
ordinary registry session in every respect - `JobQueue`'s claim path creates it and stamps
`meta.jobId` (nothing else in the tree may ever write that key), and `JobInfo.sessionId` points
back at it. So a client that has its own jobs surface must not list it a second time among the
sessions (the dashboard filters it out in `useSessions`), and a client with **no** jobs surface -
the extension, the phone - must list it, or queued work runs where nobody can see it. `groupRows`
always groups by project: it sorts *rows* by `sortBy` but *groups* by their own rank (gateway, then
label), so a group's position never comes from the order of the rows inside it.
`ProjectInfo` (`SessionInfo.project`) is **what a folder is called**, and it is on the wire for
the same reason `SubagentInfo` is: a client cannot work it out. A `.workerdeck.json` declares a
name and an icon; the *gateway* finds it by ancestor walk from the session's realpath'd cwd,
nearest wins, because the phone and any browser talking to a remote gateway have no access to
that filesystem and a per-client reader would make the feature exist on one client. `root` - the
canonical directory holding the file - is the **grouping key**, never `name`: two repos are both
called "api", and renaming one must not empty a saved filter (which is also why
`ViewConfig.projects` holds `projectKey` output, and why it is the one *optional* facet array -
a stored config predating it must keep filtering). The icon is the attachment-bytes rule
arriving where it always does: `SessionInfo` rides every row of a 1.2s poll and lands in live
snapshots, so a base64 icon there would be thirty copies a second of something that never
changes. The wire carries a **content hash** (`{type:'image', mediaType, hash}`) and the bytes
come from a route, fetched once and cached by that hash across every session in the project;
`{type:'glyph', name}` is the other arm and costs nothing, validated by *shape* only since the
gateway has no lucide catalog - a client must fall back on a name it does not know, which
`packages/ui`'s `ProjectIcon` does by drawing `Folder`: it carries a **curated** 110-glyph table,
because a namespace import over lucide's ~1,600 measured **927 KB against 77 KB** on the VS Code
sidebar's own bundle. `projectsOf(rows)` is the filter control's source and returns
`{key, label}` pairs for the reason `projectKey` exists - the key is what `ViewConfig.projects`
holds and the label is what a person picks by, so two same-named repos stay two entries wearing
one word. No protocol
bump: an optional field, absent meaning no project, which an older client ignores.

**The `.workerdeck.json` file grammar.** `{ "name": "WorkerDeck", "icon": "layers" }` or
`{ "name": "WorkerDeck", "icon": "./docs/assets/icon.png" }` - both keys optional, unknown keys
ignored, and an empty `{}` still marks its directory as the project root (grouping is the point;
the name falls back to the root's basename). `icon` is one string with a **total classification
rule**: a value ending in `.png`/`.svg` (case-insensitive) is a repo-relative image path - relative
only, since the file is checked into a repo that clones onto other machines, where an absolute path
is wrong by construction - and anything else must be a lucide-shaped glyph name
(`^[a-z0-9]+(-[a-z0-9]+)*$`) or it is ignored. The two shapes cannot collide (a glyph name contains
no dot), so this is a classification and not a guess. `shortcode` is the third optional key, a
2 to 5 character abbreviation matching `^[A-Z0-9]{2,5}$` that list rows draw **in place of**
`name`: validated by shape only, like the glyph, and a value that fails is simply absent rather
than an error or a rewrite - the gateway never upper-cases on the operator's behalf, because a
file the operator wrote saying `wd` and a row saying `WD` is a lie about what is checked in.
`projectLabel` prefers it, so everything drawing a label (rows, group headers, `projectsOf`) says
the short word, while `projectName` never does and is what a tooltip or a roomier surface draws;
`projectKey` is untouched, so a shortcode can be added or removed without emptying a saved filter,
and `matchesSearch` matches either string. Additive on the wire, so no `PROTOCOL_VERSION` bump.

Three kinds are deliberately **excluded** from `replayCoalesceKey` despite looking eligible.
`capabilities`, because `defaultModel: event.defaultModel ?? base.defaultModel` is a fallback
*merge* and a later event without one would erase an earlier event's (it is also emitted once per
session, so there is nothing to win). `model_changed`, because `undefined` means "reset to the
server default" while the reducer *keeps* the last known model - the last event alone is not the
fold. And `system_init`, pure replace for the reducer but read **first-occurrence-only** by the
server's `watchAuthSource` to decide an auth policy, with parking treating each as a resume point.

`toolTitle`/`sanitizeToolTitle`/`BUILTIN_TOOL_TITLES` are the newest of the shared-rule family and
the only one about *display text*: what a tool-call row is called. Titles reach a client two ways -
declared ones ride the `tool_titles` event (host tool definitions and MCP servers, the two a client
cannot know about), and the rest resolve out of the built-in table. Resolution is
declared → built-in → the wire name, and the last step is a floor, never a transform: a title is
never derived from the name. It lives here rather than in `ui` because iOS mirrors this package by
hand and two clients must not disagree about what a tool is called; the full rule set, and why
`Bash` is deliberately absent from the table, is in `docs/GOTCHAS.md` § Tool titles.

`toolActivity`/`foldActivity` (`activity.ts`) are what an agent is doing right now, in one line: the
gateway folds them in core's `EventLog` into `SessionInfo.activity` (`{ text, since, kind? }`).
The kind tracks top-level tool names, text and thinking deltas, and completed messages. A change
from thinking to writing can keep the same text. Missing kinds default to `working`. `since` is
when the run started, not the current tool, so a timer does not restart per call; every run the engine
starts itself (a codex goal continuation, which can follow the last turn with no idle between) is
announced by a `status_changed` with `fresh: true` (`RunnerCore.startRun`), whatever the status read
before, and that restarts the fold. A late
`turn_result` never resets it. Only top-level tool calls and prose move it (a sub-agent's would
flicker between two threads of work). The text is privacy-bounded on purpose, because every list
row carries it: a file tool shows the basename only, `Bash` always the fixed "Running a command"
(its description is model-written and routinely quotes the command or a full path), the rest a
fixed phrase or the bare MCP tool name, clamped to 80 code points. The tables are `Map`s and
`Object.hasOwn` checks, so a tool named `constructor` or `__proto__` is just a name. It is present
only while the session is starting, running or awaiting approval; the runner drops it otherwise and
a parked record never stores it. "Waiting for approval" is not an activity: it comes from
`pendingPermissionCount`.

**A client cannot rebuild it from a replay alone.** Replay coalesces `status_changed` to the last
one, so `running@1, Read@2, awaiting_approval@3, running@4` reads "Reading since 1" in core but
"Thinking since 4" folded from the slice. A client that wants lower latency than the poll seeds its
fold with `SessionInfo.activity` as of that info's `lastSeq` and applies only events with a higher
`seq`.

`isAgentRecord`/`subagentLabel` are the sessions list's other half of the sub-agent rule. The
tracker opens a record for every spawner call *and* for any nested event whose parent it never saw,
so `SessionInfo.subagents` holds two different things wearing one shape: one carries a
`subagent_type` - a delegated agent with an identity (`Explore`) whose own work deserves a surface
- and the other carries only a description, with no agent behind it to open. `isAgentRecord` is
what divides them, in protocol rather than per client, because three surfaces must not disagree:
`sessionSteps` keeps the agents (the card's disclosure), `sessionTasks` takes the rest.

`checklist.ts` is the **task** half. `SessionInfo.checklist` carries the engine's own list and only
that; `sessionTasks(info)` is the derivation that unifies it with the untyped spawns into the rows
every client draws, and the two names are kept apart deliberately - `info.tasks !== sessionTasks(info)`
is the bug the pairing exists to prevent, the same way `subagents` and `sessionSteps` are already
kept apart. `parseTodoWriteInput` lives here rather than in `ui` because core produces the field and
every renderer reads it: one whole-or-nothing rule, one `activeForm`-only-when-in-progress rule.
`ChecklistStatus` is a closed union that Swift decodes strictly, so widening it is the one change
here that would cost a `PROTOCOL_VERSION` bump. Lifecycle, and why a codex wake reports none, is in
`docs/GOTCHAS.md` § Checklist.

`projectKey`'s cwd fallback is what makes grouping by project useful *before* anyone has written a
`.workerdeck.json`: undeclared sessions group by their own folder, declared ones by their root, and
a session in `packages/ui` joins its repo's group the moment the file exists. Sessions with no cwd
at all (a filesystem-less provider session) share one per-gateway bucket and read "No project".

**There is no gateway grouping.** It merged into project grouping: `projectKey` was already
gateway-qualified, so the project groups were always per gateway, and once a list spans more than
one gateway a project heading reads `{gateway} {project}` and ranks by gateway first. The count is
`GroupOptions.gatewayCount`, which a host passes from its *unfiltered* rows (or its configured
gateways, the extension's rule) so a filter never renames a heading. Each project group carries
`hostId` and `cwd` (the project root, else the session's cwd, else nothing for a filesystem-less
session): that is the `+` on the heading, `SessionBrowser`'s `onCreateInGroup` seam, which starts a
session on that gateway in that folder. Projects are the only grouping: there is no grouping by
state or engine and no custom groups. `normalizeViewConfig` resets a sort it does not know (a stored
`sortBy: 'project'`) and drops a `groupOrder` that is not a list of strings; every host loads its
persisted config through it.

**Agent teams in the list.** `groupRows` assembles team units before grouping: a lead row carries
`members` (team order, then creation) and `teamState` (the most urgent `listState` across the team, which
is what a state sort places it by), and members never appear top-level. Pass the unfiltered list
as `options.all`: a filter that matches only a member then pulls its lead in as a `context` row. A
member whose lead is not in the list at all stays top-level rather than vanish. Ended sessions with
no agent fold into a trailing `earlier` group. `expandedTeams` (team keys,
`hostId:agentId`), `pinnedMembers` (session keys) and `earlierOpen` are per-client view preferences; a stored `collapsedTeams` is
dropped on normalize, never migrated, because its meaning is the inverse.

**Team Auto.** Every team is in Auto unless its key is in `expandedTeams`; there is no setting and no
fully collapsed state. `teamView(lead, config, selected)` returns `{ expanded, shown, tray }`: in Auto a Member is
shown when `attentionOf` gives it a reason (approval, failed, question, blocked), it runs a turn, it is the selected row
(`selected` is a `sessionKey`) or it is pinned (`pinnedMembers`, `toggleMemberPinned`); unread and idle Members go to
`tray`. Auto or expanded, Members that need a person draw first, and return to their place once they no longer do.
A pin outlives a move between teams (it names the session) and loses to a filter that hides the row. Expanded, or under any search or facet filter, every
Member is shown. There is no clock and no linger: a Member leaves the moment its reason clears and it is not selected.

**Attention in the list.** `listState(row)` is `'attention'` when `attentionOf(row.info)` has a reason, else
`row.state`. The state filter, the state sort, `teamState`, the Earlier fold and the summaries read it, so a failed or
blocked session (lone agents and plain sessions too) sits under Needs attention while `row.state` (and the card's
dot) still says what it is doing. `sessionState` itself is unchanged: the gateway's drain sorts by it. `teamSummary`
counts each Member once (`attention`, then `working` and `idle` from the rest, adding up to `members`) and
`teamSummaryText` is the lead's tray line ("2 need you · 3 working · 1 idle"). `ATTENTION_LABELS` and
`attentionTitle(reason, info)` are the reason chip's word and tooltip. `leadFleet(lead, rows)` is the lead's fleet
strip: its same-gateway Members with a reason, in team order, `text` = `attentionTitle` of the first reason, `retry` =
`{ n: failure.conversation, at: failure.at }` only when `failure.start` (a conversation that never started, so Retry
start applies; `at` goes out as `failureAt`, so a failure replaced since is refused). A
projection of whatever rows the caller passes, recomputed every render, never retained; it ignores filters by taking
the unfiltered rows. The Rust core mirrors all of these in `vm/session_list.rs` with goldens.

A `ProjectIcon` is either a named glyph - looked up in the client's own icon set, with an unknown
name drawing the no-project fallback - or an image **address, never bytes**, fetched from
`GET {basePath}/sessions/:id/project/icon`. Its `hash` is the cache key, and the route serves that
same hash as the ETag, so an edited icon arrives as a new key rather than a stale hit.

The project-icon route is **session-scoped on purpose**: the fetch then rides the same `canSee`
gate as every other `/sessions/:id/*` route, and a scoped principal's miss is the uniform 404. A
project-keyed route would need the project root in the URL, and a route addressed by host paths is
an existence oracle for the gateway's filesystem.

### Agents (`agents.ts`)

`AgentInfo` (the identity row of a named session, same id as the session) and `AgentRef`
(`SessionInfo.agent`, the decoration every funnel carries; absent = unnamed), and the two rules both
sides share: `teamReaches(from, to)` is the peers rule for teams (the gateway enforces it; a client
may use it to section a `#` picker).

### Conversations (`conversations.ts`, `conversation-cut.ts`)

The address and the cut, as both sides must read them. `SessionAddress = { id, conversation? }` is
how every client names what it shows: absent `conversation` is the current one, so a bookmark, a
route or a tab survives every cut. `addressOf(id, n, current)` collapses the current n to the bare
id, which keeps one conversation from living under two keys (`addressKey`,
`isHistorical`). `pastView(address, info, current)` is the past conversation's banner model
(`past`, or `deleted` once no current conversation exists, with the current n for Go to current).
`newConversationGate(info)` is whether a cut may be asked for now (idle, not still new) and why not;
`clearContextOffered(info)` is whether a card offers it at all (any live session, named or not).
They are two functions because a busy session shows the entry disabled with its reason.
`conversation-cut.ts` holds the wire of the cut: `GENERATION_HEADER`, the request and response
bodies of `/sessions/:id/conversations` (`/retry`, `/pending`, `/discard`), `ConversationsResponse`
(current n, history summaries, `pendingPrompt`, `startFailed`, the next conversation's `settings`),
and the three 409 codes a client acts on: `unconfirmed_input` and `input_changed`
(`UnconfirmedInputRefusal`: the set a person confirms before `DiscardAndCutRequest`), and
`uncertain_prompt` (Send again or Dismiss first). Rules in `docs/GOTCHAS.md` § Conversation cut.

### Pricing

`pricing.ts` is the whole of what the repo knows about money. It holds a bundled, dated rate table
(`DEFAULT_PRICING`, `PRICING_AS_OF`) in USD per million tokens, and the functions that turn token
counts into dollars: `canonicalModel`, `rateFor`, `costOf`, `costOfByModel`, `tokenUsageFromWire`,
`subscriptionComparison`. It lives here rather than in `core` because every client
prices for itself: the browser side never round-trips for a dollar figure, and iOS hand-mirrors the
module the way it hand-mirrors the reducer.

Three rules the table encodes, none of them inferable from the numbers:

- **Cache tiers are separate rates.** Anthropic prices a 5m cache write at 1.25x fresh input, a 1h
  write at 2x, and a read at 0.1x, except where a model prices reads off that ladder (Fable 5.1
  reads at a flat $0.25/MTok). OpenAI charges no write premium at all and publishes the cached-input
  rate directly. Collapsing these into one per-token rate makes the estimate meaningless on an
  agentic workload, where cache reads are most of the tokens.
- **An unpriced model is worth `undefined`, never `0`.** A missing row for the model you actually use
  understates by an order of magnitude and looks entirely plausible, so `CostBreakdown` carries
  `unpricedTokens` and `unpricedShare` and the UI warns above `UNPRICED_WARN_SHARE` rather than
  drawing a confident number.
- **A dollar figure here is never a bill.** A subscription is a flat fee; this is what the same
  tokens would have cost on the pay-as-you-go API. `PRICING_NOTE` is the sentence every surface
  shows, and keeping it honest is the point of `PRICING_AS_OF`.

The ledger that consumes this table lives in `core` (`lib/cost-ledger.ts`) and its carry rules are in
`docs/GOTCHAS.md`: the short version is that an engine's running total belongs to its process, not to
the session, and the claude carry has to be reconciled rather than added because the CLI restores its
own total from its transcript on a resume.

`CREATE_SESSION_REQUEST_KEYS` and `pickCreateSessionRequest` are the newest rule and the first
about *input* rather than output: the exact key set of `CreateSessionRequest`, built from a
`Record<keyof CreateSessionRequest, true>` so the type and the list cannot drift (a field added
to one without the other fails typecheck), and the projection the gateway runs an untrusted body
through before anything reads it. It lives here rather than in server for the family's usual
reason: the queue needs the same projection over a stored job record and may not import server.
Why it exists, and the two-tier unknown-key policy (host-only names 400, anything else is dropped
as a future additive field), are in `docs/GOTCHAS.md` §Server, profiles & auth.

`tool_output` (a running tool's whole output tail) is coalesced per tool id by both `replayCoalesceKey` and `logCoalesceKey` and never snapshotted; `EngineCapabilities.backgroundTasks` gates the `background_task` command. Invariants in `docs/GOTCHAS.md` §Live tool output & backgrounding.

**Goals** (`goal.ts`): `SessionGoal`, `GoalSetter` (provenance), `GoalInput` and `readGoalInput(input, capabilities)` (the
one validation every caller runs: text trimmed, non-empty, at most 4000, not a Claude clear alias; a budget only where
`EngineCapabilities.goals.budget`), `goalActive`; the drawing rules `goalStateText`, `goalCardText` (the `cardStatus`
`goal` source), `goalNoticeRow` (the transcript row per `notice`), `goalHoldsEngine`, `goalBudgetChange`. Commands `set_goal { text, tokenBudget? }`, `clear_goal`, `pause_goal
{ paused }`; REST bodies `SetGoalRequest` / `PauseGoalRequest`, answered with `GoalResponse { session, goal, pending? }`.
A notice-less `goal_changed` is a state tick and coalesces (`replayCoalesceKey`, `logCoalesceKey`). There is no stop
command: Stop stays `interrupt`. Rules in `docs/GOTCHAS.md` § Session goals.

## `packages/core`

**Parked questions.** `lib/question-tool.ts` defines `question_ask`, `question_list`, `question_update` and
`question_withdraw`. `session-tools.ts` exposes them through both dispatch paths when the gateway supplies
a directory. Claude pre-allows them, Codex and ACP gate only shell writes here, and the provider runs them
as authoritative tools. `EngineRunner.setQuestions` emits the open set, reports its size on `SessionInfo`
and gives `session_info` the ids. See `docs/GOTCHAS.md` § Parked questions.

**ACP engines**: `engines/acp/` is a generic Agent Client Protocol client (`connection.ts` spawns the
agent, `updates.ts` maps `session/update` to session events, `runner.ts` is `AcpRunner`); an
`AcpDialect` names what differs per agent. `engines/gemini/` is the one dialect so far (adapter,
catalog, child env and args). `lib/jsonrpc-stdio.ts` is the JSON-RPC connection both codex and ACP
use (`envelope`, `label`, `traceEnv`, `traceSkip`). Test data recorded from the real binary lives in
`test/fixtures/acp/agy-<version>/`. Rules in `docs/GOTCHAS.md` §Gemini engine.

**Reasoning effort**: `Runner.setEffort?()` on `SessionRunner` and `CodexRunner`; both report the
effective level as `info().effort` and `effort_changed`, and resolve per-model defaults from
`EngineRunnerConfig.effortDefaults` through `lib/effort.ts` (`effortDefaultFor`). The provider
engine has none. Rules in `docs/GOTCHAS.md` §Reasoning effort.

`Runner.sleep?()` lives on `SleepingEngineRunner` (`src/lib/engine-runner.ts`), which
`SessionRunner`, `CodexRunner` and `AcpRunner` extend, matching `EngineCapabilities.engineSleep`;
`AiSdkRunner` extends plain `EngineRunner` because the provider engine has no child to stop, and the
gateway answers 501 for a runner without `sleep`. The base owns `engineAsleep`, `backfilled()`, the
`engine_sleep` edges and the common refusal head (closed, not idle, a pending approval); an engine
supplies `engineBusy()` (its own refusals), `stopEngine()`, optionally `wakeEngine()` (claude opens
its query again) and `beforeSleep()` (codex pauses an active goal, then checks again). Codex and
ACP share `startOnTurnChain` (the resume backfill, a passive attach's sleep, the first prompt);
claude's start is its own. See `docs/GOTCHAS.md` §Engine sleep.

**Context reset**: `lib/context-reset.ts` defines the `context_reset` tool and its
`ContextResetDirectory` (a late-bound handle plus a `Symbol.for` slot, like peers). The tool is
offered right after `set_status` whenever `EngineRunnerConfig.contextReset` is set; core never
decides the grant or the timing. `Runner.clearContext({ agentReason })` stamps the reason on the
`conversation_reset` it emits, on all three engines; that is the standalone path, since behind a
gateway every clear is a cut that replaces the runner. See `docs/GOTCHAS.md` §Agent context reset.
`Runner.pendingInput()`, `inputConfirmable()` and `inputSnapshot()` are what the cut reads to refuse
over unanswered input (claude has all three, codex and provider the count only).

**Context notices**: `lib/context-notices.ts` holds the tracker (`EngineRunner.notices`), the texts and the envelope with its
inverse; each engine only delivers. `Runner.carryContextNotice` / `contextNoticeState` hand the sent level across a park.
See `docs/GOTCHAS.md` §Context notices.

**Status label**: `lib/status-label.ts` defines `set_status`, runner-local like `session_info`
(the sink is `EngineRunner.setStatusLabel`, which emits `status_label`), offered on every engine
right after `session_info`. See `docs/GOTCHAS.md` §Status label.

**MCP reconnect**: `lib/mcp-tool.ts` defines `mcp_reconnect` over an `McpControl` (list +
reconnect one server) and `mcp_reload` (the control's `reload` returns the tool's text), offered
last. `SessionRunner` offers both (reload = engine restart after the turn) and also reconnects
`failed` servers when a plain message reaches a running engine (at most once a minute);
`CodexRunner` offers `mcp_reload` only (live `config/mcpServer/reload`). See `docs/GOTCHAS.md`
§MCP status.

the engines, shipped as **adapters** (`src/engines/`): one `EngineAdapter`
per engine (capability record pinned by identity to protocol's `ENGINE_CAPABILITIES`, a model
catalog versioned with the release, a credential-availability probe, a runner factory), looked
up via `getEngineAdapter`. Three runners behind `Runner` (`src/runner-interface.ts`), which is
what server and queue type against: `SessionRunner` (Claude, over the SDK's `query()`),
`CodexRunner` (`engines/codex/` - the `@openai/codex` binary as an **optional peer**, driven
over its `codex app-server` JSON-RPC surface: one child per *session* held across turns, a
hand-rolled NDJSON client with zero new deps, token streaming, interactive approvals over the
server→client ask channels (granular policy under `experimentalApi`, no fallback - a codex
command approval is an *escalation after a sandbox refusal*, see `docs/GOTCHAS.md` §Codex),
complete child env always - a spawn env *replaces*, never merges; and the `AppServerItem` union in
`engines/codex/types.ts` must cover what the binary emits, because an unmapped item is
**invisible**, not merely unstyled; and `skills/list`'s per-skill `path` is kept in a private
name-to-path map so a `$name` mention in the user text becomes a `{ type: 'skill', name, path }`
input item on `turn/start`, one per distinct listed skill, the text left in place; request
`mcpServers` and `mcp__` tool filters become `thread/start`'s per-thread `config.mcp_servers` via
the pure `codex/mcp-config.ts`, GOTCHAS §Codex), and `AiSdkRunner`
(provider, over AI SDK v7, built by the host's `createEngineRunner` hook - its adapter is a
pseudo-adapter). The
**model list clients see is shaped here**, not by each UI: catalogs apply
`modelOptionsFromSdk`'s rules (`src/lib/normalize.ts`) at authoring time - no `default` sentinel
row, names derived from resolved ids (`claude-haiku-4-5-20251001` → "Haiku 4.5"), newest of
each family `primary` - and the live `capabilities` event still exists for the in-session
model switcher and slash commands (both truths are load-bearing, see `docs/GOTCHAS.md`).
`src/lib/patch.ts` is where both engines' edit output becomes protocol's one `FilePatch`
(`filePatchFromToolResult` off the Claude SDK's `tool_use_result`, `parseUnifiedDiff` off codex's
`fileChange.diff`), so a client renders one shape with no per-engine branch and no diff parser of
its own. `forwardSubagentText: true` is set on the claude engine's options and is the whole
reason a subagent is visible at all: unset - the SDK's default - the stream carries only a
subagent's `tool_use`/`tool_result` blocks ("enough for a heartbeat counter"), and its brief,
thinking and final report never arrive, so the nested transcript is a list of tool names. Not a
new config field: `extraOptions` is spread last, so a host that wants the quieter stream turns
it back off. Three things were latent behind it and are fixed with it - the reducer's streaming
singleton was **per session** where concurrent agents need **per agent**
(`streaming:<parentToolUseId>`), a subagent's brief is a real non-synthetic `user_message` that
rendered as the human's own `❯` prompt row, and `transcriptActivity` counted every nested row
into the unread badge. **That brief is a foreground `Task`'s only** - measured 2026-08-21, a
session with eight *background* agents carried not one `user` item with a parent, so on those runs
the instruction exists solely in the spawning call's `prompt`. Hence `taskBrief` and the terminal
theme's synthetic brief row, spliced in **only when the stream carries none** (`packages/ui`'s
`BriefRow`, `TerminalRows.build(frameTask:)` on iOS): a takeover you can watch without seeing what
the agent was told is half a transcript, and two spellings of one instruction is worse than one. No transport. Tool execution rides the
`ToolExecutor` seam (`QuickJsExecutor` in-process, or a host's own backend whose `dispatch`
resolves with the settled result); `createToolContext` builds the
capability-scoped tool set with the `sandboxed`/`authoritative` trust split, and
`createEngineSession({ tools })` is where a *host's* own tool joins it **at a stated trust** -
the only way to express a sandboxed host tool, since `mcpTools` is
authoritative by construction; both contradictions (sandboxed-with-`execute`,
authoritative-without) are refused at assembly rather than discovered at runtime. MCP is handed
over as a **connection**, not a tool set (`connectMcpTools` → `McpConnection.servers`, with
`required: true` to reject a failed connect instead of degrading): a profile declaring a server
that did not connect refuses to build, and `AiSdkRunner.mcpServers()` answers `/sessions/:id/mcp`
with what the host actually assembled - an empty list, never a 501, which is why
`ENGINE_CAPABILITIES.provider.mcpStatus` is now `true`. `snapshot()` →
`RunnerSnapshot` + `restore` are the two halves of rehydration (the gate refuses a turn in flight
and any outstanding tool call), which is what lets a provider session survive a restart at all,
having no engine-side store to resume from.
**Anthropic prompt caching is on by default** (`prompt-cache.ts`, `AiSdkRunnerConfig.promptCache`, forwarded by
`createProviderRunner`'s `promptCache`): every call the runner makes to a model whose `provider` id has an
`anthropic` segment (`anthropic.messages`, Vertex's Anthropic) goes through a `transformParams` middleware that sets
`providerOptions.anthropic.cacheControl` on the last system message (tools render before system, so tools and
instructions) and on the last message (a rolling mark each tool-loop step and the next turn read). It merges into a
message's own options, copies the prompt, counts the caller's marks on tools, parts and messages against Anthropic's
4, and leaves the rolling mark to a request-level `cacheControl`. `false` turns it off, `{ ttl: '1h' }` picks the
TTL. A gateway id string (no provider object) passes through; Bedrock (`cachePoint`) is not covered. Instructions
must stay byte-stable: anything time- or id-dependent in them makes every prefix unique.
`start()`'s restore branch schedules **nothing**, and that is load-bearing rather than tidy: an
interrupted turn leaves the history ending on the *user* - the catch path flushes a partial
`assistant_message` for the transcript but never pushes the model's response messages - so a
scheduled turn would pass `#runTurn`'s "already answered" guard and re-run the very turn the
user killed, unprompted, on first attach. And `seedVfs`/`id` are the two
options that make the *other* rehydration rules unmissable - `seedVfs` is ignored on a restore
(seeding over a restored session's files destroys exactly what was preserved) and `id` is what a
session comes back as itself under. `SubscriberSet` (`src/lib/subscribers.ts`) is the other half and arrived with the seventh
rule: three runners had a byte-identical `subscribe` body *and* a byte-identical fan-out loop,
and a bare `Set<listener>` has nowhere to keep what each subscriber **asked for** - which stops
being tidiness the moment a rule applies to live events too. So a subscriber is a listener plus
its options, delivery is one method, and which rules reach the live path is stated in one place:
`coalesceReplay` is replay-only by construction (live, there is no "later"), `truncateResults` is
replay-only by decision (the head budget already exceeds both clients' display budgets), and
`imageRefs` is **both**. `replaySlice` (`src/lib/replay.ts`) is **the one replay body all three runners deliver
through** - they had a byte-identical copy each, including three copies of the comment carrying
the "never drop the highest-seq event" invariant - and it owns the fourth filter with them:
`truncateResults` hands an oversized `tool_result` block over as its head plus the markers that
say so. Per **block**, so a message answering three calls keeps the small results whole; it
returns the *same object* when nothing is over budget, because an attach is mostly small events;
and it never mutates the stored log, which the live path, the live snapshot and
`Runner.eventAt` (the optional read side behind `/events/:seq/result`) all read. `subscribe(listener, afterSeq, { coalesceReplay })` is the
third filter on a replay and the only opt-in one, because it is only sound for a consumer whose
handling of those events is last-write-wins: the WS attach is the single caller, while
`parking.ts` - which subscribes from seq 0 - *branches* on `status_changed`, so coalescing for
everyone would silently skip a record write. `src/lib/replay.ts` is the backwards scan behind it.

`src/lib/peers.ts` is the engine-agnostic half of peer messaging: the `PeerDirectory` contract
(caller id first on every method, since one directory serves every session), the four tool
shapes as zod (`PEER_TOOL_SHAPES`, the one source both the SDK's `tool()` and codex's JSON-schema
`dynamicTools` are derived from), `runPeerTool` (the dispatcher every engine calls, which answers
errors as tool output and never throws), `peerMessageEnvelope` (what the model reads; the event
keeps the bare text plus `origin`) and `recentLines` (the peek digest: top-level prose and
prompts only). Both it and `shells.ts` are one `defineToolFamily(shapes, handlers)` each
(`src/lib/gateway-tools.ts`: argument validation, the `invalid arguments for` text, the
never-throw wrapper and the JSON-schema specs, written once), and both slots are a
`globalSlot`/`lateBoundDirectory` pair from the same file. `src/lib/session-tools.ts` is what the
engines consume: `sessionTools` (the offered list, peers before shells, with a bound `run`), which
the claude MCP server and the provider's tool context map in one place each, `sessionToolSpecs`
for codex's `dynamicTools`, and `runSessionTool`, which resolves by name rather than by offer so a
write tool the session does not hold still answers with `SHELL_WRITE_REFUSAL`. `Runner.sendMessage` grew a third argument, `{ origin }`, for the delivery. The
directory reaches a runner as `peerDirectoryHandle(own)`, resolved per call against its own server's
directory only, refusing once that server has closed, which keeps two servers in one process apart.

`src/lib/shells.ts` is the same file for shells: `ShellDirectory` (`list`, `read`, `run`, `write`,
`kill`, caller id first), `SHELL_TOOL_SHAPES` for the two read tools and the three write tools,
`shellToolNames(write)` / `shellToolSpecs(write)` for what a session is offered, `runShellTool`
(which refuses a write tool unless the runner passed `{ write: true }`), `encodeShellKeys` (the
named-key table, DECCKM-aware), `agentMayWrite` / `shellOwnershipRefusal` (the ownership rule and
the refusal that names it), and the `installShellDirectory`/`shellDirectoryHandle` pair over a
process-wide slot. It owns `SHELL_REFUSAL` (the server re-exports it), so the one refusal string
covers the tool path too. `read`, `write` and `kill` answer a shellId the caller does not own with
the same `undefined` they give a nonexistent one; `read` clamps `tail` between
`SHELL_READ_DEFAULT_LINES` and `SHELL_READ_MAX_LINES` rather than rejecting it. Every runner config
carries `shellAgentWrite?: 'gated' | 'allow'` (absent is read-only); the claude one also carries
`createdByOperator`, which the gateway stamps and reads back. The codex runner raises the gateway's
own card for a gated write (`SHELL_WRITE_CHANNEL`); the claude runner leaves Claude Code's
`canUseTool` alone under `gated`, resolves the write tools by policy under `allow` and the two read
tools always. `shell_request_write` asks for a grant on a user's shell through `ShellDirectory.grant`;
`shellToolNeedsCard(tool, mode)` is the one rule every engine gates on, and it cards a grant request
under `allow` too. Every engine's `info()` reports `shellAgentWrite` when it holds the write tools.
`LocalCommandQueue` draws an agent-owned shell's row but never flushes it into context.
`shell_propose` (offered where the gateway stamps `shellPropose`) raises its own card through
`SessionToolSources.propose`, never the engine's permission step, and runs the command through
`ShellDirectory.propose` as a `proposed` user shell. `wait: 'exit'` (and `shell_run` `wakeOnExit`)
wake the session with `shellExitedText` through a gateway-only `synthetic` send when the shell ends
after the call returned; `wait: 'run'` flushes the shell like a `$`. `shell_run` `keepAwake`
(omitted means the call's `wakeOnExit`) reaches `ShellDirectory.run` as `keepAwake: true` or not at
all, and the shell's `ShellInfo.keepAwake` is what protocol's `wakeHolders` counts while it runs.
`docs/GOTCHAS.md` § Shell sessions has the rules.

`src/lib/instructions.ts` is the host-instruction seam: `SessionInstructions`
(`string | ((context) => string)`), `resolveInstructions` and `composeInstructions`. All three
runner configs carry `instructions`, each runner resolves it **once in its constructor**, after
the id exists, and each delivers it in its engine's own currency (claude appends to the
`claude_code` preset, codex sends `developerInstructions`, the provider passes the agent's
`instructions`). Composition - profile, then host default, then per-session, blank line between -
happens once per engine, in the two binary adapters and in `createEngineSession`. It is host-only
by construction: the field is not on `CreateSessionRequest`, the gateway 400s the name, and the
function form cannot cross JSON at all. Invariants, and why the text is never persisted, in
`docs/GOTCHAS.md` §Host instructions.

`src/lib/runner-core.ts` is the lifecycle the three runners used to hand-copy: `RunnerCore` owns
the `EventLog`, the `SubscriberSet`, the status machine, the `fail`/`close` protocol, the
`CostLedger` (`cost: 'reconcile'` for claude, additive otherwise), the pending approvals on
`PendingRequestRegistry`, the policy answer to a disabled question (`resolveQuestionByPolicy`) and
the one `turn_result` shape codex and the provider report (`emitTurnResult`). The three runners
extend `EngineRunner` (`src/lib/engine-runner.ts`), which holds the core, the config and the
`LocalCommandQueue` as protected members and implements everything that was a one-line forward to
them: `status`, `lastSeq`, `pendingApprovals`, `subscribe`, `eventAt`, `resolvePermission`,
`carryCost`/`costState`, `carryContext`/`contextState`, `fail`, `setTitle`, `queueLocalCommand` (behind `assertAccepting`), the `user_message` echo, the approval
deadline and the common `info()` fields (`baseInfo`). An engine overrides behaviour only;
`coreHooks()` is how it hands `RunnerCore` its hooks, and it runs from the base constructor, so a
hook may close over the engine's own fields but never read them there. A runner raises an approval
with `requestApproval(request, { timeoutMs, wireId, respond, after })`: `respond` answers the engine and
returns what `permission_resolved` reports (codex rewrites an allow it cannot express into a policy
deny there), `after` runs the engine's follow-up (status, dispatch, interrupt). `resolveByPolicy`
is the requested-then-resolved pair for a card nobody is asked about. Engine differences are
`RunnerCoreHooks`, not forks of the skeleton; the invariants are in `docs/GOTCHAS.md` §Engine
adapters. Every runner config extends `EngineRunnerConfig` (`src/runner-interface.ts`: the wire
request plus `epoch`, `pricing`, `env`, `instructions`, `defaultApprovalTimeoutMs`, `peers`,
`shells`, `shellAgentWrite`, `createdByOperator`), and `EngineAdapter<C>` types each adapter's
`createRunner` on its own config (`claudeAdapter` on `SessionRunnerConfig`, `codexAdapter` on
`CodexAdapterConfig`), so no adapter casts. The optional `sessionEnv(profile, base)` hook is
where an engine pins its profile into the child env (the claude adapter's `CLAUDE_CONFIG_DIR`,
`engines/claude/session-env.ts`). The optional `refuseRequest(request)` hook carries create checks
a capability record cannot express (codex: SSE MCP servers and server names); the gateway's
`checkEngineGrants` answers its message as a 400 after the capability-driven grants.

The codex engine is split by concern: `codex/runner.ts` keeps the connection, the thread and turn
lifecycle, steering, notifications routing and the server-request door; `codex/policy.ts` is the
sandbox/approval-policy/reviewer tables by permission mode plus the `config/read` workspace-write
block; `codex/approvals.ts` is the ask channels (`APPROVAL_CHANNELS`, `SHELL_WRITE_CHANNEL`) and
`answerApproval`, the one place a `PermissionDecision` becomes a codex response; `codex/items.ts`
maps `ThreadItem`s to transcript events through an `ItemSink`, holds no connection and does no
I/O, and is unit-tested on its own (`test/codex-items.test.ts`);
`codex/history.ts` completes a partial resume page with `thread/read` and replays turns through
the same mapper; `codex/skills.ts` is `skills/list` folding and `$name` mention expansion;
`codex/mcp.ts` is the MCP status projection. The provider engine's turn body is
`provider/turn.ts`: `TurnStream` folds a `fullStream` into deltas, assistant messages and
synthetic tool results (and `flushPartial` keeps what an interrupted turn had said), and
`addUsage`/`wireUsage` are the one usage accumulator `#runTurn` and `generateDigest` share. Core
depends on no model provider package: `@ai-sdk/anthropic`, `@ai-sdk/openai` and
`@ai-sdk/moonshotai` were never imported by it and are declared by the host that uses them
(`apps/embedded`, the root `examples/`). `@ai-sdk/mcp` stays a dependency, loaded lazily by
`connectMcpTools`.

`lib/tool-output.ts` (`ToolOutputTails`) is the one tail emitter both engines share: claude feeds it from the CLI's task output file (`engines/claude/task-output.ts`), codex from `item/commandExecution/outputDelta`. `Runner.backgroundTask?` is claude's `Query.backgroundTasks`. §Live tool output & backgrounding in GOTCHAS.

## `packages/sandbox`

untrusted-code boundary: QuickJS-NG WASM guest, in-memory map VFS (not a
node-fs emulation - the tab-side host runs it unpolyfilled), by-value host bridge,
interpreter-enforced limits. Leaf like `protocol`; engine variant injected, so server and
browser share one guest. The VFS is **per call** - seeded from the task's documents, discarded
when the call ends, and reachable from the guest only through the by-value bridge (`vfs.read` /
`write` / `list` over the `__host_vfs_*` host functions). It must stay a plain path→content map: a node-flavored fs
emulation drags `node:buffer` in with it, and that package must run unpolyfilled. It is also
**capped**, since the guest's memory limit bounds one string and not the host-side copies:
`createVfs(seed, limits)` and `runScript`'s `maxHostStringBytes`/`maxLogBytes` (defaults and
semantics in `docs/GOTCHAS.md` §Tool trust & the sandbox).

**QuickJS is held at `^0.31.0` on purpose - 0.32.0 is broken for us, and the caret hides it.**
`quickjs-emscripten-core` and the two `@jitl/quickjs-*-asyncify` variants move as one set (0.32.0
added a `freeHostRef` C→JS callback to the shared module-callbacks ABI). 0.32.0 fires that
callback from the guest GC finalizers that run *inside* `JS_FreeRuntime`, and routes it through a
module-level map keyed by runtime pointer - so the runtime disposer must free the runtime *before*
deregistering its callbacks. Upstream swapped the order in the **sync** variant and left the
**asyncify** variant deregistering first; both variants we ship are asyncify, so every script
execution throws `QuickJSRuntime(rt = …) not found when trying to free HostRef(id = -2147483648)`
out of `dispose()`. (That id is not corruption: `HostRefMap.nextId` starts at `INT32_MIN`, so it is
simply the first host function the runtime registered.) Our disposal order in `run-script.ts` is
already the correct one, and there is no safe workaround: catching the throw aborts
`JS_FreeRuntime` mid-flight and leaks WASM heap on a per-execution runtime, and it masks real
results - it turned an intended `timeout` into a `dispatch_error`. Upstream fixed it in
`4ccfbf5af6` (#256), **unreleased** as of 0.32.0. Re-attempt the bump only on a release that
contains that commit; it should then need no changes here. Note `^0.31.0` already refuses 0.32.0
on its own (caret pins the minor on `0.x`), so only an explicit `pnpm update -L` can walk into
this - which is exactly how it was found.

## `packages/queue`

`JobQueue` + `QueueAdapter` (in-memory bundled; `claimNext` must stay atomic
and skip future `nextRunAt`). Concurrency, token budgets, webhooks, retries, watchdog, retention.
Jobs are one-shot. The pump,
wake timers, `pause()`/`resume()`, cancel-during-start and the `onError(error, { jobId, phase })`
report are described under `docs/ARCHITECTURE.md` §Job lifecycle; an adapter may implement the
optional `nextRunAt()` so an idle pump need not `list()` to find its next wake-up. `#start`
projects the stored `session` block through protocol's `pickCreateSessionRequest` before
`buildRunnerConfig` sees it: the HTTP door stores a projected block, but a durable adapter can
hold one written before it did, and the record is the second place a smuggled key can live.
## `packages/server`

**Parked questions.** `services/questions.ts` owns access, delivery and dormant counts. `question-store.ts`
keeps one queue per session in `sessions.questionDir` (memory only when omitted). Socket `answer_question`
and `POST /v1/sessions/:id/questions/:qid/answer` share validation and delivery. Keep the generation check
and the pack's `updatedAt` check inside the lock. See `docs/GOTCHAS.md` § Parked questions.

**HTTP compression** (`lib/compression.ts`): `json()` brotli-encodes (quality 4, gzip 6 without `br`) every body of
1 KiB or more whose request accepts it, synchronously, and appends `accept-encoding` to `Vary` (the CORS path sets
`Vary: origin` first, so never overwrite it). User bytes (`sendUntrusted`, produced files, tool-result images) stay
identity. The CLI's dashboard reuses the helpers: assets compress once at quality 9, cached in memory per path, mtime
and size; the 4 MB editor bundle goes out at 0.86 MB. Session sockets compress separately (permessage-deflate).

**Host images** (`services/host-images.ts`) keep a copy of each image an agent shows under `sessions.imageDir`
(nothing kept if omitted); `docs/GOTCHAS.md` § Host images.

**Profile pictures** (`services/person-pictures.ts`) live under `people.pictureDir` (memory only if omitted).
The CLI sets it to `pictures/` in the state directory. Each atomic file is named by the SHA-256 of `authorKey`
and holds the image plus a URL digest for automatic imports. The public person key is a per-process HMAC.
Only authenticated requests with people enabled can read pictures or change their own.
A change invalidates every active room so a past author can change their picture without joining the room.

**Project identity** is the operator-only `GET /v1/projects/identity`; New project posts to the
registry below (`POST /v1/projects`), which writes `.workerdeck.json` (`name`,
`icon` as a glyph, or `{}` named after the folder) into a folder whose realpath passes the same
`sessionCwdAllowed` check as a session cwd, linked-worktree rule included; the write goes to that
same realpath. A folder that does not exist answers 404 with `code: 'folder-missing'` (`FOLDER_MISSING_CODE`) on
both routes; clients key on the code, because an operator-only route answers a bare 404 to anyone else. The file is opened `wx`, so an existing file or a symlink in its
place answers 409 and is never followed or merged; image icons are not written. A successful write
drops the whole project-resolution cache (it is small), so live sessions regroup on their next info,
symlinked aliases of the folder included.

**Project registry** (operator only): `POST /v1/projects { dir, name?, glyph? }` registers the
project `dir` resolves to (200 when it already had a marker, 201 when one was written first, 409 for an unreadable
marker or a linked worktree whose main has none); `DELETE /v1/projects?root=` drops it. Roots live in `projects.json`
in the state dir (`projectStore`, the same `ProjectRootsStore` as the archive). `createNamedSession` registers an
agent's project too. `GET /v1/sessions` carries `projects` (`ProjectEntry`) for operators only: a root that now
resolves elsewhere is dropped, a gone folder is `missing`, and roots outside the allowed cwd roots are filtered.
Clients turn them into empty headings via `groupRows({ projects })`.

**Project archive** is the operator-only `PUT /v1/projects/archive { root, archived }` (client
`archiveProject`). `root` is a `ProjectRef.root`: the project's root, else the cwd of a project-less session,
through `projectRoot`, so a folder group archives the same way. **`ProjectRef { hostId, root }`** is the one project
identity: `projectRefOf(row)`, `hostProjectRef(entry)`, `SessionGroup.ref` and the heading callbacks carry it, and
`projectKey(ref)` is the string form the view config stores. The route checks no roots and no folder (a deleted project must
still restore); the gateway keeps the sorted list in `archived-projects.json` in the state dir (memory without one,
`projectArchiveStore` in the options) and stamps `SessionInfo.projectArchived: true` in the `withProject` funnel.
There is no broadcast: clients refresh after the call. Protocol's `splitArchived` keys on that flag alone, so a team
member in another project stays where its own project is.

**Worktrees** use the operator-only `GET /v1/worktrees?project=<root>` inventory,
`GET /v1/worktrees/remove?project=<root>&path=<worktree>` preflight and
`POST /v1/worktrees/remove` removal routes (under the gateway base path). `project` is the
main-mapped `ProjectInfo.root`; an unknown project, a project outside the main worktree Git
lists, or a path Git does not list returns 404.
Unknown projects never trigger Git discovery. Missing `status` or `inPrimary` means unknown,
never clean or merged. Removal rechecks its guards, returns 409 with the preflight on refusal,
and never passes `--force`; a Git removal failure returns 409 with its first stderr line.
Git runs with `--no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null`
and `-c status.showUntrackedFiles=normal`, with `GIT_TERMINAL_PROMPT=0`. These disable hooks
and the filesystem monitor, avoid taking an agent's index lock, and prevent a repository's
hidden-untracked setting from letting removal delete untracked files. Filter drivers defined
in local or worktree config (including files included from those scopes) have their clean,
smudge and process commands neutralised and their required setting disabled. System, global
and command scopes remain trusted, including `includeIf` from global config, so a globally
configured git-lfs keeps working. The filter scan and read are separate processes; a filter
added between them can still run, so protection against a deliberate configuration race is
best-effort. Status uses `--ignore-submodules=all`: a dirty submodule does not mark the worktree
dirty in the inventory, and Git refuses to remove a worktree containing submodules.
Reads have a 10-second timeout; removal has its own 10-minute timeout. A failed ignored-file
read refuses removal as `unreadable`, never as an empty ignored list. Never fetch.
Project mapping, home membership and the archive rules are in [WORKTREES.md](WORKTREES.md).

**Effort defaults**: `effortDefaults` (server option) merged under a profile's `defaults.efforts`
in `session-factory.ts`'s `buildRunner`, fresh on every build like `pricing`, so a stored record
never pins a stale map (`effortDefaults` is a transient host-only key). The WS `set_effort` command
calls `runner.setEffort`, a `protocol_error` where the engine has none. `isEffortMap` validates both.

**Claude history cache** lives in `services/claude-history-cache.ts`: with `sessions.historyCacheDir` set (the CLI
sets `<stateDir>/history-cache`), `buildRunner` gives every resumed Claude runner a caching `historyFn` and
`goalStatusFn`, so a dormant wake parses a small JSON file instead of the SDK re-reading a 20 to 45 MB transcript.
One `<sdkSessionId>.messages.json` and one `.goals.json` per conversation (0600, temp + rename), written in the
background after a miss; 64 MiB per entry, 512 MiB in all, least recently used evicted first. Rules in
`docs/GOTCHAS.md` §Parking.

**Engine sleep** lives in `services/engine-sleep.ts` (`EngineSleepTimers`, the idle timer behind
`engineSleepAfterMs`) and `routes/sleep.ts` (`sleepRunner`, shared by `POST /sessions/:id/sleep`
and the WS `sleep` command: 501 without `runner.sleep`, 409 with the runner's own reason). The timer
is one more `onRegister` watcher, so an evict detaches it; `ws.ts` re-arms it on every
socket close beside `parking.onDetach`. Rules in `docs/GOTCHAS.md` §Engine sleep.

**Profile accounts** live in `src/accounts/` (also published as the `@workerdeck/server/accounts`
subpath for a host that wants the driver without the routes: `startClaudeSetupToken`,
`startCodexDeviceLogin`, `codexLogout`, the token file helpers, `accountSessionEnv`) and
`services/accounts.ts` (`AccountService`: guard, one attempt per profile, connect/complete/
disconnect for both engines, the expiry log and the expired-token availability verdict). Routes
hang off `routes/profiles.ts` as `/profiles/:name/account{,/connect,/complete}`; the `accounts`
server option carries `canConnect`, `claudeExecutable`, `codexExecutable`, `codexWaitMs` and a
`pty` override. Rules in `docs/GOTCHAS.md` §Profile accounts.

**No owners, no sharing** (5.0, Mesh phase 3 step 1): `owner`, `sharing` and `crossOwner` on a request, and `owner` or
`defaults.sharing` on a profile, are refused with the reason (`lib/removed-fields.ts`); peers follow scope and
`teamReaches` only.

**The mesh** (paired gateways) is the `mesh` option: `{ identity, pairs }` (the CLI passes `loadGatewayIdentity` and
`createFileMeshPairStore` over the state dir, plus `rename` and `publicUrl`). Routes, all operator: `POST /v1/mesh/pair
{ link }`, `POST /v1/mesh/join` (the far side of pairing, called with the link's key), `GET /v1/mesh/pairs` (no
secrets, link state), `DELETE /v1/mesh/pairs/:gatewayId`, `GET /v1/mesh/rows` (the cached fan-out as `MeshRow`s),
`GET|PATCH /v1/gateway { name }`; `GatewayMeta` carries `gatewayId` and `name` for operators. The link is the
`GET /v1/mesh` upgrade. Methods: `list`, `peek`, `send`, `join`, `leave`, `isMember`, `teamGateways`, `reset`, `goal`, plus the
`unpair` frame. Remote peers are addressed `gatewayId:sessionId`; `WorkerServer.mesh` and `WorkerServer.peers` expose
the service and the directory. The rules are in `docs/GOTCHAS.md` § The mesh.

**Agents** (named sessions) live in `services/agents.ts` (`AgentService`: the in-memory identity
index over an `AgentStore`, keyed by the session id, the decorator, the one-level team rule, name
suggestions), `services/agent-store.ts` (memory and JSON-file stores, `agentStore` option; the CLI
wires `<state-dir>/agents.json`; a store is `{ list, apply }`, one transition's rows in one write),
`routes/named-sessions.ts` (create named, identity edits by PATCH, Edit settings, retire,
startup `reconcileIdentity`),
`routes/agents.ts` (operator-only `/agents`, whose lifecycle doors call the same cut). Session
creation goes through `vetCreateRequest` and `factory.createRunner` like `POST /sessions`. Rules in
`docs/GOTCHAS.md` § Named sessions and § Agents and teams.

**Agent context reset** lives in `services/context-resets.ts` (`ContextResetService`, the
directory behind `context_reset`: one `onRegister` watcher per runner, the pending request (no rate
limits), and the run at the next idle: the `cut` option the gateway wires to
`ConversationCuts.clearOnIdle`, for every session; clear-then-prompt only where no cut is wired). `buildRunner` stamps `config.contextReset`
(a transient host-only key) from request, profile default, then the `agentContextReset` option;
`false` builds no service at all. Rules in `docs/GOTCHAS.md` §Agent context reset.

**Goals** live in `services/goals.ts` (`GoalService`: the one change path for `POST`/`DELETE /sessions/:id/goal`,
`POST /sessions/:id/goal/pause`, the WS `set_goal`/`clear_goal`/`pause_goal` frames, and the `GoalDirectory` behind the
agents' `goal_*` tools). `buildRunner` stamps `config.goals` (transient) on every engine whose capability record has
`goals`, so plain sessions and members get the tools too; the directory decides reach. Parking folds `goal_changed`
into the remembered config, so the dormant record carries the goal and a clear's `null` tombstone; `requestedConfig`
drops it, so a cut starts without one, and the cut pauses an active codex goal (bounded, best effort) before it stops
the old runner. An agent may replace or clear a human goal only once it is met or failed. Rules in `docs/GOTCHAS.md`
§ Session goals.

HTTP + WS gateway (`node:http` + `ws`): session registry, auth hook,
profiles served with their engine's **capability record, model catalog, and
availability verdict** from the first request (`forResponse`; probes are adapter-run, gated on
`checkCredentials`, ~60s TTL, display-only - the *default* model is still learned from
sessions, because it is the operator's CLI config; a Claude profile's models are the static catalog
plus the rows its own account adds, from `probeModels` and session `capabilities`, see
`docs/GOTCHAS.md` § Claude engine; `GET /profiles/:name` serves the **same**
decoration as the list, having once served the bare record, which made the detail route answer
*less* about a profile than the list it was opened from - a client could reach the usage state
only by listing),
**plan usage per profile** (`profile-usage.ts` → `ProfileInfo.usage`), because usage had only
ever lived in session transcripts: a session's own reading is refreshed by nothing but a turn,
so one idle since yesterday replays yesterday's number as current, and a session opened today
knows nothing of what a sibling on the same account spent an hour ago. The profile is the
account boundary, so the newest reading across its sessions is the one state worth showing.
Fed by `runner.subscribe` in `onRegister`, but **last-write-wins by
the event's own `ts`, never arrival order** (it subscribes from seq 0, so a rebuilt runner's
replayed reading must not clobber a live one), and the **0%-after-reset inference happens at
serve time** - it is a function of the wall clock, and a fabricated `rate_limit` event would be
replayed from transcripts forever and captured into parking snapshots. `inferredReset` keeps
that zero distinguishable from an engine-reported one. A window with no percentage stays
unknown even after a reset.
**Spend per profile** (`spend-ledger.ts` → `ProfileInfo.spend`) is the same argument carried into
money: plan usage says how full the window is, and says nothing about what the account has actually
spent over a week. `SpendLedger` banks a per-turn delta by differencing the session-cumulative
`turn_result.usageByModel` against what that session last contributed, seeded at watch time from
`runner.info().usageByModel` so a woken session's carried spend is not banked twice. Buckets are
`day → profile → ByModel`, persisted debounced to `spend.json` under the state dir (in memory only
without one), pruned to 92 days. A backwards delta is dropped rather than recorded, because a
cumulative figure only goes down when the baseline belonged to something else. The
subscription-relative reading needs `spend.monthlySubscriptionUsd` in the gateway config, keyed by
profile with `'*'` as the fallback: a plan reports its tier, never its price, so the flat fee is the
one number the gateway cannot discover.

**Pricing overrides** (`options.pricing.overrides`, keyed by canonical model id, each a full
`ModelRate` in USD per million tokens) are merged over `DEFAULT_PRICING` once at start by
`mergePricing`, per server instance: the table is passed explicitly to the spend ledger and, as
`config.pricing`, to every runner's `CostLedger`, so two gateways in one process never price with
each other's rates. There is no process-wide table: a pricing call that names none prices with
`DEFAULT_PRICING`. Malformed entries are dropped with one warning. The accepted subset rides
`AttachedFrame.pricingOverrides` so every client merges the same table and prices for itself; the
bundled table itself never goes over the wire.

**A non-operator principal cannot reach host authority through a create request**
(`refuseHostAuthority` in `routes/create-vet.ts`, run by both create doors after the profile
resolves; `set_permission_mode` over the socket applies the same mode rule). "Non-operator" is the
server's own `isOperator`: a scoped principal, any principal under a declared `authorizeSession`
that does not say `operator: true`, or one that says `operator: false`. For those callers, all 403:
a **claude or codex profile** (the host engines, including the unnamed `default`) unless the
principal's `allowedProfiles` names it explicitly; `bypassPermissions`, `dontAsk` and
`allowDangerouslySkipPermissions`; any `settingSources` (they load hooks from the host); any
`mcpServers` entry that is not `http`/`sse` (stdio runs a command); and `resume`/`forkSession` of an
SDK session id that no live session the caller can see carries. Resume ownership is checked against
the live registry only, so a non-operator cannot resume a stored session's SDK id by create; it
wakes that one by attaching. The reference embedding (`apps/embedded`) is unaffected: it runs a
provider profile with `allowedProfiles: ['wiki-agent']`. A tenant client with the operator key
(`packages/cli`, the extension, iOS) is unscoped and untouched.

**JSON bodies must say so.** `readJsonBody` answers 415 for a non-empty body without
`application/json` (or a `+json` type), and for any declared non-JSON type: a cross-site page can
send `text/plain` or a typeless Blob without a preflight, never `application/json`. An empty body may
omit the header, which is what every in-repo client does for a bodiless POST. An oversized body is
413 rather than the 500 it used to fall through to (`HttpError`, mapped in `server.ts`'s request
wrapper, so a `routes/table.ts` handler or a route parser can throw one). The route handlers lean on that
mapping for every refusal: `lib/http.ts`'s `fail(status, error)` throws an `HttpError` and
`requireMethod(req, ...methods)` is the 405, both answering the same `{ error }` body a direct
`json(...)` would. A throw inside a handler's own `try` is caught by that `try`, so a guard never
sits inside one that answers differently. `routes/session-lookup.ts` resolves the runner-or-stored record once
(`resolveSession`, the uniform 404) and `requireLive` is the 409 for an arm that needs a live
runner; `routes/sessions.ts` dispatches item routes through a table keyed by the parsed route's
`kind`, and `routes/fs.ts` does the same for `/fs/*`. Refusals in the create ladder are one
`Refusal = { status, error }` chained with `??`; `lib/permissions.ts` holds the one
operator-only-mode rule (`refusePermissionMode`) the create door, the bypass policy and
`set_permission_mode` share, and the allow/deny mapping the REST and socket approval paths share.

Every JSON file the gateway or the CLI owns is written through `lib/atomic-file.ts`
(`writeJsonAtomic`/`writeFileAtomic`, exported from the package for `packages/cli`): temp file,
`chmod`, rename, files `0600` and directories `0700`. The spend ledger and the profile store
used to write with default modes, and a registry used to write in place; all of them
now go through the same helper. Client
frames on the socket are capped at 4 MiB (`maxPayload`): every frame is a command, and images reach the gateway through the attachments route instead.

The tool-result image route (`GET …/result?part=N`) serves the bytes a tool produced under the
media type the tool claimed, so only `image/png`, `image/jpeg`, `image/gif` and `image/webp` keep
theirs; anything else, SVG included, goes out as `application/octet-stream`, and every response
carries `untrustedDownloadHeaders` plus `Content-Security-Policy: sandbox`. The UI loads these
through `fetch` into a blob URL, which none of those headers affect.

Plus: optional `/jobs` + `/queue` routes, profiles (+ `profileStore` CRUD),
`GET /sessions/:id/files`,
message attachments (`attachments.ts` - bytes held per session so the event log carries only
`MessageAttachment` refs; **never** inline base64 into an event),
`/sessions/:id/events/:seq/result?toolUseId=` (`tool-results.ts` - the other half of a truncating
replay, and **no new store**: the bytes are already in the log, so it reads a live runner's
`eventAt` or a *live* snapshot's own events, and a dormant record, holding no log, 404s like
`/files` does. `toolUseId` is required and verified against the block, because a woken dormant
session has fresh seqs and a cached one can name a different call),
`/sessions/:id/project/icon` (`project-icon.ts` + `services/project-info.ts` - the bytes behind
`ProjectInfo`'s image arm, and the **discovery** that produced it: an ancestor walk from the
realpath'd cwd, TTL-cached per cwd so it never runs per row of a 1.2s poll, degrading to the
folder basename for a missing, malformed or oversized file and *continuing the walk* past a
broken one - a bad `.workerdeck.json` in `packages/ui` must not shadow the repo root's good one.
Stamped at **serve time**, never persisted, which is `profile-usage`'s placement argument again:
parking and dormant records need no migration and an edited file reaches every session within
the TTL. The route takes **no client input at all** beyond the session id - it serves whatever
the gateway's own discovery resolved - so `"icon": "../../../../etc/key.png"` and a planted
symlink die on the same single check: resolve against the root, `realpath` the result *whole*,
then `contained()` from `host-files.ts`, which is reused deliberately where `cwdAllowed` is not
(see `docs/GOTCHAS.md` §Host filesystem). Every refusal is the same 404 as "no icon declared",
because distinguishing them says *why* a path outside the root was refused; scope rides the
existing `/sessions/:id/*` gate rather than a second policy that could drift, and a
project-keyed route was rejected outright - its URL would be a host path, i.e. an existence
oracle for the gateway's filesystem),
`/sessions/:id/produced[/:fileId]` (`produced-files.ts` - host files the *engine* wrote, served
with **no roots and no byte cap** because the allowlist is built solely from `file_produced`
events; a path the *agent* named is not a produced file and stays behind `/fs/*`)
and `/sessions/:id/mcp`
(status + reconnect/enable/disable, with each server's `env`/`headers` stripped),
the host-filesystem routes (`/fs/*`, `routes/fs.ts` over `services/host-files.ts` + `host-file-search.ts` + `host-text-search.ts` - operator
privilege; reads follow `allowedCwdRoots` and `hostFiles.roots` only narrows, writes opt in
separately; realpath-based containment and uniform-404 disclosure, so **do not** reuse
`cwdAllowed` there - see `docs/GOTCHAS.md` §Host filesystem),
capability-record request gating (`checkEngineGrants` 400s what the engine's record forswears;
`stripInertFields` drops `questionBehavior` where no approval channel exists),
**the create boundary** (`routes/create-vet.ts` - the one ladder for `POST /sessions` and the
`session` block of `POST /jobs`; it projects the untrusted body onto `CreateSessionRequest`
through protocol's allowlist *before* its own checks and before the host's `buildRunnerConfig`
hook, 400s the host-only runner-config names by name (`extraOptions`, `env`, `instructions`,
`pathToClaudeCodeExecutable`, `codexHome`, the lot, derived from the three config types at the
type level), drops any other unknown key silently, and hands back the projected object, which is
what a door must build from and what the jobs door stores; the invariant and the unknown-key
argument are in `docs/GOTCHAS.md` §Server, profiles & auth),
`SessionNotifier` (`notifications.ts`) - server-wide session webhooks for the four
human-attention moments, subscribed through `SessionRegistry`'s `onRegister` so a rebuilt
stored session is covered too; transport-agnostic on purpose (no push credentials here).
`onRegister` fires per runner **object**, not per `register` call, and every watcher that
subscribes in it depends on exactly that: re-registering the same runner (`prepare()` lists it,
then the caller registers what it returned) does not re-fire, while a *different* object under a
known id - the rebuild of a live or dormant session - is a new runner and does, so a rebuilt
session is covered once and only once. `registry.observe()` is the same hook for a caller that
only has the built server (the CLI's keep-awake, an embedding host), and differs in one way that
is the point: it **replays what is already registered**, so a listener attached after `listen()`
cannot miss a session. It runs beside the constructor option, never replacing it,
**session scope** - `CreateSessionRequest.scope`, opaque string tags assigned at create,
immutable after, echoed on `SessionInfo`, and the only intra-deployment scoping primitive there
is. The split is the design: WorkerDeck stores and *enforces* the tags, the embedder's
`authorizeSession(principal, session)` decides what they *mean* - "space" and "user" are one
app's vocabulary and the next has tenants. The predicate is **synchronous on purpose** (it runs
per route and per row of every list; an expensive lookup belongs in `authenticate` and lands on
the principal), the default rule is "every key the principal pins must match" with an unset
principal scope unrestricted (`allowedProfiles`' precedent, so the operator's dashboard is
untouched), and a miss is **404, never 403**. Enforced at the `/sessions/:id/*` gate, the list,
the WS attach *before* the wake (waking rebuilds a runner and reconnects MCP - not for someone
about to get a 404), and the job routes via `JobInfo.scope`; the
The
operator surfaces (`/fs/*`, `/queue`, `/queue/ws`) are refused outright to a
scoped principal, because they answer about the *gateway* and there is nothing to filter.
`GET /meta` is the one that *degrades* instead: everyone authenticated gets `protocolVersion`,
only an operator also gets `machineId`, the fingerprint that tells a client whether the gateway's
paths are its own (`lib/machine-id.ts`, hashed so the answer carries no hostname or home
directory; `docs/CLIENTS.md` has the reason it exists). It is gated with `/fs/*` on purpose -
the only client that acts on the answer also means to read that machine's files. Two
guards keep it honest: `buildRunnerConfig` re-stamps the scope over the host hook's output, and
`buildRunner` - the one chokepoint for create, dormant rebuild and live rebuild - asserts the
runner echoes it, because a runner that dropped it would be invisible to every check and
therefore visible to everyone. **Visibility is full control**, not a read level: an attach can
send `user_message`, `permission_decision`, `interrupt` and `close`. `sandboxedProviderProfile()`
is the other half - a provider profile with `capabilities: []` and `mcpServers: []` (empty
arrays, never absent, which would grant whatever the host wired), and `EngineCapabilities.hostCwd`
is what makes `cwd` optional for it: `allowedCwdRoots` is not the boundary for a filesystem-less
engine and must not be mistaken for one.
`SessionParkManager` (`parking.ts`) owning **both** ways a session outlives its runner, over the
one `SessionStore` seam. That seam is an adapter over `SessionRecords` (`session-records.ts`): parking's record
is the `runtime` field of the session's one `SessionRecord`, written in a short per-id transaction that merges
it into the latest record, so a whole-record parking write never clobbers the rest. The host supplies the
`SessionRecordStore` as `sessions.store` (memory + JSON-file, the file one durable across restarts). A runtime
write or clear carries the conversation it was taken for (parking stamps `info.conversation`) and is refused
(`StaleConversationError`) once the record has moved on. Every session gets its record at create, persisted and
read back before the runner registers (`requested` = the sanitized config the next conversation starts from).
A runtime clear is `resumed` (the record stays) or `ended`; an ended session whose record holds nothing beyond its
first conversation loses the file, one with history or `closedAt` keeps it. **The conversation cut**
(`ConversationCuts`, `conversation-cuts.ts`) keeps the id and starts conversation n+1. Its pieces:
`services/lifecycle-locks.ts` (`LifecycleLocks`: the per-id FIFO lock, sorted multi-id runs, the
counted gate that refuses new work while a cut or a retire runs, `startupTimeoutMs`), the record's
`cut` intent, `pendingPrompt` and `startFailed`, `routes/conversations.ts` (`GET`, `POST` and
`DELETE` on `/sessions/:id/conversations[/n]`, `/retry`, `/pending`, `/discard`, the `conversationGuard`
every door re-runs inside the lock, `historyEvents` over `services/history-reader.ts`), and the
WS layer (`routes/ws.ts`: a socket bound to its runner and n, `isClearRequest`, `conversation_started`,
read-only history sockets). `cut(id, request, guard)`, `retryStart`, `settlePendingPrompt` and
`clearOnIdle` (every door that may arrive mid-turn: typed `/clear`, `clear_context`, `context_reset`)
take the lock themselves; `closeLocked` (an unnamed `DELETE`: current conversation into the history,
`closedAt`) expects the caller to hold it. `recover` runs before listen; `firstStarted` settles a
create's own intent (0 to 1) in the background. `faults` is the test seam for crash points. Doors:
`POST /sessions/:id/conversations` (`/discard` after an `unconfirmed_input` refusal), typed exact
`/clear`, WS `clear_context` and `context_reset`, named or not. An
ordinary session mutation carries `x-workerdeck-generation` (409 missing or stale) and runs under
the lifecycle lock; the conversation POSTs and `DELETE /agents/:id`
take body `expectedGeneration` instead (400 missing, 409 stale); `DELETE .../conversations/:n` needs
neither;
`PATCH /sessions/:id { config }` writes `requested` for every session (vetted as a create by
`requestedFrom`, shared with `PATCH /agents/:id`), applies at the next cut and is refused while a
cut is in flight and on a job run. Prompt acks (`services/prompt-acks.ts`) key on session, n and
clientId and retain each outcome, so a stale resend is answered ran (plain ack), `notDelivered` or
`uncertain`, never run again; only a `NotDelivered` error means "never ran". Every invariant (one
write, write token, lock order, validation order, discard-and-cut, quiet stop, the engine store,
recovery) is in `docs/GOTCHAS.md` § Conversation cut; named sessions in § Named sessions. The record's
`counters` (lifetime activity and prose at the start of the current conversation) feed the runner's
`counterBase`, so `SessionInfo.activityCount`/`proseCount` never fall back across a cut. **Dormancy** is the restart story for claude and codex: a `DormantSessionRecord` holds no
transcript at all, just the id, the `sdkSessionId` to resume from and the config to rebuild
with, written continuously (off `system_init` + status changes, never a shutdown hook - a
`kill -9` doesn't run one) and woken **lazily on first attach**, because respawning every
session at boot is a fork bomb. **Write-through** (`parking.persistLive`, off by default - a
library must not start writing transcripts to disk because someone upgraded) is the restart
story for the engine dormancy cannot cover: a provider session has no engine store
to resume from, so its record carries the state itself, taken with `snapshot()` on
`turn_result`/`model_changed`/`permission_mode_changed` and rebuilt lazily on first attach like
a dormant one. Between them every engine survives a restart. Four things
hold it together and each is a bug if dropped: `listInfo` hides a record whose id the registry
has (or every live session lists twice), the `session_closed` discard is skipped while
`#closed` (the registry closes runners with the same 'server' reason a DELETE gives, so a
graceful shutdown would forget exactly what it was preserving), waking one feeds its config
back through `buildRunnerConfig` rather than using it as-is - `env` is never persisted, so the
profile's `CLAUDE_CONFIG_DIR` pin has to be re-derived, and `instructions` is not persisted either,
so the host re-derives it from the `meta` the record does keep, under the id the record keeps too - and a **`live` record (`LiveSessionRecord`) is refreshed in
place on wake, never consumed**. That last one is a correctness difference: consuming it opens a window from the attach to the next turn in which
the session exists nowhere durable, so someone who opens a session, reads it and types nothing
loses it to a redeploy with no error and no trace. The write is also deliberately **not**
synchronous in the listener - `turn_result` is emitted before the turn's `finally` clears the
abort controller, so a direct `snapshot()` would see a turn in flight and refuse every time,
silently; `#queue`'s microtask hop is what puts it after. Imports no model
SDK - a provider profile is built by the host's `createEngineRunner` hook; claude and codex
profiles go through core's adapters. A Claude profile pins
`CLAUDE_CONFIG_DIR` *except* when that would be a no-op - setting it at all moves the CLI off the
macOS Keychain, so pinning the default dir breaks a working login (`docs/GOTCHAS.md`). A codex
profile's `codexHome` pin has no such trap (the auth store is chosen by config *inside* the
home) and is applied by the runner, not `buildRunnerConfig`, because codex replaces the child
env wholesale. `checkCredentials` probes each profile at launch and on a ~60s TTL, and the
verdicts serve `GET /profiles` as `available`/`unavailableReason` - display-only by design,
because a stale probe must not become an outage; `requireAvailableProfile` is the opposite
trade for a deployment with an *end user* in front of it (503 on create with the probe's
reason, and only on a definite `false` - unprobed stays allowed). `createProviderRunner(ctx,
opts)` is the 80% case of `createEngineRunner`: it forwards `restore`, adopts `id`, seeds the
VFS only when not restoring, and disposes via `onClose` - the four obligations that are
invisible in the hook's types and fail only at runtime. Its `executor` is **required**
(a `ToolExecutor`, or a **per-call function** `(call) => ToolExecutor`):
defaulting it would make `@jitl/quickjs-*` a server dependency and would silently answer an
architectural question the embedder should be asked. The per-call form lets one session route
`eval_script` to the in-process sandbox while a custom tool runs on the host's own backend.
`shouldApprove` gates tool dispatch behind user approval: the runner emits
`permission_requested` and waits for `resolvePermission`. Bypass modes skip it.

**`onDiagnostic(error, where)`** receives the errors the gateway swallows because nobody is waiting on
them: a stale-usage refresh, a `/queue/ws` stats frame, the shell flush at close, a credential probe
that threw, and (unless `notifications.onError` is set) a throwing `onNotification` or a webhook
that failed every attempt. Silent by default; it never changes control flow.

`createEngineRunner` may be async - assembly that has to await (a per-session MCP connect, a
credential lookup) belongs there with `onClose` as the disposer, and a rejection fails the create:
the session POST answers 500 with the message, a job goes straight to `failed`.

`shell: { enabled?, timeoutMs?, artifactDir?, artifactMaxBytes?, artifactTtlMs?,
maxRunningPerSession?, agentWrite? }` (default off, no wall clock, agent read-only) is the **only
place this package spawns a shell** (`services/process-tree.ts` runs `ps` synchronously at kill time to find a shell's
descendants, and nothing else) - everything else that runs a process belongs to an engine. It
backs `$` shell mode:
`services/shells.ts` is the shell registry (split across `shell-*.ts` beside it; the map is in
`docs/GOTCHAS.md` § Shell sessions), and every `$` is a PTY (`@lydell/node-pty`, an optional
dependency) in the session's cwd with a tracked `ShellInfo` record, an on-disk artifact under
`artifactDir` and a `LocalShellSource` handed to `runner.queueLocalCommand`, which draws and redraws
one transcript row. Records reconcile by generation on boot, never by pid. `routes/shells.ts` serves
`GET shells`, `GET shells/:shellId`, `GET shells/:shellId/output?view=text|raw&tail=` and
`POST shells/:shellId/kill`. Operator-only, off by default, and outside the permission flow entirely
- the invariants are in `docs/GOTCHAS.md` § Shell sessions and you should read them before touching
it. `attachClient` takes an `AttachAccess { operator }` computed at upgrade time rather than
re-authenticating, and re-checks the gate on every `shell_command`.

`routes/ws.ts` carries the drill-in arms beside `shell_command` - `shell_attach`, `shell_input`,
`shell_resize`, `shell_detach` - and answers on the three ephemeral frames (`shell_attached`,
`shell_output`, `shell_detached`) that are never logged or replayed. Per-socket state is
`Client { send, open, buffered, shells: Map<shellId, detach> }`, deliberately not the old
`Connection` type and deliberately carrying no reference to the raw `ws`: a handler that can reach
the socket can write past `send`'s OPEN guard, and every arm here needs `buffered()` rather than the
socket itself. `permittedShells` is the one gate for `shell_command`, `shell_attach`, `shell_input`
and `shell_resize`. `shell_detach` is ungated on purpose: it runs an entry from this socket's own
table and nothing else, so a non-permitted socket has no entry to run and gets neither an effect nor
an oracle for whether the shell exists.


`services/peers.ts` is the server's `PeerDirectory`: visibility by `scopeMatches` with the
sender's scope as principal, `list` over the registry plus dormant records, `peek` off a live
runner's log (never a wake), `send` through `parking.ensureLive` then `runner.sendMessage(text,
undefined, { origin })`, with a per-pair rate limit and a size cap.
`reset` (`peers_reset`) checks `peerOps(...).reset` and the
keep-for-human refusals, then schedules on `ContextResetService.requestMember` (the `resets` dep)
and hands the prompt over as a peer message once the cut ran. Supervisors (`agentSupervisors`, by
agent id on both sides, config only) widen `opsBetween` server-side, never `peerOps`: a supervisor
gets every op on a listed lead and on a member whose `lead` id is listed and still a live local agent, sees pending approval ids
in `peek` (`approvals`), resets either through the same `requestMember` (reason `reset by supervisor
<S>`), and owns `interrupt` (preflights the reason's delivery, then the runner's `interruptDenying`, then
delivers the reason as a peer message; provider targets refused) and `deny` (`resolvePermission`
with a literal `deny`). The factory stamps `peerSupervisor` (by `agentId`) for the supervisor's own
tools; every supervised list, peek, send, reset, interrupt and deny logs one line without its text. On by default; `peers: { enabled: false }` removes the tools
from every session. `createSessionFactory` stamps `peers` into the config in `buildRunner`, the
one chokepoint, so live and dormant rebuilds get it too, and `session-store.ts` strips it from
records. Invariants in `docs/GOTCHAS.md` §Peer messaging.

`services/shell-directory.ts` (re-exported from `shells.ts`) builds the server's `ShellDirectory` (`createShellDirectory(registry, {
runnerFor })`), reading the artifact's text view and slicing the trailing lines, so raw bytes never
reach a model. The registry's maps are already keyed by session, so scope is structural rather than
a check. Its `run` spawns through the same `registry.spawn` with `owner: 'agent'` and queues the
same transcript row through the live runner; `write` encodes named keys against the headless
screen's cursor-key mode and marks the byte offset so a `waitFor` after the keystrokes matches only
what came after; `kill` goes through the same tree kill. `createSessionFactory` stamps `shells` in
`buildRunner` only when the gateway has `shell.enabled` **and** the engine is `hostCwd`; the
provider engine therefore never gets the tools. `shellAgentWrite` is stamped beside it only when
`shell.agentWrite` is not `read-only` **and** the record's `createdByOperator` (written by
`buildRunnerConfig` from the principal `POST /sessions` passes beside the request; a job has none) is
true. `lib/provider-runner.ts`
supplies the `shouldApprove` default (`shellToolNeedsCard`). `registry.setAgentWrite` is the grant:
running user shells only, persisted, listeners fired so the row redraws; `settle` clears it.
`POST /sessions/:id/shells/:shellId/agent-write { enabled }` is the operator's grant and revoke.
`registry.setKeepAwake` and `POST .../keep-awake { enabled }` are the same shape for `ShellInfo.keepAwake`
on any owner's shell (enabling only while it runs, no agent write tools needed); a `$` starts without
it, an agent's `run` sets it from `ShellRunOptions.keepAwake`, and `settle` and a restart's hydrate
clear it. Invariants in
`docs/GOTCHAS.md` §Shell sessions.

`POST /sessions/:id/tasks[/:toolUseId]/background` and the WS `background_task` frame route to `Runner.backgroundTask` (501 when the engine has none, 404 when nothing matched), beside stop-task.

## `packages/client`

Use `WorkerDeckClient.answerQuestion(sessionId, id, answer)` over REST or `SessionHandle.answerQuestion(id, answer)` over the socket.

`setPersonPicture(data)` and `clearPersonPicture()` use the current identity. `personPictures({ authors, keys })`
resolves only the requested author keys and opaque person keys. Pass a returned reference to
`readPersonPicture(ref)` for an authenticated Blob. A stale revision returns 404.

REST + WS client on platform `fetch`/`WebSocket`; zero runtime deps. Owns
the WS frame surface, so new frames need `SessionHandle` methods/events here. **Prompts are acked** (`user_message.clientId`, `ack` frame; every protocol 2 gateway acks): `send` stamps
a `clientId` (a per-handle random nonce plus a counter) and keeps the prompt until the gateway's `ack`; a drop
before the ack resends it on the next socket, ahead of anything queued while down, and the gateway runs a repeated
id once (`services/prompt-acks.ts`, bounded, per session). The ack is its own frame rather than an echo on the `user_message`
event because a replay skips events below a `conversation_reset` and codex's `/clear` emits no echo, so an echo
would leave those prompts unacked forever; a refused prompt is acked too, after its `protocol_error`. Other
commands keep send-success semantics. The Rust connection (`crates/core/src/controller/session.rs`) keeps the same
rule, pinned by `pnpm fixtures:frames`. `connectionChange(false)` fires only for a socket that opened, and `everConnected` stays
false until one has, which is how react tells `connecting`/`unreachable` (never reached the gateway) from
`reconnecting`/`offline`. `reconnectNow` only skips the backoff wait: during a handshake it resets the ladder and
reports attempt 0, never opening a second socket. `closeSession` sends `close` and detaches at once, which loses
nothing because a WebSocket sends queued frames before its close handshake; the gateway runs a `close` behind the
prompts sent before it. Goals: `setGoal(id, { text, tokenBudget? }, conversation?)`, `clearGoal(id, conversation?)`, `pauseGoal(id, paused, conversation?)` (REST, a 202 answers `pending`; `conversation` overrides the cached generation header)
and the matching `SessionHandle` frame senders. A refused REST
call throws `WorkerDeckError` (an `Error` subclass carrying `status`), which is what lets a
caller tell "this server has no such route" (404 - stop asking) from "that file was too big".
`AttachOptions.truncateResults` + `client.toolResult(...)` are the client half of the truncating
replay, and the default is off **on purpose and permanently**: only the unit that renders may ask
for heads, since a caller that cannot fetch them back would present one as the whole result.
The sizing evidence behind the two replay-slimming flags is worth keeping, because it says which
one to reach for: `truncateResults` was designed against a projected 68% cut and measured
**0.3%** on a real session - the projection had counted base64 as text. `imageRefs` is where the
bytes actually are: across 214 local sessions **91% of all tool-result payload is base64 no
client renders** (489 MB against 44 MB of text, two thirds of it `Read` looking at a PNG), and
one session's attach fell from 4,550 KB to 771 KB with no image in it. It is its own flag rather
than a widening of `truncateResults` because "additive on this protocol" then rests on a client that
never asked being unable to receive one *by construction*, not by release archaeology.
`buildWsUrl` and `openSocket` take the socket's asks as one `SessionSocketOptions` object (`truncateResults`,
`imageRefs`, `slim`, `batch`, `conversation`; positional until 2026-12-17). A custom builder that drops one merely
gets the unfiltered or unbatched replay, which is safe because every client keys its rendering off the server's own
marker and never off what it asked for.
The three blob-returning methods - `readProducedFile`, `toolResultImage`, `projectIcon` - all
**fetch bytes rather than hand back a URL**, and that is the whole reason each exists. A gateway
URL in an `<img src>` carries a credential in exactly one of this project's four clients (the
dashboard, same-origin, where the cookie rides along); everywhere else - an added cross-origin
gateway on a Bearer header, iOS, and above all a VS Code webview, which has **no external
`connect-src` at all** and so cannot point at a gateway even in principle - the URL is
unauthenticated and the picture is a broken icon. Fetched, then handed to `URL.createObjectURL`.
Cache an icon by `ProjectIcon.image.hash`, never by session - that is what the hash is on the
wire for.
`WorkerDeckClient.identityKey` (base URL plus auth headers, order-insensitive) is for
client-side caches that must survive the client *instance* being rebuilt - a `useMemo` recreating
it when a view switches gateways - without ever sharing an entry across gateways (a session id is
unique only within one) or across credentials. Auth riding outside `headers` (a same-origin
cookie, a host-side fetch shim) is chosen per origin in every such host, so the base URL still
separates principals; an embedder whose principal varies some other way on one base URL must not
key anything on it.
It also owns `apiUrl`/`isLoopbackHost` (`src/host-url.ts`) and `hostAuth` (`src/host-auth.ts`),
and they sit together for one reason: every host that lets someone type a gateway address **and**
a key has to normalize and present both identically, or the same gateway works in one client and
not another (and the same gateway saved twice is two gateways). `isLoopbackHost` decides from the
URL, **never by probing paths for existence** - two checkouts of the same repo would lie - and in
a remote development window the caller runs on the remote box, so "loopback" correctly means
*that* machine and its paths are real files there. It is a *sufficient* test, not a complete one:
a gateway on this machine reached by a LAN or tailnet name fails it, which is what `client.meta()`
and the gateway's `machineId` are for (`docs/CLIENTS.md` § the extension's file links). `host-url.ts` was extracted because two copies
already existed (iOS `Host.apiURL`, the extension's port) and a third was coming.

The `headers` option on `WorkerDeckClient` applies only to REST. Even in Node, the client passes just a URL to
the WebSocket constructor. On a keyed gateway, REST can succeed while the session socket never
opens. Use `hostAuth` with the same API base ending in `/v1` for both transports. This Node example reads the key from the environment.

```ts
import { WorkerDeckClient, hostAuth } from '@workerdeck/client'

const baseUrl = 'http://127.0.0.1:8787/v1'
const key = process.env.WORKERDECK_AUTH_KEY ?? ''
const client = new WorkerDeckClient({ baseUrl, ...hostAuth({ baseUrl, key }) })
```

`hostAuth` sets the REST bearer header and adds `key` to session and queue socket URLs.
Keep these URLs out of logs. An empty key leaves both transports unchanged.
The `buildWsUrl` returned by `hostAuth` builds the query through the same
`sessionWsUrl` (`src/ws-url.ts`) that `openSocket` uses and only appends the key: it once dropped
`truncateResults` and `imageRefs`, so every keyed gateway the dashboard added replayed in full.
Protocol 2 calls: `newConversation(id,
{ expectedGeneration, prompt?, target? })` (the cut), `discardAndCut(id, { expectedGeneration, inputRevision,
prompt? })` after `unconfirmedInputOf(error)` read a refusal (`WorkerDeckError` keeps `code` and the JSON `body`),
`retryConversationStart`, `settlePendingPrompt`,
`conversations(id)` and `conversationHistory(id, n)`, `eraseConversation(id, n)`, `updateSessionSettings(id, config)`; `attach(id, { conversation: n })` opens a past
conversation's read-only socket and never moves the client's conversation token (`buildWsUrl` gets it as a 5th
argument, which `hostAuth` forwards).
**The conversation token** is the client's: `noteConversation` records the n every session answer
and every `attached` hello names, and each ordinary mutating REST call sends it as
`x-workerdeck-generation`; the conversation calls (`newConversation`, `discardAndCut`,
`retryConversationStart`, `settlePendingPrompt`) take it as the explicit `expectedGeneration` they put in
the body, and `eraseConversation` names n in the path.
`SessionHandle` stamps `generation` on a command when it is created and never rewrites it, so a
command queued across a cut is refused by the gateway rather than run on n+1; a frame with no token
waits in the outbox until the socket's `attached` names one. The client does not act on
`conversation_started`: the close (4011) reconnects like any other and the next hello carries n+1.
The conversation lifecycle is session-level only: `/agents` carries identity and team operations,
and `POST /agents` refuses any field outside `CreateAgentRequest` (400 `unsupported field: ...`).
`runTeamMove` (`src/team-move.ts`) is the one drop-to-join for every host. It throws only before
its first change (an unnamed mover, or a lead on another configured gateway that has no mesh identity, are refused there).
A lead on another gateway is always joined through the **mover's** gateway as `gatewayId:agentId`: a host that already
knows the id (`teamMoveLead`) passes the mover's `hostId` for the lead, and one that passes the lead's own `hostId` has
`runTeamMove` read that gateway's `meta().gatewayId` first. Whether the two are paired and the link is up is the mover's
gateway's call, and its refusal comes back as a plain `no`. After that it returns a `TeamMoveOutcome`: `committed`
(`yes`, `no`, or `unknown` when the mover's own gateway never answered and may still have committed) and the siblings
whose `order` failed. A **504 is a `no`**: it is the mover's gateway saying the paired gateway never answered the join,
which it has already withdrawn (`leave`, best effort), so the gateway's one sentence is the whole message.
`teamMoveMessage` is the sentence both hosts show.
## `packages/react`

`useClaudeSession` exposes `answerQuestion`. The transcript reducer replaces `state.questions` on each open set and clears it at zero.

**Attach timing** (`lib/attach-timing.ts`): `useClaudeSession` measures an attach (open, attached, reveal ms, frames
and decoded characters from `SessionHandle.received`) only while a `subscribeAttachTiming` listener exists, so it
costs nothing by default. `enableAttachTimingLog()` logs each one and keeps the last 100 in
`globalThis.wdAttachTimings`; the dashboard turns it on with `?attachTiming` or localStorage
`workerdeck:attach-timing=1`, VS Code with `workerdeck.debug.attachTiming`. Characters are pre-deflate.
`seeded` means the attach started after a cached transcript's last seq; `seededFrom` says whether that copy came
from the in-memory LRU or the persistent store, and `storeWaitMs` how long the store took to answer.

**Persistent transcript cache** (`lib/transcript-cache.ts`, `lib/indexeddb-transcript-store.ts`). Behind the
5-entry in-memory LRU sits an optional `TranscriptStore` (`read`/`write`/`remove`/`clear`, strings only), installed
once per page with `setTranscriptStore(store, build)`. The dashboard uses `createIndexedDbTranscriptStore()`
(database `workerdeck-transcripts`); VS Code uses files in the extension's global storage, reached through the
bridge (`docs/CLIENTS.md` § `apps/vscode`). Without a store nothing changes. The rules:

- An attach that holds nothing (a memory miss) asks the store first and waits at most `PERSISTED_READ_WAIT_MS`
  (300 ms). A hit is seeded and attached with `afterSeq`; a miss, an error or a late answer attaches cold, and a
  late answer is dropped. This is the one place an attach waits on anything before opening its socket.
- An entry is the JSON envelope `{ build, key, savedAt, state }`. `build` is the client bundle's stamp (the
  apps' Vite `define` `WD_BUILD`, version plus build time): `TranscriptState`'s shape is only stable within a
  build, so an entry another build wrote is deleted unread. A key mismatch (a hash collision on disk) also misses.
- Writes: `PERSIST_SETTLE_MS` (1 s) after the socket is live and the replay is in, then every `PERSIST_INTERVAL_MS`
  (15 s) while `lastSeq` moved, on detach (with the memory write), and on `pagehide` or the page going hidden. The
  early write is the one that counts: a reload or a closed VS Code tab tears the page down without React cleanup,
  and an IndexedDB write started from `pagehide` rarely lands before the page is gone (measured: with only the
  timer and `pagehide`, a reload after a short visit never found an entry). A state is only written for the session it belongs to (`session.id`), and
  never while `staleAttach` has it marked for a resync.
- Bounds: `PERSISTED_TRANSCRIPTS` (16) entries, oldest write evicted first, like the native disk cache; an entry
  over `PERSISTED_MAX_CHARS` (8 MB of JSON) is removed instead of written.
- Invalidation needs nothing new: `staleAttach` (rebuilt log, new epoch, other `createdAt`) deletes the key from
  both layers, and a `/clear` arrives as a `conversation_reset` in the `afterSeq` replay.

**Queued messages.** A `user_message` echo with `queued: true` (sent behind a running turn) draws a user item with
`queued: true` until an `input_consumed { uuids }` names its uuid; `queuedMessages(state)` lists the held ones. Both
events replay unchanged (no coalesce key), so an attach mid-hold rebuilds the same state. Only the provider engine
marks sends so far: it queues a send while a turn streams or tool calls are outstanding, names them when the next turn's
request is built, keeps them across snapshot and restore (`queuedInput`) and drops them on a clear. Claude and Codex echo
plain sends; the native core ignores both fields.

headless: `useClaudeSession`, the pure transcript reducer
(`src/lib/transcript.ts`, framework-free, unit-tested - keep rendering out). Three reducer rules
are not readable off the types. **Streaming is per agent, not per session**: the in-flight ids
are `streaming` / `streaming-thinking` on the main thread and `streaming:<parentToolUseId>` /
`streaming-thinking:<parentToolUseId>` inside a subagent, because a forwarded subagent streams
*concurrently* with its parent - under one id three parallel Tasks weld into a single row and the
first `assistant_message` to land wipes them all, including ones still being written. And
`turn_result` finalizes **every** agent's in-flight stream under stable ids
(`text-<seq>[-<parent>]` / `thinking-<seq>[-<parent>]`): an interrupted or failed turn never
sends the superseding `assistant_message`, so a leftover streaming item would be wiped by the
next turn's message and glued onto by the next turn's deltas, and a leftover
`streaming:<id>` would be adopted by the next `Task` reusing that id. The stable id carries the
agent because two agents finalizing on one `turn_result` would otherwise collide - upsert keys by
id. The third is the **tool-call status machine**. `status` runs `running` (the model called it,
nothing reported) → `pending` on `execution_dispatched` (dispatched to an executor) → `settled` on `execution_result` or a non-error `tool_result`, and `failed`
on `execution_failed` or an error one. Surfaces derive their UI from `status`, never from `result`
being present: a pending call has no result yet and is not the same thing as a running
one. The execution events are keyed by `executionId`, which **equals the `tool_use` id for calls
the model made**, and an event for an unknown id is ignored rather than fabricating an item - the
`tool_use` that explains it may simply not have arrived, or may belong to another session. Native
mirror: `crates/core/src/transcript.rs`.
A person's **slash command** arrives as a user message wrapped in
`<command-message>/<command-name>/<command-args>` markup; the reducer renders the typed command
line and never the wrapper, and it must not be suppressed here *or* in the runner - hiding it
erases the turn's cause, and protocol's `transcriptActivity` counts a non-synthetic user message
as one row, so suppression would silently disagree with the unread count. CLI-side local command
output arrives as user text in `<local-command-stdout|stderr>` tags and renders as an info/error
notice - and that check sits **ahead** of the `!event.synthetic` guard, not inside it, because a
`$` shell run is emitted synthetic so it scores zero activity and zero prose while still being the
one synthetic message a person is meant to see. On resume the SDK returns the deferred shell flush
and the next user message as a *single* message that `isSyntheticUserText` marks synthetic whole,
so a text block starting `<local-command-caveat>` is split into per-element notices (`<uuid>#<i>`)
and the sibling text block still draws as the user's row. Also the two halves of
**opening a session without flicker** (the ask was "no travel, no flash, no visible DOM
append", and scroll position was never the problem - the attach replays hundreds of rows in
bursts and you watch them stream past a correctly-pinned viewport): `replaying`, a hold on the
exact signal that `AttachedFrame` arrives *before* the replayed events and names the seq they
end on - never a quiet-window heuristic, which is what the deleted `useSettled` was - bounded
by a backstop because a blank panel forever beats no fix at all; and `src/lib/transcript-cache.ts`,
a bounded LRU of `TranscriptState` keyed by *(gateway identity, session id)* so a switch-back
attaches with `afterSeq` and replays only the gap. The bound is `MAX_ENTRIES = 5` and the
asymmetry is deliberate: five covers the working set (an operator alternating between the handful
of sessions running at once) while keeping the pathological case - five perf-fixture transcripts
of ~4k items each - in the tens of megabytes, a few times what one mounted panel already holds.
Too small degrades to a replay on switch-back; too large is memory held forever in a webview.
Eviction is least-recently-**stored**, which needs no read-side bookkeeping because every detach
stores, so store recency *is* viewing recency. That cache's whole risk is `staleAttach`: a
seq from a *different* log (a dormant rebuild starts at 0) delivers **nothing**, leaving stale
rows standing with no error - which was already reachable on a plain reconnect after a restart,
so the check fixes more than it costs. The two halves of **on-demand tool results** (`result.truncated`/`totalChars`/`sourceSeq`, set
only when the replay cut something, so every other item stays byte-identical - which matters on
iOS, where `ToolCallItem` is `Equatable` and half the plan-cache key; and `hydrateToolResult`,
which puts the fetched text into **transcript state** rather than row-local state, so the copy
button copies the whole thing, the cache retains it, and no later event can re-truncate it -
clearing the markers, so a hydrated result is indistinguishable from one never cut and every
renderer needs one branch, not two). `loadFullResult` on the hook is the press's other end, and
the *only* place the truncation opt-in is issued. The recap counters
behind catch-up (`src/lib/recap.ts`: `summarizeSince` + `recapLine` - **counted, never written**;
a prose recap would spend a turn on a summary nobody asked for, and would be worst in the
case that matters most, a session that failed unattended), the composer's two
companions (`useAttachments` - staging + upload, filtered by the capability record;
`useHostFileSearch` - `@file` search rooted at the session cwd, self-disabling on a 404), the
workspace's headless half (`useHostFileTree` + the pure `flattenHostTree`; `useOpenFiles` + the
pure `openFilesReducer`, which keeps `content` (disk) and `draft` (edits) apart and carries each
tab's `hash`, because `/fs/write` is conditional *always* - a 409 is a **choice** to offer
(reload / keep mine / dismiss), never a message, and nothing but `revert` and an explicit reload
may discard a draft; `useHostFileRoots` for `canWrite`, which is a *separate* server opt-in from
reading and defaults off; `useHostSearch`, content search with the
transport injected as `run` and `rootKey` naming the folder (a changed key drops the results, a path alone is not unique
across gateways); `useSessionInfo`, one REST record - never a second `useClaudeSession`,
see the bridge rule below; `useProjectIcons`, project icon bytes as object URLs keyed by the
icon's own **content hash** - module-scope and cached for the life of the page, because a hash
names its bytes: an entry can never go stale (an edited icon arrives as a new key), twelve rows of
one repo cost one request, and two gateways serving the same repo cost one between them. Failures
are cached too, the route's 404 being the uniform "no icon" that would otherwise be re-asked every
poll; object URLs are never revoked, which is the same decision stated twice - they *are* the
cache. The VS Code extension keeps its own copy of this three-set structure
(`src/project-icons.ts`) and cannot share this one: its webview has no external `connect-src`, so
its bytes arrive as data URLs pushed from the extension host - one design, two implementations,
for a reason that lives in the transport. `useProfileUsage`, the plan's windows as the *gateway* knows them,
a **poll** because nothing pushes them - a session's own `rate_limit` readings land only at a
turn's edges, so an idle session's meters age silently and a sibling session's spend never
reaches them at all), the
other pure helpers that both clients must agree on (`rateLimitWindows`, `scanPromptTokens` -
mirrored by the Rust core's `vm::composer_tokens`), and `TranscriptState.capabilities` is
always populated, and is what every surface renders from (see `docs/GOTCHAS.md`).

`useClaudeSession`'s result object changes on every event, but its **actions never do**: `send`,
`approve`, `deny`, `interrupt`, `clearContext`, `runShell`, `setPermissionMode`, `setModel` and
`closeSession` are created once and route through the live handle, so a consumer can key memos on
them without re-running per streamed token (that is what used to rebuild the panel's `/` list and
fire `onVitals` on every delta). A shell row is marked `missing` **only on a 404** from the
gateway: a network error or a 5xx leaves the row as it was, and `verifyShell` forgets a failed
attempt so the next render may ask again, while a success or a 404 is recorded once per shell id.
The stream-delta path finds its in-flight row by scanning from the tail, where it always is.

`useAsync(load, deps, { enabled, pollMs })` is the one load-with-cancel every REST reader rides
(`useSessionInfo`, the session info panel's files, `useMcpPanel`, the dashboard's profile page):
a change of `deps` drops the previous answer, while `enabled` turning on, a poll and `reload` keep it
until the next one lands, and an answer a newer request superseded is dropped by generation rather
than by a per-effect `cancelled` flag. `setData` is there for a mutation that returns the new record.

`useBookmarks(sessionKey)` is the one bookmark store for every web-technology host: item ids per
session under `workerdeck.bookmarks.v1` (`BOOKMARKS_STORAGE_KEY`), with the key's format the
host's own (`<hostId>:<sessionId>` on the dashboard, `<baseUrl>#<sessionId>` in the extension's
webview, which is its own origin). Three things a naive copy gets wrong, which is why the two
copies it replaced were merged here: **a toggle is read-modify-write against storage as it
stands**, not against a snapshot taken at mount, and a `storage` event re-reads it, so two tabs
never clobber each other; storage that throws (a webview can run with it denied) degrades to an
in-memory map rather than to no bookmarks; and an unbookmarked session gets one frozen empty
array, while a write to one session leaves every other session's array identity alone.

Four `openFilesReducer` rules are the ones a naive tab strip gets wrong, and each is a bug someone
hit. **Opening an already-open path never re-reads it** - it focuses the tab; re-reading silently
discards that tab's unsaved edits on a double click. **Closing the focused tab focuses its
right-hand neighbour**, falling back to the left when it was last; focusing "the first tab" instead
is what makes closing several in a row jump the reader around. **A successful save is applied
against the text that was sent**, never against the tab's current text - typing during a save is
normal, and treating the write's completion as "this tab is now clean" drops those keystrokes. And
**nothing discards edits implicitly**: `revert` and `loaded` are the only two actions that clear a
draft, both at someone's direct request. The conditional write exists so a browser edit cannot
clobber the agent mid-run; this holds the same line in the other direction. Late results are
addressed by path and dropped if the tab is gone, so a slow read of a closed file cannot resurrect
it.

`useHostFileTree` caches listings per directory and keeps them across a collapse, so reopening a
folder is instant and does not re-ask. That staleness is deliberate and bounded: `refresh` exists,
and knowing *when* to call it is the next problem - the agent is editing this same tree - not
something a tree can guess. `useOpenFiles` fires its reads from an effect keyed on "which tabs are
still loading" rather than on `open` itself, which is what keeps the reducer pure and stops a tab
that was opened, closed and reopened from carrying a stale in-flight request.

`useShellTerminal(handle, shellId, { onData, onEnded, onAttached })` is the drill-in half of shell
mode: `attach`/`write`/`resize`/`detach` over the handle's shell frames, re-attaching itself across a
reconnect and detaching on unmount so no caller has to remember to. **PTY bytes go through the
`onData` ref callback and never through React state** - a `npm run dev` writing a line per frame
would otherwise re-render the transcript at the shell's output rate. Only `status`, the `ShellInfo`
record and the detach reason are state, and the invariants around the three frames are in
`docs/GOTCHAS.md` § Shell sessions.

- **Conversations.** A cut keeps the id, the old socket gets
  `conversation_started` and close 4011, and the reattach lands on n+1 (a new epoch, so `staleAttach` resyncs).
  `useClaudeSession` takes a bare id (the current conversation) or a protocol `SessionAddress`; one with
  `conversation` attaches that past conversation read-only and caches it under `addressKey`, apart from the
  current one. Drafts and staged files are keyed by the id, so they stay put across a cut. `usePastView(client,
  address, info)` builds the past conversation's banner (protocol `pastView`) from `GET .../conversations`:
  no current conversation there reads as deleted. `conversationReadOnly(readOnly, address)` is true for any past one.
  The reducer keeps its `conversation_reset` case: a standalone runner (no gateway) still clears in place.

## `packages/transcript`

`@workerdeck/transcript` is the stateless render model for agent session transcripts (`src/model.ts`, re-exported from the root entry) plus pure adapters at subpath exports (`@workerdeck/transcript/ai-sdk`, `@workerdeck/transcript/claude-code`). Dependency-free, browser-safe, no React. It is a leaf: it depends on nothing, and `@workerdeck/ui` (`TranscriptView`) depends on it.

Rules you cannot infer from the types:

- **Ids must be stable across renders.** Every `TranscriptItem` carries an `id`. `TranscriptView` preserves row identity per `id` by value (`sameValue`), and the virtualized terminal renderer keys its height cache and expand/collapse state on row identity. Changing an item's `id` between renders forces a redraw and drops disclosure state.
- **Streaming is re-rendering with updated items.** There is no delta stream or reducer in this package: the host hands `TranscriptView` a fresh `Transcript` (`{ items, live?, prompts? }`) on each update with updated `text` and `streaming: true` (on `message` or `reasoning`) or `live` tail text (on `tool`). While the last item is a streaming assistant message or streaming reasoning block, `TranscriptView` hides the `WorkingRow` because the streaming tail already signals activity.
- **`parentId` nests sub-agent work.** `items` is a flat list; an item whose `parentId` matches a `tool` item's `id` is absorbed under that tool row. In `TranscriptView`, `notice`, `turn-end` and `file` have no parent slot in the underlying row model, so `parentId` on those three kinds is ignored.
- **`custom` items are the host escape hatch.** `{ kind: 'custom', id, type, data }` carries host-defined rows without widening the union. `TranscriptView` renders them through `renderCustom[item.type](item)` and allows them to nest via `parentId`; a `custom` item with no matching renderer in `renderCustom` is dropped silently before mapping.
- **Prompts draw only when `onPrompt` is provided.** `Transcript.prompts` carries pending `approval` and `question` prompts answered via `PromptAnswer` (`option`, `answers`, or `dismiss`). `TranscriptView` renders prompts one at a time under the scroll area only when `onPrompt` is passed; without `onPrompt`, prompts are not drawn.
- **Ids are unique across the whole transcript, not per kind.** A tool, a message and a custom item may not share an id. `TranscriptView` survives a repeat (the first keeps it, later ones become `id~2`, `id~3`), but a host should never rely on that: a prompt's `toolId` and a child's `parentId` then resolve by position, not by intent. Replace an item by a new object with the same id; never mutate one in place.
- **Prompt contracts.** An approval has at least one option, and its option ids are unique within it. A question's answers are option labels (free text for an answer the user typed), one array per question in the order of `questions`, an empty array for a question left blank; so labels must be unique within a question. A prompt's id and its option set stay fixed while it is pending: changing them answers a prompt the user did not see.
- **Adapters skip malformed and unknown entries.** Both are pure and dependency-free. `fromUIMessages` skips `step-start`, unknown part types and unknown tool states. Only `tool-*` and `dynamic-tool` become tools. An `approval-requested` tool yields an `awaiting-approval` item and an approval prompt whose `toolId` matches that item's final id. User files and assistant image `file` parts attach to the first text in the message or an empty message of the same role. Attachments normalize bare `image` to `image/*`. Other assistant files remain `file` items.
- **Adapter ids reserve a leading `~`.** A tool keeps its source id unless it starts with `~`, in which case the adapter prepends `~t:`. AI SDK message bases use `~m:<messageId>`, Claude record bases use `~c:<uuid>` or `~l:<zero-based line index>` without a UUID. Both adapters escape `%` and `:` in message ids and UUIDs as `%25` and `%3A`. Repeated bases and tool ids get a prefix of `~2:`, `~3:` and so on in input order. Append `:<zero-based index>` for a part or content block, once more for a steering child. Attachment-only messages append `:files` (AI SDK) or `:images` (Claude). Claude system items use the base alone.
- **Claude result matching spans the input.** `fromClaudeCode` accepts JSONL text or an array of strings or parsed records. It reads identical string inputs once, skips malformed lines, `isMeta: true` text and orphaned results, and pairs the nth `tool_use` with the nth `tool_result` for each raw id regardless of which arrives first. Failed result text goes only in `error`. Images and `toolUseResult.structuredPatch` remain available.
- **Pass Claude Code sub-agent files together in one array.** Claude Code writes sub-agent runs into separate `.jsonl` files (`isSidechain: true` with an `agentId`). Pass the main session file and any sub-agent files together in one array (`fromClaudeCode([mainJsonl, subagentA, subagentB])`) in any order: the adapter resolves each sub-agent's `agentId` against the spawning `Agent`/`Task` tool's `toolUseResult.agentId` (or explicit `parent_tool_use_id` / unambiguous `parentUuid` chains) to stamp `parentId`. When parallel `Agent`/`Task` calls share one assistant record and a sidechain has no `agentId` or explicit parent tool id, `parentId` stays `undefined` rather than guessing.

## `packages/ui`

**Parked questions.** `SessionPanel` keeps `ParkedQuestions` mounted behind a blocking prompt or while minimized.
Key each pack by id and `updatedAt` so a draft survives switching packs but an edit resets it. `packAnswer`
requires an answer or skip per item and stamps the version shown. A right-aligned square amber button (`? N questions`, N counts packs) above
the composer reopens the minimized card. During a blocking prompt it requests reopening once the prompt clears.
The button sits at the right end of the live bar, beside the working indicator. Where no live bar is drawn (`experience`
off, a sub-agent or shell frame) it keeps a row of its own outside the transcript scroller, so the last line stays visible. With an
external status bar, use `vitals.openQuestions` and the panel's `openQuestions()` control. The mounted
`KeyboardSubmission` play test in `ParkedQuestions.stories.tsx` runs only in Storybook. `pnpm test` exercises
the pure helpers in `test/parked-questions.test.ts`.
Both question cards (parked and the blocking AskUserQuestion) scroll their body above a fixed button-only footer
(no key hint line). At a panel width of 900px or more, `use-question-split.tsx` moves the card into a right-hand
column beside the transcript, sized by the shared `Splitter` (420 default, 320 min, 800 cap; width in localStorage).
A split AskUserQuestion lets Tab escape so the separator is reachable, and `focusComposerOnClick` ignores
`[role="separator"]`. Several blocking prompts still share one scroller (open follow-up).

styled layer (Tailwind v4 + `@base-ui/react` + cva): `src/components/ui`
primitives, `src/components/agent` components, `src/components/worktree` (`WorktreeChip` for a linked
worktree only, `WorktreeList`, `WorktreeRollout` over a narrow `WorktreeSource` the client satisfies),
vendored prompt-area composer (MIT, trimmed to chips, triggers and URL decoration; not exported from the barrel). Ships source
styles (`theme.css` + `@source`-scanned classnames; wiring in its README).

`@workerdeck/ui/scoped.css` is the **second** integration, built by `scripts/build-scoped-css.mjs`,
and it exists because `theme.css` assumes an app that hands its whole Tailwind build to WorkerDeck
(the dashboard, `apps/embedded`). A host with its *own* Tailwind v4 design system cannot use it:
`@theme` is global, and both sides map the same utility names (`bg-accent`, `text-code`,
`rounded-md`, `font-sans`, …) to different semantics, so whichever theme loads last silently
restyles the other side - the raw tokens (`--bg`, `--accent`, …) collide too, with opposite
light/dark polarity. So the package compiles its own utilities from its own theme and its own
sources (plus streamdown, whose markdown renderer ships Tailwind-classed markup) and rewrites every
selector to live under `.wd-root`: `:root`/`html`/`body`/`:host` → `.wd-root` (tokens and the
body-level canvas land on the wrapper, nothing global survives); `[data-theme='light'|'dark']`
token blocks → forms that answer the attribute on **any** ancestor (the host's `<html>`), on
`.wd-root` itself (a pinned panel), or on a nested element inside the panel - `mapThemeTokenBlock`
has the cascade math; `*` and bare pseudo selectors (preflight, `:focus-visible`, `svg.lucide`) →
`:is(.wd-root, .wd-root *)…`; everything else takes a `.wd-root ` descendant prefix. **Every
rewrite adds exactly one class of specificity (0,1,0), uniformly** - that is what preserves the
package's internal cascade (preflight < base additions < components < utilities, and unlayered
`terminal.css` over everything layered) bit-for-bit against the standalone build, and it is the
invariant any new selector form has to satisfy. `@keyframes` bodies, `@font-face` and `@property`
are left alone (no element selectors to scope); rules inside `@media`/`@supports`/`@layer` are
visited like any other. One cross-*namespace* hazard survives the scoping and is closed separately:
Tailwind resolves `text-X` in the **colour** namespace when a `--color-X` exists, so a host colour
named like one of our font-size utilities (a host `.text-code { color: … }`) would paint our
`text-code` runs in the host's code-background colour - hence the low-order `color: inherit` guards
prepended to the utilities layer.

Two primitives carry rules of their own. `PortalScope` re-establishes the `.wd-root` styling scope inside a portal:
`@workerdeck/ui/scoped.css` rewrites every rule to live under `.wd-root`, and Base UI popups
(Menu, Dialog, AlertDialog, Select, Tooltip) portal to `document.body`, *outside* the embedder's
wrapper, so without it they render unstyled or host-styled. `display: contents` - inline, so no
stylesheet has to have loaded - makes the element generate no box, leaving positioning,
hit-testing and the popup's own layout untouched while still carrying the class, so tokens
declared on `.wd-root` inherit through it and every `.wd-root <x>` rule matches below it. Dark
mode survives because the dark token block matches `[data-theme='dark']` on **any** ancestor and
`document.body` sits under the host's themed `<html>`; under the classic `theme.css` integration
the class matches nothing and the element is inert, which is why the wrapper is unconditional.
`Empty` takes **at most one action, and never one the view header already offers** - creating a
session and adding a gateway are the native title bar's `+`, exclusively, and those empty states
point at it in words rather than growing a second button doing the same thing two inches lower. A
button here is for the way out of a state the header has no answer to: clearing a filter,
widening a scope. It lives in `ui/` rather than in one client because every panel that can be
empty should be empty the same way - the extension's views and the dashboard's four sidebars are
the same shape of thing. `SessionPanel` is the
whole session surface - transcript, composer (attachments; `/` for commands, client commands and
skills, a skill resolving to a `$name` chip whose serialisation sigil differs from the `/` that
opened the menu, via the prompt-area's per-suggestion `chipOptions` and `ChipSegment.sigil`, with
the default prompt's remainder as editable text after it; `skillPrompt`'s fallback is the bare
`$name`; `@` for files; **`#` for another session it may address** - a pill
whose text is `peerMentionSlug(title, id)` (an untitled remote one falls back to the session half
of its `gateway:session` id), drawn from `usePeerSessions` (`client.listPeers`), which the panel reads itself the way it
reads host-file search, so no host has to wire it, and which the gateway resolves at send into a
`<peer-mentions>` block on the model input alone (`docs/GOTCHAS.md` §Peer messaging); `$` for
shell; `?` for the shortcut list on an empty composer), and the
panels behind its status bar and `⋯` menu (session info, context, plan usage, MCP, project
files) - each gated on the capability record, so one component is correct for every engine.
`panelSurface: 'external'` hands that dialog surface to the embedder: no dialogs, no `⋯`
menu, intents via `onOpenPanel`, live readings via `onVitals` (including `composerCommands`, the
flattened `/` list a native host renders when it cannot run `mergeComposerRows` itself) (what lets external chrome
render context/usage without a second attach). `onVitals` fires only when a field of the record actually changes (a shallow compare
against the last one sent), so a streamed token, which changes none of them, never reaches the
host. `statusSurface: 'external'` is the *separate* opt-out for the bar itself, for an
embedder whose chrome already has a status line (VS Code's window bar); it carries the `⋯`
menu's only home, so combining it with `panelSurface: 'internal'` needs a **function**
`header` to take the menu. `controlsSurface: 'external'` is the third: model and permission mode leave the composer
(which then collapses to a single growing line, attach/send beside the field) for the
embedder's chrome - the *options* ride `SessionVitals` (`models`, `permissionModes`, already
filtered by the capability record and the bypass grant) and the setters come back through
`onControls`, because the panel owns the session's one attach and nothing else may open a
second. `'status'` is the same trade for a host that has no chrome to put them in: the pickers
move into the panel's **own** status bar, at the end of the readings cluster (status → context
→ usage → model → mode) so what you can *change* sits beside the facts it acts on, and the
composer collapses the same way. With `statusSurface: 'external'` there is no bar to hold them,
so that combination falls back to the composer rather than hiding them.
The **fetch-the-rest press** is in `items.tsx`, so the
dashboard, the VS Code webview and `apps/embedded` all have it, and rides
`ToolResultFetchProvider`, a context whose default is a no-op returning `false` - correct for the
playground and any hand-composed row, since nothing truncates a replay nobody asked for. Only
`SessionPanel` supplies a real one, because it owns the session's one attach.
`collapsedResult` takes `totalChars` for the reason the module exists at all: computed from the
head the row would say "+7,600 chars" where the truth is 641,003, and the wrong string is a
different pixel height.
`readOnly` is the fourth and the bluntest: no composer and no approval prompts, for a
surface that is *about* a run rather than in it (the dashboard's job detail, where typing
would be a second operator arriving mid-run). Absent, not disabled - a greyed-out composer
says the session is busy, an absent one says this screen does not drive it - and **not an
authorization boundary**: it removes the affordance, the gateway does the enforcing.
`approvalPrompts` is the fifth, and it is a *registry* rather than a render prop on purpose:
the panel already was a per-tool registry of approval prompts with two private entries
(`AskUserQuestion` → `TerminalQuestionPrompt`, `ExitPlanMode` → the plan arm of `TerminalPermissionPrompt`),
so `Record<toolName, ComponentType<ApprovalPromptProps>>` makes that mechanism public with the
built-ins as its defaults instead of bolting a second dispatch beside it - the same shape
`tool_titles` already has. It is **not** an `approvalSurface: 'external'`:
the three `*Surface` enums hand a region to chrome the host already has, and this need is
*in place*, in the slot the default occupies inside `ApprovalPrompts`. Handing all approvals out
would make a host rebuild placement and re-import the defaults for every tool it does
not own - the default inverted. `ApprovalPromptProps` is deliberately the built-ins' own callback
shapes (`onDeny` keeps `interrupt?`, so a host card can still offer "Deny & stop"), which is
what makes `TerminalPermissionPrompt`/`TerminalShellProposalPrompt` drop-in fallbacks for an input a
registered host declines to draw; `test/approval-prompts.test.ts` holds that assignability, since
a stray required prop on either would break it silently. A registry also has no fallback
sentinel to get wrong: the earlier shape returned `ReactNode | undefined`, where `null`, `false`
and `''` all render nothing while passing `!== undefined`, so the natural
`cond ? <Card/> : null` produced an approval nobody could answer.
**Lead-created agents.** An `agent_create` request (bare or MCP-prefixed) draws
`TerminalAgentCreatePrompt`, dispatched in `ApprovalPrompts` right after the shell proposal and headed by
`permissionPromptModel` (`model.agent`, so the scrubber peek says "Create agent <name>?" too). The parsing lives in
`lib/agent-create.ts`: profile, engine, model and effort on one line, the permission mode in the warning tone for
`bypassPermissions`/`dontAsk`, the cwd, a temporary marker, and the first prompt folded after 12 lines. There is
no edit: the proposal is already resolved server-side, so the card only allows or denies. A `temporary` agent
carries a `temp` chip on `SessionItem`; promoting it ("Keep agent") is a host card action, a
`PATCH /agents/:id { temporary: false }`, gated on `agent.temporary` because `sessionCardActions` has no entry for it.
An `agent_update` request draws `TerminalAgentUpdatePrompt` (parsing in `lib/agent-update.ts`, `model.agentUpdate`):
the target, one before and after row per engine setting (a missing side reads as its default, a mode that never
asks in the warning tone), an "also" line for the rename, avatar and keep riding the call, and Allow and Deny only.
The two themes draw the same prompts from **one model each**, never two copies of the rules:
`permissionPromptModel` (`lib/permission-prompt.ts`) owns the heading, the question line, the
description and the three choices (a button label for the card, an option sentence for the
terminal), and `useQuestionAnswers` (`lib/question-answers.ts`) owns selection, the answer
string and submit readiness. The heading is the SDK's `title` first, the full prompt sentence it
documents as the primary text, then `displayName`; the terminal's question line is therefore the
generic `Do you want to proceed?` rather than a second copy of the title. A **single-select answer
cannot be un-picked**: it is a radio, choosing again keeps it, and choosing `Other…` replaces the
option rather than joining it (the terminal advances on choice, so an un-pick there would have sent
an empty answer). The native apps take both rules from the Rust core (`vm::prompt`).
`reveal={{ toolUseId, nonce }}` is the seam a *list* needs: sub-agent work is nested inside the
`Task` row that spawned it, so "open that sub-agent" can only mean "take me to its row". A prop
rather than a ref (the shape `jumpToRecapRef` uses) because the asker is outside the webview and
the request travels as data; **nonce-keyed**, because asking twice for the same agent is two
requests and an identical prop is a no-op; and resolved through `rowIndexForItem`, which is what
makes a nested child's id land on the folded row that absorbed it rather than on a position.
The **terminal theme** (`src/components/terminal/`, geometry
and palette in `src/styles/terminal.css`) is the only transcript renderer: it
draws every row itself and nothing under `components/agent/` asks which variant it is in, because
there is none. Two rules hold the whole thing
up - horizontal measures are `ch` (one cell) and vertical measures are whole multiples of
`--term-line`, both of which must be whole pixels - and everything is built from three
primitives: `Row` (gutter cell + body cell, which is what gives every wrap its hanging indent),
`Blank` (one empty line, the theme's only spacing) and `Band` (a full-bleed wash). Markdown goes
through Streamdown with a **component map** rather than the sixty `!important` overrides the
retired `lines` variant needed. A markdown link whose target is a **file** (`./SPEC.md`,
`docs/AUTH.md#L12`, `/Users/me/src/main.ts:42`, `file://…`) is not an anchor: a scheme-less href
resolves against the host page, so it led nowhere. `parseFileLink` classifies it against the
session's `cwd` and, when a `FileLinkProvider` is wired (`SessionPanel.onOpenFile`, which
`SessionWorkspace` defaults to its own editor and the VS Code webview posts as `wd-open-path`), it
renders as a button that opens the file. Without a provider it stays an anchor, so no existing
embedding changes. It is the same resolution rule `use-path-links.ts` applies to bare paths under
Cmd/Ctrl, and deliberately one function, not two.
`TerminalDiff` renders protocol's `FilePatch` with the engine's own line numbers (and
without a number column when the hunks start at 0 - an approval, where the edit has not
happened), and the prompts are the CLI's: one question at a time behind a chip strip, ending in
a review step, answerable entirely from the keyboard. A **run of consecutive tool calls folds
into one row** (`terminalBlocks` + `ToolRunRow`, wording in `tool-run.ts`) reading `Ran 6 tools ·
3 roam-code, 2 shell, 1 read` - or `Ran N shell commands` when the run is all shell, which is the
commonest run and was already the sentence people read. The CLI's own
compression: the calls are almost never what you came back to read, and six of them bury the
sentence that is. It was **shell-only**, and the cost of that showed up against a real session -
a run alternating `Bash` with an MCP tool folded into *four* rows, a count for every gap it could
not group, which is worse than not folding. The grouping rule was right and the membership rule
was too narrow.
*Consecutive* is the entire rule - anything the model said between two calls
breaks the run, because that sentence is the reason the second one happened - and the recap
boundary breaks it too, so a count never spans "what you already read"; `parentToolUseId` is the
one addition the wider rule needs, since a subagent's calls are drawn stepped in behind a rule and
must not be counted with a top-level one. A **failure does not break a run** - fragmenting it
around one hides the failure in a longer list rather than surfacing it - but only the run's
**last** call colours it (`runFailed`). A failure the model recovered from two calls later is how
work goes, and reddening the whole run for it paints a normal working session red, spending the
colour that should have been left for the one thing still broken; the last call is the run's
*outcome*, and an outcome is what a collapsed row can honestly claim. **If it is red in the
transcript, it is red on the rail** - one sentence, applied to a fold, and a rule the scrubber
was once exempt from: its question ("is
there anything in here worth navigating to") was held to differ from the row's ("how did this
end"), so it marked *every* failed call at 55%. Measured against a real session the exemption
did not survive - 178 tool calls, 9 failed, **8 of the 9 recovered from inside their own run**,
no failed turn and no session error, so the rail showed nine alarms for a transcript that
reddens one row, and a red mark beside nothing red sends a reader hunting for damage that is not
there. One uniform test replaces it and needs no block lookup, only `rowIndexFor`: a call is its
row's **outcome** when it is top level and no later top-level call shares its row - which is
`runFailed`'s last member for a folded run, the call itself for a lone one, and, because
children are not top level, `taskFailed` for a `Task`, the same rule spelled a third way and
agreeing. That fixed the noise and broke the other half - open a run of eight whose failures are
mid-chain and one is visibly red on its own line with nothing beside it on the rail - so the rule
is now **fold-aware** (`redItemIndices`): collapsed, a run draws one summary line and only its
outcome can be red, so only the outcome marks; **open**, every member is planned through
`planToolCall` and every failed one marks, at its own fraction of the row. A `Task` is the same
shape twice over - its header is `taskFailed` (its **own** result, never a child's) whatever it
does, and a failed child marks only once the *run inside it* is also open, because an open task
still draws its children as a folded run. This is the one rail rule that **reads `expansion`
rather than measuring the book**: a mark's extent and fraction follow from a height, but its
*existence* does not. Beside it, `expanded` is not a mark at all but a **region**: ground painted
*under* the marks, in the **left** lane, **yellow**, over any block you opened, because opening is
something *you* did. It needs none of the mark rules - no fractional `RowPosition`, no merge, no
loudness - because none of them is about a region, and an opened `Task` therefore keeps its green.
**A region never answers the finger**: it spans hundreds of points, so letting it compete in the
nearest-cluster arithmetic jumps the reader to the top of a band instead of the prompt they
pressed. A region is context for what surrounds it, never a destination. Yellow because the
opened rows themselves now carry a yellow wash (`--term-open-wash`, `uiOpenWash`), which is the
theme's **one deliberate reuse of that tone for something other than "waiting on you"**: an open
block is a state the reader put the transcript into, and the rail and the region should say that
in one colour. Kept very low (0.10 dark / 0.25 light) because it washes whole regions - at band
strength an opened run shouts louder than anything inside it. The wash crosses to `packages/ui`;
the rail mark cannot, for the `height.ts` reason below. Nothing is concealed either
way - each failure is still red on its own row, and the recap still counts every one.
**`packages/ui` has the collapsed half only, and cannot have the rest**: its expansion is
component-local `useState` per row, which is exactly what lets `height.ts` need *no expanded
branch* (an unmounted row is collapsed by definition). The capability gap is entailed by **where the state can
live**, not by an implementation choice: web expansion state exists only while a row is mounted, so
an expansion-aware web rail could only ever band the rows *currently on screen* - the one place an
overview rail is useless, since the yellow wash is already visible there. The two clients share the
rule and differ in how much of it they can see - stated here rather than discovered. The same fold, one level up: **a `Task` and everything the subagent
produced is one row** (`blocks.ts`'s `TaskBlock`, `TaskRow`, wording in `tool-run.ts`), reading
`Task(Explore · permission mode parsing) · 7 tools`. A subagent is sixty rows of somebody else's
working and none of it is what you came back to read - the report is the model's next sentence.
It is **grouped by `parentToolUseId`, never by adjacency**, because parallel Tasks interleave in
the stream; that is what broke the old row-model contract, where a row covered a contiguous
`[index, index + len)` and now covers a *membership* - read `rowIndexForItem`'s contract before
touching anything positional, since an absorbed index resolves to its task's row and every jump
(scrubber mark, recap, bookmark) goes through it. That is also why **`RunBlock.indices` is
required, not optional**, as `childIndices`' sibling: a run folded across an absorbed gap has no
`[index, index + len)` coverage, so a member's ordinal cannot be recovered by arithmetic at read
time, and only `pushLeaf` ever builds a `RunBlock`, so there is no partial construction to
tolerate. Walking from the run's start and skipping absorbed indices is sound today, but it
re-proves at read time what the fold already knew at build time - and ports to Swift as a proof
rather than as a rule. **Always collapsed when unmounted** is
load-bearing rather than tidy: `height.ts` sizes the row as one wrapped `taskSummary`, so the
live signal is *in* the collapsed line (the pulse, a climbing count), never an auto-expansion.
A childless Task stays a plain call, and an **orphan child** - parent outside the slice, which is
what a recap boundary and a compaction leave - keeps its own stepped-in row rather than vanishing
into a block above the seam. Two more edges of the absorption rule (a block forms for a top-level
call with ≥1 child in the slice; an item is absorbed iff its parent is such a call) are decided
rather than incidental: a **grandchild** - a nested sidechain, unreachable from today's engines -
renders top-level and stepped in, because an unmapped item must be visible and never gone; and
two top-level calls separated **only** by absorbed items fold together, since once the children
are inside the block the calls are adjacent on screen and the count has to match what the reader
sees. A `Task` also splices in `taskBrief` only where the stream carries no brief of its own, and
`description` is deliberately never the fallback - it is the 3-5 word label the header already
prints, not the instruction. Codex has no brief at all to splice (its `spawn_agent` message is an
encrypted blob on the wire), so the brief row is simply not drawn there. **None of it renders
without
`forwardSubagentText`** (see `packages/core`): a nested transcript built on the SDK's default
stream is a list of tool names. `terminalBlocks` is the
one implementation of it: the virtualized shell folds each side of the boundary through it, and it
is what the virtualizer counts, so a run is
one measured row rather than N. The summary string lives in `tool-run.ts` and the collapsed result
preview in `result-preview.ts` for the same reason: `height.ts` wraps **those exact strings** to
predict the row's height with no DOM, so two spellings would be two different heights. Expanding is the theme's one piece of state and it has three
parts, each of which is a bug when dropped: a press is a **`Pressable`, never a `<button>`**
(`press.tsx`) - a drag that selects text out of a row ends in a `click`, so the row you were
highlighting collapses and takes the selection with it; the press is refused when the pointer
travelled or a selection stands inside it. The opened block keeps a full-bleed wash (`.term-open`)
so eighty new rows read as one block. And `useRevealOnOpen` brings its **first line** back when
the expansion pushed it above the fold - one-directional, and only on the open transition, so a
block already in view never moves. A tool result opens **clipped to a character budget** with the
rest one press away, and that is a DOM guard rather than a preference: the whole of a
hundred-thousand-character result lands in *one* virtual row, and the virtualizer mounts rows, so
it cannot help with what is inside a single one. The **collapsed** row is clipped by
`result-preview.ts` and has **two budgets, four lines and ~400 characters**, because lines alone
had an exact blind spot: a minified JSON reply - which is every MCP tool's reply - is *one* line,
so a four-line slice kept all thirty thousand characters of it, `lines.length - shown.length` came
out zero, and the row did not even offer the `+N` affordance. It reports characters when it cut
inside a line and lines otherwise, since "+0 lines" under a visibly truncated row is worse than
silence. That was the single biggest source of transcript verbosity, ahead of row count.
The open-state guard remains what it was: the whole of a
hundred-thousand-character result lands in *one* virtual row, and the virtualizer mounts rows, so
it cannot help with what is inside a single one.
**Thinking folds to one line** (`ThinkingRow`, `term-clip-1`, press to open), so its computed
height is one line by the no-expanded-branch rule below; there is deliberately no "expanded by
default" mode, which would be that branch. `hideThinking` drops plain thinking rows after
`terminalBlocks` (never from `items`, whose indexes the catch-up seam and bookmarks address). A
thinking item with `addressed` draws as an `AssistantRow`, is never folded or hidden, and counts
as a reply on the scrubber.
**Row heights are computed, not estimated** (`terminal/height.ts`): one line height and one cell
make a row's height derivable from its item, so `estimateSize` is exact and the scrollbar stops
growing as rows mount. Measured 99-100% pixel-exact on real content; the calculator returns
`{px, exact}` and *flags* what it cannot know (CJK and other non-`1ch` advances, a table
compressed below `max-content`), which is the design - a flagged row self-corrects on mount.
Three invariants: it needs **no expanded branch** (expansion is component-local and resets on
unmount, so every unmounted row is collapsed by definition); the cache is a
`WeakMap<TranscriptItem, …>` per (width, cell) **epoch**, which self-invalidates because the
reducer replaces item objects on every mutation - streaming, results and patches all miss
naturally, with no version counter; and the epoch is rebuilt from a debounced `ResizeObserver`
on the **content** element, never the scroller (`ConversationContent` caps at 48rem, so the
panel resizes without the wrap width moving). Before the first epoch is measured `estimateSize` falls back to a constant. `dev/height-audit.ts`
is the regression test and it measures against real browser layout, which is the only thing that
can check this: jsdom has no text layout, so a unit test would check the calculator against its
author's assumptions. The one genuinely unit-testable piece is `textLines`.
**Images** draw inline in both themes, capped: a terminal box is `IMAGE_BOX_LINES` whole lines
(the height calculator reserves one per tool-result image, one for a codex `CodexImageGeneration` /
`CodexImageView` host path, and one for a markdown paragraph that is a lone `![](…)`; an image mixed
into text flags the row inexact), a card image is capped by CSS. Three sources, one engine-agnostic
route each: a tool result's `image_ref` (claude `Read` on a picture), a codex tool's host path, and a
markdown image in the reply (either engine, `markdown-image.tsx`). Every loaded image is a
`ViewableImage`, and pressing one opens the **viewer** (`image-viewer.tsx`): a sub-view laid over the
panel (`absolute inset-0`, so its host must be positioned; `SessionPanel` is) with fit / 1:1, zoom
steps, ctrl-wheel zoom anchored on the centre, drag-to-pan, Download, and Esc or the backdrop to
leave. No `ImageViewerProvider` means images simply are not pressable; an embedding that mounts
`Transcript` alone opts in by wrapping it.

`scrubber` is the **overview ruler** (`terminal/scrubber.tsx`), VS Code's strip rather than its
minimap: a **12px** rail replacing the scrollbar and **two 6px lanes that are channels, not
classes** - left is what went *in* (your prompts, and **the sub-agents you dispatched**, green),
right is what came *out* (each turn's answer and its turn end as **one** merged mark, and
**everything that went wrong producing one**: a session error, a failed tool call, a failed
turn). That is the question a reader asks of a rail - "where did I say something", "where did
it go wrong" - and it is why the failures were taken *out* of the full-width class they used to
share: "alarm" is not a lane, and half the failures sitting down the middle while `turnFailed`
sat in the right lane meant no single column answered the second question. Full width is left
for what is not a channel at all: a waiting approval pinned at the foot, `bookmarks`
(host-persisted item ids, toggled from the row hover actions), the recap seam. The sub-agent band is drawn from **membership, never the spawning
call's name** (`Task` is the SDK's convention and a background agent arrives as `Agent`; an id
other items nest under *is* a sub-agent), it is the folded `Task` row's one honest signal on the
rail - collapsed a tick, expanded the band the sub-agent covers - and a failed dispatch earns
**both** marks, one per channel: green says a sub-agent ran here, red says it came back broken.
The tool failure is the one that
is *routine* (a grep that matched nothing, a build fixed on the second go), which is why it
alone is drawn at 55% rather than solid and sits under `turnFailed` in `LOUDNESS`: at full
strength a normal working session paints the rail red and the two errors that actually ended
something stop standing out. Its predicate is `status === 'failed' || result?.isError` - the
same disjunction the row reddens with and the recap counts by, and both spellings are needed
(an out-of-loop execution failure sets only the status; an engine can flag `is_error` on a
call the reducer has not settled). It marks only when the call is its **row's outcome** (`rowOutcomes`: the last
frame-level call sharing its row), the rule above. **Both rails are one module**: the card
`Scrubber` and `TerminalScrubber` build marks with `buildMarks` and merge them with `clusterMarks`
(`agent/scrubber-marks.ts`) and draw the same peek (`agent/scrubber-peek.tsx`, a class-and-tone
skin per theme); they differ only in the `Placement` handed to `clusterMarks` (item fraction for
the card, measured row geometry for the terminal) and in `rowIndexFor`, which the card omits
because its rows never fold, so every failed top-level call there is its own outcome. With the experience on, the
lane's `markHue` gives prompt marks their sender's hue and answer marks the session agent's, carried as `Mark.hue` and
`Cluster.hue` (the loudest member's) to `data-hue` + `--h`; a new `markHue` function rebuilds the marks. A mark is its row's extent at rail
scale (2px floor), drawn as a solid 2px head with a 25% tail - **except an item that shares its
row**, which is a 2px tick at `ordinal / count` of the row's measured height
(`positionInRow`/`RowPosition`, mirrored in `TerminalRows.position(forItem:)`). A row covers a
membership, so a task block's absorbed child and a folded run's member inherit an extent that is
mostly other items' work: expanded, one failed child of a hundred-call task painted a solid band
down the whole rail. `sizeOfRow` is the *measurement*, so expansion is reflected without the
scrubber learning expansion state - collapsed the fraction rounds onto the row's one line and
siblings merge as before. A **singleton run keeps its extent**, which is the load-bearing
carve-out: the fold makes every top-level tool call a run of one, and shrinking those would stop
the rail reading as a map. The fraction is deliberately approximate on iOS too, where the height
book could give a child's true offset - one rule, two implementations. Marks merge under a pixel with
the loudest colour winning, and a 2px full-width cursor line rides the viewport's top edge. The
12px is the one deliberate exception to the theme's `ch` rule: the rail is chrome beside the
grid, and its lanes are hit targets rather than columns of text. Rail scale is `railScale()`
and its denominator is **`max(totalSize, viewportH)`, never `totalSize`** - the rail is
absolutely positioned *inside the scroller*, so anything overflowing it becomes real scrollable
height. A transcript shorter than its window is what proves it: 90px of content in a 906px
viewport made `railH / totalSize` ≈ 10 and a 9120px band inside a 906px rail, hanging ~8000px
of empty scroll under a three-row session. Clamped, the rail represents the *viewport* when
everything fits (the band fills it exactly), and `bandH` can never exceed `railH` for any
content. Hover peeks, click jumps, drag scrubs. Peeks render from `state.items`
and **never the DOM** - the row they describe is usually unmounted. Positions come from the
virtualizer's own offsets, which are only trustworthy *because* the calculator feeds
`estimateSize`; that is also what answered whether the rail could be a real draggable scrollbar
(it can). Two traps it is built around: a mark's item index is **not** its virtual row index
(`terminalBlocks` folds shell runs and the recap splices a row, so `scrollToIndex(itemIndex)` is
wrong by construction - go through `rowIndexForItem`), and a jump is `jumpToRow`, the generalized
form of the recap re-aim loop, not a second copy of it. Under `affordances={false}` the marks stay
painted but inert **and the native scrollbar returns** - never leave a reader with no way to
scroll. `stickyPrompt` holds the **first line** of the prompt of the turn you are reading at the
top of the scroller, the CLI's own affordance - one line and not the row, because a pasted
twenty-line prompt pinned whole covers the very answer being read. The pin is the browser's:
each prompt renders inside a **lane** (`StickyPromptLane`, an absolutely positioned strip
spanning its turn, positioned with `top` - `position: sticky` resolves at layout time and a
transform is paint-only) led by a one-line `sticky` **head** riding out of flow in its own
full-lane strip (sticky confinement clamps the *margin* box, so the older footprint-cancelling
negative margin let the head overshoot the lane's end - two pinned prompts during the handoff).
The head's content is the row rendered again, height-clipped to
one line - exact under a monospace grid, aligned with the real row by construction. The
head is `visibility: hidden` until a 1px sentinel at its engage threshold marks it stuck (an
overlay visible in flow swallows the first line's selection highlight), pointer-transparent and
`aria-hidden` throughout - the real row owns interaction. The stuck flag rides a **passive
scroll listener**, not an `IntersectionObserver`: IO is edge-triggered, and an instant jump
(the open-at-bottom pin, `jumpToRow`, a reveal) teleports the sentinel across the viewport
between two observations - ratio 0 → 0, no threshold crossed, no entry queued - stranding the
flag in whichever state the jump left it. Pin and push-off stay the compositor's (a JS-written
pin trails it and wobbles); only the bar's visibility rides the listener. The active prompt's lane is
kept mounted far above the window - exactly when it is working - through the virtualizer's
`rangeExtractor`, whose forced index is computed *inside* the callback from the live offset
(a render-fed ref is one scroll event stale). One measurement invariant nearby: the height
epoch's `virtualizer.measure()` wipe must re-feed mounted rows via `resizeItem` (after a
measurement read rebuilds the array) or a row whose height survived a width change keeps its
estimate forever and the transcript grows a phantom scrollable tail. `affordances` is the seam for what a real
terminal *cannot* do (hover fill, the hover-revealed action buttons) and every one of them costs no layout, so
`false` is the pure article rather than a degraded mode. `affordances.labels` picks the button
form: icon-only keycaps (default) or icon plus word, which the dashboard and VS Code expose as a
setting. Actions sit in the **blank line under their block** (`WithActions` placement `below`);
a block with no blank line under it (a tool row flush against the next) gets `inline`, pinned to
its own first line's right edge, decided by `ActionPlacementProvider` from the same `gapBefore` /
`blockNeedsBlank` rule that draws the blank. An expanded tool chain draws a blank line between
its calls for that reason. Only the innermost `below` block under the pointer shows its bar, and
a hovered virtual row is lifted a z-index so the bar, which overlaps the next row's gap padding,
stays clickable. Code-band copy and the shell drill-in strip are always `inline`. `terminalMetrics` is the cell, in whole
pixels, and it is **one** prop because the panel mounts **three** terminal surfaces - transcript,
pending prompts, composer - each in a different part of its flex column; hand two of them
different numbers and the caret lands on a different column from the text above it, which is the
failure the theme exists to prevent. The **composer** is the CLI's prompt under it, docked flush
to the panel edges with characters in place of the round pills. Its **gutter cell** - the one
every transcript marker sits in - holds `+` to attach, which becomes `✕` (yellow, Interrupt)
**whenever the session is working**; `↵` sits alone at the trailing edge and therefore means one
thing at all times. The busy test is `busy` alone, not `busy && !canSend`: while stop and send
shared the trailing slot, typing a follow-up mid-run replaced stop with send and left no way to
stop at all. `✕` rather than a `■`, because the square read as a *state* in a column where `●`
and `◆` really are states; it is also one of the few candidates measuring exactly 1ch in
JetBrains Mono, where `⏹`/`⏸`/`⏻` are 1.05-1.31 cells and would break the grid. With nothing to
attach the cell falls back to `❯` (`PROMPT_GLYPH`, the same constant the user rows draw - two
spellings would put the caret a glyph off the column, and it is **blue**, because coral is the
*working* mark and a prompt waiting for you is not the session working), so the column is never
empty and the typed line never shifts. A glyph *in* that cell carries `data-gutter`, which
aligns it `start` like a marker: `term-glyph`'s centring is right for the trailing `↵` and wrong
here, landing the glyph half a cell (≈3.9px) right of the column every `❯` and `●` sits on. The
field is a plain contentEditable with no markdown or list handling (the vendored editor's markdown, list and strip modes were removed), so typed `- ` stays literal text. Enter submits under `submitOnEnter` and is the newline key without it. Staged **attachments** ride above it as squared 1px cells with the `✕` tucked
*inside* each one's top-right corner (two rules, no badge hanging off an edge), and the strip
draws no rule of its own - the composer's own frame is directly beneath it, and two rules a few
pixels apart is the box this theme exists not to have. It is bracketed by **two rules**, top and bottom, both
turning accent on focus, with 8px of air inside them - the CLI's own frame for its prompt, and
the thing that makes the field its own strip of the panel rather than the transcript's last row,
without a side border that would take the `❯` off the column. The bottom rule is why
`StatusBar` draws no `border-t` under this variant: two adjacent 1px rules is a 2px rule with a
seam in it. It lives
in `Composer.tsx` keyed on the panel-wide variant context - it had been CSS overrides in the VS
Code webview, which meant only that one host had it. **Shell mode** rides the same one component:
`onShellCommand` (omit it and the mode does not exist) plus a `launchTrigger({ char: '$' })` at line start,
which suppresses the character and flips a flag rather than typing anything. Both variants then
recolour the frame and the gutter glyph to `--wd-shell-accent` - a magenta of its own, because
shell mode must read as neither focus (blue) nor error (red) - and Escape and
backspace-on-empty both leave. `SessionPanel` passes `onShellCommand` only when the gateway
advertised `AttachedFrame.shell`, so no client decides for itself whether the mode is allowed. `packages/ui/dev/` is its playground -
fixtures, a character-cell overlay and `grid-audit.ts`, which asserts every row starts on and
spans a whole multiple of the line; it is dev-only and unpublished (`files` is `build` + `src`).

`unseen` is how a host turns catch-up mode on: pass the watermark and the panel draws the
boundary, the faded rows above it and the "N new rows since you were last here" bar; pass
`undefined` and there is none. The panel holds no preference of its own, so every client owns its
own storage. The watermark is read once per `sessionId`, when that session opens, and the
dismissal resets with it: a later `unseen` for the same session is the host catching up, not news. `docs/GOTCHAS.md` § Catch-up mode has the rule.

The working marker is
the **classic braille spinner** (`pulse.tsx`: `⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏` at 90ms), shared by the
transcript's working row and each running tool row's gutter glyph so they beat together. They
beat together because every spinner reads the same frame off one shared ticker rather than
counting its own, the way iOS derives it from the wall clock, so a row mounted mid-turn is never
half a cycle behind the row above it. It rests on `⠿` under `prefers-reduced-motion`, and that
one is a **choice, not a freebie**: braille has no frame that reads as complete, so the rest
state has to be named. The spinner runs independently of the ear shading in
`icon-loading.svg`. The ambiguous-width caveat still binds and is why this is
webview-only: the gutter cell centres the glyph in a fixed box, a real terminal must use the
ASCII set. In-progress *text* carries a moving gradient on top of the glyph - the `Working…` row
and each running tool or agent row's title - drawn as a single `background-clip: text` element
over themed `--term-shimmer-*` stops, never per-character spans, which would break selection and
the virtualizer's row measurement. Those five stops walk violet to cyan and are taken from box's
`paint()`, deliberately not the clay accent: the mark says whose turn it is, the shimmer only says
something is still moving. It is gated on the in-progress flag, so replayed history is
static; it flattens to `--term-shimmer-3` under `prefers-reduced-motion`; and it carries its own
`::selection` rule, because clipped transparent text otherwise selects invisibly. **iOS has the
spinner but not the shimmer** (`docs/GOTCHAS.md` § Terminal theme has why). The
tool row has no right-edge `Spinner` - two spinners on one row is one too many. The transcript is **virtualized**
(`@tanstack/react-virtual`), and the rule that keeps it honest is that two parties want to
write `scrollTop`: `use-stick-to-bottom`'s follow spring and the virtualizer's size-change
correction. They are split by regime - **pinned, corrections are suppressed** (being at the
bottom is the whole scroll position, and a correction moving the viewport up reads as a user
scroll and breaks the lock); escaped, the virtualizer corrects so the scrollback holds still
under the reader. `anchorTo`/`followOnAppend` stay at their defaults so it never becomes a
second follow implementation. Two knock-ons: the catch-up "jump" is a closure the transcript
fills in (`jumpToRecapRef`) rather than a DOM query, because the recap row is usually
unmounted, and it must *re-aim* as the rows it crosses measure; and the card gap lives in each
row's padding, since flex `gap` cannot reach absolutely positioned children.
`SessionVitals` carries `connection` precisely so an external bar
can obey the panel's own rule - a session status held over a dropped socket is a stale
reading, and the link state has to win the slot. The VS Code extension is the reference
consumer of both. Pure formatters ship from a third entry (`@workerdeck/ui/format`) so a
non-React host spells `45.2k` and `2h 10m` the same way the panel does, without pulling React
into an extension-host bundle; `lib/status.ts` rides that entry too - `statusPresentation`
(connection outranks a stale status), the 80/95 `meterSeverity` thresholds and `meterColorClass`, its
one text-colour spelling - the status bar, the context dialog and a sessions-list row all paint
the same reading, and a per-surface copy of the thresholds is how one of them ends up calling
81% orange while another calls it grey, `tightestWindow`
(the fullest window, for a surface with *one* slot) and `usageWindow(limits, lane)` (the
`session`/`weekly`/`model` split, for one with three - because "what is closest to blocking
me" and "how much of this session have I spent" are different questions, and the single slot
answered only the first, so a weekly window at 71% permanently hid a five-hour one at 60%; the
`model` lane finds the fullest `seven_day_*` bucket rather than naming a model, since which
models get their own bucket is the plan's business),
and the lenient `[1m]`-stripping `currentModel`/`modelLabel` - typed structurally against
`SessionVitals` rather than importing it, so the React-free entry stays React-free.

`lib/context-note.ts` is **the one place Codex's smaller working window is explained**, and it is engine-gated:
`contextNote(engine)` returns copy only for `'codex'`, and reads an absent engine as `'claude'` the
way the rest of the tree does. Two surfaces render it and no more - `StatusBar`'s context `Tip` gets the short `summary` + `hint`,
`ContextDialog` gets the full `detail` + `caveat` - because the goal is that an operator who wonders why it compacts at 245k
can find out, not that the sentence appears five times. The copy is
the operator-facing spelling of `docs/GOTCHAS.md` §codex - the 272K price tier, the
`model_context_window` override, the 872000/828400 clamp, the 2x/1.5x billing above 272K, and the
openai/codex #16068 caveat that pins the phrasing to "raise it and watch for compaction failing".
Keep the two in sync, and note the red line the copy states out loud: **WorkerDeck raises the window only for an agent
set to `autoCompact: "off"`, and never writes `config.toml`.**

`SessionItem` is **the session card, and the only drawing of it in the product**. The dashboard's
`SessionBrowser` and the VS Code sidebar both render it; before it existed they rendered two
hand-kept copies that agreed on the model (`SessionRow`, `sessionSteps`, `sessionState`) and
disagreed on every measurement - different gutters, type sizes and selection - so the two lists
read as two products. One component, two thin hosts, is what keeps them one. iOS mirrors this
file's geometry rather than either copy. The original frame is Figma node `28:675` in the
WorkerDeck file (`sn8cy5m6eXneXLvKCXq5xt`), but **this section outranks it**: the frame is the
source for geometry only, and several rules below were decided after it was drawn (the 6px
in-row gaps that replaced its transparent glyph padding, the 16px project glyph, agents sorted
above tasks). **Every card is one 36 px line** (4 px padding, 6 px corners, the whole surface the hit target): a 28 px
avatar (an agent's face, or for a plain session the vendor-tinted engine tile), the name (never truncated), the
model badge, then the status text, which is the one thing that truncates. A plain session's status text is a
`·`-joined run of status, project, gateway (only when the list spans gateways) and age; profile and cost are not
on the card. Right of the slack, in this order: the step chips (shells, sub-agents, tasks), the reason icons or the
member unread count, the team caret, the host's `actions` slot, so a caret always sits in the rightmost column
whatever chips a row carries. Before 4.7 a list with no agent drew plain sessions as a two-line card (status glyph,
title, unread pill and `ContextRing` over engine mark, model and a project / gateway / profile / cost run); it is
gone, and there is no `tile` prop any more.
The card is **`w-full` and the list owns the inset** - `px-1` on the group column, never margins on
the card. `w-full` plus `mx-1` is `100% + 8px`, an overflow by construction: the dashboard's cards
ran past the sidebar's right edge and the column grew a horizontal scrollbar. Padding on the
container cannot do that whatever the card's own width rule turns out to be, which is why it is the
rule rather than the fix.

**Selection is the card's own fill**, not the accent bar `rowShapeClass` draws: the card is an
inset shape with air around it, so filling it is unambiguous where a fill on a full-bleed row is
not, and it leaves the left edge to the state glyph. There are **two selections at two grains** -
which session is open (`active`) and which of its sub-agents is (`activeStepKey`, reached from
`SessionBrowser` as `activeSubagentId`) - and three fills between them: nothing selected is
transparent, the session selected is `--row-selected` (blue), and *one of its sub-agents* selected
puts the blue on that step and drops the card to `--row-selected-weak` (grey). **The blue always
marks the finest thing selected**, because opening an agent selects its session too: both claims
are true at once, the blue can only carry one, and blue-on-blue said nothing. The grey is VS
Code's `list.inactiveSelectionBackground`, which is the same idea one surface over. `holdsOpenStep`
matches `activeStepKey` against the card's *own* steps rather than trusting truthiness - every card
in the list is handed the same key, and a bare check turned all of them grey at once. A filled card
does **not** also answer hover; its steps still do, on `--row-active`, whose alpha is what lets one
hover read correctly against all three grounds. The **unread count is plain accent text in the reasons'
slot on the right** (no pill), on a sub-agent only (a top-level agent is always relevant), drawn only once the turn
has stopped, since a count still being produced is not yet
waiting for anyone, and never beside a reason icon, which already says act. An engine tile's status badge sits top
right, where a face draws its state. `--row-selected`, `--row-selected-weak` and
`--badge`/`--badge-fg` are new in `theme.css` for this, beside the flattened `--row-hover` and the
11px `--text-micro`; the extension repoints the three fills and the badge pair at `--vscode-list-*`
/ `--vscode-badge-*`. `SessionStatusIcon` (16px) reads **`row.state`, not `info.status`**, and
that distinction is the point of the row model: `sessionState` folds in the arm the glyph cannot
see for itself, since a *background* sub-agent outlives its turn by design, so the turn ends,
`status` comes to rest at `idle`, and the agent keeps working. Reading the raw status drew a moon
on a row filed under the "Working" header - the list contradicting itself on one line. The
terminal statuses still come off `info.status`, because `ended` collapses `failed` and `closed`
into one bucket and those are worth telling apart. It lives in its own module beside
the card for the same reason the card does - the extension's list draws it too - and `SessionBrowser`
re-exports it only so the package's public surface does not shift under a host importing it from
there. `expanded`/`editing` are uncontrolled by default and `renameOn` chooses the trigger:
`doubleClick` is the editor feel (the extension's), `external` hands it to a host affordance.
**Agent cards.** A row with `info.agent` shows its name and a 28 px animal with a status
symbol. Members are the one-row `variant="member"` under the lead on a tree
line (`TeamBlock` in `SessionBrowser`). In Auto (see `teamView` in protocol) the tree shows only the
Members `shown`; the rest stay folded behind one caret on the lead's line (`teamTray`: no member avatars, no
count, and no attention count, since a Member that needs a person is always shown), with `teamSummaryText` as its
tooltip. Every card draws one icon per `attentionOf` reason (shield, circled X, question mark with count, hand), and tints as needing you by
its own `listState` only. The caret expands the team and collapses it back to Auto. A member row draws a pin button
(`pinned`, `onTogglePin`) on hover, kept while pinned (filled), and dropped while the row draws a reason icon.
The selected Member comes from `isActive`, so hosts pass nothing new. `onTeamMove` makes cards draggable onto each other (`lib/team-drop.ts`, pure): the
middle half of an agent's card joins its team, a member reorders inside its expanded team, and a
member dragged out of its team block (or onto its lead's top edge) leaves. Joining renumbers the
team densely (`TeamMove.siblings`). `teamDropRefusal` mirrors the gateway's `leadRefusal` wording
so a refused hover says why, on a badge riding the dragged row; a rejected `onTeamMove` draws its
message under the card for 5 s.

**List drag** (`use-list-drag.tsx` mechanics, `lib/row-drag.ts` pure resolution, tested). Pointer
events, not HTML5 drag: the browser's drag image cannot be held to one axis, and the row itself
should move. Mouse and pen only; touch scrolls. The lifted row follows the pointer vertically,
its own slot collapses (negative margin) and a spacer marks where it lands while the rest slide
(FLIP). While a session drags every team collapses to its lead, except the dragged member's own
team, which expands fully; while a group drags every group folds. Both are render overrides, so
the operator's fold state comes back on drop. The group fold is animated, not cut: each group's rows sit
in one `data-drag-fold` box, and for `FOLD_MS` (220) after the grab those boxes shrink to nothing (height,
the gap above, opacity; Web Animations, `fill: 'forwards'`) while the tick keeps the held heading under the
pointer; only then does `active` go up and the override unmount them. A release inside that window
reverses the animations and commits nothing. On drop the boxes grow back from zero and the dropped group
slides from where the pointer left it. Rules that bite: hit-testing reads layout offsets
(`offsetTop`, which ignores transforms) relative to the list root, which must stay `relative`; a
pointer over no row keeps the last answer, so moving the spacer can never flip its own decision
back; a join leaves the spacer where it was for the same reason. Reordering exists only where an
order is stored: project heading order and team order; a top-level card never reorders. Escape cancels;
the click that ends a drag is swallowed. `AgentHeading` is the panel title
for an agent (avatar, name, LEAD or team, `conversation n` from `AgentRef.conversation`, the
record's current conversation, sent from the second on). A card whose own state is
`attention` fills with `--row-attention` (a lead never fills for its team: a member that needs a person is always
listed under it) (the warning hue at the
selection's weight; the VS Code webview mixes the theme's warning colour into the sidebar), so the
card that asks for an action is the loudest one. Selection is a fill only, never an outline: `--row-selected`, or the
stronger `--row-attention-selected` on a card that needs a person. The context fill (`contextGauge`) starts at 20% of
the window, amber at 30%, coral at 50%; with `autoCompactAt` it always shows, inside a faint track that ends at the
compaction point, and turns amber at 80% of the way there, never coral. A group heading draws no count and no hover icons: its fold chevron sits last on the line in the team caret's
style and column (20 px, `-mr-0.5`); a project heading keeps its hover actions (`+`, worktrees, archive), which take no
width at rest; the gateway badge shrinks before the name does. A folded group shows no summary text, only a warning
`CircleAlert` before the chevron when a member needs a person (`groupFoldSummary`'s text is its tooltip). A folded group (and the closed Earlier fold) still draws the units that need a person, a team by its lead (protocol `foldedRows`, the Team Auto rule list-wide); each goes back into the fold once handled. Rust has `folded_rows`; the native apps do not draw it yet. `AgentAvatar` draws the agent's animal with
`FoldAvatar`. It shares vertices, symbol placement and colour with the idle tab icon
(`foldSvg` in `lib/fold.ts`, exported from `./format`). Standalone files require a theme.
All session cards, including members and plain sessions, show the context strip from 20%
on the first line only. The percentage stays in the avatar tooltip and the accessible row name.
A face greys out (grayscale, half opacity) while its card is idle or ended, unread-free, not asking for
anything and not selected; a lead reads its team's state. Agent cards draw no activity time,
and `SessionBrowser`'s default row actions take no width until hovered. Rows sit 4 px apart, and agent names sit on
`--fg-name` until selected. A team showing members is one nested card (`--row-nest`; only the selected row
takes the selection colour, and the nested card keeps `--row-nest` whichever row is selected; the lead's
`^ N` chip returns it to Auto). Plain
rows always draw as tiles, so the column holds. An agent card renames the
agent (`onRenameAgent`), never the session title. `AvatarDialog` shows the live animal and colour picker with
a local reroll. Save sends only changed fields through `changeAgentAvatar` and reports errors inline.
Without changes it closes locally, since an empty request would reroll the avatar.
The composer's `#` rows take `peerRows` (`SessionPanel` / `SessionWorkspace`), keyed by
session id, since `PeerSessionSummary` carries the agent's name but no face; once any row has one
the plain rows keep the icon in a tile-width box.

`SessionBrowser` is the styled sessions list *around* the card built on protocol's view model -
search, facets, grouping, the subset line - for a host that wants the dashboard's look without
reimplementing the rules; its `SessionRowItem` is a thin wrapper around the card. A card draws no hover
icons: every verb lives in a context menu, the host's own (VS Code's native menu over `data-vscode-context`
`rowAttributes`) or `rowMenu(row)`, whose items `SessionBrowser` mounts in a Base UI `ContextMenu` opened by
right click or a touch long press (the dashboard's `SessionCardMenu`). Rename is the card's double-click.
The VS Code sidebar is built on it too, through five seams that are
the only differences between the two hosts: `isActive(row)` (host **and** session, since ids are
unique only per gateway), `rowActions(row)` (an always-on marker slot, the extension's open-in-editor
glyph), `onSelect(row, modifiers)` (the extension's Cmd/Alt
targets), `gatewayCount` (the extension counts configured gateways, not gateways with rows) and
`showSubset={false}` (the extension draws its subset line above the scroller). A list filtered to
nothing by the workspace scope alone says "Nothing in this folder" with a "Show all folders" way
out; the dashboard never scopes, so it never sees it.
A rename and a team move draw at once (`useHeldEdits`, `lib/held-edits.ts`): the browser holds the edited
fields over the incoming `rows` until the list shows them, the row is gone, or 15 s pass, so a host's
callback stays fire-and-forget and a failure surfaces as the host's own error plus a revert. A move holds
only when it stays on one gateway.
**New conversation** in a card menu has
two gates: the row must be live (`clearContextOffered`) and cuttable
now (`newConversationGate`). It is the one cut entry on a card: there is no separate Clear context. Hosts run it through `startNewConversation` with `useDiscardConfirmation` (or their own modal), which turns
an `unconfirmed_input` refusal into a confirmed `discardAndCut` and asks again on `input_changed`.
`SessionPanel`'s typed `/clear` stays a socket command (it queues for idle); a refusal there is plain protocol-error
text, never inferred into a REST cut, because a `protocol_error` frame names no command and a guess could cut a
later conversation.
Which state-dependent items a card menu offers (goal, new conversation, sleep, team, avatar, exposure) is one
protocol rule, `sessionCardActions(info, hasLeads)`; the web `SessionCardMenu` and VS Code's `sessionActions` add
their own surface items around it and never re-derive a condition.
**Exposure** (`AgentInfo.exposure`, `off | peek | full`, absent means off; `AgentRef.exposure` carries it only when
set) says how far an agent reaches across paired gateways. Only agents carry it (scoped callers never reach
`/agents`). Clients ask before `full` on a `bypassPermissions` or `dontAsk` agent (`exposureNeedsConfirm`); the
gateway does not. Inside one gateway it changes nothing.
**Sleep** in a card menu is gated by `canSleep`: the row's
`capabilities.engineSleep` is true, and the session is `idle` and not already asleep. It is a REST
call (`sleepSession`), so it needs no borrowed socket. An asleep card
(`info.engineAsleep`) dims its line to 60% and carries the tooltip "Asleep, wakes on your next
message"; the status glyph is untouched, because the session's state is still `idle`.

A session row's sub-agent, pressed, hands the **panel body over to that agent**:
`SessionPanel.openSubagent` (a nonce-keyed *request*, same shape and same reason as `reveal`) puts
`Transcript` into a `frame`, which renders `subagentItems` instead of the conversation. That rule lives in
`terminal/blocks.ts` beside the absorption rule it extends, as one exported function, because it
is what iOS will mirror: everything the agent produced, and **not** the spawning `Task` call,
which *is* the frame rather than a row in it. The slice folds runs but absorbs nothing, and its
indices are internally consistent because the rows and the items are the same array at offset 0.

The panel **owns** which agent is framed, and now **says so**: `onSubagentChange` reports the
state, where `openSubagent` asks for one. Two directions, not an echo - the panel enters frames
nobody asked for (a `Task` row pressed inside the transcript) and leaves them three ways (Back,
Escape, a `reveal`), so a host that tracked only its own requests was wrong within one click. The
report carries no nonce, because a state that arrives twice is the same state where a request that
arrives twice is two requests. Three things make the round trip terminate rather than oscillate: a
host that already agrees does not act on a report, the panel never reports an unchanged value, and
an echo preserves the request's nonce so the nonce-keyed entry effect **cannot** re-fire for it -
inert by construction rather than by a same-value bail-out. It is also silent on mount, by
construction rather than by effect ordering: `subagentId` is `undefined` for the whole first commit
and the dedupe ref starts there, so a deep link cannot be wiped by the panel reporting "nothing
framed" before it has read the request. Withdrawing `openSubagent` without a remount now **closes**
the frame - the dashboard's "open the session plainly" path had claimed that behaviour in a comment
for a while and was silently dead, the entry effect having early-returned on an absent id.
Four features switch off inside a frame and the gate is **in `Transcript`, not at the call site**:
catch-up + its recap row, the scrubber + marks, the sticky prompt, and `reveal` - every one is
keyed to a full-transcript item index, so passing a frame and a boundary together would not be a
strange choice but an incoherent one.
Three decisions are worth keeping: the **composer goes and the approval prompts stay** - you
cannot talk to a sub-agent, but its own tool calls raise session-level permission requests, so
hiding those would let the takeover deadlock the very agent it is showing. The strip claims
exactly what the `TaskRow` beneath it claims (`taskBusy`/`taskFailed`/`taskIdentity`), never
`SubagentInfo.status`: protocol's documented divergence there is transcript-versus-*list*, and
this surface **is** the transcript, so the disagreement that must not exist is header-versus-rows.
And the takeover is deliberately **not** a `SessionSurfacePanel` member - those route outward
under `panelSurface: 'external'` so a host can draw them natively, and no host can draw this one,
the transcript being in here. Back re-reveals the Task you came from rather than restoring a
scroll offset, so you return to the row you left from; the entry point is a hover **action** on
the Task row (`OpenSubagentAction`), not its press, because the press already means expand and
that is the cheaper, commoner intent.
Not every line under a session is pressable. The tracker opens a record for every spawner call
*and* for any nested event whose parent it has not seen, so the list holds two things wearing one
shape: an **agent**, which carries a `subagent_type` and has work worth a surface, and a **task**,
which carries only a description and has no agent behind it. `isAgentRecord` (protocol, mirrored in
the Rust core) is the split, and it lives there because it decides two things no two clients
may disagree about - what is pressable, and what wears the sub-agent colour. An agent row is
**green** and opens the takeover; a task row is muted, is a `div` rather than a disabled-looking
button, and stops the click rather than letting it fall through to the session underneath. The
green is not a new rule: it is the transcript's (`TaskRow` bodies are green, the marker carries the
beat), so a list that spent blue on "running" would be saying something different from the
transcript about the same agent. Failure still outranks it - an alarm is not a category.
`SessionSteps.tsx` holds those rows - `sessionSteps`, `StepRow` - lifted out
of the VS Code webview, which is exactly why this list had none of it: a session's sub-agents are
a protocol fact and which of them a card draws is a protocol rule, so neither was ever
extension-specific. There is **no per-row disclosure**: the rows are always drawn, and the `1/3`
count that doubled as the twisty's handle is gone with `StepToggle`. A card draws only what is
still running, with no setting: agents from `runningSubagents`, then tasks (`displayedTasks`: the
checklist plus untyped spawns, running or pending), then shells (`visibleShells`). The
`SessionFilters` popover (`SessionFiltersButton` in a host's header; `SessionBrowser` can still
draw it inline with `showControls`, and draws `SessionSearch` on `showSearch`) carries facets,
grouping and sort only. A step is divided from the card's header by **indentation and its own rounded
hit shape**, not by a rule. The rules came first, on the argument that at 11px (`text-micro`) an
indent is not enough to say "list inside a row" - right about the reading and wrong about the
cost: a stack of hairlines across every open card turned the list into a ledger, and a rule cannot
answer a pointer. A step that lights on `--row-active` and fills when it is the one on screen says
*list* more plainly than a line between two of them.

**Steps are sub-agents, and every step is pressable.** Pressing one hands the panel over to that
agent's own work, so an agent can be the selected thing and `StepRow`'s `active` gives it
`--row-selected`. Dispatch order - the only order these records carry that means anything -
survives the filter untouched.

The card once drew tasks beside its agents under one disclosure and one badge, so `7/9` could not
say which were which, and framing a task's tool-use id as an agent drew an **empty agent view**.
Tasks then moved to a per-session Tasks surface; they are back under the card now, but as their own
`Step.kind` (`task`) with their own destination, never through the agent seam: a spawn reveals its
tool call (`?reveal=`/`rn` on the web, `wd-reveal-tool-use` in the extension, `reveal:` on iOS),
and a checklist item opens the session. `onSelectSubagent` is **optional**, and its absence is not a missing feature: a host
that cannot frame an agent has nothing more to offer than opening the session, which is what the
fallback does.
It draws **projects** the way the extension's
cards do, and to the same rules: `projectLabel` in the cwd-basename slot (falling back to exactly
that basename, so an undeclared project is byte-identical to what shipped), the icon inline
immediately before the name because line two is one truncating mono run, the icon again on a
project group's header, and the name **suppressed on the row when the list is grouped by it** -
the slot carrying `projectSubpath` instead, i.e. *where in the project* this session sits, which
is the one thing the header cannot say and the only thing telling two sessions in one repo apart.
A session at the project root has nothing to add and the slot disappears rather than repeating a
name already on screen. (It used to fall back to the cwd basename, which under a project group
meant every row still drew a folder name the header had covered.) `projectIcons` is handed in rather than fetched (`useProjectIcons`), for the reason
`ProjectIcon` states: the wire carries an address and who can fetch it differs per client.
`ProjectIcon`'s glyph arm is a **curated set**, never a namespace import over lucide. Measured
against the VS Code sidebar bundle: `sidebar.js` is 31 KB with one glyph, 77 KB with the ~110
curated ones (~400 bytes each) and 927 KB with `import * as` over lucide's ~1,600, because a
namespace import defeats tree-shaking by construction; `DynamicIcon` is worse in a different
currency, ~1,600 chunk files shipped inside the `.vsix`. The gateway validates a glyph name by
*shape* only (lucide's lowercase-kebab convention) and declines to grow an icon catalog, so the
contract already says a client must fall back on a name it does not know - an unlisted-but-valid
name draws `Folder`. Grow the set freely. The **image arm** takes resolved bytes as `src` rather
than fetching, for the reason `packages/client` states, and renders nothing when `src` is absent
rather than a placeholder box. One thing an image icon cannot do and a glyph can: **take the
row's colour** - an `<img>`-embedded SVG is its own document, so `currentColor` does not reach it
and its own `prefers-color-scheme` resolves against the *OS* rather than the host's theme
(measured). A repo that wants a mark always matching its row declares a glyph; one that wants its
brand declares the image and accepts that it is a picture.
`SessionList` stays beside it for the plain fixed-set case. `ContextDialog`, `SessionInfoDialog` and
`McpDialog` are thin wrappers over exported bodies (`ContextPanel`, `SessionInfoPanel`, and
`McpPanel` + `McpPanelActions` over the `useMcpPanel` model, whose title, description and
Back/Refresh the dialog puts in its header), so a host with its own chrome renders the same body:
the extension's Context and MCP section views do. `TerminalTranscript` is `Transcript` under
its old name, kept for embedders that mounted it. `OptionSelect` is the
one-of-N select every settings surface draws (the filter popover, the dashboard's settings).
The file rail reads in the **UI font, never mono** - it is workbench chrome you scan, and the
editors it sits beside set filenames in their UI face; mono is for content on a grid and nothing
in a file list is on one. It had carried a hardcoded `font-mono` since it shipped, which only
became conspicuous once a monospace transcript sat next to it.
`SessionWorkspace` is the VS Code-shaped layout *around* it (file rail, tabs, read-only viewer,
hand-rolled `Splitter` - Base UI ships none) and is **strictly additive**: an embedder picks the
panel or the workspace, and `SessionPanel` is untouched by it. It ships from a **second entry
point** (`@workerdeck/ui/workspace` ← `src/workspace.ts`; tsdown builds both), with
`monaco-editor` an **optional peer dep** - a host that only wants the panel (a VS Code extension
webview, say) installs neither. Keep Monaco unreachable from `src/index.ts`: tree-shaking alone
does *not* cover this. Rollup does drop `CodeEditor` from a `SessionPanel`-only bundle, but Vite
resolves Monaco's worker `new URL(…)`s while **transforming** the module - before tree-shaking
runs - and emits ~9MB of worker assets it never retracts (measured: 11M → 2.7M of output, 3682 →
2444 modules, once the subpath landed; `sideEffects: false` does nothing for it). Two invariants
there - the editor
region is *absent* from the layout when no file is open (not zero-height), and `SessionPanel`
keeps its child index across that transition, because remounting it drops the WS attach and the
whole transcript. The file rail exists only once a cwd is known, and the session record that
names it is a fetch away, so a host that already holds the cwd (the dashboard's polled list row,
a job) passes it as `cwd`: without it the rail pops in ~40 ms after first paint and shoves the
panel 260 px right (a 0.1 layout shift). The embedder's `header` is portalled out of the panel to the top of the
workspace, since only the panel can build the `⋯` menu it is handed. The editor is **Monaco**
(`CodeEditor.tsx`), `import()`ed so it is a lazy chunk - the dashboard's first paint is unchanged
and its ~100 language grammars load per file type (themselves lazy, so opening a `.ts` file
fetches the TypeScript grammar and nothing else). One Monaco model per path, kept across tab
switches so undo history and view state survive. **No `MonacoEnvironment` is configured, and none
is needed**: workers in a published library become every embedder's bootstrapping problem, and
`packages/web` ships prebuilt static files at a domain root, which is exactly where a hardcoded
worker URL breaks - so the editor is configured never to ask for one (`wordBasedSuggestions` and
`quickSuggestions` off, no diff editor). A host that wants worker-backed language services sets
`MonacoEnvironment` itself before the first file is opened; Monaco is a singleton and nothing
here fights that. Monaco's **theme is global to the namespace, not per-editor**: `api.editor.setTheme`
takes no editor, so two `CodeEditor`s mounted at once cannot disagree about light/dark and the last
one to observe a `data-theme` flip wins for both. `CodeEditor` follows that attribute with a
`MutationObserver` rather than a media query - the app has a manual toggle and the attribute is what
it writes - and treats an *unset* attribute as dark, so a host that never opted into the token themes
still gets this package's default surface. The Monaco module is cached as a **promise**, not a
module, so several editors mounting in one frame share one dynamic import instead of racing it.
Monaco reaches its workers with `new URL(…, import.meta.url)`,
which Rollup resolves at build time but **Vite's dev dep-optimizer breaks** by rewriting the
package into `.vite/deps/` - hence `optimizeDeps.exclude: ['monaco-editor']` in `web`, without
which Monaco silently runs its worker code on the main thread. Any Vite-based embedder needs the
same line. `web` also aliases away Monaco's four **worker-backed language services**
(ts/json/css/html) - 8.8MB of build output, `ts.worker` alone being 6.7MB of TypeScript
compiler - so `dist/` is 7.9MB rather than 17MB, which matters because `npx workerdeck` ships it.
Highlighting is untouched by that: Monarch grammars (`languages/definitions/*`) are a separate
main-thread mechanism, and TS/JSON/CSS files still colour correctly. The alias lives in `web`'s
config and not behind a hand-written Monaco entry because such an entry must also import two CSS
files and monaco's exports map (`"./*": "./esm/vs/*.js"`) cannot resolve a `.css` subpath at all.

Shell drill-in is three pieces here. `use-shell-frame.ts` is the sub-agent frame's twin, and both
are thin over **one machine**, `use-frame.ts` (nonce-keyed entry, a `reveal` closes the frame,
Escape leaves, the report deduped through a ref, leaving reveals the row it came from: the `$` row
for a shell, the `Task` for a sub-agent). They stay **two instances, not one `{ kind, id }`**,
because the frames stack: a shell opened from inside a sub-agent frame returns to that frame, and
each is its own round trip through the host's URL. That is also why `SessionPanel` still merges the
two return reveals (the more recent exit wins). `ShellStrip` and `SubagentStrip` are the frames'
headers in both variants, both drawn by `FrameStrip`, and `ShellTerminal` wraps
`useShellTerminal` around an xterm instance. `ShellTerminal` ships from `@workerdeck/ui/workspace`
for the `CodeEditor`/Monaco reason and on the same terms: `@xterm/xterm` and `@xterm/addon-fit` are
**optional peers**, loaded by a memoised dynamic `import()` so one promise serves every pane and a
`SessionPanel`-only host installs neither. It fits on attach only - a mid-stream refit reflows a
cursor-addressed screen under the writer - and resets the screen before writing each
`shell_attached` scrollback.

`terminal/live-tool.ts` holds the pure rules for running rows (elapsed after 5 s with non-breaking spaces, the last five tail lines, which rows may be backgrounded) and `height.ts` budgets for them, so the estimate counts the widest elapsed label and the tail. The background action needs `TaskControlProvider`, which `SessionPanel` mounts only when `capabilities.backgroundTasks` and not read-only; the composer's `onSendNow` (⌥↵) appears only while such a call runs.

- **Past conversations in `SessionPanel`.** `conversation` (beside `sessionId`) shows that past
  conversation, read-only whatever `readOnly` the host passes (`conversationReadOnly`): no composer, approvals,
  model/mode controls, MCP/Skills/Files entries. It draws `PastBanner` (Past conversation, with a Closed note
  once the session has no current conversation, and Transcript unavailable) with Go to current (the current conversation's n) when the host passes `onGoToCurrent`. Conversation row strings live in `lib/conversations.ts`
  (`@workerdeck/ui/format`), shared with VS Code.

**`TranscriptView` is the stateless renderer**: it takes a `@workerdeck/transcript` `Transcript` on every render and
draws it with the same rows `Transcript` draws, composing `TranscriptRows` directly (no `TranscriptState`, no replay
hold, no recap). `lib/transcript-model.ts` maps each model item onto a reducer `TranscriptItem`, so the block folding,
height estimates, scrubber and sticky prompt apply unchanged. The rules that are not readable off the types:

- **A row is kept by value.** Hosts and adapters hand over fresh objects per render, and a row re-draws only when its
  item is a different object, so `modelRows` reuses the previous row object while the model item is unchanged by value
  (`sameValue`, depth-capped so a cyclic `input` reads as changed instead of recursing).
- **Host drawing goes through one context**, `terminal/host-render.tsx`: `TerminalItemView` asks it before its own
  switch (custom items, and the `turn-end` and `file` rows, which must not print a duration, cost or size the model
  did not give), and `ToolRow` asks it for a title, summary, note and body. No provider means no change, which is how
  WorkerDeck's own path stays as it was. The view reads its sources through a ref so the context value changes only
  with `tools`, `renderCustom` or `fileUrl`; hosts must keep those three stable (module constants or memos) or every
  visible row re-draws per render.
- **Tool registry precedence**: `title` is registry, then the item's own `title`, then protocol's built-in table, then
  the name. `summary` is registry, then the todo summary, then `inputSummary` (`key: value` pairs for an input the
  built-in preview has no primary argument for), then `toolInputPreview`. A tool with a `body` never folds into a run
  (`terminalBlocks`'s `alone`), because a folded body is a hidden one.
- **Statuses the reducer does not have** ride the row's note: `pending` reads `queued`, `awaiting-approval` and
  `denied` by name, a host-truncated output as `output truncated` (with `totalChars` when given), and an ended call
  with both `at` and `endedAt` leads with how long it took. Both waiting states map to the reducer's `running`. A
  `warning` notice is drawn by the view in yellow, since the reducer knows only `info` and `error`.
- **A custom item maps to an empty assistant row** that the host renderer replaces whole, because that kind can nest
  under a sub-agent; a custom type with no renderer is dropped before mapping. `notice`, `turn-end` and `file` have
  no parent in the reducer's types, so a `parentId` on them is ignored. An assistant message with an `author` or
  `attachments` is drawn by the view too (name line, text, media), since the reducer's assistant row has neither.
- **Ids are made unique and nesting is flattened in the mapping.** A repeated id keeps its first item and suffixes
  later ones (`~2`, `~3`), so no row key, source or cached row is shared; a child's `parentId` means the nearest tool
  with that id before it, and a prompt's `toolId` the call still awaiting approval (`promptTool`). `terminalBlocks`
  nests only under a top-level call, so a deeper descendant is re-parented to its top-level ancestor and a parent that
  is no tool here (or a cycle) is dropped. A `TaskRow` whose task has a host drawing takes the registry title and
  summary and, opened, ends with the task's own `ToolRow` (output, images, body); without a drawing it is unchanged.
- **Every address is untrusted** and passes `lib/url-policy.ts` at the sink, not at the caller: `safeLinkUrl` (http(s),
  blob, page-relative) in `FileRow` and the view's file and attachment links, `safeImageUrl` (those plus
  `data:image/`) in `TerminalImageBox`, the attachment opener and `ImageViewerProvider`. An address is resolved through
  `URL` against the real `document.baseURI` and the **resolved href** is what gets written, so `java\nscript:` is read
  as what a browser makes of it and what was judged is what loads. `https:host/x` and `https:/host/x` are refused
  outright: against an https base they are a path, against an http one another host. `remoteHost` judges the resolved
  origin against `location.origin`, so protocol-relative addresses and relative ones under a foreign `<base>` count as
  remote; without a document (tests, SSR) every absolute http(s) address is remote and a relative one stays as written.
  A user attachment's name opening a remote image on click is intended: the click is the consent. The view draws tool images itself from
  `ToolDrawing.images`, keyed by address (a replaced image is a new box), and an http(s) one is a host-name
  placeholder unless `remoteImages` is set; the `result.images` refs it still maps exist only for the height estimate.
- **`body: null` means no output at all**: no text, images or live tail.
- **`sameValue` is by value for plain records and arrays only**; a Date, Map or class instance is equal only to
  itself. `safeJson` (format.ts) backs `toolInputPreview` and `inputSummary`, so a BigInt or a cycle in a tool input
  cannot throw in a row or in the height estimate.
- **The working row follows the visible tail**: streaming reasoning hides it only when reasoning is shown.
- **Prompts draw only with `onPrompt`**, one at a time under the scroll area. Esc or "Chat about this" on a question
  answers `{ kind: 'dismiss' }`; an approval has no dismissal, only its options, and shows the gated tool's whole
  input behind a disclosure. `QuestionForm`'s `tabEscapes` lets Tab leave at either end; the product's own question
  prompt keeps trapping it.
- **`PromptInput` drops a repeated Enter**: the Enter that opened a note field is still held, and its repeats would
  send the note empty.
- **`Choices` ignores a repeated activation key** (`lib/choice-keys.ts`, every prompt in the product included): the
  list focuses its first option on mount, so a digit, Enter or Space held from the previous prompt would otherwise
  answer the next one. Arrow keys still repeat; a digit with Ctrl, Meta, Alt, Shift or during composition is not a choice, and an Enter
  or Space so modified is swallowed, or the focused button would take it as a press.
- **The lane speaks the model**: `TranscriptViewLane` gets `TranscriptViewRow`s (the model items a row draws), never
  the internal blocks.

**The experience layer is opt-in (`SessionPanel experience`, `components/agent/experience.tsx`).** Off, the panel
draws exactly as before; `packages/web` and `apps/embedded` do not pass it, the VS Code panel does (setting
`workerdeck.transcript.experience`). On, the panel stamps `data-experience` on its root, which scopes every style
of the layer (`styles/terminal.css` § Experience), and wires:

- **A speaker lane** through `TranscriptLane` (`render`, `heading`, `footer`, `band`): a 28px face where the
  speaker changes, a name line over the turn, the "Approved by" footer under a tool row, and a band hue for a
  person's prompt (`data-band` and `--h` on `.term-lane-row` and on the pinned head, so the pinned copy keeps the
  tint). The lane is off inside a sub-agent frame. Who speaks is not the lane's to decide: `protocol/src/speakers.ts`
  holds the rules (`messageSpeaker`, `speakerKey`, `speakerLabel`, `turnSpeaker`, `headingSpeaker`), `lib/speakers.ts`
  reads a row into them (`rowSpeech`), and the `*.speakers.json` conformance goldens hold the Rust core to the same answers.
- **`SpeakerProvider`** (`terminal/peer-names.tsx`): with `headings` the rows leave out what the heading says: the
  inline author on a user row, the `allowed by` note on a tool row, the peer glyph row. A peer send then draws its
  own "Self to Target" line and the lane skips its heading; the row after it gets the plain heading back. A leading
  "Name: " signature on peer text is dropped. `Transcript keepAuthors` keeps your own authorship on the items, so
  your turns and approvals are named too ("You").
- **Identity is one hue** (`lib/identity-hue.ts`): `personHue(author)` hashes `authorKey` onto a fixed list;
  `agentHue(info)` is the face's head swatch (the backdrop under a steel head), so a name agrees with the face
  beside it. Lightness and chroma are the theme's (`--xp-l`, `--xp-c`), never the identity's. A host with High
  Contrast themes sets its own values (the VS Code webview does, in `webview/styles.css`).
- **A person's face** fills the rounded `.xp-tile` or falls back to the initial in their hue. `PanelPictures`
  batches visible authors, approvers and reaction keys and refreshes on the picture version from `usePresence`.
  This keeps past rows current without rewriting the transcript. `ViewerPictureProvider` supplies the sidebar
  client by host. Each client shares a blob URL per person and revision until its last face unmounts. An agent's face is
  the product `AgentAvatar`, drawn idle in the lane; only the live bar's face shows the live pose.
- **The approval card**: `ApprovalPrompts card` washes the prompt yellow and colours its rules;
  `TerminalPermissionPrompt card` replaces the title with "Approval needed · asked Ns ago" over `Name(subject)` and
  the description. `askedAt` is the tool call's own event `ts`. Plan and shell prompts keep their titles. The
  choices, keys and deny note are the product's, unchanged.
- **Fresh approvals** (`useFreshApprovals`): an approval is fresh only when its `permission_resolved` arrived live,
  past the attach frame's `lastSeq` (`lib/live-watch.ts`, the same boundary the live bar folds on), so a first
  attach, a warm cache and a reconnect replay never produce one. Only a fresh allow flashes and throws confetti,
  once; a denial never does. Reduced motion gets neither: `lib/reduced-motion.ts` reads the OS media query and the
  `vscode-reduce-motion` body class (`workbench.reduceMotion` reaches a webview only as that class). The footer
  names every answered call of a row, a Task's own call and its children included (`answeredCalls`).
- **The live bar** replaces the transcript's working row (`Transcript workingRow={false}`): face, name, activity
  and timer from `agentStatus` (`lib/agent-status.ts`), the one status the agents list reads too. The panel passes
  its own readings as `live`: its transcript status, its pending approvals, and the activity from `useLiveActivity`,
  which seeds from the `attached` frame itself, in the handle's listener and not after a render, and folds only
  events after its `lastSeq` (replay coalesces status changes, so it is never folded alone). Before the first frame
  it is `undefined` and `agentStatus` reads the info's activity; after it, a fold that holds none is `null`, so a
  stale `info.activity` never comes back. With `experience` off the panel hands these hooks no handle: no
  subscription, no extra render. The bar draws nothing while idle. Its `right` slot and
  the lane's `footer` are the seams presence and reactions build on.
- **Presence** (`components/agent/Presence.tsx`, the pure rules in `presence-view.ts`): the panel calls
  `usePresence(handle, presenceFocused)` once and draws from its result, nothing else reads the handle. The live
  bar's `right` slot gets `LivePresence` only when somebody other than this viewer is here (`hasCompany`): a viewer
  alone draws nothing, though the count itself includes them ("N here"). Up to four faces (`PersonFace`), then `+N`;
  under 400px the faces go and the count stays. Typing is one bar per other person, its width a step function of the
  draft length (`typingBarCh`), never word shapes; this viewer's own draft and a sample without a face are not drawn,
  and a typing face wears a ring in its hue. The hook expires samples, so the ui runs no timer.
- **Reactions** ride the lane's `footer`, after "Approved by" (`useExperienceLane`'s third argument,
  `useRowReactions`). A row's targets are its real top-level items (`rowReactionTargets`): a user prompt, a finished
  assistant text, a tool call; a folded run names its children, a Task only its own call. Streaming, queued, nested
  and fallback-id rows (`user-<seq>`, `text-<seq>`) have none. Marks group per emoji in `REACTION_EMOJI` order with
  the reacting faces; a click toggles this viewer's own. The picker is absolutely placed at the row's top right (on the
  name line when the row has a heading), shown on row hover or keyboard focus, so a row without marks keeps its
  height (the transcript is virtualized; a hover must never resize a row). A row without a heading shares that
  line with its inline actions, which move left by the picker's fixed width (`--xp-pick-w`) so neither covers the
  other. The pinned prompt's copy of a row draws no reactions (it is `aria-hidden`; nothing in it may take focus).
- **Row marks are drawn** (`components/terminal/row-mark.tsx`). `SessionPanel` wraps the transcript in
  `DrawnMarksProvider value={experience}`; every row passes `Row glyph` a `<RowMark name>` whose children are the
  classic glyph, so with the layer off the output is the same text as before. On, a mark is one 12 unit SVG
  (`.term-rowmark`) sized `--term-font-size - 1px`, a whole pixel because the font size is. The shape carries the
  state, the gutter's tone only reinforces it: a circle says, a diamond does (`toolMarkName`: outline waiting on
  approval, a coral segment travelling the outline while running, filled when done, a cross when failed), a square is
  a todo, a triangle a notice. A todo's mark sits in a `2ch` cell (`.term-rowmark-cell`) because `height.ts` counts
  the classic `todoLine` string, glyph plus space. The prompt chevron takes the row band's `--h`. The thinking mark
  breathes only while its thought is live: `liveThoughtIds` (`@workerdeck/react`) names a thought that still has its
  streaming id, in a `running` session, with no text streamed after it in the same lane (main turn or one subagent);
  `LiveThoughtsProvider` hands that to `ThinkingRow`, so the item shape is untouched and a replayed or whole-delivered
  thought stays still. The looping
  parts run on the motion clock and stop under reduced motion. The composer's glyph button, the prompts and
  `WorkingRow` (never drawn with the layer on) keep their text glyphs, and so do the native clients.
  Without `setReaction` (a past conversation, a read-only panel, an engine without stable ids) the marks are read-only
  and rows without marks get no footer. A failed write is dropped silently: the next snapshot is the truth, and a
  second click on the same mark is ignored while the first is in flight.

## `packages/web`

dashboard (TanStack Router, hash history); create forms are engine-aware via
`src/lib/engine.ts`, reconciling sticky localStorage choices against the chosen profile, and
the session and job forms are **one** component now (`components/RunForm.tsx`: `useRunForm`
owns the state and builds the shared `CreateSessionRequest` half, `RunFormFields` renders it
with `extras`/`actions` slots). They had been two copies that already drifted; the one
difference that is real - an interactive session pre-authorizes `bypassPermissions` because
the operator is present, an unattended job makes it an opt-in - survives as a parameter rather
than being flattened away. `questionBehavior` is the other parameterized difference: both forms
render `QuestionsField`, defaulting to `ask` for a session (someone is watching) and `auto` for a
job (nobody is). The layout is **four sections and a dialog**: every nav entry
(Sessions, Gateways, Jobs, Profiles) is a *list on the left, detail beside it* pair, so each
names its own sidebar in `AppShell`'s `NAV` rather than mounting one from a route -
navigating within a section must not replace the list you picked from, which is the whole
point of the shape. The frame around all four is **one surface**: `.app-frame` in
`styles/globals.css` repoints `--bg` and `--bg-surface` at `--sidebar`, so the sidebar, the
detail bar, the workspace's tab strip and file rail, the panel and the terminal transcript's
ground are the same grey. A detail pane on a different ground from the list it was opened from
reads as a second window inside the first. A token repoint rather than restyled components,
and it deliberately leaves alone everything that separates itself by *contrast* -
`--bg-elevated` (dialogs), `--bg-code`, the row fills, every border. It has to set
**`--surface` as well as `--bg-surface`**, and that is the trap: `bg-surface` maps to
`--color-surface: var(--surface)`, and `--surface: var(--bg-surface)` is declared on `:root`, so
it computes there once and the resolved colour inherits down - redefining only `--bg-surface`
lower changes nothing for anything spelled `bg-surface`, which was every piece of chrome in the
frame. Any override of a token with an alias in `theme.css`'s bridge block must set both halves
(`docs/GOTCHAS.md`).
`components/shell/SidebarFrame.tsx` is the chrome they share (view
header, collapse toggle, per-section persisted width in `lib/sidebar.ts`) and deliberately
owns nothing else: the rows, filtering and empty state have nothing in common beyond sitting
in the box - except the row, which is `SidebarRow`: title top-left, status
top-right, description bottom-left, hover actions bottom-right, in a rounded
inset card. **Fill means hover and only hover** - it stays on the row whether
or not it is selected, because a selected row still has to answer the pointer.
Selection is an accent bar in the gutter instead, run flush to the sidebar
edge (squared left corners) with `ml-0` handing the border the 4px the margin
was holding, so text does not shift sideways as a row becomes the selected
one. The shape is `ui`'s
`rowShapeClass`, and it is these **three** sidebars' - the sessions list left it
for `SessionItem`'s filled card when the design unified the two clients, and
`--row-active`, the tint under the accent bar, stays **alpha** for exactly that
reason: it lands on whatever the host paints behind it. The hover fill is
`--row-hover`, and it is now **flat** (VS Code's `list.hoverBackground`), where
it used to be alpha for the same host-agnostic argument. The design draws one
hover, so this is one colour; the hazard the alpha was guarding is real and has
a name - `bg-surface-hover` on the dark sidebar resolved to #141414 against
#131313, one step of 255, and the hover state simply did not exist - and the
guard against it now is that both flat values are picked against the sidebar
fills we actually ship (`--sidebar`), and that the extension repoints them at
`--vscode-list-*` rather than inheriting. The scroll container carries **no side padding**, so the
bar reaches the sidebar's edge; everything that is not a row (the filter bar,
the subset line, group labels, empty states) pads itself. No leading glyph - an icon in front of the title pushes the one
thing you are reading off the left edge, so an engine mark goes on the
description line where it lines up *under* the title. Both lines are real
buttons and the wrapper is only styling: a `div` with an `onClick` looks
identical and is unreachable by keyboard, and one button around everything
cannot hold the actions. Every detail page wears a `DetailBar` -
breadcrumbs left, the page's actions right - so the thing telling you where
you are does not scroll away, which is what an in-body `<h1>` did. Its
`rail` is optional *and its absence is meaningful* - sessions collapse to
engine mark + state icon because that really identifies a row, jobs and profiles collapse to
the expand button rather than a column of identical glyphs. Every `+` opens a **modal** (a
create is a decision you finish and return from, never a screen you navigate to), and
**Settings is a dialog at the foot of the nav**, not a fifth section - it is a preference
sheet, and a destination that spent the whole window on four rows of selects was the wrong
trade. What is left in it is only what this
*browser* holds: theme and the agent-view preferences (font size, row actions, thinking,
catch-up). There is no style or font choice: the terminal is the only renderer, and a control
that changes nothing is worse than an absent one. The run
**defaults moved to the profile** - `ProfileInfo.defaults` already existed and the gateway
already applies it to any field a create request omits, so a per-browser copy was a second
answer to a question that had one. The profile editor picks the model from *that profile's*
catalog (the same `engineFormOptions` resolver the create forms use) rather than a text box that
could name a model the engine has never heard of, and `useRunForm` resolves the permission mode
most-specific-first: this run's pick → the profile's default → a per-kind fallback that stays
hardcoded, because an unattended job stopping at every file write has not run. Gateways lives in exactly one place
now, its own section, having been a hover-icon strip pinned under the sessions list.
Jobs are **read-only**: a job's page is the session workspace under `readOnly`, so the
transcript streams and the files browse but nothing types into a run the queue owns -
Cancel stays, because abandoning a wait is a queue action rather than a turn. `useJobs` is a
module-scope store for the same reason `useSessions` is: the sidebar, the empty pane and a
job's page mount it at once, and three copies would be three queue sockets answering from
three snapshots. `useJobs`, `useSessions` and `useProfileList` are each a `createPolledStore`
(`lib/store.ts`): concurrent refreshes share the pass in flight, the first subscriber triggers a
load, and an `intervalMs` poll runs only while something is subscribed. The sessions poll keeps its
own adaptive timer (5s idle / 1.2s busy) on top, and jobs detach their queue socket in `onIdle`. The
session runner is `@workerdeck/ui`'s `SessionWorkspace` - the dashboard adds only the header, so a
session feature belongs in `ui`/`react` and every embedder gets it too. The open shell is a URL
round trip like the sub-agent one, `?shell=<id>&shn=<nonce>`: the nonce is what makes asking twice
for the same shell count twice, and the withdrawal must spread `subagent`/`sn` through unchanged
rather than withdrawing with `search: {}` the way the sub-agent branch does (`docs/GOTCHAS.md`
§ Shell sessions has the ping-pong that causes). The sessions list is
`SessionBrowser` over protocol's view model, with `useViewConfig` persisting the
filter/group/sort (minus `search`, which always starts empty, and `scoped`, which a dashboard
has no folders to mean anything against). Unread rides `useUnseen` - one module-scope
`Watermarks` over `localStorage`, because two hooks with two copies would each answer from
their own stale snapshot - and the session route both feeds it and reads it once at mount for
the panel's catch-up row. **The mark advances off the same record the badge counts from**, the
polled `useSessions` snapshots, and that is the whole rule: two other sources look right and
are not. `onVitals` fires as the socket's readings change and stops with the turn's last event, but the row that
*ends* a turn reaches the registry after them, so the session you sat and watched kept a badge
for the rows it finished with; `useSessionInfo` is one GET at mount and is never polled, so an
effect on its `activityCount` fires once and never again. `onVitals` still carries `itemCount`
- the socket is its only source and the catch-up row reads it - and `document.hidden` is held
as **state** behind a `visibilitychange` listener, so returning to a tab left mid-turn clears
the badge instead of waiting for the next row. The registry poll
is adaptive (5s idle / 1.2s while anything is working or awaiting approval), re-armed on the
regime rather than per response. Rename is a gateway edit (`PATCH /sessions/:id`), reached
from the row's pencil rather than the extension's double-click: here a single click
navigates, so the first click of a double-click would already have left the page. Published
as prebuilt static files with **zero runtime deps** - React/router/Tailwind are compiled into
`dist/`, so every one of them is a devDep; the entry (`entry.mjs`, hand-written, never bundled) is
a path to `dist/`, not a component. One constraint is still baked in at build time: no vite
`base`, so it must mount at a domain root.
It is **multi-gateway** (`src/lib/hosts.ts`), the mirror of the extension's `HostStore` and
iOS's - and the browser's constraint is what shapes it. There are two kinds of host. The
**implicit** one is the gateway that served the page: same origin, so the login cookie rides
its REST *and* its upgrades, no key is stored and none can be entered. It is **discovered**
(`GET /auth/status`, shape-checked - "it replied 200" is not "it is a gateway"), never
assumed, so a standalone build starts empty rather than inventing a localhost entry. **Added**
hosts are typed in with the gateway's key, and `hostAuth()` in `packages/client` is the one
place that builds their requests: `Authorization: Bearer` on REST, `?key=` on the WS upgrade,
because a tab cannot header an upgrade and the cookie is another origin's. Cross-origin REST
additionally needs the gateway to run with `--cors-origin` (see `packages/server`'s `cors`).
The implicit host keeps the id `'gateway'`, which is what the single-gateway build used, so
existing watermarks keep counting instead of resetting to unread; routes carry the gateway
(`/sessions/$hostId/$sessionId`) because a session id is unique only *within* one. Everything not yet per-gateway - jobs, profiles, the create
form's pickers - goes through `primaryClient()` and says so; `lib/client.ts` is that accessor
now, not a module-scope singleton.

Serve hashed assets `immutable` and `index.html` with `no-cache`, or a deployed update never
reaches a browser that already has the old one. Routing needs no server support at all - the app
uses hash history, so only `index.html` is ever requested.

**Agents.** The dashboard creates agents only, and every agent starts inside a project. The header
button is a split button: the main half (a folder-plus) opens `NewProjectDialog` (a gateway select when there
are several, a required folder, then, for a folder that resolves to no project, a project name (empty uses the
folder name) and glyph), which posts `POST /v1/projects` and creates no agent. A folder already in a project shows
that project's name and the button lists it; one whose project file cannot be read says so; a folder that does not exist says so and keeps Create disabled, as it is while the folder's identity
loads. The menu holds New project and Past agents. `useSessions` reads `listSessionsAndProjects`, and the sidebar
passes the projects to `SessionBrowser`, so an empty project gets a heading with a remove X (`DELETE
/v1/projects`). A project heading's `+` opens `NewAgentDialog`, its gateway and folder fixed (a required name,
profile, permission mode, model, effort, first prompt, the context-reset and sleep toggles, join a team).
`useHostMeta` reads each gateway's `/meta` once a minute for `keepAwake`. `CwdField` and `EffortField` are shared with `RunForm`. Card verbs live in
`SessionCardMenu`, the card's context menu (`SessionBrowser`'s `rowMenu`: right click, or a touch long press;
no hover icons and no `⋯`), errors as toasts; it ends with Delete agent or Close session. Drag to join and the menu's Join both go through `teamMove` in
`SessionsSidebar`: the outcome's message is
drawn under the card. The session header draws `AgentHeading` for an agent.

- **Conversations.** The session route takes `conversation=<n>` for a past conversation (read-only);
  without it the route is the current one, which a stable id makes reload-safe. Sub-agent and shell frames carry
  `conversation` along. Every card, named or not, has Conversations (the session's `conversations(id)` through
  `conversationList`) and one New conversation entry (in the card menu) with the discard confirmation
  (`useDiscardConfirmation`). The card menu reads `conversations(id)` when it opens, so Retry start
  (`retryConversationStart`) and Send again / Dismiss for an uncertain first message (`settlePendingPrompt`) are
  there for every session (`conversationRecovery`). Past agents in the New dropdown, Delete agent... (confirmed,
  `expectedGeneration`). A retired agent with a `handoff` (a temporary member that called `agent_done`) reads
  "Done", with its summary, commits and open items under its row. A temporary member's card menu has Keep agent.

## `packages/cli`

**Once the gateway serves, an unhandled rejection or an uncaught exception is logged, never fatal**
(`lib/crash-guard.ts`, installed after `startInstance`, so a startup failure still exits): Node's default exit took
every session down for one session's bug (2026-12-09, an agy steer). The guard is a backstop, not a licence: a
rejection it logs is still a bug to fix where it starts.

published unscoped as **`workerdeck`**, the turnkey instance (`npx
WorkerDeck`): gateway + dashboard on ONE port via the server's `fallback` hook. Single-origin
is load-bearing, not cosmetic - a tab can't put a header on a WS handshake, so a cookie is the
only credential it can present on an attach, and cookies are per-origin. `--auth-key` is one
secret over two transports (login-page cookie for browsers, header for services); a config file
supplying its own `authenticate` turns the built-in off entirely rather than layering. Option
precedence is **narrowest wins - flags > env > config file > defaults** for every scalar (`port`,
`host`, `authKey`, `stateDir`, `web`), but the *list* options deliberately do not all follow it,
and the split is by what a half-applied value would mean. `allowedOrigins` and
`insecureHosts` **merge** flags into the config file's entries: each is one more thing to accept,
so losing the file's half would silently narrow a gate the operator declared. `corsOrigins` and
`cwdRoots`/`fsRoots` **replace** when the flag side is non-empty. `--profile` replaces too, and
that one is a security decision rather than a convenience: a merged profile set is a credential
mix-up, so naming any profile on the command line means the command line names them all. That rule
is about *declared* profiles, and it is why the CLI also opens a **`createFileProfileStore` at
`<state-dir>/profiles.json` by default**, wiring up the runtime CRUD half of `/v1/profiles` that
was built and, until now, reachable from nothing: a profile added at runtime is a separate,
`managed`-flagged set that `declaredGuard` keeps out of the declared one, so the two never merge
and the dashboard's profile editor stops being dead UI. `allowedConfigDirRoots` defaults to the
**home directory** - the guard's real job at this authority level is refusing `/etc` and another
user's home, since an operator principal can already start an agent with `bypassPermissions` in
any cwd - narrowable with a repeatable `--profile-root` and refusable outright with
`--no-profile-store`, which also unhooks a store a config file supplied rather than leaving one
wired up under a flag that says off. No state dir means no store: management stays refused rather
than silently forgetting every profile on the next restart.
`parseArgs` (`config.ts`) is two lookup tables, switches and valued flags; a new flag is one row, and
`test/config.test.ts` pins every flag, alias and refusal message. The duration flags
(`--engine-sleep-after`, `--agent-sleep-after`) map `never` and `0` to `0`, which the server reads as
never; `--approval-timeout` maps them to `null` instead.

Browser
logins are durable (`auth-sessions.ts` → `<stateDir>/auth-sessions.json`, 0600) and the table is
keyed by `HMAC(secret, token)`, which is what makes the file worthless to a reader and makes key
rotation invalidate every cookie for free - see `docs/GOTCHAS.md`. Loopback
runs keyless; off loopback the CLI *generates* a key rather than serving open (persisted at
`<stateDir>/auth-key`, 0600), and only an explicit `insecureHosts` declaration
serves unauthenticated - `insecureHosts` entries double as accepted Host headers. The
resolve/materialize seam has an assert that must stay: see `docs/GOTCHAS.md`. **A keyless
gateway still checks where a request came from**: `createCliAuth` (`src/auth/auth.ts`, assembling
`origin.ts` for the Origin/CSRF verdicts, `throttle.ts` for the per-IP and global failure windows,
`secret.ts` for the digest-compared key and where a request may carry it, and `cookie-sessions.ts`
for the HMAC-keyed cookie table) refuses a foreign or opaque
(`null`) `Origin` on every `/v1` request and upgrade, and a cross-site (`Sec-Fetch-Site`) unsafe
request or upgrade that carries none, while an absent Origin stays a non-browser client and is
admitted. That is the only thing between a drive-by page and `POST /v1/sessions` with
`bypassPermissions` on the loopback default. `pnpm dev` in `packages/web` rewrites `Origin` in its
proxy for this reason. The **gateway key never reaches a child**: `cli.ts` reads
`WORKERDECK_AUTH_KEY` once and deletes it from `process.env` before anything spawns, and the engine
and shell env builders strip it (and `WORKERDECK_TOKEN`) again through core's
`withoutGatewaySecrets`, for embedders that never went through the CLI. A wrong key on the header or
`?key=` counts against the same per-IP window as `/auth/login` (never the global one, and never from
loopback, so one stale local client cannot lock the operator's others out). The dashboard's
`index.html` and the login page carry a **CSP** (`dashboardCsp` in `static.ts`): scripts from
`'self'` plus the hash of each inline script actually served, `'wasm-unsafe-eval'` for the tab-side
QuickJS sandbox, `img-src 'self' data: blob:` plus loopback, `connect-src` open because the
dashboard talks to other gateways, and `frame-ancestors 'none'`.
The web
dashboard is a real runtime dep on `@workerdeck/web` - `resolveWebRoot()` is just its exported
`dashboardDir` - so there is one dashboard, versioned in lockstep, not a vendored copy.
Also **holds the machine awake** while a session is waiting on it (`keep-awake.ts`,
`--no-keep-awake` / `keepAwake: false`), because a laptop sleeping mid-turn drops the socket and
burns the turn. CLI-only by design: a standalone gateway owns the machine's session, an
embedding host does not and must not have its power policy changed by a library it imported -
so the server holds nothing: it only reports the lock in `GatewayMeta.keepAwake` (the `keepsAwake`
option), and `SessionRegistry.observe()` watches registrations from outside the constructor. The
predicate is protocol's `wakeHolders`: a turn in flight (`starting`, `running`) or a running shell
marked `keepAwake`. **Not** an approval wait, unlike `guard`'s busy set: no model request is open
while a session waits on a person, so a sleep suspends it without costing the turn, and three
finished agents plus one on an approval card let the machine sleep. It is **recomputed from the registry, never
refcounted**: a count has to be decremented on every exit a session can take - closed, failed,
evicted, drained - and one missed path pins the machine awake until the gateway stops.
A 20s sweep is insurance on that recompute, not the mechanism. `--keep-awake always` (`keepAwake: 'always'`)
skips the observer and the sweep and takes the lock once at startup, for an always-on box; `/meta` adds
`alwaysAwake: true` and the coffee line reads "always on". Per-platform it is one child
process (`caffeinate -i -w <pid>` on macOS - never `-d`, keeping the screen lit was not what was
asked for; `systemd-inhibit --what=idle:sleep --mode=block` on Linux), and both tie the child's
life to *this* pid rather than to a kill we might not get to make, so a **SIGKILLed gateway
releases within seconds instead of pinning the machine until reboot**. A missing binary is not
an error: the gateway starts and runs normally on a box with neither. Also
hosts `workerdeck guard` - *policy*, not a server route, and the enumeration of what a restart
costs: an in-flight turn dies with the process (the CLI subprocess and the provider request both
go), a pending permission request dies with it, and a running job is left claimed. One more
depends on configuration rather than state, so it has an opt-out flag by which the operator
**asserts durability**: `--allow-queued` (queued jobs survive only in a durable `QueueAdapter`). Exit codes are 0 safe, 1 busy, 2 could not tell (bad URL, auth, an
unexpected response) - 2 is **never** treated as safe.

## `crates/` (Rust, native clients only)

One Rust core for `apps/native` (iOS and Android), linked as Rust crates by `apps/native/ext/wd-core`, so neither
platform becomes a hand mirror of the protocol and the reducer. **TypeScript stays the source of
truth** for the wire and the shared rules; the web, VS Code and the gateway never load
Rust (V8 replays the spike fixture in 72 ms, so there is nothing to win there). Why Rust and not
the Swift kit cross-compiled: `docs/NATIVE-CORE-SPIKE.md`.

**One app, two shells.** iOS and Android are the same app, so everything that is not drawing or
talking to the OS belongs here, not only the hot path: the transcript and session controllers
(expansion, presses, replay hold, attach and reconnect as sans-IO state), the view models (session
list, agents, pricing, usage, unread, watermarks), REST decode and request building. The platform
keeps networking I/O, key storage, pickers and
all UI. The Swift and Java views carry no logic: port it here first and point both platforms at it.

A Cargo workspace at the repo root (`Cargo.toml`, `rust-toolchain.toml`, `rustfmt.toml`), outside
pnpm's globs and invisible to turbo:

| Crate | Directory | What |
| --- | --- | --- |
| `wd-native` | `crates/core` | Pure, no FFI: decode, `apply_event`, rows, planner, markdown, height book, VT screen, `Engine` |
| `wd-native-ffi` | `crates/ffi` | The apps' door: UniFFI (lib `wdffi`), one `Session` object, byte snapshots per `docs/NATIVE-CORE-SNAPSHOTS.md`; consumed by `apps/native/ext/wd-core` |
| `wd-native-bench` | `crates/bench` | `wdbench`, the spike's workloads plus the `dump` / `dump-vt` cross-check modes |

Every module in `wd-native` began as a port of a file in `WorkerDeckKit`, the retired SwiftUI app's kit, and keeps
its names; the right column names where each module came from:

| Rust | Swift origin (retired `WorkerDeckKit`) |
| --- | --- |
| `protocol.rs` | `ProtocolTypes.swift`: unknown frame and event types, and modeled types with missing or mistyped required fields, decode to `Unknown` (the Swift `catch { .unknown }`); a scalar of the wrong shape reads as absent |
| `transcript.rs` | `Transcript.swift` (`applyEvent`); text is `Arc<str>` so a row rebuild clones by refcount |
| `rows.rs` | `Terminal/TerminalBlocks.swift` + `TerminalRows.build`: recap boundary, brief rows, sub-agent frames, `hideThinking` |
| `planner.rs` | `Terminal/TerminalPlanner.swift` (every expansion, press and frame branch, image boxes), plus `TerminalMetrics`, `TermFmt`, `ResultPreview`, `LiveTool` |
| `expansion.rs` | `Terminal/TerminalExpansion.swift`: `ExpansionKey`, `TermPress`, open/full/pending |
| `controller/session.rs` | The session connection as a sans-IO state machine: socket events and commands in, `Open`/`Send`/`Close`/`WakeAt` effects and app signals out; backoff, outbox, close-after-drain, acked prompts and `resync`, one rule set with the TS client (`plans/CONNECTION-PARITY.md`). Every gateway acks: an unacked prompt is resent after a drop, and an ack with `notDelivered` or `uncertain` hands it back (`take_undelivered`). Every command carries the conversation it was written for (the last attach's `session.conversation`, or a history socket's own n) and is never restamped; one written before any attach waits for it. `Close` means the host reports nothing more from that socket |
| `controller/live.rs` | `LiveSession`, the one session object: the connection, the reducer (attach seed, hydration), the replay hold over a buffered state, the seq index and `TranscriptView`, with connection state (`connecting`/`unreachable` before any open), a stale-attach resync (react's `staleAttach`), replayed running shells verified once, and one merged `WakeAt`. Effects are drained after every call; a burst of frames costs one view update |
| `controller/` | `TranscriptView` (the app's `TerminalTranscriptModel`: presses return effects such as `FetchResult` / `OpenSubagent` instead of calling closures), `ReplayHold`, `TranscriptSeqIndex`, `StickyPrompt`, `TranscriptScrollGeometry` |
| `vm/` | the `packages/protocol` view models (`session_list`, `agents`, `pricing`, `usage`, `watermarks`, `peer_mentions`, `checklist`, `tool_titles`, `model_menu`, `status_label`), `recap` (`packages/react`), `prompt` (`packages/ui`'s `permissionPromptModel`, `shell-request`, `question-answers`, plus the iOS whole-subject rule), `fmt`, `create_form` (the iOS `CreateSessionModel`, coercion after the web's `engineFormOptions`), `conversations` (`SessionAddress`, `address_of`, the conversation list and recovery, the cut's refusals and discard text); ported from TypeScript, not from the kit. `collate.rs` approximates `localeCompare` |
| `rest.rs` | the REST/wire records the view models read (`SessionInfo`, `ConversationsResponse`, ...), serde camelCase, unknown fields ignored. No lenient fields: a capability record must be whole, or the record it sits in does not decode |
| `rest/calls.rs`, `rest/error.rs` | the REST layer below: `WorkerClient.swift`'s paths and request bodies, and its error reading |
| `markdown.rs` | `MarkdownBlocks.swift` and a portable inline parser (Apple's `AttributedString(markdown:)` is not available off Darwin, and differs on an unclosed `**`) |
| `cells.rs` | `Terminal/TerminalCells.swift`: extended graphemes, the plain-ASCII fast path, the word wrapper |
| `book.rs` | `Terminal/TerminalHeightBook.swift` + `TerminalPlanCache`; 256 or more misses plan in parallel |
| `vt.rs` | `Terminal/VTScreen.swift` + `VTTypes.swift`; parsing is the `vte` crate, dispatch mirrors the Swift handlers |

**The REST layer.** The core owns every route it names: path (under the API base, ids through
`encode_component`), query, JSON body, and the reading of the answer. `rest::calls` has one builder
per endpoint returning an `HttpCall { method, path, body, generation }`. Every mutating session call names the
conversation it was written for (`generation`, which the platform sends as the `generationHeader()` header; the
gateway refuses a stale one with 409), and the cut routes carry it as `expectedGeneration`; three-state fields (`title`,
`statusLabel`, an agent's `lead`) are `Edit::Set` / `Edit::Clear` / absent. `rest::error::classify(status,
content_type, body)` turns an answer into `RestError { status, kind, message }` with
`answer_error`'s rules: status 0 is `Transport`, 401/403 `Auth`, anything not JSON (the dashboard's
HTML behind a wrong key or path) `NotGateway`, then `NotFound`, `Conflict` and `Refused` carrying the
gateway's own `{error}`; a 204 is a success. The FFI exports them as free functions (`*_call`,
`session_request_call` for a live session's `Request` effect, `rest_error`). The apps keep only
transport (nsh `fetch` in `apps/native/ext/wd-core`): base URL, auth
header, TLS, timeouts, and byte fetches, where any 2xx is the answer. A body a core view model eats
(`SessionList.set_host`, `set_meta`, `set_profiles`) goes to it whole. Moved so far (R1): sessions
list, get, update, sleep, delete, stop and background task, kill shell, resolve permission, agents
list, retire, update, avatar reroll, meta, profiles; then (R2) create session and agent,
SDK sessions and profile detail; then (R3) attachment upload and fetch, MCP list
and action, shells list, get and output, host files (roots, list, find, read, write), produced
files, project icon and tool result (text and image). The native apps serve Claude
and Codex sessions only, so a provider session's file store (`/sessions/:id/files`) has no call here. An upload is the one call
with a raw body: the core names the path (`?name=`), the platform sends the bytes under their
media type. A screen that decides things from an answer takes it
whole as an `HttpAnswer { status, content_type, body }` (status 0
for no answer) and reads and classifies it itself; a body that does not parse is `Unreadable`.

**R3's view models.** `vm::host_files` (FFI `HostFiles`, `HostFileEditor`): `HostFiles.session(cwd)`
asks `/fs/roots` (a 404 is `Unavailable`, the gateway has no `--fs-root`), then lists the cwd (a
404 is `OutsideRoots`: every filesystem refusal is a uniform 404); `HostFiles.folders()` is the
folder picker, ready on the roots, keeping only directories and symlinks and clearing its error on
a good listing. Listings are cached under the path asked for and the canonical path answered, a
listing in flight is not asked twice, `force` refetches. The editor holds the draft; a utf8 read is
text, base64 is `Binary` and never editable; a save sends `expectedHash` (the read's, then each
save's own) and on success the text sent becomes the original; a 409 sets `conflict`, fixed by a
reload. `vm::session_extras`: `McpView` (FFI `McpServers`) groups servers by scope in Claude Code's
order (project, local, user, dynamic, managed, claudeai, then the rest alphabetically, no scope
being "other") with its titles, a status tint, `N tools` for a connected server, the server's facts,
Reconnect plus Enable or Disable only where `mcpServerActions`, the tool filter (trimmed,
case-folded, name or title or description) and `mcp__<server>__<tool>`; a refusal keeps the last
list and says why. `skill_sections` groups skills (repo, user, system, admin, then the rest,
capitalised). `SessionExtras` reads `GET /sessions/:id` for the menu (files once read, MCP and
skills by the resolved capabilities) and the info sheet. The composer's attachment state machine,
kind rules and can-send are still Swift (the composer slice); only the upload call moved.

**The create form** is `vm::create_form` (FFI `CreateForm`, built by `CreateForm.agent` over the `SessionList`, whose meta and profiles seed it and which it feeds
the `/profiles` body). The app binds `CreateFormFields` through `update`, which answers the fields
as kept: the form preselects `ProfileInfo.defaultModel` and never sends an empty model; a profile change
adopts that profile's default mode, its default model too while the old default was untouched, and snaps
a mode, a catalog or provider model, or an effort the new engine lacks back to what it offers (a catalog
model to the profile's default; the web's `engineFormOptions` rule). `state()` is everything else the form draws; `call()` is the create.
The request rules: trimmed strings, empty ones omitted (the model falls back to the profile's default); `cwd` omitted when the record says
`hostCwd: false`; bypass sends `allowDangerouslySkipPermissions`. It creates agents only (`POST /agents`), and
`can_submit` needs a trimmed name. With no record of its own, a profile reads
the static `ENGINE_CAPABILITIES` table (`ProfileEngine::capabilities`).

The scrubber (`scrubber.rs`, goldens below), prompt completion (`vm::composer_tokens`) and unread
(`vm::watermarks`) have moved into the core too. The plan, with its phases and decisions, is gitignored
(`_docs/plans/RUST-NATIVE-CORE.md`).

**Conformance goldens** replace "mirror by convention" for the reducer. `conformance/corpus.ts`
authors event sequences with the tape helpers in `conformance/tape.ts`, and
`pnpm fixtures:golden` folds each through the TypeScript reducer and writes
`crates/core/tests/conformance/<case>.events.jsonl` (the `ServerFrame`s) plus
`<case>.projection.json`. The projection is `projectTranscript` (`packages/react/src/lib/
transcript-projection.ts`, not exported from the package): the whole `TranscriptState` with keys
sorted and `null`/`undefined` dropped, minus the catalog (`capabilities`, `session`, `models`,
`commands`, `skills`), which pickers read through their own mirrors rather than the transcript.
It is deliberately broad; prune a field only with a reason, since a hidden field is drift that
passes. `crates/core/tests/conformance.rs` replays each case through `Engine`, projects with
`wd_native::projection::project` and diffs structurally (numbers compare by value). Its `PENDING`
list names the cases the port cannot pass yet and fails when one starts passing, so the list only
shrinks. CI runs `pnpm fixtures:golden --check`, so a reducer change that moves a golden fails
until the goldens are regenerated, and the `rust` job then shows what the port must follow. Case
ids come from the tape's running counter, so inserting a case renumbers the ones after it: append.

**The planner and the VT screen have no TypeScript counterpart** (the web has no line planner and
draws shells with xterm.js), so **Rust owns their goldens** (frozen from the Swift kit's output when
iOS moved onto the core and the kit planner and VT were deleted). `crates/core/tests/conformance.rs`
plans every case's transcript into `<case>.lines.jsonl` (one JSON line per planned line: tones,
gutter, text, inline runs as `[utf8Start, utf8Len, intent]`, columns, indent, band, flags) and feeds
every `conformance/vt-corpus.ts` input (`vt-<case>.vt.json`) into a `VtScreen`, writing
`vt-<case>.screen.json` (cursor, modes, title, bell count, every row as styled runs). With
`WD_CONFORMANCE_WRITE=1` it rewrites them; without, it fails on any drift. A planner or VT change
that moves a line is therefore a deliberate golden rewrite: after adding a case or changing either,
run `WD_CONFORMANCE_WRITE=1 cargo test -p wd-native --test conformance`, read the diff and commit it;
`every_case_has_its_golden` fails when one is missing. Each line also carries its tap target (`press`, spelled `toggle:call:<id>`,
`expandFull:<id>`, `openSubagent:<id>`, ...) and image box when it has one. Three more variants
per case: `<case>.open.lines.jsonl` (recap at the halfway item, every expansion key open, no
budgets lifted), `<case>.full.lines.jsonl` (`TerminalExpansion.everything`: budgets lifted,
truncated results fetching) and, for cases with sub-agents, `<case>.frames.lines.jsonl` (each
frame's rows collapsed then fully open, after a `{"frame": id}` header).
On the Mac the kit parses inline markdown with Apple's parser, so the line goldens follow
CommonMark there (intraword `_` is literal, for instance); avoid an unclosed `**`, where Apple's
parser keeps the markers and the portable one drops them.

**View-model goldens** are TypeScript-owned like the reducer's: `pnpm fixtures:vm`
(`conformance/generate-view-models.ts` over `conformance/view-models.ts`) runs the
`packages/protocol` functions and writes `crates/core/tests/view-models/<module>.<case>.json` as
`{input: {fn, calls}, output}`; `--check` runs in CI. Recap goldens ride the transcript corpus
(`<case>.recap.json`, every boundary), and so do the scrubber rail's (`<case>.scrubber.json`: the
web's `buildClusters` from `packages/ui` `terminal/scrubber-rail.ts` over synthetic row heights,
at the top, dense with a recap, bookmarks and an approval, and inside each sub-agent frame;
`tests/scrubber.rs` replays them through `wd_native::scrubber`). Numbers compare within 4 ulps (serde_json reads some
decimals one ulp off). Client frame encoding is pinned the same way: `pnpm fixtures:frames` drives
the real `@workerdeck/client` session handle over a fake socket and writes
`crates/core/tests/client-frames/commands.json`, which `tests/session.rs` replays.

Known representational gap: the kit and the port decode an `addressed` thinking block as plain
text, where the TypeScript reducer keeps a `thinking` item with `addressed: true`. The planned
lines agree; the projection does not, so `thinking-addressed` is pending until the port follows
TypeScript.

**The spike engine's binary wire** (`Engine`, which only `wdbench` drives now; the apps read the
snapshots in `docs/NATIVE-CORE-SNAPSHOTS.md`; little-endian, no version byte):

- Transcript snapshot: `u32 items, u32 rows, u32 totalLines, u32 lineCount`, then per line
  `u8 tone, u8 gutterTone, u8 flags (1 bold, 2 italic, 4 nested), u8 indent, u16+bytes gutter,
  u32+bytes text, u16 runCount`, runs of `(u32 byteStart, u32 byteLen, u8 intent)` with intent
  bits 1 em, 2 strong, 4 code, 32 strike. Tones in order: fg, bright, dim, faint, mark, blue,
  green, red, yellow, magenta, peer, diffAdd, diffRemove, diffContext, diffNumber.
- VT snapshot: `u16 cols, u16 rows`, then per row `u16 runCount`, runs of `u32 fg, u32 bg`
  (0 default, `0x01000000|index`, `0x02rrggbb`), `u8 attrs` (1 bold, 2 dim, 4 italic,
  8 underline, 16 inverse, 32 strike), `u32+bytes text`.

- **Agent faces (`vm::face`).** The `face.*` goldens cover `resolveAgentFace`, the UTF-16 FNV-1a
  animal fallback for missing or unfamiliar animals, `projectSwatch`, `agentHue` and `faceStateOf`.
  `FaceSpec` carries the Fold animal, colour, activity kind, phase and state. The list poll refreshes
  the animal and colour for an open session while the live connection supplies its pose.
  `face_drawing` uses the generated `fold.json` geometry and `face_motion_tables` supplies the animation samples.

- **Conversations (`vm::conversations`), protocol 2.** A screen points at a `SessionAddress { id, conversation }`:
  the stable session id, and a past conversation's n or none for the current one (`address_of` reads a bookmark's or
  a notification's n equal to the current one as the current address). There is no follow, selection or supersede:
  the cut closes the socket and the reattach shows conversation n+1 under the same id. A history socket
  (`socket_url(.., Some(n))`, `Session::new(.., history)`) is read-only and keeps its n; chrome `historical`,
  `conversation` (the token every mutating call carries) and `can_new_conversation` (every live session). FFI:
  `session_conversations` (the sheet's rows by n, current on top), `conversation_notice` (a first message of unknown
  delivery, a failed start, each with its n), `discard_confirmation` (the `unconfirmed_input` / `input_changed` 409
  and what `discard_and_cut_call` binds), `uncertain_prompt_conversation` (a cut refused until Send again or Dismiss),
  `Session.past_view` over the session's own conversations list, `past_agents`, the Delete agent strings. REST:
  `conversations_call`, `new_conversation_call`, `discard_and_cut_call`, `retry_conversation_start_call`,
  `settle_pending_prompt_call`, all on `/sessions/:id/conversations`; an unnamed row never joins a team
  (`team_leads` is empty for it); `retire_agent_call` carries `expectedGeneration`.
  Bookmarks are kept per conversation (`host:id#n`); marks of the older shape are dropped. Dates format in Rust from
  a UTC offset the platform passes, not the locale.

## Public docs

The website and the public docs are a separate private repo, `workerdeck/website` (checked out beside this one as
`workerdeck-website`), served at www.workerdeck.io. A change here that alters documented behaviour needs the matching edit in
its `src/content/docs`, then `pnpm run deploy` there; pushing this repo deploys nothing. GitHub Pages only serves redirects from
the old addresses (`docs.yml`, `scripts/docs-redirects.mjs`), because published npm READMEs link to them for good.

## `examples` and `docs/assets`

`examples` - dev entries with root-level deps
the packages must not take, plus `dev-server.config.mjs`, which is what `pnpm dev:server` runs: dev
goes through the real CLI, so there is no second server entry point to keep in sync (config
files here stay literal - no env indirection, they are meant to be edited). `docs/assets` -
brand assets (rules in `BRAND.md`); the mark is inlined in `BrandMark.tsx`, the website header
and both favicons. Use the small cut for the dashboard rail and favicons.
