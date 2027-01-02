import type { ParkedQuestion, QuestionAnswer } from './questions.ts'
import type { ReactionsFrame } from './reactions.ts'
import type { Person, PresenceCommand, PresenceFrame } from './presence.ts'
import type { MessageAuthor } from './authors.ts'
import type { AgentConfig, AgentRef, SessionAgentRequest } from './agents.ts'
import type { StatusLabel, StatusLabelInput } from './status-label.ts'
import type { SessionActivity } from './activity.ts'
import type { ContextLevel } from './context-levels.ts'
import type { GoalCapabilities, GoalInput, GoalNotice, SessionGoal } from './goal.ts'
import type { ByModel, PricingOverrides, ProfileSpend } from './pricing.ts'
import type { SessionWorktree } from './worktrees.ts'

export const PROTOCOL_VERSION = 1

export const CONVERSATION_ENDED_CLOSE_CODE = 4011

export type SessionStatus = 'starting' | 'running' | 'awaiting_approval' | 'idle' | 'failed' | 'closed'

export type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto'

export type TextBlock = { type: 'text'; text: string }
// `addressed`: a thinking block written to the reader, not reasoning (GOTCHAS § Claude engine).
export type ThinkingBlock = { type: 'thinking'; thinking: string; addressed?: true }
export type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: unknown }
export type ToolResultBlock = {
  type: 'tool_result'
  tool_use_id: string
  content?: string | Array<{ type: string; text?: string; [key: string]: unknown }>
  is_error?: boolean
  truncated?: boolean
  total_chars?: number
}

export const TOOL_RESULT_HEAD_CHARS = 2_500

export type ImageRefPart = {
  type: 'image_ref'
  media_type: string
  bytes: number
  part_index: number
}

function base64Bytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding)
}

export function imagePartRef(part: { type?: string; [key: string]: unknown }, index: number): ImageRefPart | undefined {
  if (part.type !== 'image') {
    return undefined
  }
  const source = part.source as { type?: string; data?: unknown; media_type?: unknown } | undefined
  if (!source || source.type !== 'base64' || typeof source.data !== 'string') {
    return undefined
  }
  return {
    type: 'image_ref',
    media_type: typeof source.media_type === 'string' ? source.media_type : 'application/octet-stream',
    bytes: base64Bytes(source.data),
    part_index: index,
  }
}

export type UnknownBlock = { type: string; [key: string]: unknown }

export type PatchHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export type FilePatch = {
  path?: string
  kind?: 'create' | 'update'
  hunks: PatchHunk[]
  truncated?: boolean
}

export type ContentBlock = TextBlock | ThinkingBlock | ToolUseBlock | ToolResultBlock | UnknownBlock

export type MessageAttachment = {
  id: string
  name: string
  mediaType: string
  bytes: number
}

export type ApiMessage = {
  role: 'user' | 'assistant'
  content: string | ContentBlock[]
  model?: string
  stop_reason?: string | null
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_creation_input_tokens?: number
    cache_read_input_tokens?: number
  }
}

export type PermissionRequest = {
  id: string
  toolName: string
  input: Record<string, unknown>
  toolUseId: string
  title?: string
  displayName?: string
  description?: string
  decisionReason?: string
  agentId?: string
  expiresAt?: number
}

export type PermissionDecisionSource = 'client' | 'timeout' | 'policy'

export type UserQuestionOption = {
  label: string
  description?: string
  preview?: string
}

export type UserQuestion = {
  question: string
  header: string
  options: UserQuestionOption[]
  multiSelect?: boolean
}

export type QuestionBehavior = 'ask' | 'auto' | 'deny'

export function parseUserQuestions(input: Record<string, unknown>): UserQuestion[] {
  const raw = Array.isArray(input.questions) ? input.questions : []
  return raw.flatMap((entry): UserQuestion[] => {
    const q = entry as Partial<UserQuestion>
    if (typeof q.question !== 'string' || !Array.isArray(q.options)) {
      return []
    }
    const options = q.options.filter((o): o is UserQuestionOption => typeof (o as UserQuestionOption | undefined)?.label === 'string')
    if (options.length === 0) {
      return []
    }
    return [
      {
        question: q.question,
        header: typeof q.header === 'string' ? q.header : '',
        options,
        multiSelect: q.multiSelect === true,
      },
    ]
  })
}

export type ModelOption = {
  value: string
  resolvedModel?: string
  displayName: string
  description?: string
  primary?: boolean
  reasoningEfforts?: readonly string[]
}

export type SkillInfo = {
  name: string
  description?: string
  shortDescription?: string
  displayName?: string
  defaultPrompt?: string
  scope?: string
  enabled: boolean
}

export type SlashCommandInfo = {
  name: string
  description?: string
  argumentHint?: string
  aliases?: string[]
}

export type ContextUsageItem = { name: string; tokens: number }

export type ContextUsageCategory = {
  name: string
  tokens: number
  color: string
  // Absent means used. Deferred content is loaded on demand and does not occupy the window.
  kind?: 'used' | 'free' | 'buffer' | 'deferred'
  items?: ContextUsageItem[]
}

export type ContextUsage = {
  categories: ContextUsageCategory[]
  // The categories are estimates scaled to the measured total.
  estimated?: boolean
  totalTokens: number
  maxTokens: number
  percentage: number
  // Where the engine compacts by itself, in tokens; absent when auto-compact is off.
  autoCompactAt?: number
  model?: string
}

export type ContextReading = {
  totalTokens: number
  maxTokens: number
  percentage: number
  autoCompactAt?: number
}

export type RateLimitInfo = {
  status: string
  rateLimitType?: string
  utilization?: number
  resetsAt?: number
  isUsingOverage?: boolean
}

export type ToolExecutionStatus = 'pending' | 'settled' | 'failed'

export type ToolExecutionBackend = 'server' | 'managed' | 'remote'

export type ToolExecutionOutput = { type: 'text'; value: string } | { type: 'json'; value: unknown }

