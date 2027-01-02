import type { PanelDirectory } from './lib/panel-tool.ts'
import type { WidgetDirectory } from './lib/widget-tool.ts'
import type {
  ContextUsage,
  CreateSessionRequest,
  ParkedQuestion,
  GoalInput,
  GoalSetter,
  AutoCompact,
  ContextLevel,
  InstructionScope,
  MessageAuthor,
  MessageOrigin,
  McpServerStatusInfo,
  McpSignIn,
  PermissionMode,
  PermissionRequest,
  PricingTable,
  ProfileEngine,
  SessionEvent,
  SessionGoal,
  SessionInfo,
  StatusLabel,
  StatusLabelInput,
} from '@workerdeck/protocol'
import type { SandboxVfs } from '@workerdeck/sandbox'
import type { AttachmentInput } from './lib/attachments.ts'
import type { AvatarDirectory } from './lib/avatar-tool.ts'
import type { ContextNoticeSource } from './lib/context-notices.ts'
import type { ContextResetDirectory } from './lib/context-reset.ts'
import type { CostLedgerState } from './lib/cost-ledger.ts'
import type { SessionInstructions } from './lib/instructions.ts'
import type { LocalCommandResult, LocalShellSource } from './lib/local-command.ts'
import type { PeerDirectory, PeerMention, PersonAttribution } from './lib/peers.ts'
import type { ShellAgentWrite, ShellDirectory } from './lib/shells.ts'
import type { QuestionDirectory } from './lib/question-tool.ts'
import type { GoalDirectory } from './lib/goal-tool.ts'
import type { AgentToolDirectory } from './lib/agent-tools.ts'

export type SessionEventListener = (event: SessionEvent) => void

export type EngineRunnerConfig = CreateSessionRequest & {
  epoch?: number
  pricing?: PricingTable
  env?: Record<string, string | undefined>
  instructions?: SessionInstructions
  instructionScope?: InstructionScope
  autoCompact?: AutoCompact
  defaultApprovalTimeoutMs?: number | null
  peers?: PeerDirectory
  panels?: PanelDirectory
  widgets?: WidgetDirectory
  // Set by the gateway only on an agent's session where it draws avatars; its presence is what offers `change_avatar`.
  avatar?: AvatarDirectory
  // Set by the gateway only where the agent may reset its own context; its presence is what offers `context_reset`.
  contextReset?: ContextResetDirectory
  // Set by the gateway only on an agent's session; its presence is what lets the engine tell the agent how full its context is.
  contextNotices?: ContextNoticeSource
  // Host-only, never persisted: the agent's own reason for the reset that opened this conversation, shown as its first
  // event (`conversation_reset` with `agentReason`).
  agentResetReason?: string
  shells?: ShellDirectory
  shellAgentWrite?: ShellAgentWrite
  // Stamped beside `shells` on a session an operator created: its presence is what offers `shell_propose`.
  shellPropose?: boolean
  // Stamped by the gateway at create time from the principal that asked, and persisted with the record: the shell
  // write tools are offered only to a session an operator created.
  createdByOperator?: boolean
  // Stamped by the gateway at create time and persisted with the record: where the engine keeps this conversation.
  engineHome?: { claudeConfigDir?: string; codexHome?: string }
  // The title a woken session last showed, ranked below the host's and the engine's, so it never freezes as a rename.
  fallbackTitle?: string
  // Set by the gateway on a dormant wake: the runner backfills, then waits for the first message to start its engine.
  startAsleep?: boolean
  effortDefaults?: Record<string, string>
  // The status label a woken session last showed; the event log takes over once it sees a set or a reset.
  statusLabel?: StatusLabel
  // The goal a woken session last showed; the event log takes over once it sees a change or a reset. A runner
  // reconciles it with what the engine itself restores and never re-sends it to the engine. `null` is a tombstone (the
  // goal was cleared) and differs from absent (never known): a cleared goal must not come back from the engine's store.
  goal?: SessionGoal | null
  // Set by the gateway; its presence is what offers the `goal_*` tools.
  goals?: GoalDirectory
  questions?: QuestionDirectory
  // Set by the gateway: the directory behind `agent_create`, `agent_update` and `agent_remove` (offered with `agentCreate`, a
  // lead an operator created) and `agent_done` (offered with `agentDone`, a temporary member).
  agentTools?: AgentToolDirectory
  agentCreate?: boolean
  // Set by the gateway for a lead an operator listed: its agent cards apply without a person, except bypassPermissions.
  agentAutoApprove?: boolean
  // Set by the gateway for an agent its config names a supervisor: offers `peers_interrupt` and `peers_deny`.
  peerSupervisor?: boolean
  agentDone?: boolean
  // Host-only: the session's lifetime counts when this conversation began, added to the log's own so
  // `activityCount` and `proseCount` never fall back across a cut.
  counterBase?: CounterBase
  // Host-only: the person who wrote `prompt`, and the first person to write in this conversation. History replay
  // stamps the second on a person's unwrapped message, since wrapping starts only once a second person writes.
  promptAuthor?: MessageAuthor
  firstAuthor?: MessageAuthor
}

export type CounterBase = { activity: number; prose: number }

export type RunnerSnapshot = {
  engine: ProfileEngine
  id: string
  createdAt: number
  seq: number
  events: SessionEvent[]
  vfs?: Record<string, string>
  state: unknown
}

export type SendMessageOptions = {
  origin?: MessageOrigin
  // Set only for a message a person typed, and only by the gateway's own send path: `origin` means
  // a model wrote this text, `mentions` means a human did, and the two are mutually exclusive.
  mentions?: readonly PeerMention[]
  // Gateway-only, never from a client frame: text the gateway wrote to wake the agent (a shell it waited on ended).
  // The echo is a synthetic user message, so it scores no unread and draws no user row.
  synthetic?: boolean
  // Gateway-only: the person who typed this. `attribution` wraps the model text in their `<from>` envelope.
  author?: MessageAuthor
  attribution?: PersonAttribution
}

