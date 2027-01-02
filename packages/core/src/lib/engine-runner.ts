import { randomUUID } from 'node:crypto'
import type {
  ContextLevel,
  ContextUsage,
  GoalNotice,
  ParkedQuestion,
  PermissionRequest,
  SessionEvent,
  SessionGoal,
  SessionInfo,
  SessionStatus,
  StatusLabel,
  StatusLabelInput,
} from '@workerdeck/protocol'
import { AGENT_CREATE_TOOL, AGENT_UPDATE_TOOL } from '@workerdeck/protocol'
import type { EngineRunnerConfig, PermissionDecision, SendMessageOptions, SessionEventListener, SleepResult } from '../runner-interface.ts'
import { resolveApprovalTimeoutMs } from './approval-timeout.ts'
import type { AgentCreateGate, AgentCreateVerdict, AgentUpdateGate } from './agent-tools.ts'
import { SHELL_PROPOSE_TOOL, shellProposalVerdict, type ShellProposalGate } from './shells.ts'
import { attachmentRef, type AttachmentInput } from './attachments.ts'
import type { CostLedgerState } from './cost-ledger.ts'
import { ContextNotices, isLandedCompaction, type ContextNotice } from './context-notices.ts'
import { LocalCommandQueue, isSlashCommand, localCommandEvent, type LocalCommandResult, type LocalShellSource } from './local-command.ts'
import { RunnerCore, approvalResolution, type CloseReason, type RunnerCoreHooks, type RunnerCoreOptions } from './runner-core.ts'
import { buildSessionReport, type LiveContext, type SessionReport } from './session-report.ts'
import type { SessionToolSources } from './session-tools.ts'
import type { SubscribeOptions } from './subscribers.ts'
import { sessionTitle, withTitle } from './title.ts'

export type EngineRunnerCoreOptions = Pick<RunnerCoreOptions, 'cost'>

export type ApprovalDeadline = { timeoutMs: number | undefined; expiresAt: number | undefined }

export type SessionReportFacts = { vendor: string | undefined; context: LiveContext | undefined; rateLimits: boolean; contextNote?: string }

export abstract class EngineRunner<C extends EngineRunnerConfig> {
  readonly id: string
  readonly createdAt: number
  #openQuestions: string[] = []
  protected config: C
  protected readonly core: RunnerCore
  protected readonly localCommands: LocalCommandQueue
  protected readonly notices: ContextNotices
  #compactedContext: ContextUsage | undefined

  protected constructor(config: C, id: string, createdAt: number, options: EngineRunnerCoreOptions = {}) {
    this.config = config
    this.id = id
    this.createdAt = createdAt
    const hooks = this.coreHooks()
    this.notices = new ContextNotices(
      config.contextNotices,
      () => this.core.log.contextUsage,
      (event) => this.core.emit(event),
    )
    const observe: RunnerCoreHooks['observe'] = (body, event) => {
      hooks.observe?.(body, event)
      if (!this.replayingHistory) {
        this.notices.observe(body)
        if (isLandedCompaction(body)) {
          this.#compactedContext = this.core.log.context
        }
      }
    }
    this.core = new RunnerCore({ ...options, pricing: config.pricing, hooks: { ...hooks, observe } })
    this.localCommands = new LocalCommandQueue((text, uuid, shell) => this.core.emit(localCommandEvent(text, uuid, shell)))
    const reason = config.agentResetReason
    if (reason !== undefined && (config as { restore?: unknown }).restore === undefined && config.resume === undefined) {
      // After the subclass constructor: its core hooks read fields it has not set yet.
      queueMicrotask(() => this.core.emit({ type: 'conversation_reset', agentReason: reason }))
    }
  }

  abstract close(reason?: CloseReason): void

  abstract info(): SessionInfo

  protected abstract reportFacts(): Promise<SessionReportFacts>

