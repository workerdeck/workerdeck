import type { PendingIdentity } from './session-records.ts'
import type { ClaudeHistoryCache } from './claude-history-cache.ts'
import { claudeHistoryFor } from './history-reader.ts'
import {
  supportsPermissionMode,
  type CreateSessionRequest,
  type EngineCapabilities,
  type AutoCompact,
  type InstructionScope,
  type MessageAuthor,
  type PermissionMode,
  type PricingTable,
  type ProfileEngine,
  type ProfileInfo,
} from '@workerdeck/protocol'
import { SET_STATUS_GUIDANCE, composeInstructions, keptShellsText, questionGuidance } from '@workerdeck/core'
import type {
  AgentToolDirectory,
  PanelDirectory,
  WidgetDirectory,
  AvatarDirectory,
  ContextResetDirectory,
  QuestionDirectory,
  GoalDirectory,
  EngineAdapter,
  PeerDirectory,
  Runner,
  RunnerSnapshot,
  SessionRunnerConfig,
  ShellDirectory,
} from '@workerdeck/core'
import type { ShellInfo } from '@workerdeck/protocol'
import type { Refusal } from '../lib/http.ts'
import { bypassDisabled, refusePermissionMode, type BypassOption } from '../lib/permissions.ts'
import { modelFor } from '../lib/models.ts'
import { checkScope, sameScope } from '../lib/scope.ts'
import { cliConfigDir, codexHomeDir, engineOf, isProviderProfile, offeredCapabilities } from '../lib/profile-env.ts'
import { sessionCwdAllowed } from './cwd-roots.ts'
import { accountSessionEnv } from '../accounts/session-env.ts'
import type { EngineRunnerContext, ShellAgentWriteOption } from '../options.ts'
import type { SessionParkManager } from './parking.ts'
import type { ProfileService } from './profiles.ts'
import type { SessionRegistry } from './registry.ts'
import { supervisedLeads } from './peers.ts'

export type SessionFactoryDeps = {
  adapterFor: (engine: ProfileEngine | undefined) => EngineAdapter
  profiles: ProfileService
  hostBuildRunnerConfig: (req: CreateSessionRequest) => SessionRunnerConfig
  createEngineRunner?: (context: EngineRunnerContext) => Runner | Promise<Runner>
  allowedCwdRoots?: string[]
  disableBypassPermissions?: BypassOption
  approvalTimeoutMs?: number | null
  effortDefaults?: Record<string, string>
  requireApiKey?: boolean
  agentAutoApprove?: string[]
  agentSupervisors?: Record<string, string[]>
  peers?: PeerDirectory
  contextReset?: { directory: ContextResetDirectory; defaultEnabled: boolean }
  questions?: QuestionDirectory
  goals?: GoalDirectory
  historyCache?: ClaudeHistoryCache
  shells?: ShellDirectory
  shellsOf?: (sessionId: string) => ShellInfo[]
  shellAgentWrite?: ShellAgentWriteOption
  pricing?: PricingTable
  registry: SessionRegistry
  parking: SessionParkManager
  // Persisted and read back before the runner is registered or started: a session never works without its record.
  openRecord?: (runner: Runner, config: SessionRunnerConfig, identity?: PendingIdentity) => Promise<void>
  // The first message is about to reach the engine (`sending`), and the start has been handed over.
  handingOff?: (id: string) => Promise<unknown>
  started?: (runner: Runner) => void
  agentName?: (sessionId: string | undefined) => string | undefined
  agentId?: (sessionId: string | undefined) => string | undefined
  agentInstructionScope?: (sessionId: string | undefined) => InstructionScope | undefined
  agentAutoCompact?: (sessionId: string | undefined) => AutoCompact | undefined
  agentContextNotices?: (sessionId: string | undefined) => { lead?: string } | undefined
  isAgent?: (sessionId: string | undefined) => boolean
  panels?: PanelDirectory
  widgets?: WidgetDirectory
  avatar?: { directory: AvatarDirectory }
  agentTools?: AgentToolDirectory
  agentTeam?: (sessionId: string | undefined) => { member: boolean; temporary: boolean }
}

