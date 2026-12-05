import type { HistoryReader } from './services/history-reader.ts'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { ClaudeAuthProbe, ClaudeModelsProbe, EngineAdapter, Runner, RunnerSnapshot, SessionRunnerConfig } from '@workerdeck/core'
import type { JobQueue, QueueAdapter } from '@workerdeck/queue'
import type {
  CreateSessionRequest,
  JobEvent,
  ModelRate,
  ProfileEngine,
  ProfileInfo,
  SdkSessionSummary,
  SessionInfo,
  Sharing,
} from '@workerdeck/protocol'
import type { AccountOptions } from './services/accounts.ts'
import type { BridgeHub, BridgeHubOptions } from './services/bridge.ts'
import type { AgentContextResetOptions } from './services/context-resets.ts'
import type { SessionNotificationOptions } from './services/notifications.ts'
import type { ParkErrorContext, SessionParkManager } from './services/parking.ts'
import type { RelayLinkOptions } from './services/peer-relay.ts'
import type { PeerServiceOptions } from './services/peers.ts'
import type { ProfileStore } from './services/profile-store.ts'
import type { AgentStore } from './services/agent-store.ts'
import type { ProjectArchiveStore } from './services/project-archive.ts'
import type { SessionRegistry } from './services/registry.ts'
import type { SessionRecords, SessionRecordStore } from './services/session-records.ts'
import type { ConversationCuts } from './services/conversation-cuts.ts'
import type { LifecycleLocks } from './services/lifecycle-locks.ts'
import type { ShellRegistry } from './services/shells.ts'

export type ShellAgentWriteOption = 'read-only' | 'gated' | 'allow'
import type { SpendStore } from './services/spend-ledger.ts'

export type SdkSessionLister = (options: { dir?: string; limit?: number; offset?: number }) => Promise<SdkSessionSummary[]>

export type Authenticator = (req: IncomingMessage) => unknown | Promise<unknown>