  async sessionReport(): Promise<SessionReport> {
    const facts = await this.reportFacts()
    const report = buildSessionReport({
      info: this.info(),
      vendor: facts.vendor,
      context: facts.context,
      contextNote: facts.contextNote,
      rateLimitsSupported: facts.rateLimits,
      events: this.core.log.events,
    })
    return this.config.questions ? { ...report, openQuestions: this.#openQuestions } : report
  }

  // Called from the base constructor, before the subclass's own fields exist: the hooks may only close over them.
  protected coreHooks(): RunnerCoreHooks {
    return {}
  }

  protected get replayingHistory(): boolean {
    return false
  }

  // For the message that carries it, always as its last part. A slash command is matched on its text, so it carries none.
  protected claimNotice(text: string): ContextNotice | undefined {
    return isSlashCommand(text) ? undefined : this.notices.claim()
  }

  get status(): SessionStatus {
    return this.core.status
  }

  get lastSeq(): number {
    return this.core.log.seq
  }

  get pendingApprovals(): PermissionRequest[] {
    return this.core.pendingApprovals
  }

  abstract interrupt(): Promise<void>

  // Set while `interruptDenying` settles its batch: an engine whose approval follow-up would interrupt on its own holds
  // it, so every card keeps the caller's message and the one interrupt below is the only one.
  protected interruptingBatch = false

  // A supervisor's stop: each pending approval is denied with `interrupt`, which every engine answers as cancel-and-stop
  // (a plain deny hands the model its refusal and lets it run on), then the turn is interrupted once.
  async interruptDenying(message: string): Promise<number> {
    let denied = 0
    this.interruptingBatch = true
    try {
      for (const request of this.core.pendingApprovals) {
        if (this.core.resolveApproval(request.id, { behavior: 'deny', message, interrupt: true })) {
          denied++
        }
      }
    } finally {
      this.interruptingBatch = false
    }
    await this.interrupt()
    return denied
  }

  setTitle(title: string | undefined): void {
    this.config = withTitle(this.config, title)
  }

  setQuestions(open: ParkedQuestion[]): void {
    this.#openQuestions = open.map((question) => question.id)
    this.core.emit({ type: 'questions', open })
  }

  setStatusLabel(input: StatusLabelInput | null): StatusLabel | null {
    this.assertAccepting()
    const label = input ? { ...input, setAt: Date.now() } : null
    this.core.emit({ type: 'status_label', label })
    return label
  }

  // The goal `info()` shows: the log's once it has seen a change or a reset, else the one the session was built with.
  protected get goal(): SessionGoal | null {
    const logged = this.core.log.goal
    return logged === undefined ? (this.config.goal ?? null) : logged
  }

  protected emitGoal(goal: SessionGoal | null, notice?: GoalNotice): void {
    this.core.emit(notice ? { type: 'goal_changed', goal, notice } : { type: 'goal_changed', goal })
  }

  carryCost(state: CostLedgerState): void {
    this.core.carryCost(state)
  }

  costState(): CostLedgerState {
    return this.core.costState()
  }

  carryContext(usage: ContextUsage): void {
    this.core.log.carryContext(usage)
  }

  // Nothing between a compaction and the next reading: the one in the log is about the context that is gone.
  contextState(): ContextUsage | undefined {
    const context = this.core.log.context
    return context === this.#compactedContext ? undefined : context
  }

  carryContextNotice(level: ContextLevel): void {
    this.notices.carry(level)
  }

  contextNoticeState(): ContextLevel | undefined {
    return this.notices.sent
  }

  resolvePermission(requestId: string, decision: PermissionDecision): boolean {
    return this.core.resolveApproval(requestId, decision, 'client')
  }

  queueLocalCommand(input: LocalCommandResult | LocalShellSource): void {
    this.assertAccepting()
    this.localCommands.push(input)
  }

  eventAt(seq: number): SessionEvent | undefined {
    return this.core.eventAt(seq)
  }

  subscribe(listener: SessionEventListener, afterSeq = 0, options?: SubscribeOptions): () => void {
    return this.core.subscribe(listener, afterSeq, options)
  }

  fail(message: string): void {
    this.core.fail(message, (reason) => this.close(reason))
  }

  protected assertAccepting(): void {
    if (this.core.closed) {
      throw new Error('session is closed')
    }
  }

  // `queued`: the send waits behind a running turn; the engine names its uuid in `input_consumed` once a request takes it.
  protected echoUser(
    text: string,
    attachments: readonly AttachmentInput[] | undefined,
    options: SendMessageOptions | undefined,
    queued = false,
  ): string {
    const uuid = randomUUID()
    this.core.emit({
      type: 'user_message',
      message: { role: 'user', content: text },
      parentToolUseId: null,
      attachments: attachments?.length ? attachments.map(attachmentRef) : undefined,
      uuid,
      ...(options?.origin ? { origin: options.origin } : {}),
      ...(options?.synthetic ? { synthetic: true } : {}),
      ...(options?.author && !options.origin && !options.synthetic ? { author: options.author } : {}),
      ...(queued ? { queued: true as const } : {}),
    })
    return uuid
  }

  protected approvalDeadline(): ApprovalDeadline {
    const timeoutMs = resolveApprovalTimeoutMs(this.config.approvalTimeoutMs, this.config.defaultApprovalTimeoutMs)
    return { timeoutMs, expiresAt: timeoutMs === undefined ? undefined : Date.now() + timeoutMs }
  }

  protected get toolSources(): SessionToolSources {
    return {
      report: () => this.sessionReport(),
      status: (input) => this.setStatusLabel(input),
      panels: this.config.panels,
      widgets: this.config.widgets,
      avatar: this.config.avatar,
      reset: this.config.contextReset,
      peers: this.config.peers,
      supervise: this.config.peerSupervisor === true,
      shells: this.config.shells,
      write: this.config.shellAgentWrite !== undefined,
      propose: this.config.shells && this.config.shellPropose === true ? this.#proposeShell : undefined,
      questions: this.config.questions,
      goals: this.config.goals,
      agents: this.config.agentTools
        ? {
            directory: this.config.agentTools,
            lead: this.config.agentCreate === true ? { create: this.#proposeAgent, update: this.#proposeAgentUpdate } : undefined,
            done: this.config.agentDone === true,
          }
        : undefined,
    }
  }

  #proposeAgent: AgentCreateGate = (proposal, signal) =>
    this.#agentCard(
      { toolName: AGENT_CREATE_TOOL, input: { ...proposal }, title: `Create agent ${proposal.name}?`, description: proposal.prompt },
      signal,
    )

  #proposeAgentUpdate: AgentUpdateGate = (proposal, signal) =>
    this.#agentCard(
      {
        toolName: AGENT_UPDATE_TOOL,
        input: { ...proposal },
        title: `Change ${proposal.agent}'s settings?`,
        description: `Applies at ${proposal.agent}'s next conversation.`,
      },
      signal,
    )