// `agent` marks a named create whose index row is written in `beforeStart`: after the record, before the first event.
export type BuildOptions = {
  name?: string
  instructionScope?: InstructionScope
  autoCompact?: AutoCompact
  agent?: boolean
  // A named create's place in a team, before its index row exists for `agentTeam` to read.
  member?: boolean
  temporary?: boolean
  id?: string
  // A named create's identity, written with the record's first-start intent before `beforeStart` writes the index row.
  identity?: (runner: Runner) => Promise<PendingIdentity>
  beforeStart?: (runner: Runner) => Promise<void>
}

// A dormant rebuild spreads the stored config back in, so the principal's flag can arrive on the request; a create
// door passes it beside the request instead, because the host's hook and a job record see only the wire type.
export type CreateRequestWithPrincipal = CreateSessionRequest & { createdByOperator?: boolean }

export type SessionPrincipal = { operator: boolean; person?: MessageAuthor }

export type SessionFactory = ReturnType<typeof createSessionFactory>

type EngineGrant = {
  refuses: (req: CreateSessionRequest, caps: EngineCapabilities) => boolean
  error: (engine: string, name: string) => string
}

const ENGINE_GRANTS: readonly EngineGrant[] = [
  {
    refuses: (req, caps) => !caps.sessionMcpServers && !!req.mcpServers && Object.keys(req.mcpServers).length > 0,
    error: (engine, name) =>
      `profile '${name}' runs the ${engine} engine, whose MCP servers are declared outside the session request - a request cannot add its own`,
  },
  {
    refuses: (req, caps) => caps.toolFilters === 'none' && (!!req.allowedTools?.length || !!req.disallowedTools?.length),
    error: (engine) => `the ${engine} engine does not honor allowedTools/disallowedTools`,
  },
  {
    refuses: (req, caps) =>
      caps.toolFilters === 'mcp' && [...(req.allowedTools ?? []), ...(req.disallowedTools ?? [])].some((name) => !name.startsWith('mcp__')),
    error: (engine) => `the ${engine} engine honors allowedTools/disallowedTools only for MCP tools (mcp__<server>__<tool>)`,
  },
  {
    refuses: (req, caps) => !caps.budgets && (req.maxTurns !== undefined || req.maxBudgetUsd !== undefined),
    error: (engine) => `the ${engine} engine does not honor maxTurns/maxBudgetUsd`,
  },
  {
    refuses: (req, caps) => !caps.settingSources && req.settingSources !== undefined,
    error: (engine) => `the ${engine} engine does not load settingSources`,
  },
  { refuses: (req, caps) => !caps.resume && req.resume !== undefined, error: (engine) => `the ${engine} engine cannot resume a session` },
  {
    refuses: (req, caps) => !!req.forkSession && caps.forkSession !== true,
    error: (engine) => `the ${engine} engine cannot fork a resumed session`,
  },
  {
    refuses: (req, caps) => req.reasoningEffort !== undefined && (!caps.reasoningEfforts || caps.reasoningEfforts.length === 0),
    error: (engine) => `the ${engine} engine does not take a reasoningEffort`,
  },
]

// Applied after the host's hook for the same reason as scope: the hook may rebuild the config from the request.
function withPrincipal(config: SessionRunnerConfig, operator: boolean | undefined): SessionRunnerConfig {
  return operator === undefined ? config : { ...config, createdByOperator: operator }
}