export type WorkerServerOptions = {
  authenticate?: Authenticator
  allowUnauthenticated?: boolean
  authorizeSession?: (principal: unknown, session: SessionInfo) => boolean
  allowedCwdRoots?: string[]
  hostFiles?: {
    roots?: string[]
    write?: boolean
    maxFileBytes?: number
    maxEntries?: number
    ignore?: string[]
    // Content search: a ripgrep path, or false to turn it off. Default: codex's bundled rg, then rg on PATH.
    ripgrep?: string | false
  }
  // `$` shell mode: the command runs on the host in a PTY in the session's cwd and its output lands in the transcript
  // and the model's context. It goes through NO permission flow - no permission card, no allowlist, no
  // disableBypassPermissions - hence its own switch, default off, offered to operators only (never a scoped
  // principal) on engines with a host cwd. No default wall clock; without `artifactDir` the shell index is
  // memory-only and every shell reconciles as ended on the next boot.
  shell?: {
    enabled?: boolean
    timeoutMs?: number
    artifactDir?: string
    artifactMaxBytes?: number
    artifactTtlMs?: number
    maxRunningPerSession?: number
    // The agent's own hand: `read-only` (default) offers shell_list/shell_read only; `gated` adds shell_run,
    // shell_write and shell_kill behind a permission card; `allow` adds them with no card beyond the engine's own
    // mode. Only a session an operator created is ever offered the write tools, whatever this says.
    agentWrite?: ShellAgentWriteOption
  }
  attachments?: {
    maxFileBytes?: number
    maxSessionBytes?: number
  }
  profiles?: ProfileInfo[]
  profileStore?: ProfileStore
  agentStore?: AgentStore
  projectArchiveStore?: ProjectArchiveStore
  allowedConfigDirRoots?: string[]
  // Connecting a Claude account to a managed profile through the official `claude setup-token`.
  accounts?: AccountOptions
  buildRunnerConfig?: (req: CreateSessionRequest) => SessionRunnerConfig
  basePath?: string
  fallback?: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  // Reported as `GatewayMeta.keepAwake` only: the host that holds the machine awake says so. The server holds nothing.
  keepsAwake?: () => boolean | 'always'
  cors?: { origins: string[] }
  maxBodyBytes?: number
  // `true` refuses bypassPermissions everywhere. `'sessions'` refuses it for sessions, agents and mode changes but lets an
  // operator submit a job in it; nothing typed, sent by a peer or queued by a context reset reaches such a job while it runs.
  disableBypassPermissions?: boolean | 'sessions'
  // How long a permission prompt or an AskUserQuestion may sit unanswered before the engine denies it.
  // Omitted or null: never - a prompt waits for a human for as long as the session lives. A session may
  // override it per request with CreateSessionRequest.approvalTimeoutMs.
  approvalTimeoutMs?: number | null
  requireApiKey?: boolean
  checkCredentials?: boolean | { probe?: ClaudeAuthProbe; timeoutMs?: number }
  // Asks each Claude profile's account for its model list at startup and on a profile save, without sending a prompt.
  probeModels?: boolean | { probe?: ClaudeModelsProbe; timeoutMs?: number }
  requireAvailableProfile?: boolean
  listSdkSessions?: SdkSessionLister
  queue?: QueueServerOptions
  // Session-to-session messaging (`peers_list` / `peers_peek` / `peers_send` on every engine). On by default; an
  // operator who wants sessions unable to see each other turns it off here.
  peers?: PeerServiceOptions
  // Dial out to a `workerdeck relay` so sessions can reach peers on other gateways. Needs `peers` on.
  relay?: RelayLinkOptions
  // Whom sessions answer to when their profile names no owner (the unnamed profile included). With several owners
  // across the profiles and no default here, a session whose profile names none is refused.
  owner?: string
  notifications?: SessionNotificationOptions
  // Stop a live session's engine child after it has sat idle with no client attached this long; 0 or omitted: never.
  engineSleepAfterMs?: number
  // How long a goal change waits for the engine before the route answers 202 and the agent tool answers "requested"
  // (default 5000): a Claude session applies a goal only after its running turn.
  goalConfirmWaitMs?: number
  // The same for an agent's session when the agent sets no `sleepAfterMs` of its own; omitted: 15 minutes, 0: never.
  agentSleepAfterMs?: number
  // Private or shared with other owners' shared agents (a card in their lists and messages, no more). `default` is what
  // a new agent gets when neither its request nor its profile's `defaults.sharing` says; `allowShared: false` refuses
  // sharing and stops publishing agents stored as shared, without rewriting them.
  agentSharing?: { default?: Sharing; allowShared?: boolean }
  // The `context_reset` tool: an agent clears its own conversation between turns and continues from a prompt it wrote.
  // Available unless `false`; a session gets it from its request, then its profile's `defaults`, then `default` here.
  agentContextReset?: false | AgentContextResetOptions
  // How long a new conversation's start may take before its handover answers without waiting further; omitted: 30 s.
  agentStartupTimeoutMs?: number
  // Reasoning effort per model, keyed by catalog value or resolved id; a profile's `defaults.efforts` wins per key.
  effortDefaults?: Record<string, string>
  bridge?: BridgeHubOptions
  sessions?: {
    store?: SessionRecordStore
  }
  parking?: {
    parkDelayMs?: number
    expiredGraceMs?: number
    persistLive?: boolean
    onError?: (error: unknown, context: ParkErrorContext) => void
  }
  // Rates the operator knows better than the bundled table does: an enterprise discount, a rate the
  // release predates, a provider the table has no row for. Keyed by canonical model id and merged over
  // `DEFAULT_PRICING` at start, for every pricing call this gateway makes and for the clients it tells.
  pricing?: {
    overrides?: Record<string, ModelRate>
  }
  spend?: {
    store?: SpendStore
    // Keyed by profile name, with '*' as the fallback. The operator's own flat fee, which the gateway has no way
    // to discover: a plan reports its tier, never its price.
    monthlySubscriptionUsd?: Record<string, number>
    onError?: (error: unknown) => void
  }
  createEngineRunner?: (context: EngineRunnerContext) => Runner | Promise<Runner>
  // Reads a past conversation from its engine's own store; the default spawns nothing that can resume it.
  historyReader?: HistoryReader
  engines?: Partial<Record<ProfileEngine, EngineAdapter>>
  // Errors the gateway swallows because nobody is waiting on them (a usage refresh, a queue stats frame, a webhook
  // that never answered). Silent by default; `where` names the site.
  onDiagnostic?: DiagnosticSink
}