export type SessionEventBody =
  | {
      type: 'system_init'
      sdkSessionId: string
      model: string
      cwd: string
      apiKeySource: string
      tools: string[]
      skills: string[]
      slashCommands: string[]
      permissionMode: PermissionMode
      claudeCodeVersion: string
      mcpServers: Array<{ name: string; status: string }>
    }
  // `fresh`: a new run began while the status already read running (an engine-started turn), so per-run state restarts.
  | { type: 'status_changed'; status: SessionStatus; detail?: string; fresh?: true }
  | {
      type: 'capabilities'
      models: ModelOption[]
      commands: SlashCommandInfo[]
      defaultModel?: string
    }
  | { type: 'skills'; skills: SkillInfo[] }
  | { type: 'tool_titles'; titles: Record<string, string> }
  | { type: 'questions'; open: ParkedQuestion[] }
  | { type: 'checklist'; items: ChecklistItem[] }
  | { type: 'status_label'; label: StatusLabel | null }
  // `notice` marks the changes that earn a transcript row; one without is a state tick (codex usage) and coalesces.
  | { type: 'goal_changed'; goal: SessionGoal | null; notice?: GoalNotice }
  | {
      type: 'file_produced'
      fileId: string
      path: string
      mediaType?: string
      bytes?: number
      toolUseId?: string
    }
  | { type: 'model_changed'; model?: string }
  | { type: 'effort_changed'; effort: string | null }
  | { type: 'permission_mode_changed'; mode: PermissionMode }
  | { type: 'context_usage'; usage: ContextUsage }
  | { type: 'rate_limit'; info: RateLimitInfo }
  | { type: 'plan_info'; subscriptionType: string }
  | { type: 'engine_sleep'; asleep: boolean }
  | {
      type: 'conversation_reset'
      sdkSessionId?: string
      // Present when the session's own agent asked for the reset through `context_reset`.
      agentReason?: string
    }
  | {
      type: 'context_compacted'
      uuid: string
      parentToolUseId?: string | null
      // The same `uuid` is emitted twice: once with `pending` when the engine starts summarising,
      // once without it when the boundary lands, so one row settles in place. A reader that
      // never sees the first (an older gateway, a replay coalesced to the last) draws the
      // boundary alone, which is what it drew before.
      pending?: boolean
      trigger?: 'manual' | 'auto'
      preTokens?: number
      postTokens?: number
      error?: string
    }
  // The gateway told the agent how full its context is; `text` is what the agent read.
  | { type: 'context_notice'; uuid: string; level: ContextLevel; text: string }
  | {
      type: 'assistant_message'
      message: ApiMessage
      parentToolUseId: string | null
      replay?: boolean
      uuid: string
    }
  | {
      type: 'user_message'
      message: ApiMessage
      parentToolUseId: string | null
      replay?: boolean
      synthetic?: boolean
      attachments?: MessageAttachment[]
      patch?: FilePatch
      uuid?: string
      origin?: MessageOrigin
      author?: MessageAuthor
      shell?: ShellInfo
      // Sent while a turn ran: the engine holds it until an `input_consumed` names this `uuid`.
      queued?: true
    }
  // Queued `user_message`s, by `uuid`, that the engine has now taken into a model request.
  | { type: 'input_consumed'; uuids: string[] }
  | {
      type: 'stream_delta'
      event: { type: string; [key: string]: unknown }
      parentToolUseId: string | null
      uuid: string
    }
  | {
      type: 'turn_result'
      subtype: 'success' | 'error_during_execution' | 'error_max_turns' | 'error_max_budget_usd' | 'error_max_structured_output_retries'
      isError: boolean
      durationMs: number
      numTurns: number
      totalCostUsd: number
      result?: string
      errors?: string[]
      usage?: unknown
      usageByModel?: ByModel
      costUsd?: number
    }
  // `byPolicy`: already settled by the session's own policy, drawn for the record; nobody can answer it.
  | { type: 'permission_requested'; request: PermissionRequest; byPolicy?: true }
  | {
      type: 'permission_resolved'
      requestId: string
      behavior: 'allow' | 'deny'
      resolvedBy: PermissionDecisionSource
      message?: string
      author?: MessageAuthor
    }
  | {
      type: 'execution_dispatched'
      executionId: string
      toolName: string
      backend: ToolExecutionBackend
    }
  | {
      type: 'execution_result'
      executionId: string
      output: ToolExecutionOutput
      logs?: string[]
      durationMs?: number
    }
  | {
      type: 'execution_failed'
      executionId: string
      reason: string
      error: string
      logs?: string[]
      durationMs?: number
    }
  | { type: 'file_delivered'; path: string; bytes: number; description?: string }
  | { type: 'tool_output'; toolUseId: string; tail: string }
  | { type: 'sdk_event'; payload: { type: string; [key: string]: unknown } }
  | { type: 'session_error'; message: string }
  | { type: 'session_closed'; reason: 'client' | 'server' | 'error' }

export type SessionEvent = SessionEventBody & {
  seq: number
  ts: number
}

export type ShellOwner = 'user' | 'agent'
export type ShellStatus = 'running' | 'exited'
export type ShellEndReason = 'exit' | 'killed' | 'timeout' | 'server_stopped' | 'server_restarted' | 'spawn_failed'

export type ShellInfo = {
  id: string
  sessionId: string
  ordinal: number
  command: string
  label: string
  cwd: string
  owner: ShellOwner
  status: ShellStatus
  startedAt: number
  endedAt?: number
  exitCode?: number
  signal?: number
  endReason?: ShellEndReason
  bytes: number
  capped?: boolean
  cols: number
  rows: number
  agentWrite?: boolean
  interactive?: boolean
  proposed?: boolean
  // Outlives a reset or `/clear` of its session; closing the session or stopping the gateway still ends it.
  persistent?: boolean
  // A running shell that holds the gateway's machine awake (`wakeHolders`). An agent's defaults to its `wakeOnExit`.
  keepAwake?: boolean
}