export function createSessionFactory(deps: SessionFactoryDeps) {
  const { adapterFor, profiles, registry, parking } = deps

  const subscriptionNoticeShown = new Set<string>()

  const applyBypassPolicy = (req: CreateSessionRequest, origin: { job?: boolean } = {}): string | null => {
    if (!bypassDisabled(deps.disableBypassPermissions, origin)) {
      return null
    }
    const refused = refusePermissionMode(req.permissionMode, { operator: true, disableBypass: true })
    if (refused) {
      return refused
    }
    delete req.allowDangerouslySkipPermissions
    return null
  }

  const checkPermissionMode = (mode: PermissionMode | undefined, profile: ProfileInfo | undefined): string | null => {
    if (mode === undefined || supportsPermissionMode(profile?.engine, mode)) {
      return null
    }
    return (
      `permission mode '${mode}' is not supported by profile '${profile!.name}' ` +
      `(engine '${engineOf(profile)}') - supported: ` +
      adapterFor(profile?.engine).capabilities.permissionModes.join(', ')
    )
  }

  const checkEngineGrants = (req: CreateSessionRequest, profile: ProfileInfo | undefined): string | null => {
    const adapter = adapterFor(profile?.engine)
    const grant = ENGINE_GRANTS.find((candidate) => candidate.refuses(req, adapter.capabilities))
    if (grant) {
      return grant.error(engineOf(profile), profile?.name ?? 'default')
    }
    const refused = adapter.refuseRequest?.(req)
    if (refused) {
      return refused
    }
    if (!profile || !isProviderProfile(profile)) {
      return null
    }
    const granted = profile.session?.capabilities
    if (!req.capabilities || !granted) {
      return null
    }
    const ungranted = req.capabilities.filter((c) => !granted.includes(c))
    if (ungranted.length === 0) {
      return null
    }
    return (
      `profile '${profile.name}' does not grant: ${ungranted.join(', ')} ` +
      `(granted: ${granted.join(', ') || 'none'}) - a request may narrow capabilities, not widen them`
    )
  }

  const stripInertFields = (req: CreateSessionRequest, profile: ProfileInfo | undefined): void => {
    if (!adapterFor(profile?.engine).capabilities.interactiveApprovals) {
      delete req.questionBehavior
    }
  }

  const applyScope = (req: CreateSessionRequest, auth: { scope?: Record<string, string> }): Refusal | null => {
    const invalid = checkScope(req.scope)
    if (invalid) {
      return { status: 400, error: invalid }
    }
    if (!auth.scope) {
      return null
    }
    const merged: Record<string, string> = { ...req.scope }
    for (const [key, value] of Object.entries(auth.scope)) {
      const claimed = merged[key]
      if (claimed !== undefined && claimed !== value) {
        return { status: 403, error: `scope '${key}' does not match the caller's` }
      }
      merged[key] = value
    }
    const tooBig = checkScope(merged)
    if (tooBig) {
      return { status: 400, error: tooBig }
    }
    req.scope = merged
    return null
  }

  const checkCwd = (req: CreateSessionRequest, profile: ProfileInfo | undefined): Refusal | null => {
    if (req.cwd !== undefined && typeof req.cwd !== 'string') {
      return { status: 400, error: 'cwd must be a string' }
    }
    if (!req.cwd) {
      // Absent = true: an engine record that omits the field keeps the always-required behaviour.
      return adapterFor(profile?.engine).capabilities.hostCwd === false ? null : { status: 400, error: 'cwd is required' }
    }
    return sessionCwdAllowed(req.cwd, deps.allowedCwdRoots) ? null : { status: 403, error: 'cwd is outside the allowed roots' }
  }

  const withScope = (config: SessionRunnerConfig, scope: Record<string, string> | undefined): SessionRunnerConfig =>
    scope === undefined ? config : { ...config, scope }

  // The gateway's default reaches every engine through the config, so a runner rebuilt from a stored
  // record gets the same deadline policy as the one it replaces.
  const withApprovalDefault = (config: SessionRunnerConfig): SessionRunnerConfig =>
    deps.approvalTimeoutMs === undefined ? config : { ...config, defaultApprovalTimeoutMs: deps.approvalTimeoutMs }

  const buildRunnerConfig = (req: CreateRequestWithPrincipal, principal?: SessionPrincipal): SessionRunnerConfig => {
    const profile = req.profile !== undefined ? profiles.get(req.profile) : undefined
    const model = modelFor(adapterFor(profile?.engine), profile, req.model)
    const offered =
      profile && (profile.capabilities ?? offeredCapabilities(profile, adapterFor(profile.engine).capabilities)).defaultPermissionMode
    const effective = {
      ...req,
      ...(model === undefined ? {} : { model }),
      ...(profile
        ? { permissionMode: req.permissionMode ?? profile.defaults?.permissionMode ?? (offered === 'default' ? undefined : offered) }
        : {}),
    }
    const principled = withApprovalDefault(
      withPrincipal(withScope(deps.hostBuildRunnerConfig(effective), req.scope), principal?.operator ?? req.createdByOperator),
    )
    const config = principled.prompt && principal?.person ? { ...principled, promptAuthor: principal.person } : principled
    const sessionEnv = profile ? adapterFor(profile.engine).sessionEnv : undefined
    if (!profile || !sessionEnv) {
      return withEngineHome(config, profile, config.env ?? process.env)
    }
    const base = config.env ?? process.env
    const env = sessionEnv(profile, base)
    // A skipped pin returns `base` itself - leaving the config alone keeps an unset `env` unset, so the SDK spawns on process.env.
    return withEngineHome(env === base ? config : { ...config, env }, profile, env)
  }

  const baseSessionEnvFor = (profile: ProfileInfo): Record<string, string | undefined> => {
    try {
      return buildRunnerConfig({ cwd: process.cwd(), profile: profile.name }).env ?? process.env
    } catch {
      return adapterFor(profile.engine).sessionEnv?.(profile, process.env) ?? process.env
    }
  }

  const sessionEnvFor = (profile: ProfileInfo): Record<string, string | undefined> =>
    accountSessionEnv(profile, baseSessionEnvFor(profile), { requireApiKey: deps.requireApiKey })

  const buildRunner = async (
    built: SessionRunnerConfig,
    restore?: RunnerSnapshot,
    id?: string,
    options?: BuildOptions,
  ): Promise<Runner> => {
    const name = built.profile
    const profile = name !== undefined ? profiles.get(name) : undefined
    if (name !== undefined && !profile) {
      throw new Error(`unknown profile: ${name}`)
    }
    const capabilities =
      profile?.capabilities ??
      (profile ? offeredCapabilities(profile, adapterFor(profile.engine).capabilities) : adapterFor(undefined).capabilities)
    // Applied here rather than in buildRunnerConfig so a stored record, which keeps its config, gets it too. The shell
    // tools are offered only where a shell of this session's could exist at all: enabled on the gateway, host cwd
    // engine. The write tools need, on top, the gateway's say-so and a session an operator created; both are read
    // afresh on every build, so a record never carries a stale grant.
    const config: SessionRunnerConfig = {
      ...built,
      ...(deps.peers ? { peers: deps.peers } : {}),
      ...(deps.pricing ? { pricing: deps.pricing } : {}),
    }
    delete config.contextReset
    delete config.contextNotices
    config.questions = deps.questions
    delete config.goals
    delete config.panels
    delete config.widgets
    delete config.avatar
    delete config.shells
    delete config.shellAgentWrite
    delete config.shellPropose
    delete config.agentTools
    delete config.agentCreate
    delete config.agentAutoApprove
    delete config.peerSupervisor
    delete config.agentDone
    delete config.effortDefaults
    if (profile) {
      // Read on every build and never stored: `env` is transient, so a stored record cannot carry the token to disk.
      const env = config.env ?? process.env
      const withAccount = accountSessionEnv(profile, env, { requireApiKey: deps.requireApiKey })
      if (withAccount !== env) {
        config.env = withAccount
      }
    }
    if (config.resume && engineOf(profile) === 'claude' && config.historyFn === undefined) {
      const env = config.env ?? process.env
      const configDir = cliConfigDir(env)
      const read = claudeHistoryFor(configDir, env)
      const history = deps.historyCache ? deps.historyCache.history(configDir, read) : read
      if (history) {
        config.historyFn = history
      }
      if (deps.historyCache) {
        config.goalStatusFn ??= deps.historyCache.goalStatuses
      }
    }
    const efforts = { ...deps.effortDefaults, ...profile?.defaults?.efforts }
    if (Object.keys(efforts).length > 0) {
      config.effortDefaults = efforts
    }
    if (deps.contextReset && (built.agentContextReset ?? profile?.defaults?.agentContextReset ?? deps.contextReset.defaultEnabled)) {
      config.contextReset = deps.contextReset.directory
    }
    if (deps.goals && capabilities.goals) {
      config.goals = deps.goals
    }
    if (deps.shells && capabilities.hostCwd === true) {
      config.shells = deps.shells
      const write = deps.shellAgentWrite ?? 'read-only'
      if (write !== 'read-only' && built.createdByOperator === true) {
        config.shellAgentWrite = write
      }
      if (built.createdByOperator === true) {
        config.shellPropose = true
      }
    }
    const agent = options?.agent === true || deps.isAgent?.(id ?? restore?.id) === true
    if (agent && config.scope === undefined && capabilities.hostCwd === true) {
      config.panels = deps.panels
      config.widgets = deps.widgets
    }
    if (agent) {
      const resets = config.contextReset !== undefined
      config.contextNotices = () => {
        const notices = deps.agentContextNotices?.(id ?? restore?.id)
        if (!notices) {
          return undefined
        }
        return notices.lead === undefined ? { kind: resets ? 'self' : 'person' } : { kind: 'member', lead: notices.lead }
      }
    }
    if (deps.avatar && agent) {
      config.avatar = deps.avatar.directory
    }
    if (deps.peers && agent) {
      const supervisor = deps.agentId?.(id ?? restore?.id)
      if (supervisor !== undefined && supervisedLeads(deps.agentSupervisors, supervisor).length > 0) {
        config.peerSupervisor = true
      }
    }
    if (deps.agentTools && agent) {
      const team = deps.agentTeam?.(id ?? restore?.id)
      const temporary = options?.temporary === true || team?.temporary === true
      const member = options?.member === true || team?.member === true
      const create = built.createdByOperator === true && !member
      if (create || temporary) {
        config.agentTools = deps.agentTools
        if (create) {
          config.agentCreate = true
          const agentId = deps.agentId?.(id ?? restore?.id)
          if (agentId !== undefined && deps.agentAutoApprove?.includes(agentId)) {
            config.agentAutoApprove = true
          }
        }
        if (temporary) {
          config.agentDone = true
        }
      }
    }
    // Not over a host's own system prompt: the Claude runner refuses `instructions` beside `extraOptions.systemPrompt`.
    const ownPrompt = (config.extraOptions as { systemPrompt?: unknown } | undefined)?.systemPrompt !== undefined
    const guided = agent && !ownPrompt
    const agentName = guided ? (options?.name ?? deps.agentName?.(id ?? restore?.id)) : undefined
    const identity = agentName ? agentIdentity(agentName) : undefined
    const guidance = guided ? SET_STATUS_GUIDANCE : undefined
    if (guidance || identity) {
      config.instructions = composeInstructions(
        config.instructions,
        identity,
        guidance,
        config.questions ? questionGuidance(engineOf(profile)) : undefined,
      )
    }
    const sessionId = id ?? restore?.id
    if (config.shells && !ownPrompt && sessionId !== undefined) {
      const kept = (deps.shellsOf?.(sessionId) ?? []).filter((shell) => shell.persistent && shell.status === 'running')
      config.instructions = composeInstructions(config.instructions, keptShellsText(kept))
    }
    const instructionScope = options?.instructionScope ?? deps.agentInstructionScope?.(id ?? restore?.id)
    if (instructionScope === 'cwd') {
      config.instructionScope = instructionScope
    }
    const autoCompact = options?.autoCompact ?? deps.agentAutoCompact?.(id ?? restore?.id)
    if (autoCompact !== undefined) {
      config.autoCompact = autoCompact
    }
    const runner =
      profile && isProviderProfile(profile)
        ? // Non-null: startup refuses a provider profile when no factory was wired.
          await deps.createEngineRunner!({ config, profile, restore, id })
        : // The in-repo adapters refuse `restore` themselves - neither binary can rebuild a session from a snapshot.
          await adapterFor(profile?.engine).createRunner({ config, profile, restore, id })
    const reported = runner.info().scope
    if (!sameScope(reported, config.scope)) {
      throw new Error(
        `runner for session ${runner.id} reports scope ${JSON.stringify(reported)}, ` +
          `expected ${JSON.stringify(config.scope)} - echo config.scope from info()`,
      )
    }
    return runner
  }

  const createRunner = async (config: SessionRunnerConfig, options?: BuildOptions): Promise<Runner> => {
    const built = await buildRunner(config, undefined, options?.id, options)
    try {
      const identity = await options?.identity?.(built)
      await deps.openRecord?.(built, config, identity)
      await options?.beforeStart?.(built)
      await deps.handingOff?.(built.id)
    } catch (error) {
      built.close('error')
      throw error
    }
    const runner = registry.register(built)
    // Watchers first, then start: a session must not emit anything before the things that persist and account for it are listening.
    parking.remember(runner.id, config)
    parking.watch(runner)
    void runner.start()
    deps.started?.(runner)
    return runner
  }

  const resolveProfile = (
    name: unknown,
    allowedProfiles: string[] | undefined,
  ): { ok: true; profile?: ProfileInfo } | { ok: false; status: number; error: string } => {
    if (name !== undefined && typeof name !== 'string') {
      return { ok: false, status: 400, error: 'profile must be a string' }
    }
    const all = profiles.all()
    if (all.length === 0) {
      return name !== undefined ? { ok: false, status: 400, error: 'no profiles are configured on this server' } : { ok: true }
    }
    // One profile needs no naming, and neither does a set that still carries the auto-detected
    // `default` - otherwise choosing is the caller's, because a profile is a credential store.
    const effective = name ?? (all.length === 1 ? all[0]!.name : all.find((p) => p.name === 'default')?.name)
    if (effective === undefined) {
      const available = all.map((p) => p.name).join(', ')
      return { ok: false, status: 400, error: `profile is required (available: ${available})` }
    }
    const profile = profiles.get(effective)
    if (!profile) {
      return { ok: false, status: 400, error: `unknown profile: ${effective}` }
    }
    if (allowedProfiles && !allowedProfiles.includes(profile.name)) {
      return { ok: false, status: 403, error: `profile not allowed: ${profile.name}` }
    }
    return { ok: true, profile }
  }

  const watchAuthSource = (runner: Runner): (() => void) => {
    let seen = false
    return runner.subscribe((event) => {
      if (seen || event.type !== 'system_init') {
        return
      }
      seen = true
      if (event.apiKeySource !== 'oauth') {
        return
      }
      if (deps.requireApiKey) {
        runner.fail(
          'This server requires API-key auth (requireApiKey), but the session initialized ' +
            "with claude.ai subscription credentials (apiKeySource 'oauth'). Set " +
            'ANTHROPIC_API_KEY (or Bedrock/Vertex auth) in the server environment.',
        )
      } else {
        const profileName = runner.info().profile ?? ''
        if (subscriptionNoticeShown.has(profileName)) {
          return
        }
        subscriptionNoticeShown.add(profileName)
        const scope = profileName ? `Sessions under profile '${profileName}'` : 'Sessions'
        console.warn(
          `[workerdeck] ${scope} are using claude.ai subscription credentials ` +
            "(apiKeySource 'oauth'), not an API key. That is only appropriate for personal, " +
            'single-user use of your own account. Unattended/scheduled or multi-user use ' +
            "requires an API key under Anthropic's terms - set ANTHROPIC_API_KEY in the " +
            'server environment, or set requireApiKey: true to fail closed.',
        )
      }
    })
  }

  return {
    applyBypassPolicy,
    checkPermissionMode,
    checkEngineGrants,
    stripInertFields,
    applyScope,
    checkCwd,
    buildRunnerConfig,
    baseSessionEnvFor,
    sessionEnvFor,
    buildRunner,
    createRunner,
    resolveProfile,
    watchAuthSource,
  }
}

// The engine store the session's conversation lives in, fixed at create: a past conversation reads it there whatever the
// profile says later. Provider sessions keep no engine store.
function withEngineHome(
  config: SessionRunnerConfig,
  profile: ProfileInfo | undefined,
  env: Record<string, string | undefined>,
): SessionRunnerConfig {
  switch (profile?.engine ?? 'claude') {
    case 'claude': {
      return { ...config, engineHome: { claudeConfigDir: profile?.configDir ?? cliConfigDir(env) } }
    }
    case 'codex': {
      return { ...config, engineHome: { codexHome: profile?.codexHome ?? codexHomeDir(env) } }
    }
    default: {
      return config
    }
  }
}

export function agentIdentity(name: string): string {
  return `You are the WorkerDeck agent named ${JSON.stringify(name)}. The human and other agents know you by that name.`
}
