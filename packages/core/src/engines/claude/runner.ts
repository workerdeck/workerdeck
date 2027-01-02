import { randomUUID } from 'node:crypto'
import {
  createSdkMcpServer,
  getSessionInfo,
  getSessionMessages,
  query as sdkQuery,
  tool as sdkTool,
  type CanUseTool,
  type HookCallbackMatcher,
  type HookInput,
  type HookJSONOutput,
  type Options,
  type PermissionResult,
  type Query,
  type SDKAssistantMessage,
  type SDKMessage,
  type SDKSessionInfo,
  type SDKUserMessage,
  type SessionMessage,
} from '@anthropic-ai/claude-agent-sdk'
import {
  ENGINE_CAPABILITIES,
  keepUsageReading,
  errorMessage,
  type ContextUsage,
  type GoalInput,
  type GoalNotice,
  type GoalSetter,
  type McpServerStatusInfo,
  type McpSignIn,
  type ModelOption,
  type PermissionMode,
  type PermissionRequest,
  type SessionEventBody,
  type SessionGoal,
  type SessionInfo,
  type SessionStatus,
  AGENT_CREATE_TOOL,
  AGENT_UPDATE_TOOL,
  type AutoCompact,
} from '@workerdeck/protocol'
import { type AttachmentInput, attachmentContentBlocks } from '../../lib/attachments.ts'
import { withoutGatewaySecrets } from '../../lib/child-env.ts'
import { TaskChecklist, checklistFromBody, sameChecklist } from '../../lib/checklist.ts'
import type { ContextNotice } from '../../lib/context-notices.ts'
import { InputQueue } from '../../lib/input-queue.ts'
import { ToolOutputTails } from '../../lib/tool-output.ts'
import { isSlashCommand } from '../../lib/local-command.ts'
import {
  type UsageRateLimits,
  defaultModelFromSdk,
  mcpStatusInfo,
  modelOptionsFromSdk,
  normalizeSdkMessage,
  rateLimitEventsFromPush,
  rateLimitEventsFromUsage,
  toApiMessage,
} from '../../lib/normalize.ts'
import type {
  ClearContextOptions,
  EngineRunnerConfig,
  InputSnapshot,
  PermissionDecision,
  Runner,
  SendMessageOptions,
} from '../../runner-interface.ts'
import { SleepingEngineRunner, type SessionReportFacts } from '../../lib/engine-runner.ts'
import { QUESTIONS_DISABLED_MESSAGE, approvalResolution, type CloseReason, type RunnerCoreHooks } from '../../lib/runner-core.ts'
import { hostTitle } from '../../lib/title.ts'
import { resolveInstructions } from '../../lib/instructions.ts'
import { QUESTION_TOOLS } from '../../lib/question-tool.ts'
import { PEER_MCP_SERVER, withPeerContext } from '../../lib/peers.ts'
import { liveContextFromReading, withDeadline, type LiveContext } from '../../lib/session-report.ts'
import { assertEffort, effortDefaultFor } from '../../lib/effort.ts'
import { mcpNeedsReconnect, reconnectAll } from '../../lib/mcp-tool.ts'
import { gatewayToolSchema } from '../../lib/gateway-tools.ts'
import { WIDGET_TOOLS } from '../../lib/widget-tool.ts'
import { sessionTools, type SessionToolSources } from '../../lib/session-tools.ts'
import { agentResetFields } from '../../lib/context-reset.ts'
import { SHELL_PROPOSE_TOOL, shellToolNeedsCard, shellToolOf, shellWriteToolOf } from '../../lib/shells.ts'
import { AddressedThinking, apiMessageId } from './addressed-thinking.ts'
import { claudeHistoryBodies } from './history.ts'
import { ancestorInstructionExcludes, foreignHomeExcludes, withInstructionExcludes } from './instruction-scope.ts'
import { CLAUDE_CATALOG } from './catalog.ts'
import {
  GOAL_CLEAR_COMMAND,
  activeGoal,
  claudeConfigDir,
  goalCheckReason,
  goalCommand,
  goalCommandRun,
  goalVerdict,
  isClearArgs,
  messageText,
  parseGoalReply,
  readGoalStatuses,
  restorableGoal,
  typedGoalArgs,
  withGoalSettings,
  type GoalStatus,
  type GoalStatusFn,
} from './goals.ts'
import { claudeWindow, learnModelWindows, measured, withAutoCompact, type ClaudeWindow } from './auto-compact.ts'
import { categoriesAt, contextBaseline, type ContextBaseline } from './context-usage.ts'
import { SubagentTracker } from './subagents.ts'
import { tailTaskOutput, taskOutputRoots } from './task-output.ts'

// An attach is a client arriving to look at the number, not a reason to ask the CLI a second time within the minute.
const USAGE_REFRESH_MIN_MS = 60_000
const REPORT_PROBE_TIMEOUT_MS = 5_000
const MCP_HEAL_INTERVAL_MS = 60_000

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => Query

export type HistoryFn = (sdkSessionId: string, options: { dir?: string }) => Promise<SessionMessage[]>

export type SessionInfoFn = (sdkSessionId: string, options: { dir?: string }) => Promise<SDKSessionInfo | undefined>

type EffortLevel = NonNullable<Options['effort']>