export type SessionCommand =
  | PresenceCommand
  | {
      type: 'user_message'
      text: string
      attachmentIds?: string[]
      // Unique per prompt from one client. The gateway answers it with an `ack` frame and runs a repeated id once, so a
      // client may resend an unacked prompt after a reconnect.
      clientId?: string
    }
  | {
      type: 'permission_decision'
      requestId: string
      behavior: 'allow' | 'deny'
      updatedInput?: Record<string, unknown>
      message?: string
      interrupt?: boolean
    }
  | { type: 'interrupt' }
  | { type: 'clear_context' }
  | { type: 'sleep' }
  | { type: 'background_task'; toolUseId?: string }
  | { type: 'set_permission_mode'; mode: PermissionMode }
  | { type: 'set_model'; model?: string }
  | { type: 'set_effort'; effort?: string }
  | { type: 'answer_question'; id: string; answer: QuestionAnswer }
  | { type: 'set_goal'; text: string; tokenBudget?: number | null }
  | { type: 'clear_goal' }
  | { type: 'pause_goal'; paused: boolean }
  | { type: 'shell_command'; command: string }
  | { type: 'shell_attach'; shellId: string; cols: number; rows: number }
  | { type: 'shell_input'; shellId: string; data: string }
  | { type: 'shell_resize'; shellId: string; cols: number; rows: number }
  | { type: 'shell_detach'; shellId: string }
  | { type: 'close' }

export const SHELL_COMMAND_MAX = 4000
export const SHELL_COLS = 120
export const SHELL_ROWS = 40
export const SHELL_MIN_COLS = 1
export const SHELL_MAX_COLS = 1000
export const SHELL_MIN_ROWS = 1
export const SHELL_MAX_ROWS = 500
export const SHELL_INPUT_MAX = 4096
export const CLIENT_ID_MAX = 128

// Measured in UTF-8 bytes, which never undercounts the gateway's UTF-16 limit.
export function chunkShellInput(data: string, max = SHELL_INPUT_MAX): string[] {
  if (data.length * 3 <= max || utf8Length(data) <= max) {
    return [data]
  }
  const chunks: string[] = []
  let current = ''
  let bytes = 0
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(data)) {
    const width = utf8Length(segment)
    if (bytes + width > max && current) {
      chunks.push(current)
      current = ''
      bytes = 0
    }
    current += segment
    bytes += width
  }
  if (current) {
    chunks.push(current)
  }
  return chunks
}

function utf8Length(text: string): number {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0)!
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}
export const SHELL_LABEL_MAX = 80
export const SHELL_INLINE_LINES = 8
export const SHELL_INTERACTIVE_NOTE = 'interactive output, no preview'
export const SHELL_INLINE_LINE_CHARS = 512
export const SHELL_INLINE_CHARS = 2048
export const SHELL_PROMOTE_MS = 3000
export const SHELL_LINGER_MS = 60_000
export const SHELL_MAX_RUNNING_PER_SESSION = 8
export const SHELL_MAX_RUNNING_TOTAL = 32
export const SHELL_SPILL_BYTES = 64 * 1024
export const SHELL_TAIL_RING_BYTES = 64 * 1024
export const SHELL_TAIL_FLUSH_MS = 5000
export const SHELL_ARTIFACT_MAX_BYTES = 16 * 1024 * 1024
export const SHELL_ARTIFACT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const SHELL_ATTACH_REPLAY_BYTES = 256 * 1024
export const SHELL_CONTEXT_HEAD_LINES = 40
export const SHELL_CONTEXT_HEAD_CHARS = 4096
export const SHELL_CONTEXT_TAIL_LINES = 80
export const SHELL_CONTEXT_TAIL_CHARS = 12288
export const SHELL_CONTEXT_FLUSH_MAX_CHARS = 49152
export const SHELL_READ_DEFAULT_LINES = 200
export const SHELL_READ_MAX_LINES = 2000
export const SHELL_WAIT_DEFAULT_MS = 30_000
export const SHELL_WAIT_MAX_MS = 120_000

export type AttachedFrame = {
  type: 'attached'
  protocolVersion: number
  session: SessionInfo
  replayingFrom: number
  // Whether this principal may run `$` shell commands on this session: server config x operator x hostCwd.
  // Additive, so no PROTOCOL_VERSION bump; an older gateway omits it and the client never offers the mode.
  shell?: boolean
  // The operator's rate overrides alone, never the bundled table: a client merges them over its own
  // `DEFAULT_PRICING` so what it prices for itself matches what this gateway priced. Additive, and an
  // older gateway omits it, which is the same thing as having no overrides.
  pricingOverrides?: PricingOverrides
  you?: MessageAuthor
  presence?: { selfKey: string; reactions?: true }
  reactions?: ReactionsFrame
}

export type ServerFrame =
  | AttachedFrame
  | PresenceFrame
  | ReactionsFrame
  | { type: 'event'; event: SessionEvent }
  // Only on a socket that asked for `batch=1`: the attach replay, in order, many events per frame. Live events stay `event`.
  | { type: 'events'; events: SessionEvent[] }
  | { type: 'shell_attached'; shellId: string; shell: ShellInfo; cols: number; rows: number; scrollback: string }
  | { type: 'shell_output'; shellId: string; data: string }
  | { type: 'shell_detached'; shellId: string; reason: string }
  | { type: 'protocol_error'; message: string }
  // The prompt reached the gateway and was handled, run or refused; a refusal arrives as a `protocol_error` first.
  // `notDelivered`: refused before the engine saw it (an ended or missing conversation, a rotation in flight, a refusal);
  // the text is the sender's to resubmit. `uncertain`: this resend was refused and whether an earlier attempt ran is
  // no longer known; the sender decides. Neither: it ran (now or on an earlier attempt).
  | { type: 'ack'; clientId: string; notDelivered?: true; uncertain?: true }
  | ConversationStartedFrame

export type ConversationStartedFrame = { type: 'conversation_started'; conversation: number; epoch: number }

// `generation`: the conversation the sender meant; a frame for an ended one is refused, never applied to the next.
export type ClientFrame = SessionCommand & { generation?: number }

export type ProfileDefaults = {
  model?: string
  permissionMode?: PermissionMode
  efforts?: Record<string, string>
  agentContextReset?: boolean
}

export type ProfileEngine = 'claude' | 'codex' | 'provider' | 'gemini'

export type EngineCapabilities = {
  interactiveApprovals: boolean
  permissionModes: readonly PermissionMode[]
  defaultPermissionMode: PermissionMode
  resume: boolean
  forkSession?: boolean
  contextUsage: boolean
  rateLimits: boolean
  mcpStatus: boolean
  mcpServerActions: boolean
  sessionMcpServers: boolean
  // Which `allowedTools`/`disallowedTools` entries the engine honours: every name, only `mcp__` names, or none.
  toolFilters: 'all' | 'mcp' | 'none'
  slashCommands: boolean
  skillsList: boolean
  settingSources: boolean
  budgets: boolean
  attachments: ReadonlyArray<'image' | 'pdf' | 'text'>
  reasoningEfforts?: readonly string[]
  vfs: boolean
  hostCwd?: boolean
  engineSleep?: boolean
  backgroundTasks?: boolean
  goals?: GoalCapabilities
}