export type DiagnosticSink = (error: unknown, where: string) => void

// The mutual-recursion seam: server.ts builds the services in dependency order, so the ones
// constructed first receive this record and read the later-built services through it lazily.
// Every field is set by the time any request runs.
export type LateBoundRefs = {
  registry?: SessionRegistry
  parking?: SessionParkManager
  bridge?: BridgeHub
}

export type EngineRunnerContext = {
  config: SessionRunnerConfig
  profile: ProfileInfo
  bridge: BridgeHub
  restore?: RunnerSnapshot
  id?: string
}

export type QueueServerOptions = {
  maxConcurrency?: number
  sessionTokenLimit?: number
  dailyTokenLimit?: number
  maxJobDurationMs?: number
  killGraceMs?: number
  retention?: { maxAgeMs: number; sweepIntervalMs?: number }
  adapter?: QueueAdapter
  webhookAttempts?: number
  webhookRetryDelayMs?: number
  onEvent?: (event: JobEvent) => void
}

// A point-in-time answer to "is it safe to stop yet?", as reported while draining.
// A live session handed from one server to another inside one process, which is what `--hot-reload` does: the
// runner object keeps its engine child alive, and `config` is the one fact the next server cannot rederive (a
// durable record strips `env`, `queryFn`, `historyFn` and `extraOptions`, and does not exist before `system_init`).
// `conversation`: the write token the old generation held, primed before the new one lets the carried runner write.
export type CarriedSession = { runner: Runner; config?: SessionRunnerConfig; conversation?: number }

export type DrainReport = {
  // Sessions mid-turn. These resolve on their own, so the drain waits for them.
  working: string[]
  // Sessions blocked on a human - a pending approval. The drain names these but never waits for them: nothing about
  // shutting down will answer the prompt, so waiting is a hang with better manners.
  awaitingHuman: string[]
  // True when the deadline passed with work still running.
  timedOut: boolean
  // Shells still running; a graceful close() kills them, so the CLI names them before it does.
  shells: { sessionId: string; id: string; label: string }[]
}

export type DrainOptions = {
  // Overall budget. The drain gives up and reports rather than blocking shutdown forever.
  timeoutMs?: number
  pollMs?: number
  onProgress?: (report: DrainReport) => void
}

export type WorkerServer = {
  server: Server
  registry: SessionRegistry
  queue?: JobQueue
  bridge: BridgeHub
  parking: SessionParkManager
  records: SessionRecords
  cuts: ConversationCuts
  locks: LifecycleLocks
  // Null unless `shell.enabled`. The CLI's force-shutdown path reaches `killAllSync` through it.
  shells: ShellRegistry | null
  // Rejects stored state this gateway cannot read, writing nothing. `listen` runs it first; a host with startup writes
  // of its own runs it before them. Covers the built-in stores; a custom store validates its own raw data.
  preflight: () => Promise<void>
  listen: (port: number, host?: string) => Promise<{ port: number }>
  // Let running turns finish before `close()`. A courtesy, never a correctness requirement: records are written
  // continuously, so a hard stop already loses nothing. Refuses new sessions for as long as it runs.
  drain: (options?: DrainOptions) => Promise<DrainReport>
  // Hands a live session out without closing it: unwatches it, detaches everything its registration attached, and
  // returns it with its config. Throws for a session `reloadPlan` says must not be carried by identity, because
  // handing one over is a bug rather than a condition. See docs/GOTCHAS.md under Hot reload.
  releaseSession: (id: string) => CarriedSession | undefined
  // The other half, and it must run BEFORE `listen()`: between the port opening and the adoption, an attach reads
  // the session's dormant record and resumes a second engine child on the same transcript.
  adoptSession: (carried: CarriedSession) => boolean
  // Keep the relay connection open across `close()` for the next module generation to adopt (hot reload).
  releaseRelay: () => void
  close: () => Promise<void>
}