  #agentCard(
    card: Pick<PermissionRequest, 'toolName' | 'input' | 'title' | 'description'>,
    signal: AbortSignal | undefined,
  ): Promise<AgentCreateVerdict> {
    if (this.config.agentAutoApprove === true && !grantsBypass(card.input)) {
      return Promise.resolve({ allowed: true })
    }
    const id = randomUUID()
    const { timeoutMs, expiresAt } = this.approvalDeadline()
    const request: PermissionRequest = { id, ...card, toolUseId: id, expiresAt }
    return new Promise((resolve) => {
      this.core.requestApproval(request, {
        timeoutMs,
        respond: (decision, resolvedBy) => {
          resolve(decision.behavior === 'allow' ? { allowed: true } : { allowed: false, message: decision.message })
          return approvalResolution(decision, resolvedBy)
        },
        after: () => {
          if (this.core.pendingCount === 0 && this.core.status === 'awaiting_approval') {
            this.core.setStatus('running')
          }
        },
      })
      signal?.addEventListener('abort', () => this.core.resolveApproval(id, { behavior: 'deny', message: 'Turn aborted' }, 'policy'))
      this.core.setStatus('awaiting_approval')
    })
  }

  // An ordinary approval in every respect but its origin: interrupt, close, clear and the deadline settle it as they
  // settle any other, and the abort signal is the claude engine's MCP cancellation, which nothing else reaches.
  #proposeShell: ShellProposalGate = (proposal, signal) => {
    const id = randomUUID()
    const { timeoutMs, expiresAt } = this.approvalDeadline()
    const request: PermissionRequest = {
      id,
      toolName: SHELL_PROPOSE_TOOL,
      input: { ...proposal },
      toolUseId: id,
      title: 'Run this command?',
      description: proposal.description,
      expiresAt,
    }
    return new Promise((resolve) => {
      this.core.requestApproval(request, {
        timeoutMs,
        respond: (decision, resolvedBy) => {
          resolve(shellProposalVerdict(proposal, decision))
          return approvalResolution(decision, resolvedBy)
        },
        after: () => {
          if (this.core.pendingCount === 0 && this.core.status === 'awaiting_approval') {
            this.core.setStatus('running')
          }
        },
      })
      signal?.addEventListener('abort', () => this.core.resolveApproval(id, { behavior: 'deny', message: 'Turn aborted' }, 'policy'))
      this.core.setStatus('awaiting_approval')
    })
  }

  protected baseInfo(engineTitle?: string) {
    const log = this.core.log
    const pendingQuestionCount =
      this.core.pendingCount && this.core.pendingApprovals.filter((request) => request.toolName === 'AskUserQuestion').length
    return {
      id: this.id,
      status: this.core.status,
      profile: this.config.profile,
      shellAgentWrite: this.config.shells ? this.config.shellAgentWrite : undefined,
      createdAt: this.createdAt,
      epoch: this.config.epoch,
      lastSeq: log.seq,
      activityCount: log.activityCount + (this.config.counterBase?.activity ?? 0),
      proseCount: log.proseCount + (this.config.counterBase?.prose ?? 0),
      proseBase: this.config.counterBase?.prose,
      contextUsage: log.contextUsage,
      checklist: log.checklist,
      pendingPermissionCount: this.core.pendingCount,
      ...(pendingQuestionCount ? { pendingQuestionCount } : {}),
      meta: this.config.meta,
      scope: this.config.scope,
      agentContextReset: this.config.contextReset ? (true as const) : undefined,
      title: sessionTitle(this.config, engineTitle),
      ...(this.#openQuestions.length ? { openQuestions: this.#openQuestions.length } : {}),
      statusLabel: (log.statusLabel === undefined ? this.config.statusLabel : log.statusLabel) ?? undefined,
      activity: this.core.status === 'idle' || this.core.status === 'failed' || this.core.status === 'closed' ? undefined : log.activity,
      goal: this.goal ?? undefined,
      failure: this.core.failure,
      costUsd: this.core.cost.costUsd,
      usageByModel: this.core.cost.byModel,
      lastActivityAt: log.lastActivityAt,
    }
  }
}