export const ENGINE_CAPABILITIES: Record<ProfileEngine, EngineCapabilities> = {
  claude: {
    interactiveApprovals: true,
    permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'],
    defaultPermissionMode: 'default',
    resume: true,
    forkSession: true,
    contextUsage: true,
    rateLimits: true,
    mcpStatus: true,
    mcpServerActions: true,
    sessionMcpServers: true,
    toolFilters: 'all',
    slashCommands: true,
    skillsList: false,
    settingSources: true,
    budgets: true,
    attachments: ['image', 'pdf', 'text'],
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    vfs: false,
    hostCwd: true,
    engineSleep: true,
    backgroundTasks: true,
    goals: { pause: false, budget: false },
  },
  codex: {
    interactiveApprovals: true,
    permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'auto'],
    defaultPermissionMode: 'default',
    resume: true,
    forkSession: false,
    contextUsage: true,
    rateLimits: true,
    mcpStatus: true,
    mcpServerActions: false,
    sessionMcpServers: true,
    toolFilters: 'mcp',
    slashCommands: false,
    skillsList: true,
    settingSources: false,
    budgets: false,
    attachments: ['image', 'text'],
    reasoningEfforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    vfs: false,
    hostCwd: true,
    engineSleep: true,
    goals: { pause: true, budget: true },
  },
  gemini: {
    interactiveApprovals: true,
    permissionModes: ['default', 'acceptEdits', 'auto', 'bypassPermissions', 'plan'],
    defaultPermissionMode: 'default',
    resume: true,
    forkSession: false,
    contextUsage: true,
    rateLimits: false,
    mcpStatus: false,
    mcpServerActions: false,
    sessionMcpServers: true,
    toolFilters: 'none',
    slashCommands: true,
    skillsList: false,
    settingSources: false,
    budgets: false,
    attachments: ['image', 'text'],
    reasoningEfforts: ['low', 'high'],
    vfs: false,
    hostCwd: true,
    engineSleep: true,
  },
  provider: {
    interactiveApprovals: false,
    permissionModes: ['default', 'bypassPermissions', 'dontAsk'],
    defaultPermissionMode: 'default',
    resume: false,
    forkSession: false,
    contextUsage: false,
    rateLimits: false,
    mcpStatus: true,
    mcpServerActions: false,
    sessionMcpServers: false,
    toolFilters: 'none',
    slashCommands: false,
    skillsList: false,
    settingSources: false,
    budgets: false,
    attachments: ['image', 'pdf', 'text'],
    vfs: true,
    hostCwd: false,
    engineSleep: false,
  },
}

export function supportsPermissionMode(engine: ProfileEngine | undefined, mode: PermissionMode): boolean {
  return ENGINE_CAPABILITIES[engine ?? 'claude'].permissionModes.includes(mode)
}

export type ProviderContextWindow = number | Record<string, number>

export type ProviderConfig = {
  id: string
  model?: string
  models?: string[]
  baseUrl?: string
  apiKeyEnv?: string
  contextWindow?: ProviderContextWindow
}

export type SessionCapability = 'web_search' | 'download' | 'web_fetch' | 'deliver_file'

export type ProfileSessionDefaults = {
  capabilities?: SessionCapability[]
  mcpServers?: string[]
  instructions?: string
}

export type ProfileUsageWindow = {
  info: RateLimitInfo
  updatedAt: number
  inferredReset?: boolean
}

export type ProfileUsage = Record<string, ProfileUsageWindow>

export type ProfileInfo = {
  name: string
  engine?: ProfileEngine
  configDir?: string
  codexHome?: string
  geminiHome?: string
  // A Gemini profile on a Google Cloud project: agy signs in with the operator's gcloud Application Default
  // Credentials and bills Vertex AI on this project; it is the only Gemini sign-in that offers Auto mode.
  gcpProject?: string
  gcpLocation?: string
  provider?: ProviderConfig
  description?: string
  defaults?: ProfileDefaults
  session?: ProfileSessionDefaults
  models?: ModelOption[]
  defaultModel?: string
  capabilities?: EngineCapabilities
  available?: boolean
  unavailableReason?: string
  usage?: ProfileUsage
  spend?: ProfileSpend
  managed?: boolean
  account?: ProfileAccount
  connectors?: boolean
}

export type ProfileAccount = {
  kind: 'setup-token'
  connectedAt: string
  expiresAt: string
}

export type ProfileConfigSnapshot = {
  settings?: {
    model?: string
    defaultPermissionMode?: string
    permissionRules?: { allow: number; ask: number; deny: number }
    envKeys?: string[]
    hooks?: string[]
  }
  hasUserMemory: boolean
  skills: string[]
  agents: string[]
  commands: string[]
}

export type McpServerConfigWire =
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'sse'; url: string; headers?: Record<string, string> }

export type McpServerToolInfo = {
  name: string
  title?: string
  description?: string
  annotations?: { readOnly?: boolean; destructive?: boolean; openWorld?: boolean }
  inputSchema?: unknown
}

export type McpServerStatusInfo = {
  name: string
  status: string
  scope?: string
  error?: string
  serverInfo?: { name: string; version: string }
  transport?: 'stdio' | 'http' | 'sse' | 'sdk'
  command?: string
  args?: string[]
  url?: string
  tools?: McpServerToolInfo[]
}

export type McpServersResponse = { servers: McpServerStatusInfo[] }

// `sign-in` starts the Claude CLI's own OAuth flow for the server and answers with its link; `sign-out` clears the
// CLI's stored token. `callback` hands the CLI the redirect URL the browser landed on, for a browser not on the
// gateway's machine (the CLI's localhost listener never sees it there).
export type McpServerActionRequest =
  | { action: 'reconnect' | 'enable' | 'disable' | 'sign-in' | 'sign-out' }
  | { action: 'callback'; url: string }

export type McpSignIn = {
  authUrl: string
  // False for a claude.ai connector, whose redirect goes to claude.ai rather than back to the CLI.
  callbackExpected: boolean
}