export type ClearContextOptions = { agentReason?: string }

export type InputSnapshot = { revision: string; pending: number; peer: boolean }

export type SleepResult = { ok: true } | { ok: false; reason: string }

// `author` is the gateway's, for the `permission_resolved` event; it never reaches an engine.
export type PermissionDecision =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown>; author?: MessageAuthor }
  | { behavior: 'deny'; message?: string; interrupt?: boolean; author?: MessageAuthor }

export interface Runner {
  readonly id: string
  readonly pendingApprovals: PermissionRequest[]
  readonly vfs?: SandboxVfs
  start(): Promise<void>
  // Resolves once a resumed conversation's history is in the log (at once when there is none to read).
  backfilled?(): Promise<void>
  info(): SessionInfo
  subscribe(
    listener: SessionEventListener,
    afterSeq?: number,
    options?: { coalesceReplay?: boolean; truncateResults?: boolean; imageRefs?: boolean; slim?: boolean },
  ): () => void
  eventAt?(seq: number): SessionEvent | undefined
  sendMessage(text: string, attachments?: readonly AttachmentInput[], options?: SendMessageOptions): void
  queueLocalCommand?(input: LocalCommandResult | LocalShellSource): void
  // Re-reads the account's rate-limit windows and re-emits them as `rate_limit` events. Optional because only the
  // claude engine has a control request for it. Throttled by the implementation: an attach is a client's arrival,
  // not a reason to ask the CLI anything a second time within the minute.
  refreshUsage?(): Promise<void>
  mcpServers?(): Promise<McpServerStatusInfo[] | undefined>
  reconnectMcpServer?(name: string): Promise<void>
  setMcpServerEnabled?(name: string, enabled: boolean): Promise<void>
  // The CLI runs the OAuth flow, keeps the token and reconnects; the runner only relays the link and the redirect URL.
  // Undefined when the CLI signed in without a browser.
  startMcpSignIn?(name: string): Promise<McpSignIn | undefined>
  finishMcpSignIn?(name: string, callbackUrl: string): Promise<void>
  signOutMcpServer?(name: string): Promise<void>
  setTitle(title: string | undefined): void
  // Null clears. Emits `status_label`; the label shows on `info().statusLabel`.
  setStatusLabel?(label: StatusLabelInput | null): StatusLabel | null
  setQuestions?(open: ParkedQuestion[]): void
  // Goals (engines with `capabilities.goals`). Each resolves once the engine confirmed the change and the
  // `goal_changed` event is emitted; it rejects with the engine's refusal. Validation and provenance (`setBy`) are the
  // gateway's: the runner stamps what it is given. `pauseGoal` only where `capabilities.goals.pause`. `by` names who
  // asks: a runner may refuse an agent's change while a human's is still unconfirmed.
  setGoal?(input: GoalInput, setBy: GoalSetter): Promise<SessionGoal>
  // `by` is who asks; absent is the gateway itself (Stop, cut), never refused.
  clearGoal?(by?: GoalSetter): Promise<void>
  pauseGoal?(paused: boolean, by?: GoalSetter): Promise<SessionGoal>
  resolvePermission(requestId: string, decision: PermissionDecision): boolean
  interrupt(): Promise<void>
  // Denies every pending approval with the caller's message as one batch, then interrupts once; resolves to the count.
  interruptDenying?(message: string): Promise<number>
  // Resolves false when the record has no stoppable background task (unknown, settled, or not the engine's to stop).
  stopTask?(toolUseId: string): Promise<boolean>
  // Ctrl+B: the blocking tool call returns at once and the task keeps running. No id backgrounds every foreground task.
  backgroundTask?(toolUseId?: string): Promise<boolean>
  clearContext?(options?: ClearContextOptions): Promise<void>
  // Stops the engine child while the session stays registered; the next message wakes it. Refused, never queued.
  sleep?(): Promise<SleepResult>
  setPermissionMode(mode: PermissionMode): Promise<void>
  setModel(model?: string): Promise<void>
  setEffort?(effort?: string): Promise<void>
  // Applies to the running conversation; undefined goes back to the engine's own setting.
  setAutoCompact?(value: AutoCompact | undefined): Promise<void>
  // Messages the engine took in and has not consumed yet: a conversation cut waits until this is 0.
  pendingInput?(): number
  // False when the engine cannot tell consumed input from queued input; a cut then refuses rather than guess.
  inputConfirmable?(): boolean
  // What a confirmed discard-and-cut binds: `revision` moves on every input this runner takes and is never reused
  // by another runner; `peer` when a peer's message may be among the pending.
  inputSnapshot?(): InputSnapshot
  snapshot?(): RunnerSnapshot | undefined
  // A rebuilt engine process may count spend from zero or restore its own running total, and which one it did is
  // only knowable from the first reading it produces. `costState()` is what a park persists so the rebuild can tell
  // the restorable share from the rest; `carryCost` hands it back. Additive for codex and provider, reconciled for
  // claude - see `CostLedger`.
  carryCost?(state: CostLedgerState): void
  costState?(): CostLedgerState
  // The last full reading, persisted by a dormant or live park and handed back on the rebuild.
  carryContext?(usage: ContextUsage): void
  contextState?(): ContextUsage | undefined
  // The last context level the agent was told about, persisted and handed back beside the reading.
  carryContextNotice?(level: ContextLevel): void
  contextNoticeState?(): ContextLevel | undefined
  fail(message: string): void
  close(reason?: 'client' | 'server' | 'error'): void
}