export type TurnChainStart = {
  backfill: () => Promise<void>
  first?: () => void
  beforePrompt?: () => void
  last?: () => void
}

// The engines with a child to stop: `engineBusy` and `stopEngine` are the engine's share of a sleep, `wakeEngine` of a wake.
export abstract class SleepingEngineRunner<C extends EngineRunnerConfig & { backfillHistory?: boolean }> extends EngineRunner<C> {
  #asleep = false
  #started = false
  protected backfill: Promise<void> | undefined
  protected backfillPending = false
  protected turnChain: Promise<void> = Promise.resolve()

  abstract sendMessage(text: string, attachments?: readonly AttachmentInput[], options?: SendMessageOptions): void

  protected abstract engineBusy(): string | undefined

  protected abstract stopEngine(): void

  protected wakeEngine(): void {}

  // Awaited only when it returns a promise, so an engine without one sleeps in the same tick as the checks.
  protected beforeSleep(): Promise<string | undefined> | undefined {
    return undefined
  }

  get engineAsleep(): boolean {
    return this.#asleep
  }

  backfilled(): Promise<void> {
    return this.backfill ?? Promise.resolve()
  }

  async sleep(): Promise<SleepResult> {
    const refused = this.sleepRefusal()
    if (refused) {
      return { ok: false, reason: refused }
    }
    if (this.#asleep) {
      return { ok: true }
    }
    const preparing = this.beforeSleep()
    const late = preparing && (await preparing)
    if (late) {
      return { ok: false, reason: late }
    }
    this.sleepNow()
    return { ok: true }
  }

  protected sleepRefusal(): string | undefined {
    if (this.core.closed) {
      return 'session is closed'
    }
    if (this.#asleep) {
      return undefined
    }
    if (this.core.status !== 'idle') {
      return `session is ${this.core.status}`
    }
    if (this.core.pendingCount > 0) {
      return 'a permission request is pending'
    }
    return this.engineBusy()
  }

  protected sleepNow(): void {
    if (this.#asleep) {
      return
    }
    this.#asleep = true
    this.stopEngine()
    this.core.emit({ type: 'engine_sleep', asleep: true })
  }

  protected wake(): boolean {
    if (!this.#asleep) {
      return false
    }
    this.#asleep = false
    this.core.emit({ type: 'engine_sleep', asleep: false })
    this.wakeEngine()
    return true
  }

  // A passive attach (`startAsleep`) sleeps once the backfill lands, never with the goal pause an explicit sleep makes.
  protected startOnTurnChain(steps: TurnChainStart): Promise<void> {
    if (this.#started) {
      return this.turnChain
    }
    this.#started = true
    steps.first?.()
    if (this.config.resume && this.config.backfillHistory !== false) {
      this.backfillPending = true
      this.backfill = this.turnChain.then(steps.backfill)
      this.turnChain = this.backfill
    } else {
      this.core.setStatus('idle')
    }
    if (this.config.startAsleep && !this.config.prompt) {
      this.turnChain = this.turnChain.then(() => {
        if (!this.sleepRefusal()) {
          this.sleepNow()
        }
      })
    }
    steps.beforePrompt?.()
    if (this.config.prompt) {
      this.sendMessage(this.config.prompt, undefined, this.config.promptAuthor ? { author: this.config.promptAuthor } : undefined)
    }
    steps.last?.()
    return this.turnChain
  }
}

function grantsBypass(input: Record<string, unknown>): boolean {
  const changes = Array.isArray(input.changes) ? (input.changes as { setting?: string; after?: string }[]) : []
  return (
    input.permissionMode === 'bypassPermissions' || changes.some((c) => c.setting === 'permissionMode' && c.after === 'bypassPermissions')
  )
}