export type McpServerActionResponse = McpServersResponse & { signIn?: McpSignIn }

export type UploadAttachmentResponse = { attachment: MessageAttachment }

export type CreateSessionRequest = {
  cwd?: string
  profile?: string
  prompt?: string
  permissionMode?: PermissionMode
  allowDangerouslySkipPermissions?: boolean
  allowedTools?: string[]
  disallowedTools?: string[]
  mcpServers?: Record<string, McpServerConfigWire>
  settingSources?: Array<'user' | 'project' | 'local'>
  model?: string
  maxTurns?: number
  maxBudgetUsd?: number
  resume?: string
  forkSession?: boolean
  reasoningEffort?: string
  includePartialMessages?: boolean
  // Overrides the gateway's default. null (or 0) means a prompt never expires - it waits as long as the session lives.
  approvalTimeoutMs?: number | null
  questionBehavior?: QuestionBehavior
  capabilities?: SessionCapability[]
  meta?: Record<string, unknown>
  scope?: Record<string, string>
  agentContextReset?: boolean
  // Names the session at create: its record is written first, then the index row, then the engine starts.
  agent?: SessionAgentRequest
}

// Typed as a record over the request's keys so a field added above without an entry here, or an entry left behind
// after a field is removed, fails typecheck: this list is what the gateway projects an untrusted body through.
const CREATE_SESSION_REQUEST_KEY_SET: Record<Exclude<keyof CreateSessionRequest, 'agent'>, true> = {
  cwd: true,
  profile: true,
  prompt: true,
  permissionMode: true,
  allowDangerouslySkipPermissions: true,
  allowedTools: true,
  disallowedTools: true,
  mcpServers: true,
  settingSources: true,
  model: true,
  maxTurns: true,
  maxBudgetUsd: true,
  resume: true,
  forkSession: true,
  reasoningEffort: true,
  includePartialMessages: true,
  approvalTimeoutMs: true,
  questionBehavior: true,
  capabilities: true,
  meta: true,
  scope: true,
  agentContextReset: true,
}

export const CREATE_SESSION_REQUEST_KEYS = Object.keys(CREATE_SESSION_REQUEST_KEY_SET) as ReadonlyArray<keyof CreateSessionRequest>

export function pickCreateSessionRequest(body: Record<string, unknown>): CreateSessionRequest {
  const picked: Record<string, unknown> = {}
  for (const key of CREATE_SESSION_REQUEST_KEYS) {
    if (body[key] !== undefined) {
      picked[key] = body[key]
    }
  }
  return picked as CreateSessionRequest
}

export type SubagentInfo = {
  toolUseId: string
  agentType?: string
  description?: string
  // Set by an engine whose every record is a delegated agent, however it was named. Codex runs
  // each one as its own thread and often has no name for it, so presence of `agentType` cannot
  // be the test. Additive, so no `PROTOCOL_VERSION` bump.
  isAgent?: boolean
  status: 'running' | 'done' | 'failed'
  startedAt: number
  toolCount: number
  // The engine can stop this record's background task on request (`POST .../tasks/:toolUseId/stop`).
  stoppable?: boolean
}

export const SUBAGENT_HISTORY = 8

// Widening this union costs a PROTOCOL_VERSION bump: Swift decodes it strictly.
export type ChecklistStatus = 'pending' | 'in_progress' | 'completed'

export type ChecklistItem = { text: string; status: ChecklistStatus }

export const CHECKLIST_TEXT_MAX = 200

export type ProjectIcon = { type: 'glyph'; name: string } | { type: 'image'; mediaType: 'image/png' | 'image/svg+xml'; hash: string }

export type ProjectInfo = {
  name: string
  root: string
  icon?: ProjectIcon
  shortcode?: string
}

// The `code` of the 404 the identity route answers for a folder that does not exist; any other 404 is not that.
export const FOLDER_MISSING_CODE = 'folder-missing'

export function projectRouteFailure(error: unknown): 'missing' | 'unavailable' {
  const { code } = (error ?? {}) as { code?: string }
  return code === FOLDER_MISSING_CODE ? 'missing' : 'unavailable'
}
export const PROJECT_NAME_MAX = 80
export const PROJECT_GLYPH_MAX = 64

// `marker` is whether `dir` itself holds a `.workerdeck.json`; `project` is what a session in `dir` resolves to,
// which may come from a marker further up.
export type ProjectIdentity = { dir: string; marker: boolean; project?: ProjectInfo }

export function isProjectGlyph(name: string): boolean {
  return name.length <= PROJECT_GLYPH_MAX && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)
}

// A project the gateway keeps a heading for, agents or not. `missing`: its folder is gone; it can still be removed.
export type ProjectEntry = {
  root: string
  name: string
  shortcode?: string
  icon?: ProjectIcon
  archived?: true
  missing?: true
}

export type CreateProjectRequest = { dir: string; name?: string; glyph?: string }
// `created` false: `dir` already belonged to `project` (perhaps as a subfolder), which is now kept as a heading.
export type CreateProjectResponse = { project: ProjectEntry; created: boolean }

// `root` is a `ProjectRef.root` on this gateway; the folder need not exist.
export type ProjectArchiveRequest = { root: string; archived: boolean }

// One project on one gateway. `root` is the project's root, or a project-less session's cwd, through `projectRoot`.
export type ProjectRef = { hostId: string; root: string }

export function projectRoot(path: string): string {
  return path.replace(/\\/g, '/').replace(/(.)\/+$/, '$1')
}

export function projectKey(ref: ProjectRef): string {
  return `${ref.hostId}:${ref.root}`
}

// Who wrote a `user_message` when it was not the person at the keyboard. Absent means the human;
// `peer` is another session on this or a sibling gateway, delivered through the peer tools.
export type MessageOrigin = {
  kind: 'peer'
  sessionId: string
  name?: string
  engine?: ProfileEngine
  hostId?: string
}

// `peers_send` answers the model in prose, not in a structured result, so the recipient's name only
// ever reaches a client inside that sentence. Both sides go through this pair rather than each
// inventing a format: the engine writes the line, the transcript reads the name back out of it.
export function peerDeliveredPrefix(sessionId: string, name?: string): string {
  return `Delivered to ${name ? `${name} (${sessionId})` : sessionId}`
}