type AssistantUsage = {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

// Every `/goal` the CLI was handed, host or typed, in delivery order: the CLI runs local commands in order.
type GoalCommand = {
  kind: 'set' | 'clear' | 'status'
  args: string
  setBy: GoalSetter
  host: boolean
  resolve: (goal: SessionGoal | null) => void
  reject: (error: Error) => void
}

// A notice handed to the CLI and not yet known to have reached the model. `requestedBy` is the API message that made the
// call; `kept` once its result came back, which puts the notice in the conversation even if the turn is interrupted there.
type SentNotice = { notice: ContextNotice } & (
  | { via: 'message'; uuid: string }
  | { via: 'tool'; toolUseId: string; requestedBy: string | undefined; kept?: boolean }
)

type SettingsQuery = Query & { getSettings?: () => Promise<{ applied?: { model?: string; effort?: string | null } }> }

export type SessionRunnerConfig = EngineRunnerConfig & {
  queryFn?: QueryFn
  pathToClaudeCodeExecutable?: string
  extraOptions?: Partial<Options>
  backfillHistory?: boolean
  historyFn?: HistoryFn
  sessionInfoFn?: SessionInfoFn
  goalStatusFn?: GoalStatusFn
}

export class SessionRunner extends SleepingEngineRunner<SessionRunnerConfig> implements Runner {
  readonly #cwd: string
  readonly #instructions: string | undefined
  #tasks = new TaskChecklist()
  #sdkSessionId: string | undefined
  #model: string | undefined
  #apiKeySource: string | undefined
  #engineVersion: string | undefined
  #permissionMode: PermissionMode | undefined
  #effortRequest: string | undefined
  #effortExplicit: boolean
  #effort: string | null | undefined
  #turnOverWhileBlocked = false
  #subagents = new SubagentTracker()
  #addressed = new AddressedThinking()
  #outputTails = new ToolOutputTails((body) => this.core.emit(body))
  #numTurns: number | undefined
  #input = new InputQueue()
  // Sends the CLI took and has not answered yet, oldest first; a turn's assistant frames name the send they answer.
  #unanswered: string[] = []
  // Whether this CLI names the sends it answers: one that never does cannot confirm queued input was consumed.
  #stamps = false
  readonly #inputNonce = randomUUID().slice(0, 8)
  #inputCount = 0
  #peerSends = new Set<string>()
  // The row a compaction is drawing on, from the first 'compacting' status to the boundary that
  // settles it. The boundary has a uuid of its own, but it is the *end* of the compaction, so
  // correlating here is what lets one row settle rather than two rows appear.
  #compactionId: string | undefined
  #compactionTurns = 0
  #agentResetReason: string | undefined
  #idleWhileCompacting = false
  #query: Query | undefined
  #capabilitiesEmitted = false
  #models: ModelOption[] | undefined
  #defaultModel: string | undefined
  #subscriptionType: string | undefined
  #engineTitle: string | undefined
  #contextWindow: ClaudeWindow | undefined
  #contextBaseline: ContextBaseline | undefined
  #autoCompact: AutoCompact | undefined
  #contextEstimate: number | undefined
  #contextEstimates = 0
  #notice: SentNotice | undefined
  #toolRequest: { messageId: string | undefined; toolUseIds: Set<string> } = { messageId: undefined, toolUseIds: new Set() }
  #lastRateLimitPoll = 0
  #lastMcpHeal = 0
  #mcpReloadPending = false
  #started = false
  #runPromise: Promise<void> | undefined
  // Host `/goal` commands sent and not answered yet, oldest first.
  #goalCommands: GoalCommand[] = []
  #hideGoalResult = false
  // Clears accepted and still waiting for their interrupt: not yet in `#goalCommands`, but already a pending change.
  #clearsInterrupting: GoalSetter[] = []
  #clearRestoredGoal = false

  constructor(config: SessionRunnerConfig, id: string = randomUUID()) {
    super(config, id, Date.now(), { cost: 'reconcile' })
    if (!config.cwd) {
      throw new Error('the claude engine requires a cwd')
    }
    this.#cwd = config.cwd
    this.#permissionMode = config.permissionMode
    this.#autoCompact = config.autoCompact
    this.#effortExplicit = config.reasoningEffort !== undefined
    this.#effortRequest = config.reasoningEffort ?? effortDefaultFor(config.effortDefaults, CLAUDE_CATALOG.models, config.model)
    // A fork mints its own id at the first turn; a plain resume continues the conversation it names.
    this.#sdkSessionId = config.forkSession ? undefined : config.resume
    this.#instructions = resolveInstructions(config.instructions, { sessionId: id, cwd: config.cwd, profile: config.profile })
    if (this.#instructions !== undefined && config.extraOptions?.systemPrompt !== undefined) {
      throw new Error('instructions and extraOptions.systemPrompt both set - the host must pick one')
    }
  }

  protected override coreHooks(): RunnerCoreHooks {
    return {
      observe: (body, event) => {
        this.#subagents.observe(body, event.ts)
        this.#outputTails.observe(body)
      },
      settled: (body) => {
        this.#followChecklist(body)
        if (this.#mcpReloadPending) {
          queueMicrotask(() => this.#reloadEngine())
        }
      },
      holdStatus: (status) => this.#holdIdleWhileCompacting(status),
    }
  }

  get sdkSessionId(): string | undefined {
    return this.#sdkSessionId
  }

  get apiKeySource(): string | undefined {
    return this.#apiKeySource
  }

  info(): SessionInfo {
    return {
      ...this.baseInfo(this.#engineTitle),
      sdkSessionId: this.#sdkSessionId,
      cwd: this.#cwd,
      engine: 'claude',
      capabilities: ENGINE_CAPABILITIES.claude,
      model: this.#model ?? this.config.model,
      ...(this.#effort !== undefined ? { effort: this.#effort } : {}),
      permissionMode: this.#permissionMode,
      canBypassPermissions: this.config.permissionMode === 'bypassPermissions' || this.config.allowDangerouslySkipPermissions === true,
      apiKeySource: this.#apiKeySource,
      engineVersion: this.#engineVersion,
      subagents: this.#subagents.list(),
      totalCostUsd: this.core.cost.reportedCostUsd,
      numTurns: this.#numTurns,
      ...(this.engineAsleep ? { engineAsleep: true as const } : {}),
    }
  }

  start(): Promise<void> {
    if (this.#started) {
      return this.#runPromise!
    }
    this.#started = true
    if (this.config.prompt) {
      this.sendMessage(this.config.prompt, undefined, this.config.promptAuthor ? { author: this.config.promptAuthor } : undefined)
    }
    this.#runPromise = this.#run()
    return this.#runPromise
  }

  sendMessage(text: string, attachments?: readonly AttachmentInput[], options?: SendMessageOptions): void {
    this.assertAccepting()
    const blocks = attachments?.length ? attachmentContentBlocks(attachments) : []
    const modelText = withPeerContext(text, options)
    // The CLI matches a slash command on the text it receives, so a peer's `/goal` or `/clear` arrives as a prompt.
    // Held output waits for the next plain message.
    const command = isSlashCommand(modelText)
    const context = command ? undefined : this.localCommands.take()
    if (context) {
      blocks.unshift({ type: 'text', text: context })
    }
    const uuid = randomUUID()
    // Mid-turn the next tool call carries it: an interrupt can cancel a folded send, a tool result stays.
    const notice = this.core.status === 'running' || this.core.status === 'awaiting_approval' ? undefined : this.claimNotice(modelText)
    if (notice) {
      this.#notice = { notice, via: 'message', uuid }
    }
    // A message may be attachments alone; an empty text block is not valid API input.
    // One text block with the notice: the CLI takes only the last one as the prompt, where it expands `@path`.
    const sentText = [modelText, notice?.envelope].filter(Boolean).join('\n\n')
    const content = blocks.length
      ? ([...blocks, ...(sentText ? [{ type: 'text', text: sentText }] : [])] as unknown as SDKUserMessage['message']['content'])
      : sentText
    this.#inputCount++
    const typedGoal = command && !blocks.length ? typedGoalArgs(modelText) : undefined
    if (typedGoal !== undefined) {
      this.#goalCommands.push({ ...goalCommandOf(typedGoal), setBy: { kind: 'human' }, host: false, resolve: () => {}, reject: () => {} })
    }
    if (options?.origin) {
      this.#peerSends.add(uuid)
    }
    if (!command) {
      this.#unanswered.push(uuid)
    }
    this.#input.push({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      session_id: this.#sdkSessionId,
      uuid,
      // The CLI keeps only a human origin from stdin; a peer or coordinator one needs the Desktop client identity.
      ...(options?.origin || options?.synthetic ? {} : { origin: { kind: 'human' } }),
    })
    if (!this.wake() && !command) {
      void this.#healMcpServers()
    }
    this.echoUser(text, attachments, options)
  }

  // A session that starts asleep has opened no query: nothing to stop, and no process whose cost to carry.
  protected stopEngine(): void {
    const query = this.#query
    if (!query) {
      return
    }
    const input = this.#input
    this.#query = undefined
    this.#input = new InputQueue()
    this.#mcpReloadPending = false
    this.#lastMcpHeal = 0
    input.end()
    query.close()
    this.#outputTails.clear()
    this.core.cost.restartProcess()
  }

  // The CLI reads MCP settings once per process, so a reload is a restart on the same conversation, never seen as a sleep.
  #reloadEngine(): void {
    if (!this.#mcpReloadPending || this.engineAsleep || this.core.status !== 'idle' || this.sleepRefusal() !== undefined) {
      return
    }
    this.stopEngine()
    void this.#runAwake()
  }

  protected engineBusy(): string | undefined {
    if (this.#compactionId !== undefined) {
      return 'the context is being compacted'
    }
    if (this.#subagents.list()?.some((sub) => sub.status === 'running')) {
      return 'a subagent or background task is still running'
    }
    // The CLI may hold a send it read but has not answered; a CLI that never names its sends cannot tell, so only
    // the queue counts there, or such a session could never sleep.
    if (this.#input.pending > 0 || (this.#stamps && this.#unanswered.length > 0)) {
      return 'a message is waiting for the engine'
    }
    if (this.#goalCommands.length > 0) {
      return 'a goal change is waiting for the engine'
    }
    if (!this.#query || !this.#sdkSessionId) {
      return 'the engine has not started a conversation yet'
    }
    return undefined
  }

  protected override wakeEngine(): void {
    this.core.setStatus('starting')
    void this.#runAwake()
  }

  async #runAwake(): Promise<void> {
    try {
      const query = this.#openQuery({
        resume: this.#sdkSessionId,
        forkSession: false,
        model: this.#model,
        permissionMode: this.#permissionMode,
      })
      void this.#syncEffort()
      await this.#pump(query)
    } catch (error) {
      this.fail(errorMessage(error))
    }
  }

  async mcpServers(): Promise<McpServerStatusInfo[] | undefined> {
    const query = this.#query
    if (typeof query?.mcpServerStatus !== 'function') {
      return undefined
    }
    return (await query.mcpServerStatus()).map(mcpStatusInfo)
  }

  async reconnectMcpServer(name: string): Promise<void> {
    const query = this.#awakeQuery()
    if (typeof query?.reconnectMcpServer !== 'function') {
      throw new Error('this session cannot reconnect MCP servers')
    }
    await query.reconnectMcpServer(name)
  }

  async setMcpServerEnabled(name: string, enabled: boolean): Promise<void> {
    const query = this.#awakeQuery()
    if (typeof query?.toggleMcpServer !== 'function') {
      throw new Error('this session cannot enable or disable MCP servers')
    }
    await query.toggleMcpServer(name, enabled)
  }

  async startMcpSignIn(name: string): Promise<McpSignIn | undefined> {
    const answer = await this.#mcpAuthQuery('mcpAuthenticate').mcpAuthenticate(name)
    if (typeof answer?.authUrl !== 'string') {
      return undefined
    }
    return { authUrl: answer.authUrl, callbackExpected: answer.callbackExpected !== false }
  }

  async finishMcpSignIn(name: string, callbackUrl: string): Promise<void> {
    await this.#mcpAuthQuery('mcpSubmitOAuthCallbackUrl').mcpSubmitOAuthCallbackUrl(name, callbackUrl)
  }

  async signOutMcpServer(name: string): Promise<void> {
    await this.#mcpAuthQuery('mcpClearAuth').mcpClearAuth(name)
  }

  // The SDK ships these three control requests untyped; feature-detect so an SDK without them refuses cleanly.
  #mcpAuthQuery<K extends keyof McpAuthControls>(method: K): Pick<McpAuthControls, K> {
    const query = this.#awakeQuery() as (Query & Partial<McpAuthControls>) | undefined
    if (typeof query?.[method] !== 'function') {
      throw new Error('this session cannot sign in to MCP servers')
    }
    return query as Pick<McpAuthControls, K>
  }

  protected override get toolSources(): SessionToolSources {
    return {
      ...super.toolSources,
      mcp: {
        list: () => this.mcpServers(),
        reconnect: (name) => this.reconnectMcpServer(name),
        reload: async () => {
          this.#mcpReloadPending = true
          return (
            'MCP reload scheduled: your engine restarts on this conversation when this turn ends, and the reloaded ' +
            'servers are available from the next message. End your turn now.'
          )
        },
      },
    }
  }

  // A server that was down when the engine started stays failed for good; a woken engine dials every server afresh.
  async #healMcpServers(): Promise<void> {
    const query = this.#query
    const now = Date.now()
    if (now - this.#lastMcpHeal < MCP_HEAL_INTERVAL_MS || typeof query?.mcpServerStatus !== 'function') {
      return
    }
    this.#lastMcpHeal = now
    try {
      const failed = (await query.mcpServerStatus()).map(mcpStatusInfo).filter(mcpNeedsReconnect)
      if (failed.length > 0 && query === this.#query && typeof query.reconnectMcpServer === 'function') {
        await reconnectAll(
          (name) => query.reconnectMcpServer(name),
          failed.map((server) => server.name),
        )
      }
    } catch {
      // Best effort: the next send tries again, and `mcp_reconnect` reports what this swallows.
    }
  }

  #awakeQuery(): Query | undefined {
    if (this.engineAsleep) {
      throw new Error('the session is asleep: its MCP servers start again with the next message')
    }
    return this.#query
  }

  async interrupt(): Promise<void> {
    await this.#query?.interrupt()
  }

  async stopTask(toolUseId: string): Promise<boolean> {
    const taskId = this.#subagents.taskIdOf(toolUseId)
    if (taskId === undefined || !this.#query) {
      return false
    }
    await this.#query.stopTask(taskId)
    return true
  }

  async backgroundTask(toolUseId?: string): Promise<boolean> {
    if (!this.#query) {
      return false
    }
    return await this.#query.backgroundTasks(toolUseId)
  }

  async clearContext(options?: ClearContextOptions): Promise<void> {
    if (this.core.terminal) {
      throw new Error('session is closed')
    }
    this.localCommands.clear()
    this.#agentResetReason = options?.agentReason
    this.sendMessage('/clear')
  }

  async setGoal(input: GoalInput, setBy: GoalSetter): Promise<SessionGoal> {
    this.assertAccepting()
    if (input.tokenBudget !== undefined) {
      throw new Error('this engine does not support goal token budgets')
    }
    this.#refuseAgentOverHuman(setBy)
    const text = input.text.trim()
    const goal = await this.#goalCommand({ kind: 'set', args: text, setBy }, goalCommand(text))
    return goal!
  }

  // The engine holds no goal once it is met or failed, so only an active one is the engine's to clear. A clear sent
  // during a turn would wait for that turn to end, and a goal turn may run to its verdict first: interrupt it.
  async clearGoal(by?: GoalSetter): Promise<void> {
    this.assertAccepting()
    if (by) {
      this.#refuseAgentOverHuman(by)
    }
    const goal = this.goal
    if (goal?.state !== 'active' && !this.#goalCommands.some((command) => command.kind === 'set')) {
      if (goal) {
        this.emitGoal(null, 'cleared')
      }
      return
    }
    if (this.core.status === 'running' || this.core.status === 'awaiting_approval') {
      const setBy = by ?? { kind: 'human' as const }
      this.#clearsInterrupting.push(setBy)
      try {
        await this.interrupt()
      } finally {
        this.#clearsInterrupting.splice(this.#clearsInterrupting.indexOf(setBy), 1)
      }
      // Other changes may have landed while the turn stopped: an agent's clear still targets only the goal it saw.
      if (by?.kind === 'agent') {
        this.#refuseAgentOverHuman(by)
        const now = this.goal
        const pendingSet = this.#goalCommands.some((command) => command.kind === 'set')
        if (pendingSet || now?.text !== goal?.text || now?.setAt !== goal?.setAt) {
          throw new Error('the goal changed while the clear waited for the turn to stop')
        }
      }
    }
    await this.#goalCommand({ kind: 'clear', args: 'clear', setBy: by ?? { kind: 'human' } }, GOAL_CLEAR_COMMAND)
  }

  // An agent's change must never land after a human one the engine has not confirmed yet.
  #refuseAgentOverHuman(setBy: GoalSetter): void {
    const human =
      this.#clearsInterrupting.some((waiting) => waiting.kind === 'human') ||
      this.#goalCommands.some((command) => command.kind !== 'status' && command.setBy.kind === 'human')
    if (setBy.kind === 'agent' && human) {
      throw new Error('a human goal change is pending')
    }
  }

  #goalCommand(command: Omit<GoalCommand, 'resolve' | 'reject' | 'host'>, text: string): Promise<SessionGoal | null> {
    return new Promise((resolve, reject) => {
      this.#goalCommands.push({ ...command, host: true, resolve, reject })
      this.#sendHost(text)
    })
  }

  // The CLI runs host input as the person's own command, but no user row is echoed for it.
  #sendHost(text: string, first = false): void {
    const message: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: this.#sdkSessionId ?? '',
      uuid: randomUUID(),
    }
    this.#inputCount++
    if (first) {
      this.#input.unshift(message)
      return
    }
    this.#input.push(message)
    this.wake()
  }

  #rejectGoalCommands(message: string): void {
    for (const command of this.#goalCommands.splice(0)) {
      command.reject(new Error(message))
    }
  }

  // A reply to a host command is the goal notice's to show, not prose; a person's own `/goal` keeps its reply.
  #onGoalReply(msg: SDKAssistantMessage): boolean {
    const run = goalCommandRun(msg)
    if (!run) {
      return false
    }
    const reply = parseGoalReply(messageText(toApiMessage(msg.message)), run.args)
    const command = this.#takeGoalCommand(run.args)
    const host = command?.host === true
    if (host) {
      this.#hideGoalResult = reply.kind !== 'set'
    }
    if (reply.kind === 'status') {
      return false
    }
    if (reply.kind === 'set') {
      const goal = activeGoal(reply.text, command?.setBy ?? { kind: 'human' })
      this.emitGoal(goal, 'set')
      command?.resolve(goal)
    } else if (reply.kind === 'cleared') {
      if (this.goal) {
        this.emitGoal(null, 'cleared')
      }
      command?.resolve(null)
    } else {
      command?.reject(new Error(reply.message))
    }
    return host
  }

  // The head, unless a later command carries exactly these args: then the ones before it were never answered.
  #takeGoalCommand(args: string): GoalCommand | undefined {
    const head = this.#goalCommands[0]
    const at = head === undefined || head.args === args ? 0 : this.#goalCommands.findIndex((command) => command.args === args)
    for (const lost of this.#goalCommands.splice(0, Math.max(at, 0))) {
      lost.reject(new Error('the engine did not answer this goal change'))
    }
    return this.#goalCommands.shift()
  }

  #observeGoalCheck(message: SDKUserMessage): void {
    const goal = this.goal
    if (goal?.state !== 'active' || message.isSynthetic !== true || message.parent_tool_use_id !== null) {
      return
    }
    const reason = goalCheckReason(toApiMessage(message.message), goal.text)
    if (reason !== undefined) {
      this.emitGoal({ ...goal, checks: (goal.checks ?? 0) + 1, lastReason: reason }, 'check_failed')
    }
  }

  #goalStatuses(sdkSessionId: string): Promise<GoalStatus[] | undefined> {
    const read = this.config.goalStatusFn ?? readGoalStatuses
    return read(sdkSessionId, { configDir: claudeConfigDir(this.config.env ?? process.env) }).catch(() => undefined)
  }

  // The verdict never reaches the stream: the CLI writes it to its transcript before the turn's result.
  async #readGoalVerdict(): Promise<void> {
    const goal = this.goal
    const sdkSessionId = this.#sdkSessionId
    if (goal?.state !== 'active' || !sdkSessionId) {
      return
    }
    const statuses = await this.#goalStatuses(sdkSessionId)
    const current = this.goal
    if (this.core.closed || !statuses || current?.state !== 'active' || current.text !== goal.text || current.setAt !== goal.setAt) {
      return
    }
    const next = goalVerdict(current, statuses)
    if (next !== undefined) {
      this.emitGoal(next, verdictNotice(next))
    }
  }

  // The CLI restores the goal its transcript leaves open and starts no work for it; the record follows the
  // transcript, and a goal this gateway saw cleared is cleared again at the next engine start, never resurrected.
  async #reconcileGoal(): Promise<void> {
    const resume = this.config.resume
    if (!resume) {
      return
    }
    const statuses = await this.#goalStatuses(resume)
    if (this.core.closed || statuses === undefined || this.core.log.goal !== undefined) {
      return
    }
    const restored = restorableGoal(statuses)
    const known = this.goal
    if (this.config.goal === null) {
      this.#clearRestoredGoal = restored !== undefined
      return
    }
    if (restored) {
      const same = known?.text === restored.text ? known : undefined
      const base = same ?? activeGoal(restored.text, { kind: 'human' }, restored.setAt)
      const next: SessionGoal = {
        ...base,
        state: 'active',
        checks: Math.max(base.checks ?? 0, restored.checks),
        ...(restored.lastReason === undefined ? {} : { lastReason: restored.lastReason }),
      }
      if (!same || same.state !== 'active' || same.checks !== next.checks || same.lastReason !== next.lastReason) {
        this.emitGoal(next)
      }
      return
    }
    if (known?.state === 'active') {
      const next = goalVerdict(known, statuses) ?? null
      this.emitGoal(next, next === null ? undefined : verdictNotice(next))
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.#query?.setPermissionMode(mode)
    this.#permissionMode = mode
    this.core.emit({ type: 'permission_mode_changed', mode })
  }

  async setModel(model?: string): Promise<void> {
    await this.#query?.setModel(model)
    this.#model = model
    this.core.emit({ type: 'model_changed', model })
    const fallback = effortDefaultFor(this.config.effortDefaults, this.#catalog(), model)
    if (fallback !== undefined) {
      this.#effortExplicit = false
      await this.#requestEffort(fallback)
    } else if (!this.#effortExplicit && this.#effortRequest !== undefined) {
      await this.#requestEffort(undefined)
    } else {
      await this.#syncEffort()
    }
  }

  async setEffort(effort?: string): Promise<void> {
    assertEffort(effort, ENGINE_CAPABILITIES.claude.reasoningEfforts)
    this.#effortExplicit = effort !== undefined
    await this.#requestEffort(effort ?? effortDefaultFor(this.config.effortDefaults, this.#catalog(), this.#model))
  }

  async setAutoCompact(value: AutoCompact | undefined): Promise<void> {
    this.#autoCompact = value
    if (!this.#query) {
      return
    }
    await this.#query.applyFlagSettings({ autoCompactEnabled: value === undefined ? null : value === 'on' })
    await this.#fetchContextUsage()
  }

  async #requestEffort(effort: string | undefined): Promise<void> {
    this.#effortRequest = effort
    const query = this.#query
    if (!query) {
      if (effort !== undefined) {
        this.#reportEffort(effort)
      }
      return
    }
    await query.applyFlagSettings({ effortLevel: (effort ?? null) as EffortLevel | null })
    await this.#syncEffort()
  }

  async #syncEffort(): Promise<void> {
    const query = this.#query as SettingsQuery | undefined
    if (typeof query?.getSettings !== 'function') {
      return
    }
    try {
      let applied = (await query.getSettings()).applied
      if (!this.#effortExplicit && this.#effortRequest === undefined) {
        const fallback = effortDefaultFor(this.config.effortDefaults, this.#catalog(), this.#model, applied?.model)
        if (fallback !== undefined) {
          this.#effortRequest = fallback
          await query.applyFlagSettings({ effortLevel: fallback as EffortLevel })
          applied = (await query.getSettings()).applied
        }
      }
      if (this.core.closed || query !== this.#query || !applied || !('effort' in applied)) {
        return
      }
      this.#reportEffort(applied.effort ?? null)
    } catch {}
  }

  #reportEffort(effort: string | null): void {
    if (effort === this.#effort) {
      return
    }
    this.#effort = effort
    this.core.emit({ type: 'effort_changed', effort })
  }

  #catalog(): readonly ModelOption[] {
    return this.#models ?? CLAUDE_CATALOG.models
  }

  close(reason: CloseReason = 'client'): void {
    this.core.close(reason, () => {
      this.#rejectGoalCommands('session closed')
      this.localCommands.clear()
      this.#outputTails.clear()
      this.#input.end()
      this.#query?.close()
    })
  }

  async #run(): Promise<void> {
    try {
      // Only a record that knows a goal (or its clear) waits for the transcript; one that never saw a goal adopts what
      // the CLI restores whenever the read lands.
      this.backfill = this.#backfillHistory().then(() =>
        this.config.goal === undefined ? void this.#reconcileGoal() : this.#reconcileGoal(),
      )
      await this.backfill
      if (this.core.closed) {
        return
      }
      if (this.config.resume && !this.config.prompt) {
        void this.#fetchEngineTitle()
      }
      if (this.#startsAsleep()) {
        this.sleepNow()
        this.core.setStatus('idle')
        return
      }
      const query = this.#openQuery()
      void this.#syncEffort()
      if (!this.config.prompt) {
        this.core.setStatus('idle')
        void this.#fetchCapabilities()
        void this.#fetchContextUsage()
        void this.#fetchRateLimits()
      }
      await this.#pump(query)
    } catch (error) {
      this.fail(errorMessage(error))
    }
  }

  #startsAsleep(): boolean {
    return this.config.startAsleep === true && !this.config.prompt && this.#sdkSessionId !== undefined && this.#input.pending === 0
  }

  #openQuery(overrides: Partial<Options> = {}): Query {
    const queryFn = this.config.queryFn ?? (sdkQuery as QueryFn)
    if (this.#clearRestoredGoal) {
      this.#clearRestoredGoal = false
      this.#goalCommands.unshift({
        kind: 'clear',
        args: 'clear',
        setBy: { kind: 'human' },
        host: true,
        resolve: () => {},
        reject: () => {},
      })
      this.#sendHost(GOAL_CLEAR_COMMAND, true)
    }
    const query = queryFn({ prompt: this.#input, options: { ...this.#buildOptions(), ...overrides } })
    this.#query = query
    return query
  }

  // A query that is no longer `#query` was put to sleep: its end, and anything it throws on the way out, is not the session's.
  async #pump(query: Query): Promise<void> {
    try {
      for await (const message of query) {
        if (query !== this.#query) {
          return
        }
        this.#handleMessage(message)
      }
    } catch (error) {
      if (query !== this.#query) {
        return
      }
      throw error
    }
    if (query !== this.#query) {
      return
    }
    this.core.close(
      'server',
      () => {
        this.#rejectGoalCommands('the engine exited')
        this.#input.end()
      },
      { settleApprovals: false },
    )
  }

  async #backfillHistory(): Promise<void> {
    const c = this.config
    if (!c.resume || c.backfillHistory === false) {
      return
    }
    const historyFn = c.historyFn ?? ((sessionId: string, options: { dir?: string }) => getSessionMessages(sessionId, options))
    let messages: SessionMessage[]
    try {
      messages = await historyFn(c.resume, { dir: this.#cwd })
    } catch {
      return
    }
    for (const m of messages) {
      if (this.core.closed) {
        return
      }
      for (const body of claudeHistoryBodies(m, this.#addressed, this.config.firstAuthor)) {
        this.core.emit(body)
      }
    }
  }

  #buildOptions(): Options {
    const c = this.config
    const options: Options = {
      cwd: this.#cwd,
      permissionMode: c.permissionMode,
      allowedTools: c.allowedTools,
      disallowedTools: c.disallowedTools,
      mcpServers: this.#mcpServersOption(),
      mcpServersDelivery: 'initialize',
      settingSources: c.settingSources,
      model: c.model,
      maxTurns: c.maxTurns,
      maxBudgetUsd: c.maxBudgetUsd,
      resume: c.resume,
      forkSession: c.forkSession,
      effort: this.#effortRequest as EffortLevel | undefined,
      thinking: { type: 'adaptive', display: 'summarized' },
      includePartialMessages: c.includePartialMessages ?? true,
      forwardSubagentText: true,
      canUseTool: this.#canUseTool,
      env: withoutGatewaySecrets(c.env ?? process.env),
      pathToClaudeCodeExecutable: c.pathToClaudeCodeExecutable,
      ...(c.permissionMode === 'bypassPermissions' || c.allowDangerouslySkipPermissions ? { allowDangerouslySkipPermissions: true } : {}),
      ...c.extraOptions,
      ...this.#gatewayHooks(c.extraOptions?.hooks),
      ...(this.#instructions === undefined
        ? {}
        : { systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, append: this.#instructions } }),
    }
    options.settings = withAutoCompact(withGoalSettings(options.settings), this.#autoCompact)
    const home = { configDir: options.env?.CLAUDE_CONFIG_DIR }
    const excludes = c.instructionScope === 'cwd' ? ancestorInstructionExcludes(this.#cwd, home) : foreignHomeExcludes(home)
    if (excludes.length > 0) {
      options.settings = withInstructionExcludes(options.settings, excludes)
    }
    return options
  }

  // The proposal raises its own card inside the tool, so the engine's permission step would only be a second gate that
  // auto mode's classifier could close on a command the human was about to run. A PreToolUse allow, not a bare
  // allowedTools entry: the SDK warns on every query that a bare entry shadows canUseTool.
  #gatewayHooks(hooks: Options['hooks']): Pick<Options, 'hooks'> {
    const noticed = this.#withNoticeHook(hooks)
    const sources = this.toolSources
    const preapproved = [
      ...(sources.questions ? QUESTION_TOOLS.names : []),
      ...(sources.widgets ? WIDGET_TOOLS.names : []),
      ...(sources.propose ? [SHELL_PROPOSE_TOOL] : []),
      ...(sources.agents?.lead ? [AGENT_CREATE_TOOL, AGENT_UPDATE_TOOL] : []),
    ]
    if (preapproved.length === 0) {
      return noticed ? { hooks: noticed } : {}
    }
    const allow: HookCallbackMatcher = {
      matcher: `^mcp__${PEER_MCP_SERVER}__(${preapproved.join('|')})$`,
      hooks: [
        async () => ({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            permissionDecisionReason: 'WorkerDeck handles this tool’s permissions',
          },
        }),
      ],
    }
    return { hooks: { ...noticed, PreToolUse: [...(noticed?.PreToolUse ?? []), allow] } }
  }

  // Hooks are fixed when the query opens, so this one is always there for an agent and asks at every call.
  #withNoticeHook(hooks: Options['hooks']): Options['hooks'] {
    if (!this.config.contextNotices) {
      return hooks
    }
    const notice: HookCallbackMatcher = { hooks: [async (input) => this.#noticeAfterTool(input)] }
    return { ...hooks, PostToolUse: [...(hooks?.PostToolUse ?? []), notice] }
  }

  #noticeAfterTool(input: HookInput): HookJSONOutput {
    if (input.hook_event_name !== 'PostToolUse' || input.agent_id !== undefined) {
      return {}
    }
    const notice = this.notices.claim()
    if (!notice) {
      return {}
    }
    const request = this.#toolRequest
    this.#notice = {
      notice,
      via: 'tool',
      toolUseId: input.tool_use_id,
      requestedBy: request.toolUseIds.has(input.tool_use_id) ? request.messageId : undefined,
    }
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notice.envelope } }
  }

  // A tool result reaches the model with the next API request, so the first root frame of a later message proves it did.
  // The SDK answers hooks ahead of the message stream: the call's own message can still be on its way here.
  #followNotice(msg: SDKMessage): void {
    const messageId = rootMessageId(msg)
    if (messageId !== undefined) {
      if (messageId !== this.#toolRequest.messageId) {
        this.#toolRequest = { messageId, toolUseIds: new Set() }
      }
      for (const id of msg.type === 'assistant' ? toolUseIds(msg.message.content) : []) {
        this.#toolRequest.toolUseIds.add(id)
      }
    }
    const sent = this.#notice
    if (sent?.via === 'tool') {
      if (sent.requestedBy !== undefined && messageId !== undefined && messageId !== sent.requestedBy) {
        this.#settleNotice(true)
      } else if (sent.requestedBy === undefined && this.#toolRequest.toolUseIds.has(sent.toolUseId)) {
        sent.requestedBy = this.#toolRequest.messageId
      }
      sent.kept ||= msg.type === 'user' && answersTool(msg.message.content, sent.toolUseId)
    }
    if (msg.type === 'result' && this.#notice) {
      if (this.#notice.via === 'tool') {
        this.#settleNotice(this.#notice.kept === true)
      } else if (!this.#stamps || msg.is_error) {
        // An interrupted turn leaves its message in the conversation. Named alone, without the list, it failed delivery.
        this.#settleNotice(!(msg.is_error && (msg as { user_message_uuid?: string }).user_message_uuid === this.#notice.uuid))
      }
    }
  }

  #settleNotice(delivered: boolean): void {
    const sent = this.#notice
    this.#notice = undefined
    if (sent && delivered) {
      this.notices.confirm(sent.notice)
    } else if (sent) {
      this.notices.release(sent.notice)
    }
  }

  #mcpServersOption(): Options['mcpServers'] {
    const declared = this.config.mcpServers as Options['mcpServers']
    const tools = sessionTools(this.toolSources, () => this.id).map((gatewayTool) => {
      // The SDK types only accept raw shapes, but MCP wraps those in a stripping object before calling the handler.
      const input = gatewayTool.strict ? (gatewayToolSchema(gatewayTool) as unknown as typeof gatewayTool.shape) : gatewayTool.shape
      return sdkTool(gatewayTool.name, gatewayTool.description, input, async (args, extra) => {
        const output = await gatewayTool.run(args, (extra as { signal?: AbortSignal } | undefined)?.signal)
        return { content: [{ type: 'text', text: output.text }], isError: output.isError }
      })
    })
    return { ...declared, [PEER_MCP_SERVER]: createSdkMcpServer({ name: PEER_MCP_SERVER, tools }) }
  }

  #tailForegroundBash(msg: { task_id: string; tool_use_id?: string; task_type?: string; is_backgrounded?: boolean }): void {
    const sessionId = this.#sdkSessionId
    if (msg.task_type !== 'local_bash' || msg.is_backgrounded !== false || !msg.tool_use_id || !sessionId) {
      return
    }
    if (this.#outputTails.has(msg.tool_use_id)) {
      return
    }
    tailTaskOutput(this.#outputTails, {
      toolUseId: msg.tool_use_id,
      taskId: msg.task_id,
      sessionId,
      roots: taskOutputRoots(this.config.env ?? process.env),
    })
  }

  // A slash command is the CLI's to run once it has read it, turn or not; any other send waits for a reply naming it.
  // A `/goal` waits for its local reply, which needs no stamp.
  pendingInput(): number {
    return Math.max(this.#unanswered.length + this.#goalCommands.length, this.#input.pending)
  }

  inputConfirmable(): boolean {
    return this.#stamps || this.#unanswered.length === 0
  }

  inputSnapshot(): InputSnapshot {
    const peer = this.#unanswered.some((uuid) => this.#peerSends.has(uuid)) || (this.#input.pending > 0 && this.#peerSends.size > 0)
    return { revision: `${this.#inputNonce}.${this.#inputCount}`, pending: this.pendingInput(), peer }
  }

  // The only clearing: a frame that names its sends. A typed turn stamps its reply frames once, so a send folded in
  // mid-turn is named only on the result's list. Nothing is inferred from turn timing.
  #trackAnswers(msg: SDKMessage): void {
    const named = msg.type === 'result' || ((msg.type === 'assistant' || msg.type === 'stream_event') && msg.parent_tool_use_id === null)
    if (!named) {
      return
    }
    const stamp = msg as { user_message_uuid?: string; user_message_uuids?: string[] }
    // A result's lone uuid may name a send that failed delivery; only its list is evidence of consumption.
    const single = msg.type === 'result' || stamp.user_message_uuid === undefined ? [] : [stamp.user_message_uuid]
    const answered = stamp.user_message_uuids ?? single
    if (answered.length === 0) {
      return
    }
    this.#stamps = true
    const at = Math.max(-1, ...answered.map((uuid) => this.#unanswered.indexOf(uuid)))
    if (at >= 0) {
      for (const uuid of this.#unanswered.splice(0, at + 1)) {
        this.#peerSends.delete(uuid)
        // Passed over without being named: the CLI dropped that send.
        if (this.#notice?.via === 'message' && this.#notice.uuid === uuid) {
          this.#settleNotice(answered.includes(uuid))
        }
      }
    }
  }

  #handleMessage(msg: SDKMessage): void {
    this.#trackAnswers(msg)
    this.#followNotice(msg)
    if (msg.type === 'system' && msg.subtype === 'init') {
      this.#sdkSessionId = msg.session_id
      this.#model = msg.model
      this.#permissionMode = msg.permissionMode
      this.#apiKeySource = msg.apiKeySource
      this.#engineVersion = msg.claude_code_version
      this.core.emit({
        type: 'system_init',
        sdkSessionId: msg.session_id,
        model: msg.model,
        cwd: msg.cwd,
        apiKeySource: msg.apiKeySource,
        tools: msg.tools,
        skills: msg.skills,
        slashCommands: msg.slash_commands,
        permissionMode: msg.permissionMode,
        claudeCodeVersion: msg.claude_code_version,
        mcpServers: msg.mcp_servers,
      })
      this.#turnOverWhileBlocked = false
      this.core.setStatus('running')
      void this.#fetchCapabilities()
      void this.#fetchToolTitles()
      void this.#fetchContextUsage()
      void this.#fetchRateLimits()
      void this.#fetchEngineTitle()
      void this.#syncEffort()
      return
    }
    if (msg.type === 'system' && msg.subtype === 'session_state_changed') {
      if (this.core.pendingCount > 0) {
        if (msg.state === 'idle') {
          this.#turnOverWhileBlocked = true
        } else if (msg.state === 'running') {
          this.#turnOverWhileBlocked = false
        }
        return
      }
      if (msg.state === 'idle') {
        this.core.setStatus('idle')
      } else if (msg.state === 'running') {
        this.core.setStatus('running')
      }
      return
    }
    if (msg.type === 'system' && msg.subtype === 'commands_changed') {
      // Ignored before the first fetch resolves: supportedCommands() tracks the latest push, so the
      // fetch already returns this list, and re-emitting here would ship an empty model list.
      if (this.#capabilitiesEmitted && !this.core.closed) {
        this.#emitCapabilities(msg.commands)
      }
      return
    }
    if (msg.type === 'system' && msg.subtype === 'status') {
      this.#handleCompactionStatus(msg)
    }
    if (msg.type === 'system' && msg.subtype === 'task_started') {
      this.#tailForegroundBash(msg)
    }
    if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
      const meta = msg.compact_metadata
      this.#settleCompaction({ trigger: meta.trigger, preTokens: meta.pre_tokens, postTokens: meta.post_tokens }, msg.uuid)
      void this.#fetchContextUsage()
      return
    }
    if (msg.type === 'assistant' && msg.parent_tool_use_id === null && this.#onGoalReply(msg)) {
      return
    }
    if (msg.type === 'assistant' && msg.parent_tool_use_id === null) {
      this.#estimateContext(msg.message.usage)
    }
    if (msg.type === 'rate_limit_event') {
      for (const body of rateLimitEventsFromPush(msg.rate_limit_info)) {
        this.core.emit(body)
      }
      return
    }
    const sdkBody = normalizeSdkMessage(msg)
    const normalized = sdkBody && this.#addressed.stamp(msg.type === 'assistant' ? apiMessageId(msg.message) : undefined, sdkBody)
    const body = normalized?.type === 'conversation_reset' ? { ...normalized, ...this.#takeAgentReset() } : normalized
    if (body) {
      const hidden = body.type === 'turn_result' && this.#takeHiddenGoalResult(msg)
      if (!hidden) {
        this.core.emit(body)
      }
      if (body.type === 'user_message' && msg.type === 'user') {
        this.#observeGoalCheck(msg)
      }
      if (body.type === 'conversation_reset') {
        this.core.cost.rollover()
        this.localCommands.clear()
        if (body.sdkSessionId) {
          this.#sdkSessionId = body.sdkSessionId
        }
        void this.#fetchContextUsage()
      }
      if (body.type === 'turn_result') {
        // A manual `/compact` ends its own local-command turn straight away and summarises for
        // a minute afterwards, so the first result is no evidence at all. Only a second turn
        // ending with the boundary still missing means the compaction is really lost.
        this.#compactionTurns += 1
        if (this.#compactionTurns > 1) {
          this.#settleCompaction({ error: 'the engine never reported its end' })
        }
        this.core.cost.observeCumulative(body.usageByModel, body.totalCostUsd)
        body.totalCostUsd = this.core.cost.reportedCostUsd ?? body.totalCostUsd
        body.usageByModel = this.core.cost.byModel
        body.costUsd = this.core.cost.costUsd
        this.#numTurns = body.numTurns
        if (msg.type === 'result') {
          learnModelWindows(msg.modelUsage)
        }
        if (this.core.pendingCount === 0) {
          this.core.setStatus('idle')
        } else {
          this.#turnOverWhileBlocked = true
        }
        void this.#fetchContextUsage()
        void this.#fetchRateLimits()
        void this.#fetchEngineTitle()
        if (!hidden) {
          void this.#readGoalVerdict()
        }
      }
    }
  }

  #takeHiddenGoalResult(msg: SDKMessage): boolean {
    const hide = this.#hideGoalResult && (msg as { local_command?: string }).local_command === 'goal'
    this.#hideGoalResult = false
    return hide
  }

  #takeAgentReset(): { agentReason?: string } {
    const reason = this.#agentResetReason
    this.#agentResetReason = undefined
    return agentResetFields({ agentReason: reason })
  }

  #handleCompactionStatus(msg: { status?: string | null; compact_result?: 'success' | 'failed'; compact_error?: string }): void {
    if (msg.status === 'compacting') {
      this.#compactionId ??= randomUUID()
      this.#compactionTurns = 0
      this.core.emit({ type: 'context_compacted', uuid: this.#compactionId, pending: true })
      this.core.setStatus('running')
      return
    }
    if (msg.compact_result === 'failed') {
      this.#settleCompaction({ error: msg.compact_error ?? 'the engine reported no reason' })
    }
  }

  #settleCompaction(
    settled: { trigger?: 'manual' | 'auto'; preTokens?: number; postTokens?: number; error?: string },
    boundaryUuid?: string,
  ): void {
    const uuid = this.#compactionId ?? boundaryUuid
    if (uuid === undefined) {
      return
    }
    this.#compactionId = undefined
    this.core.emit({ type: 'context_compacted', uuid, ...settled })
    if (this.#idleWhileCompacting && this.core.pendingCount === 0) {
      this.core.setStatus('idle')
    }
    this.#idleWhileCompacting = false
  }

  // Best-effort: the SDK's status type stops short of the MCP title, so a server that sets one
  // is reported only when the CLI happens to forward it.
  async #fetchToolTitles(): Promise<void> {
    const servers = await this.mcpServers().catch(() => undefined)
    if (this.core.closed || !servers) {
      return
    }
    const titles: Record<string, string> = {}
    for (const server of servers) {
      for (const tool of server.tools ?? []) {
        if (tool.title) {
          titles[`mcp__${server.name}__${tool.name}`] = tool.title
        }
      }
    }
    if (Object.keys(titles).length > 0) {
      this.core.emit({ type: 'tool_titles', titles })
    }
  }

  async #fetchCapabilities(): Promise<void> {
    if (this.#capabilitiesEmitted) {
      return
    }
    const query = this.#query
    if (typeof query?.supportedModels !== 'function' || typeof query.supportedCommands !== 'function') {
      return
    }
    try {
      const [models, commands] = await Promise.all([query.supportedModels(), query.supportedCommands()])
      if (this.core.closed || this.#capabilitiesEmitted) {
        return
      }
      this.#capabilitiesEmitted = true
      this.#models = modelOptionsFromSdk(models)
      this.#defaultModel = defaultModelFromSdk(models)
      this.#emitCapabilities(commands)
    } catch {}
  }

  #emitCapabilities(commands: readonly { name: string; description?: string; argumentHint?: string; aliases?: string[] }[]): void {
    this.core.emit({
      type: 'capabilities',
      models: this.#models ?? [],
      defaultModel: this.#defaultModel,
      commands: commands.map((c) => ({
        name: c.name,
        description: c.description,
        argumentHint: c.argumentHint,
        aliases: c.aliases,
      })),
    })
  }

  async #fetchEngineTitle(): Promise<void> {
    if (hostTitle(this.config.meta)) {
      return
    }
    const sdkSessionId = this.#sdkSessionId ?? this.config.resume
    if (!sdkSessionId) {
      return
    }
    const read = this.config.sessionInfoFn ?? getSessionInfo
    try {
      const info = await read(sdkSessionId, { dir: this.#cwd })
      if (this.core.closed || !info) {
        return
      }
      const summary = info.summary && info.summary !== info.firstPrompt ? info.summary : undefined
      const title = info.customTitle || summary
      if (title) {
        this.#engineTitle = title
      }
    } catch {}
  }

  async #fetchContextUsage(): Promise<ContextUsage | undefined> {
    const query = this.#query
    if (typeof query?.getContextUsage !== 'function') {
      return undefined
    }
    const estimatesBefore = this.#contextEstimates
    const generation = this.notices.generation
    try {
      const raw = await query.getContextUsage()
      // Asked before a reset or a compaction: it may describe the context that is gone, and both ask again.
      if (this.core.closed || generation !== this.notices.generation) {
        return undefined
      }
      const window = claudeWindow(raw)
      this.#contextWindow = window
      const baseline = contextBaseline(raw)
      this.#contextBaseline = baseline
      const usage: ContextUsage = {
        categories: categoriesAt(baseline, raw.totalTokens),
        ...measured(window, raw.totalTokens),
        ...(window.maxTokens === raw.maxTokens ? { percentage: raw.percentage } : {}),
      }
      // An estimate taken while this read was in flight is newer than the reading it answers with.
      if (this.#contextEstimates === estimatesBefore) {
        this.#contextEstimate = undefined
        this.core.emit({ type: 'context_usage', usage })
      }
      return usage
    } catch {
      return undefined
    }
  }

  #estimateContext(usage: AssistantUsage | undefined): void {
    const window = this.#contextWindow
    if (!usage || !window || window.maxTokens <= 0) {
      return
    }
    const totalTokens =
      (usage.input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.output_tokens ?? 0)
    if (totalTokens <= 0 || totalTokens === this.#contextEstimate) {
      return
    }
    this.#contextEstimate = totalTokens
    this.#contextEstimates += 1
    this.core.emit({
      type: 'context_usage',
      usage: {
        categories: categoriesAt(this.#contextBaseline, totalTokens),
        ...measured(window, totalTokens),
      },
    })
  }

  protected async reportFacts(): Promise<SessionReportFacts> {
    const [live] = await Promise.all([
      withDeadline(this.#fetchContextUsage(), REPORT_PROBE_TIMEOUT_MS),
      withDeadline(this.#syncEffort(), REPORT_PROBE_TIMEOUT_MS),
      withDeadline(
        this.refreshUsage().catch(() => undefined),
        REPORT_PROBE_TIMEOUT_MS,
      ),
    ])
    const context: LiveContext | undefined = live
      ? {
          totalTokens: live.totalTokens,
          maxTokens: live.maxTokens,
          autoCompactAt: live.autoCompactAt,
          categories: live.categories,
          measured: 'live',
        }
      : liveContextFromReading(this.core.log.contextUsage)
    return { vendor: 'anthropic', context, rateLimits: true }
  }

  // The account-level reading only ever moved at a turn boundary before this, so a gateway whose sessions were all
  // idle served whatever it last heard, for days, with nothing saying how old it was. An attach and a profiles read
  // are the other two moments someone is actually looking at the number.
  async refreshUsage(minIntervalMs = USAGE_REFRESH_MIN_MS): Promise<void> {
    if (Date.now() - this.#lastRateLimitPoll < minIntervalMs) {
      return
    }
    await this.#fetchRateLimits()
  }

  async #fetchRateLimits(): Promise<void> {
    this.#lastRateLimitPoll = Date.now()
    const query = this.#query as { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: () => Promise<unknown> } | undefined
    const fetchUsage = query?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
    if (typeof fetchUsage !== 'function') {
      return
    }
    try {
      const usage = (await fetchUsage.call(query)) as UsageRateLimits
      if (this.core.closed) {
        return
      }
      const subscriptionType = usage.subscription_type
      if (subscriptionType && subscriptionType !== this.#subscriptionType) {
        this.#subscriptionType = subscriptionType
        this.core.emit({ type: 'plan_info', subscriptionType })
      }
      for (const body of rateLimitEventsFromUsage(usage)) {
        if (
          body.type === 'rate_limit' &&
          body.info.status === 'unknown' &&
          body.info.rateLimitType &&
          keepUsageReading(this.core.log.latestRateLimit(body.info.rateLimitType), body.info)
        ) {
          continue
        }
        this.core.emit(body)
      }
    } catch {}
  }

  #canUseTool: CanUseTool = (toolName, input, options) => {
    const id = randomUUID()
    const { timeoutMs, expiresAt } = this.approvalDeadline()
    const request: PermissionRequest = {
      id,
      toolName,
      input,
      toolUseId: options.toolUseID,
      title: options.title,
      displayName: options.displayName,
      description: options.description,
      decisionReason: options.decisionReason,
      agentId: options.agentID,
      expiresAt,
    }
    const questionBehavior = this.config.questionBehavior ?? 'ask'
    if (toolName === 'AskUserQuestion' && questionBehavior !== 'ask') {
      delete request.expiresAt
      return Promise.resolve(this.#resolveQuestionByPolicy(request, questionBehavior))
    }
    const prefix = `mcp__${PEER_MCP_SERVER}__`
    const question = this.config.questions && QUESTION_TOOLS.is(toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName)
    if (question || this.#allowsShellToolByPolicy(toolName)) {
      delete request.expiresAt
      return Promise.resolve(this.#allowByPolicy(request))
    }
    return new Promise<PermissionResult>((resolve) => {
      this.core.requestApproval(request, {
        timeoutMs,
        respond: (decision, resolvedBy) => {
          resolve(permissionResult(request, decision))
          return approvalResolution(decision, resolvedBy)
        },
        after: () => this.#afterApproval(),
      })
      options.signal.addEventListener('abort', () => {
        this.core.resolveApproval(id, { behavior: 'deny', message: 'Turn aborted' }, 'policy')
      })
      // The CLI can ask between turns (a plugin or settings change); answering that must land back on idle.
      if (this.core.status === 'idle') {
        this.#turnOverWhileBlocked = true
      }
      this.core.setStatus('awaiting_approval')
    })
  }

  // Reading a shell never writes to it and the tools are offered to operator sessions only, so the read pair never
  // waits on a click; a write tool skips the card only under `allow`, and a grant request never does.
  #allowsShellToolByPolicy(toolName: string): boolean {
    const tool = this.config.shells ? shellToolOf(toolName) : undefined
    if (tool === undefined) {
      return false
    }
    return shellWriteToolOf(toolName) === undefined || !shellToolNeedsCard(toolName, this.config.shellAgentWrite)
  }

  #allowByPolicy(request: PermissionRequest): PermissionResult {
    this.core.resolveByPolicy(request, 'allow')
    return { behavior: 'allow', updatedInput: request.input, toolUseID: request.toolUseId }
  }

  #resolveQuestionByPolicy(request: PermissionRequest, mode: 'auto' | 'deny'): PermissionResult {
    if (!this.core.resolveQuestionByPolicy(request, mode)) {
      return { behavior: 'deny', message: QUESTIONS_DISABLED_MESSAGE, toolUseID: request.toolUseId }
    }
    return {
      behavior: 'allow',
      updatedInput: { ...request.input, answers: recommendedAnswers(request.input) },
      toolUseID: request.toolUseId,
    }
  }

  #afterApproval(): void {
    if (this.core.pendingCount > 0) {
      return
    }
    const endedWhileBlocked = this.#turnOverWhileBlocked
    this.#turnOverWhileBlocked = false
    if (endedWhileBlocked) {
      this.core.setStatus('idle')
    } else if (this.core.status === 'awaiting_approval') {
      this.core.setStatus('running')
    }
  }

  // Summarising is work even when the engine calls the turn that asked for it over, and a
  // session that reports idle mid-compaction invites a prompt the engine cannot take yet.
  #holdIdleWhileCompacting(status: SessionStatus): boolean {
    if (status === 'idle' && this.#compactionId !== undefined) {
      this.#idleWhileCompacting = true
      return true
    }
    this.#idleWhileCompacting = false
    return false
  }

  // The checklist emit must follow the fan-out: emitting from inside `observe` appends seq n+1 and
  // delivers it before seq n, and every reducer's `seq <= lastSeq` dedupe then drops the message.
  #followChecklist(body: SessionEventBody): void {
    const todos = checklistFromBody(body)
    if (todos || body.type === 'conversation_reset') {
      this.#tasks.reset()
    }
    const items = todos ?? this.#tasks.observe(body)
    if (items && !sameChecklist(this.core.log.checklist, items)) {
      this.core.emit({ type: 'checklist', items })
    }
  }
}