// A remote peer's id is `gateway:session`; the short form keeps the gateway whole and clips the session.
export function peerShortId(sessionId: string): string {
  const at = sessionId.indexOf(':')
  return at > 0 ? `${sessionId.slice(0, at)}:${sessionId.slice(at + 1, at + 9)}` : sessionId.slice(0, 8)
}

export function peerDeliveredTo(text: string): { sessionId: string; name?: string } | undefined {
  const named = /^Delivered to (.+) \(([^()]+)\);/.exec(text)
  if (named) {
    return { sessionId: named[2]!, name: named[1]! }
  }
  const bare = /^Delivered to ([^()\s]+);/.exec(text)
  return bare ? { sessionId: bare[1]! } : undefined
}

export type SessionInfo = {
  viewers?: Person[]
  viewerSelfKey?: string
  id: string
  sdkSessionId?: string
  status: SessionStatus
  cwd: string
  profile?: string
  engine?: ProfileEngine
  capabilities?: EngineCapabilities
  model?: string
  // The catalog's name for `model`, what a card shows. Absent for an id no catalog row knows (a provider's own name),
  // then a client falls back to the id.
  modelName?: string
  effort?: string | null
  permissionMode?: PermissionMode
  canBypassPermissions?: boolean
  apiKeySource?: string
  engineVersion?: string
  createdAt: number
  lastSeq: number
  // Which log the seqs belong to. A dormant wake starts a fresh log and bumps it, so a `seq`
  // that outlived one - a notification sitting on a lock screen - can be told from a live one.
  // Absent from a gateway that predates it, and from a session that has never woken; additive,
  // so no `PROTOCOL_VERSION` bump, and a reader that finds it absent on either side must keep
  // trusting the seq.
  epoch?: number
  conversation?: number
  pendingPermissionCount: number
  pendingQuestionCount?: number
  subagents?: SubagentInfo[]
  openQuestions?: number
  checklist?: ChecklistItem[]
  meta?: Record<string, unknown>
  title?: string
  totalCostUsd?: number
  costUsd?: number
  usageByModel?: ByModel
  numTurns?: number
  activityCount?: number
  // Rows of the kind a person is actually waiting to read - see `transcriptProse`. This is the badge's number;
  // `activityCount` stays the "has anything happened at all" measure that sorting and dormancy read.
  proseCount?: number
  // `proseCount` when the current conversation began: prose before it is never unread.
  proseBase?: number
  // No turn has started in this conversation but a reset's own kickoff: a person's, a peer's or one the engine began all count.
  fresh?: true
  lastActivityAt?: number
  contextUsage?: ContextReading
  scope?: Record<string, string>
  project?: ProjectInfo
  worktree?: SessionWorktree
  // The operator archived its project (keyed by `project.root`, else `cwd`): clients list it under Archived.
  projectArchived?: true
  shells?: ShellInfo[]
  // Present when the agent holds the shell write tools, so a client offers the operator's grant only where it can bite.
  shellAgentWrite?: 'gated' | 'allow'
  // The engine child is stopped while the session stays live and listed; the next message resumes it.
  engineAsleep?: true
  // The agent holds `context_reset` and may clear its own conversation between turns.
  agentContextReset?: true
  agent?: AgentRef
  statusLabel?: StatusLabel
  activity?: SessionActivity
  goal?: SessionGoal
  // Why the session stopped working: kept on the record until a runner for it runs again, a cut or a close.
  failure?: SessionFailure
  transcript?: 'unavailable'
}

// `start`: the conversation never started, so Retry start (`POST /sessions/:id/conversations/retry`) applies to it.
export type SessionFailure = { message: string; at: number; conversation?: number; start?: true }

export function contextReading(body: SessionEventBody): ContextReading | undefined {
  if (body.type !== 'context_usage') {
    return undefined
  }
  const { totalTokens, maxTokens, percentage, autoCompactAt } = body.usage
  return { totalTokens, maxTokens, percentage, ...(autoCompactAt === undefined ? {} : { autoCompactAt }) }
}

export function transcriptActivity(body: SessionEventBody): number {
  if ('parentToolUseId' in body && body.parentToolUseId != null) {
    return 0
  }
  switch (body.type) {
    case 'assistant_message': {
      const content = body.message.content
      if (typeof content === 'string') {
        return content.trim() === '' ? 0 : 1
      }
      const rows = content.filter((block) => block.type === 'text' || block.type === 'thinking' || block.type === 'tool_use').length
      return rows
    }
    case 'user_message': {
      return body.synthetic ? 0 : 1
    }
    case 'turn_result':
    case 'file_delivered':
    case 'session_error': {
      return 1
    }
    default: {
      return 0
    }
  }
}

// The narrower door beside transcriptActivity: output addressed to the human, not evidence of work.
// A `user_message` the human typed is deliberately absent: they wrote it, so it can never be unread by
// them, and counting it badged the sender's own prompt whenever they navigated away before the list next
// polled. One with an `origin` is the opposite case - a peer wrote it, the human has not seen it.
export function transcriptProse(body: SessionEventBody): number {
  if ('parentToolUseId' in body && body.parentToolUseId != null) {
    return 0
  }
  switch (body.type) {
    case 'user_message': {
      return body.origin && !body.synthetic ? 1 : 0
    }
    case 'assistant_message': {
      const content = body.message.content
      if (typeof content === 'string') {
        return content.trim() === '' ? 0 : 1
      }
      return content.filter((block) => proseText(block) !== undefined).length
    }
    case 'turn_result': {
      return body.isError ? 1 : 0
    }
    case 'file_delivered':
    case 'session_error': {
      return 1
    }
    default: {
      return 0
    }
  }
}

export function proseText(block: ContentBlock): string | undefined {
  const text = block.type === 'text' ? block.text : block.type === 'thinking' && block.addressed ? block.thinking : undefined
  return typeof text === 'string' && text.trim() !== '' ? text : undefined
}

export function transcriptContent(body: SessionEventBody): boolean {
  switch (body.type) {
    case 'user_message':
    case 'assistant_message':
    case 'stream_delta':
    case 'turn_result':
    case 'execution_dispatched':
    case 'execution_result':
    case 'execution_failed':
    case 'file_delivered':
    case 'session_error':
    case 'session_closed':
    case 'conversation_reset':
    case 'context_compacted':
    case 'context_notice': {
      return true
    }
    default: {
      return false
    }
  }
}

export function replayCoalesceKey(body: SessionEventBody): string | undefined {
  switch (body.type) {
    case 'context_usage': {
      return 'context_usage'
    }
    case 'rate_limit': {
      return body.info.rateLimitType ? `rate_limit:${body.info.rateLimitType}` : undefined
    }
    case 'status_changed': {
      return 'status_changed'
    }
    case 'context_compacted': {
      return `context_compacted:${body.uuid}`
    }
    case 'user_message': {
      return body.shell ? `shell:${body.shell.id}` : undefined
    }
    case 'questions': {
      return 'questions'
    }
    case 'checklist': {
      return 'checklist'
    }
    case 'status_label': {
      return 'status_label'
    }
    case 'goal_changed': {
      return body.notice ? undefined : 'goal_changed'
    }
    case 'engine_sleep': {
      return 'engine_sleep'
    }
    case 'effort_changed': {
      return 'effort_changed'
    }
    case 'tool_output': {
      return `tool_output:${body.toolUseId}`
    }
    case 'sdk_event': {
      return transientSdkKey(body.payload)
    }
    default: {
      return undefined
    }
  }
}

const TRANSIENT_SDK_SUBTYPES: ReadonlySet<unknown> = new Set(['status', 'thinking_tokens'])

function transientSdkKey(payload: { type: string; subtype?: unknown }): string | undefined {
  return payload.type === 'system' && TRANSIENT_SDK_SUBTYPES.has(payload.subtype)
    ? `sdk_event:system:${String(payload.subtype)}`
    : undefined
}

export function logCoalesceKey(body: SessionEventBody): string | undefined {
  if (body.type === 'questions') {
    return replayCoalesceKey(body)
  }
  if (body.type === 'sdk_event') {
    return body.payload.type === 'system' && body.payload.subtype === 'thinking_tokens' ? replayCoalesceKey(body) : undefined
  }
  return (body.type === 'user_message' && body.shell) || body.type === 'tool_output' || (body.type === 'goal_changed' && !body.notice)
    ? replayCoalesceKey(body)
    : undefined
}

export function replayRetains(body: SessionEventBody): boolean {
  if (body.type !== 'stream_delta') {
    return true
  }
  const delta = body.event as { type?: string; delta?: { type?: string } }
  if (delta.type !== 'content_block_delta') {
    return false
  }
  return delta.delta?.type === 'text_delta' || delta.delta?.type === 'thinking_delta'
}

type Covered = { text: boolean; thinking: boolean }

// A streamed delta the reducer is certain to throw away: the next thing to touch its agent's streaming row is an
// `assistant_message` that drops the row, and for thinking, one with no empty thinking block to take the streamed text.
export function supersededDeltaSeqs(events: readonly SessionEvent[], afterSeq: number): Set<number> {
  const superseded = new Set<number>()
  let ahead = new Map<string, Covered>()
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!
    if (event.seq <= afterSeq) {
      break
    }
    if (event.type === 'turn_result' || event.type === 'conversation_reset') {
      ahead = new Map()
      continue
    }
    if (event.type === 'assistant_message') {
      const content = event.message.content
      const takesStreamed =
        Array.isArray(content) && content.some((block) => block.type === 'thinking' && !(block as { thinking?: string }).thinking)
      ahead.set(event.parentToolUseId ?? '', { text: true, thinking: !takesStreamed })
      continue
    }
    if (event.type !== 'stream_delta') {
      continue
    }
    const covered = ahead.get(event.parentToolUseId ?? '')
    const kind = (event.event as { type?: string; delta?: { type?: string } }).delta?.type
    if (covered && ((kind === 'text_delta' && covered.text) || (kind === 'thinking_delta' && covered.thinking))) {
      superseded.add(event.seq)
    }
  }
  return superseded
}

export function snapshotRetains(body: SessionEventBody): boolean {
  return body.type !== 'stream_delta' && body.type !== 'tool_output'
}

export type SessionFileInfo = { path: string; bytes: number }
export type ListSessionFilesResponse = { files: SessionFileInfo[] }
// `projects` only for an operator: the registered projects, so a heading with no agents still draws.
export type ListSessionsResponse = { sessions: SessionInfo[]; projects?: ProjectEntry[] }
export type CreateSessionResponse = { session: SessionInfo }
export type GetSessionResponse = { session: SessionInfo }

// `agent` names an unnamed session (operator only), updates a named one's identity, and `null` un-names it.
// What the session's next conversation starts from (the record's `requested`); an edit applies at the next cut.
export type SessionSettings = Pick<AgentConfig, 'cwd' | 'profile' | 'model' | 'reasoningEffort' | 'permissionMode' | 'agentContextReset'>
export type SessionSettingsPatch = { [K in keyof SessionSettings]?: SessionSettings[K] | null }

export type UpdateSessionRequest = {
  title?: string | null
  statusLabel?: StatusLabelInput | null
  agent?: SessionAgentRequest | null
  config?: SessionSettingsPatch
}
export type UpdateSessionResponse = { session: SessionInfo; settings?: SessionSettings }
export type SetGoalRequest = GoalInput
export type PauseGoalRequest = { paused: boolean }
// `pending`: the engine has the change but has not confirmed it yet (a Claude session mid-turn applies it after the
// turn); `goal_changed` on the session's socket reports the outcome.
export type GoalResponse = { session: SessionInfo; goal: SessionGoal | null; pending?: true }

export type ResolvePermissionRequest =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message?: string; interrupt?: boolean }
export type ResolvePermissionResponse = { resolved: true }

export type ListProfilesResponse = {
  profiles: ProfileInfo[]
  canManage?: boolean
}

export type CreateProfileRequest = ProfileInfo

export type UpdateProfileRequest = Omit<Partial<ProfileInfo>, 'name'>

export type HostFileRoot = {
  path: string
  name: string
}

export type ListHostRootsResponse = {
  roots: HostFileRoot[]
  canWrite: boolean
  canSearch?: boolean
}