function rootMessageId(msg: SDKMessage): string | undefined {
  if (msg.type === 'assistant') {
    return msg.parent_tool_use_id === null ? apiMessageId(msg.message) : undefined
  }
  const start = msg.type === 'stream_event' && msg.parent_tool_use_id === null && msg.event.type === 'message_start' ? msg.event : undefined
  return start && apiMessageId(start.message)
}

function answersTool(content: unknown, toolUseId: string): boolean {
  const blocks = Array.isArray(content) ? (content as { type?: string; tool_use_id?: string; is_error?: boolean }[]) : []
  return blocks.some((block) => block.type === 'tool_result' && block.tool_use_id === toolUseId && block.is_error !== true)
}

function toolUseIds(content: unknown): string[] {
  return Array.isArray(content)
    ? content.flatMap((block: { type?: string; id?: string }) => (block.type === 'tool_use' && block.id ? [block.id] : []))
    : []
}

function goalCommandOf(args: string): Pick<GoalCommand, 'kind' | 'args'> {
  return { kind: args === '' ? 'status' : isClearArgs(args) ? 'clear' : 'set', args }
}

function verdictNotice(goal: SessionGoal | null): GoalNotice | undefined {
  if (goal === null) {
    return 'cleared'
  }
  return goal.state === 'met' ? 'met' : goal.state === 'failed' ? 'failed' : undefined
}

function permissionResult(request: PermissionRequest, decision: PermissionDecision): PermissionResult {
  if (decision.behavior === 'allow') {
    return { behavior: 'allow', updatedInput: decision.updatedInput ?? request.input, toolUseID: request.toolUseId }
  }
  return { behavior: 'deny', message: decision.message ?? 'Denied', interrupt: decision.interrupt, toolUseID: request.toolUseId }
}

function recommendedAnswers(input: Record<string, unknown>): Record<string, string> {
  const answers: Record<string, string> = {}
  const questions = Array.isArray(input.questions) ? input.questions : []
  for (const entry of questions) {
    const q = entry as { question?: unknown; options?: unknown }
    if (typeof q.question !== 'string' || !Array.isArray(q.options)) {
      continue
    }
    const first = q.options[0] as { label?: unknown } | undefined
    if (typeof first?.label === 'string') {
      answers[q.question] = first.label
    }
  }
  return answers
}

type McpAuthControls = {
  mcpAuthenticate(serverName: string): Promise<{ authUrl?: string; callbackExpected?: boolean } | undefined>
  mcpSubmitOAuthCallbackUrl(serverName: string, callbackUrl: string): Promise<unknown>
  mcpClearAuth(serverName: string): Promise<unknown>
}