// A gateway's answer to "which machine am I?". `machineId` is an opaque fingerprint of the host
// the gateway process runs on, not an identity or a secret: a client that computes the same
// fingerprint for itself knows the gateway's paths are its own paths, and can open them natively
// instead of proxying them over `/fs`. Optional, so a gateway that predates it just stays remote.
export type GatewayMeta = {
  protocolVersion: number
  machineId?: string
  // The gateway holds its machine awake while `wakeHolders` says so (`--no-keep-awake` turns it off).
  keepAwake?: boolean
  // With `keepAwake`: held for the gateway's whole life (`--keep-awake always`), whatever runs.
  alwaysAwake?: boolean
  // The gateway's mesh identity: `gatewayId` is permanent, `name` is a display name that may change and collide.
  gatewayId?: string
  name?: string
}

export type HostDirEntry = {
  name: string
  path: string
  type: 'file' | 'dir' | 'symlink' | 'other'
  bytes?: number
  modifiedAt?: number
}

export type ListHostDirResponse = {
  path: string
  entries: HostDirEntry[]
  truncated?: boolean
}

export type HostFileMatch = {
  path: string
  relative: string
}

export type FindHostFilesResponse = {
  base: string
  matches: HostFileMatch[]
  truncated: boolean
}

export type ReadHostFileResponse = {
  path: string
  content: string
  encoding: 'utf8' | 'base64'
  bytes: number
  hash: string
  modifiedAt: number
}

export type WriteHostFileRequest = {
  path: string
  content: string
  encoding?: 'utf8' | 'base64'
  expectedHash?: string
}

export type WriteHostFileResponse = {
  path: string
  bytes: number
  hash: string
  modifiedAt: number
}

export type MakeHostDirRequest = { path: string }

export type DeleteHostEntryRequest = { path: string; recursive?: boolean }

export type RenameHostEntryRequest = { from: string; to: string }

export type HostEntryResponse = { path: string }

export type SaveProfileResponse = { profile: ProfileInfo }
export type ConnectAccountResponse = { attemptId: string; authorizeUrl: string; expiresAt: string; userCode?: string }
export type CompleteAccountRequest = { attemptId: string; code?: string }
export type CompleteAccountResponse = { profile: ProfileInfo; pending?: boolean }
// `PUT /v1/profiles/:name/gemini-key`: the Gemini API key a Gemini profile runs on, stored 0600 in its geminiHome.
export type SetGeminiKeyRequest = { key: string }
export type GetProfileResponse = { profile: ProfileInfo; config: ProfileConfigSnapshot }
export type ErrorResponse = { error: string }

export type SessionNotificationType = 'permission_requested' | 'turn_completed' | 'session_error' | 'session_closed' | 'session_blocked'

export type SessionNotification = {
  type: SessionNotificationType
  sessionId: string
  session: SessionInfo
  seq: number
  ts: number
  preview?: string
  request?: PermissionRequest
  result?: { isError: boolean; durationMs: number; numTurns: number; totalCostUsd: number }
  reason?: 'client' | 'server' | 'error'
}

export type SessionWebhookConfig = {
  url: string
  headers?: Record<string, string>
  events?: SessionNotificationType[]
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'

export type WebhookConfig = {
  url: string
  headers?: Record<string, string>
  progress?: 'messages' | 'completion'
}

export type CreateJobRequest = {
  session: CreateSessionRequest & { prompt: string }
  webhook?: WebhookConfig
  maxTokens?: number
  maxDurationMs?: number
  attempts?: number
  retryDelayMs?: number
  meta?: Record<string, unknown>
}

export type JobUsage = {
  tokens: number
  totalCostUsd: number
  numTurns: number
  costUsd?: number
}

export type JobResult = {
  subtype: string
  isError: boolean
  result?: string
  errors?: string[]
  durationMs: number
}

export type JobInfo = {
  id: string
  status: JobStatus
  cwd: string
  profile?: string
  prompt: string
  sessionId?: string
  sdkSessionId?: string
  createdAt: number
  startedAt?: number
  finishedAt?: number
  attempt?: number
  maxAttempts?: number
  nextRunAt?: number
  usage: JobUsage
  result?: JobResult
  error?: string
  meta?: Record<string, unknown>
  scope?: Record<string, string>
}

export type JobProgress = {
  kind: 'assistant_text' | 'tool_use' | 'permission_requested' | 'permission_resolved'
  preview?: string
  request?: PermissionRequest
}

export type JobEvent =
  | { type: 'job_submitted'; job: JobInfo; ts: number }
  | { type: 'job_started'; job: JobInfo; ts: number }
  | { type: 'job_progress'; job: JobInfo; progress: JobProgress; ts: number }
  | { type: 'job_retrying'; job: JobInfo; ts: number }
  | { type: 'job_completed'; job: JobInfo; ts: number }

export type QueueStats = {
  maxConcurrency: number
  running: number
  queued: number
  sessionTokenLimit?: number
  dailyTokenLimit?: number
  dailyTokensUsed: number
  paused: boolean
}

export type QueueServerFrame =
  | { type: 'queue_attached'; protocolVersion: number; stats: QueueStats }
  | { type: 'job_event'; event: JobEvent }
  | { type: 'queue_stats'; stats: QueueStats }

export type CreateJobResponse = { job: JobInfo }
export type GetJobResponse = { job: JobInfo }
export type ListJobsResponse = { jobs: JobInfo[] }
export type QueueStatsResponse = { stats: QueueStats }

export * from './accounts.ts'
export * from './authors.ts'
export * from './presence.ts'
export * from './reactions.ts'
export * from './agents.ts'
export * from './faces.ts'
export * from './questions.ts'
export * from './checklist.ts'
export * from './context-levels.ts'
export * from './conversation-cut.ts'
export * from './conversations.ts'
export * from './errors.ts'
export * from './panels.ts'
export * from './paths.ts'
export * from './path-locate.ts'
export * from './pairing.ts'
export * from './mesh.ts'
export * from './model-menu.ts'
export * from './pricing.ts'
export * from './wake.ts'
export * from './peer-mentions.ts'
export * from './search.ts'
export * from './session-list.ts'
export * from './status-label.ts'
export * from './goal.ts'
export * from './tool-titles.ts'
export * from './activity.ts'
export * from './speakers.ts'
export * from './usage.ts'
export * from './watermarks.ts'
export * from './widgets.ts'
export * from './worktrees.ts'
