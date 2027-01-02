import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import {
  panelDirectoryHandle,
  widgetDirectoryHandle,
  avatarDirectoryHandle,
  contextResetDirectoryHandle,
  questionDirectoryHandle,
  goalDirectoryHandle,
  agentToolDirectoryHandle,
  getEngineAdapter,
  peerDirectoryHandle,
  shellDirectoryHandle,
} from '@workerdeck/core'
import type { AvatarDirectory, EngineAdapter, PeerDirectory, Runner, SessionRunnerConfig } from '@workerdeck/core'
import { JobQueue } from '@workerdeck/queue'
import {
  isJobRun,
  mergePricing,
  modelMatches,
  projectRoot,
  type CreateSessionRequest,
  type ProfileEngine,
  type SessionInfo,
} from '@workerdeck/protocol'
import type { ServerContext } from './context.ts'
import { createServerLifecycle } from './lifecycle.ts'
import { HttpError, fail, httpErrorStatus, json } from './lib/http.ts'
import { modelFor, withAccountModels } from './lib/models.ts'
import { OWNERS_REMOVED, RELAY_REMOVED } from './lib/removed-fields.ts'
import { detectDefaultProfiles } from './lib/profile-env.ts'
import type { DiagnosticSink, WorkerServer, WorkerServerOptions } from './options.ts'
import { changeFace } from './routes/agents.ts'
import { createClaudeHistoryCache } from './services/claude-history-cache.ts'
import { createHistoryReader } from './services/history-reader.ts'
import { LifecycleLocks, CUT_IN_PROGRESS } from './services/lifecycle-locks.ts'
import { reconcileIdentity } from './routes/named-sessions.ts'
import { createQueueSocketHub } from './routes/queue-ws.ts'
import { upgradeSession } from './routes/session-upgrade.ts'
import { dispatchRoute, httpRoutes } from './routes/table.ts'
import { createMemoryAgentStore } from './services/agent-store.ts'
import { AgentService, isAgentRefusal } from './services/agents.ts'
import { AttachmentStore } from './services/attachments.ts'
import { createAuthService } from './services/auth.ts'
import { AvailabilityTracker } from './services/availability.ts'
import { EngineSleepTimers } from './services/engine-sleep.ts'
import { ContextResetService } from './services/context-resets.ts'
import { PanelService } from './services/panels.ts'
import { WidgetService } from './services/widgets.ts'
import { QuestionService } from './services/questions.ts'
import { GoalService } from './services/goals.ts'
import { LeadAgentService } from './services/lead-agents.ts'
import { Reactions } from './services/reactions.ts'
import { Presence } from './services/presence.ts'
import { AttachedClients } from './services/attached-clients.ts'
import { PromptAcks } from './services/prompt-acks.ts'
import { resolveRipgrep } from './services/host-text-search.ts'
import { createHostFileRoots } from './services/host-files.ts'
import { HostImages } from './services/host-images.ts'
import { SessionNotifier } from './services/notifications.ts'
import { SessionParkManager } from './services/parking.ts'
import { ProducedFileStore } from './services/produced-files.ts'
import { FreshTurns } from './services/fresh-turns.ts'
import { ProfileService, isEffortMap } from './services/profiles.ts'
import { AccountService } from './services/accounts.ts'
import { ProfileModels } from './services/profile-models.ts'
import { ProfileUsageTracker } from './services/profile-usage.ts'
import { SpendLedger } from './services/spend-ledger.ts'
import { createPeerService, type PeerService } from './services/peers.ts'
import { createMeshLocal } from './mesh/local.ts'
import { MeshService } from './mesh/service.ts'
import { ProjectRoots } from './services/project-roots.ts'
import { linkedWorktreeRoot } from './services/cwd-roots.ts'
import { ProjectInfoService } from './services/project-info.ts'
import { SessionRegistry } from './services/registry.ts'
import { createSessionFactory, type SessionFactory } from './services/session-factory.ts'
import { createShellDirectory, createShellRegistry, type ShellRegistry } from './services/shells.ts'
import { MemorySessionRecordStore, SessionRecords, requestedConfig } from './services/session-records.ts'
import { ConversationCuts } from './services/conversation-cuts.ts'
import { isDormant, type StoredSessionRecord } from './services/session-store.ts'

export type { Authenticator, EngineRunnerContext, QueueServerOptions, WorkerServer, WorkerServerOptions } from './options.ts'

// How old the account-level rate-limit reading may be before a profiles read asks a live session for a newer one.
// Generous: the windows move over hours, and the point is to bound staleness at minutes rather than at days.
const USAGE_STALE_MS = 5 * 60_000

// Every client frame is a command; images travel over the attachments route, never the socket.
const WS_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024

export function createWorkerServer(options: WorkerServerOptions = {}): WorkerServer {
  if (!options.authenticate && !options.allowUnauthenticated) {
    throw new Error('createWorkerServer: provide `authenticate` or explicitly set `allowUnauthenticated: true`')
  }
  const basePath = options.basePath ?? '/v1'
  const fallback = options.fallback
  const corsOrigins = options.cors?.origins.length ? new Set(options.cors.origins) : undefined
  const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024
  const diagnose: DiagnosticSink = options.onDiagnostic ?? (() => {})
  const records = new SessionRecords(options.sessions?.store ?? new MemorySessionRecordStore())
  const cuts = new ConversationCuts()
  const locks = new LifecycleLocks({
    startupTimeoutMs: options.agentStartupTimeoutMs,
    onError: (error) => diagnose(error, 'lifecycle'),
  })
  const adapterFor = (engine: ProfileEngine | undefined): EngineAdapter => options.engines?.[engine ?? 'claude'] ?? getEngineAdapter(engine)

  const pricing = mergePricing(options.pricing?.overrides)
  if (pricing.dropped.length > 0) {
    console.warn(
      `[workerdeck] Ignoring pricing.overrides for ${pricing.dropped.join(', ')}: ` +
        'each entry needs input, output, cacheWrite5m, cacheWrite1h and cacheRead in USD per million tokens',
    )
  }

  const profileUsage = new ProfileUsageTracker()
  const profileModels = new ProfileModels({
    probe: options.probeModels,
    sessionEnvFor: (profile) => factory.sessionEnvFor(profile),
    onError: (error) => diagnose(error, 'models-probe'),
  })
  const spendLedger = new SpendLedger({
    pricing: pricing.pricing,
    store: options.spend?.store,
    monthlySubscriptionUsd: (name) => options.spend?.monthlySubscriptionUsd?.[name] ?? options.spend?.monthlySubscriptionUsd?.['*'],
    onError: (error) => options.spend?.onError?.(error),
  })
  void spendLedger.load()
  // With a store in play, detection seeds it on first launch instead of declaring anything: a
  // declared profile cannot be edited over the API, and an auto-detected one is exactly the profile
  // an operator most wants to rename or retarget.
  const detected = options.profiles ? [] : detectDefaultProfiles()
  const profiles = new ProfileService({
    declared: options.profiles ?? (options.profileStore ? [] : detected),
    seed: detected,
    store: options.profileStore,
    allowedConfigDirRoots: options.allowedConfigDirRoots,
    disableBypassPermissions: options.disableBypassPermissions,
    hasEngineRunnerFactory: options.createEngineRunner !== undefined,
    adapterFor,
    decorate: {
      availability: (name) => availability.get(name),
      usage: (name) => {
        refreshStaleUsage(registry, profileUsage, name, diagnose)
        return profileUsage.usage(name)
      },
      spend: (name) => spendLedger.spend(name),
      account: (profile) => accounts.status(profile),
      models: (name) => profileModels.get(name),
    },
  })
  for (const p of options.profiles ?? []) {
    const invalid = profiles.validate(p)
    if (invalid) {
      throw new Error(`createWorkerServer: ${invalid}`)
    }
  }

  const generation = randomUUID()
  const shells = options.shell?.enabled === true ? shellRegistryFor(options.shell, generation) : null
  const agents = new AgentService({
    projectOf: (agent, cwd) => {
      const dir = cwd ?? registry.get(agent.id)?.info().cwd ?? records.runningCwd(agent.id) ?? agent.config.cwd ?? ''
      return dir ? (projects.rootFor(dir) ?? dir) : ''
    },
    store: options.agentStore ?? createMemoryAgentStore(),
    sleepAfterMs: options.agentSleepAfterMs,
    modelOf: (config) => {
      // The profile a create with none named resolves to (`resolveProfile`): the only one, else `default`.
      const all = profiles.all()
      const profile = config.profile === undefined ? (all.length === 1 ? all[0] : profiles.get('default')) : profiles.get(config.profile)
      // No profile to read an engine from: the create itself will refuse, so invent nothing here.
      return profile === undefined ? config.model : modelFor(adapterFor(profile.engine), profile, config.model)
    },
  })
  // Every session the gateway hands out names its conversation; a history entry's info already carries its own.
  const withConversation = (info: SessionInfo): SessionInfo =>
    info.conversation === undefined ? { ...info, conversation: records.conversationOf(info.id) ?? 1 } : info
  // The catalog's name for the session's model: `claude-opus-5-6` and its `[1m]` variant both read "Opus 5.6".
  const withModelName = (info: SessionInfo): SessionInfo => {
    const adapter = adapterFor(info.engine)
    const id = modelFor(adapter, info.profile === undefined ? undefined : profiles.get(info.profile), info.model)
    const models = withAccountModels(adapter.catalog.models, info.profile === undefined ? undefined : profileModels.get(info.profile))
    const name = id === undefined ? undefined : models.find((m) => m.value !== 'default' && modelMatches(m, id))?.displayName
    return name === undefined || name === info.modelName ? info : { ...info, modelName: name }
  }
  const withFresh = (info: SessionInfo): SessionInfo => {
    const fresh = records.freshOf(info.id)
    if (fresh === (info.fresh === true)) {
      return info
    }
    const { fresh: _stale, ...rest } = info
    return fresh ? { ...rest, fresh: true } : rest
  }
  const projectArchive = new ProjectRoots(options.projectArchiveStore)
  const projectRegistry = new ProjectRoots(options.projectStore)
  const projects = new ProjectInfoService({
    decorate: (info) => {
      const named = withFresh(withModelName(withConversation(info)))
      const decorated = agents.decorate(shells ? shells.decorate(named) : named)
      return projectArchive.has(projectRoot(decorated.project?.root ?? decorated.cwd)) ? { ...decorated, projectArchived: true } : decorated
    },
  })

  const notifier = new SessionNotifier({
    ...options.notifications,
    decorateInfo: (info) => projects.withProject(info),
    onError: options.notifications?.onError ?? ((error, context) => diagnose(error, `notification-${context.op}`)),
  })
  const producedFiles = new ProducedFileStore()
  const freshTurns = new FreshTurns(records, (error) => diagnose(error, 'fresh-turns'))
  const engineSleep = new EngineSleepTimers({
    afterMs: options.engineSleepAfterMs ?? 0,
    afterMsFor: (sessionId) => agents.sleepAfterFor(sessionId),
    attachedCount: (sessionId) => attached.count(sessionId),
    onError: (error) => diagnose(error, 'engine-sleep'),
  })
  const contextResets =
    options.agentContextReset === false
      ? undefined
      : new ContextResetService({
          ...options.agentContextReset,
          cut: (sessionId, prompt, reason, kind, guard, kickoff) =>
            new Promise<number | undefined>((resolve, reject) => {
              const runner = registry.get(sessionId)
              if (!runner) {
                reject(new Error('the session ended before its reset could run'))
                return
              }
              const outcome = (cut: boolean, why?: string): void =>
                cut
                  ? resolve(records.conversationOf(sessionId))
                  : reject(new Error(`the reset did not run: ${why ?? 'the session ended first'}`))
              const refuse = guard
                ? async () => {
                    const refused = await guard()
                    if (refused) {
                      fail(409, refused)
                    }
                  }
                : undefined
              cuts
                .clearOnIdle(runner, kind, prompt, outcome, reason, refuse, kickoff)
                .then((result) => result && resolve(result.conversation), reject)
            }),
          conversationOf: (sessionId) => records.conversationOf(sessionId),
          settleKickoff: (sessionId, n, delivered) => (delivered ? cuts.keepKickoff(sessionId, n) : cuts.dropKickoff(sessionId, n)),
          onError: (error) => diagnose(error, 'context-reset'),
        })
  let ownContextResets = contextResets
  const avatarChanges: AvatarDirectory = {
    change: async (sessionId, request) => {
      const agent = agents.get(sessionId)
      if (!agent) {
        throw new Error('only an agent has an avatar, and this session is not one')
      }
      const changed = await changeFace(ctx, agent, request)
      if (isAgentRefusal(changed)) {
        throw new Error(changed.error)
      }
      return request.animal || request.color
        ? 'Your avatar is changed; the human sees it beside your name now.'
        : request.seed
          ? `Your avatar is rerolled (seed "${request.seed}"); the human sees it beside your name now.`
          : 'Your avatar is rerolled; the human sees it beside your name now.'
    },
  }
  let ownAvatarChanges: AvatarDirectory | undefined = avatarChanges
  const questions = new QuestionService(
    () => ctx,
    options.sessions?.questionDir,
    (error) => diagnose(error, 'questions'),
  )
  let ownPanels: PanelService | undefined = new PanelService((id) => registry.get(id)?.info(), options.sessions?.panelStateDir)
  const widgets = options.sessions?.widgetDir
    ? new WidgetService((id) => registry.get(id)?.info(), {
        dir: options.sessions.widgetDir,
        stateDir: options.sessions.panelStateDir,
        roots: () => hostFiles,
      })
    : undefined
  let ownWidgets = widgets
  let ownQuestions: QuestionService | undefined = questions
  const goals = new GoalService(() => ctx, {
    confirmWaitMs: options.goalConfirmWaitMs,
    onError: (error) => diagnose(error, 'goal'),
  })
  let ownGoals: GoalService | undefined = goals
  let ownLeadAgents: LeadAgentService | undefined = new LeadAgentService(() => ctx, { onError: (error) => diagnose(error, 'agent') })
  // Built first because everything else holds it. The watchers it attaches read the later-built services only when
  // a runner registers, which no code path does before this function returns.
  const presence = new Presence(options.people?.pictureDir)
  const reactions = new Reactions(records, presence, (error) => diagnose(error, 'reactions'))
  const registry = new SessionRegistry({
    // Every watcher here hands back its detach, and the registry runs them when the runner leaves (evict,
    // replace on wake), so a runner that leaves stops delivering webhooks and pushes.
    onRegister: (runner) => {
      const detachers = [
        () => presence.clear(runner.id),
        questions.watch(runner),
        reactions.watch(runner),
        notifier.watch(runner),
        producedFiles.watch(runner),
        hostImages.watch(runner),
        freshTurns.watch(runner),
        profileUsage.watch(runner),
        profileModels.watch(runner),
        spendLedger.watch(runner),
        shells?.watch(runner),
        factory.watchAuthSource(runner),
        engineSleep.watch(runner),
        contextResets?.watch(runner),
      ]
      return () => {
        for (const detach of detachers) {
          detach?.()
        }
      }
    },
  })
  const attachmentStore = new AttachmentStore(options.attachments)
  const attached = new AttachedClients()
  const parking = new SessionParkManager({
    registry,
    store: records.runtimeStore(),
    persistLive: options.parking?.persistLive,
    onError: options.parking?.onError,
    rebuild: (record) => rebuildRunner(factory, record),
    conversationOf: (sessionId) => records.conversationOf(sessionId),
  })

  const peers: PeerService | undefined =
    options.peers?.enabled === false
      ? undefined
      : createPeerService({
          refuse: (sessionId) => (locks.gated(sessionId) ? CUT_IN_PROGRESS : undefined),
          hidden: (sessionId) => agents.tombstone(sessionId) !== undefined,
          resets: contextResets,
          liveShell: (sessionId) => shells?.list(sessionId).some((shell) => shell.status === 'running' && !shell.persistent) === true,
          onError: (error) => diagnose(error, 'peer-reset'),
          refs: { registry, parking },
          projects,
          disableBypassPermissions: options.disableBypassPermissions,
          options: options.peers,
          mesh: () => mesh,
          agent: (id) => agents.get(id),
          supervisors: options.agentSupervisors,
          log: (line) => console.info(`[workerdeck] ${line}`),
        })
  const mesh: MeshService | undefined = options.mesh
    ? new MeshService({
        ...options.mesh,
        basePath,
        local: createMeshLocal({ ctx: (): ServerContext => ctx, peers: (): PeerService | undefined => peers }),
        log: options.mesh.log ?? ((message) => diagnose(new Error(message), 'mesh')),
      })
    : undefined
  const shellDirectory = shells ? createShellDirectory(shells, { runnerFor: (id) => registry.get(id) }) : undefined
  let ownPeers: PeerDirectory | undefined = peers
  let ownShells = shellDirectory
  for (const key of ['owner', 'agentSharing']) {
    if (key in options) {
      throw new Error(`createWorkerServer: \`${key}\`: ${OWNERS_REMOVED}; drop it from the options`)
    }
  }
  if ('relay' in options) {
    throw new Error(`createWorkerServer: \`relay\`: ${RELAY_REMOVED}; drop it from the options`)
  }
  if (options.effortDefaults !== undefined && !isEffortMap(options.effortDefaults)) {
    throw new Error('createWorkerServer: `effortDefaults` must map model names to effort levels')
  }
  const factory = createSessionFactory({
    adapterFor,
    profiles,
    hostBuildRunnerConfig: options.buildRunnerConfig ?? ((req: CreateSessionRequest): SessionRunnerConfig => req),
    createEngineRunner: options.createEngineRunner,
    allowedCwdRoots: options.allowedCwdRoots,
    disableBypassPermissions: options.disableBypassPermissions,
    approvalTimeoutMs: options.approvalTimeoutMs,
    effortDefaults: options.effortDefaults,
    requireApiKey: options.requireApiKey,
    agentAutoApprove: options.agentAutoApprove,
    agentSupervisors: options.agentSupervisors,
    peers: peers ? peerDirectoryHandle(() => ownPeers) : undefined,
    contextReset: contextResets
      ? { directory: contextResetDirectoryHandle(() => ownContextResets), defaultEnabled: contextResets.defaultEnabled }
      : undefined,
    shells: shellDirectory ? shellDirectoryHandle(() => ownShells) : undefined,
    shellsOf: (sessionId) => shells?.list(sessionId) ?? [],
    panels: panelDirectoryHandle(() => ownPanels),
    widgets: widgets && widgetDirectoryHandle(() => ownWidgets),
    questions: questionDirectoryHandle(() => ownQuestions),
    goals: goalDirectoryHandle(() => ownGoals),
    historyCache: options.sessions?.historyCacheDir
      ? createClaudeHistoryCache({ dir: options.sessions.historyCacheDir, onError: (error, op) => diagnose(error, `history-cache-${op}`) })
      : undefined,
    shellAgentWrite: options.shell?.agentWrite,
    pricing: pricing.pricing,
    registry,
    parking,
    openRecord: async (runner, config, identity) => {
      const info = runner.info()
      const requested = requestedConfig(config)
      await records.open(runner.id, {
        ...(config.scope ? { scope: config.scope } : {}),
        requested,
        ...(isJobRun(info)
          ? {}
          : {
              firstStart: {
                epoch: info.epoch ?? config.epoch ?? 0,
                target: requested,
                ...(config.prompt ? { prompt: config.prompt } : {}),
                ...(config.prompt && config.promptAuthor ? { author: config.promptAuthor } : {}),
                ...(identity ? { identity } : {}),
              },
            }),
      })
    },
    handingOff: (id) => cuts.handingOff(id),
    started: (runner) => cuts.firstStarted(runner),
    agentName: (sessionId) => (sessionId === undefined ? undefined : agents.get(sessionId)?.name),
    agentId: (sessionId) => (sessionId === undefined ? undefined : agents.get(sessionId)?.id),
    agentInstructionScope: (sessionId) => agents.instructionScopeFor(sessionId),
    agentAutoCompact: (sessionId) => agents.autoCompactFor(sessionId),
    agentContextNotices: (sessionId) => agents.contextNoticesFor(sessionId),
    isAgent: (sessionId) => sessionId !== undefined && agents.get(sessionId) !== undefined,
    avatar: { directory: avatarDirectoryHandle(() => ownAvatarChanges) },
    agentTools: agentToolDirectoryHandle(() => ownLeadAgents),
    agentTeam: (sessionId) => {
      const agent = sessionId === undefined ? undefined : agents.get(sessionId)
      return { member: agent?.lead !== undefined || agent?.remoteLead !== undefined, temporary: agent?.temporary === true }
    },
  })

  const availability = new AvailabilityTracker({
    checkCredentials: options.checkCredentials,
    requireAvailableProfile: options.requireAvailableProfile,
    adapterFor,
    sessionEnvFor: factory.sessionEnvFor,
    verdictFor: (profile) => accounts.expiredVerdict(profile),
    onError: (error) => diagnose(error, 'availability-probe'),
  })

  const accounts = new AccountService({
    options: options.accounts,
    requireApiKey: options.requireApiKey,
    profiles,
    baseEnvFor: factory.baseSessionEnvFor,
    onChange: (profile) => {
      void profileModels.refresh(profile)
      return availability.probe(profile)
    },
  })

  const auth = createAuthService({ options, registry, pictures: presence.pictures })

  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES, perMessageDeflate: true })
  const queueSockets = createQueueSocketHub({ wss, auth, queue: () => queue, diagnose })

  const queue = options.queue
    ? new JobQueue({
        ...options.queue,
        onEvent: (event) => {
          try {
            options.queue?.onEvent?.(event)
          } finally {
            queueSockets.broadcast(event)
          }
        },
        createRunner: (config) => factory.createRunner(config),
        buildRunnerConfig: factory.buildRunnerConfig,
      })
    : undefined

  const hostFileRootPaths = options.hostFiles?.roots ?? options.allowedCwdRoots
  const hostFiles = hostFileRootPaths?.length ? createHostFileRoots(hostFileRootPaths, linkedWorktreeRoot) : null
  const hostImages = new HostImages({
    roots: hostFiles,
    dir: options.sessions?.imageDir,
    onError: (error) => diagnose(error, 'host-images'),
  })

  const history =
    options.historyReader ?? createHistoryReader({ profile: (name) => profiles.get(name), sessionEnvFor: factory.sessionEnvFor })

  const ctx: ServerContext = {
    options,
    basePath,
    maxBodyBytes,
    adapterFor,
    profiles,
    accounts,
    availability,
    profileModels,
    auth,
    factory,
    agents,
    keepsAwake: options.keepsAwake,
    registry,
    parking,
    history,
    locks,
    records,
    cuts,
    engineSleep,
    questions,
    goals,
    peers: peers ? peerDirectoryHandle(() => ownPeers) : undefined,
    mesh,
    attached,
    presence,
    reactions,
    promptAcks: new PromptAcks(),
    projects,
    projectArchive,
    projectRegistry,
    queue,
    attachmentStore,
    producedFiles,
    hostImages,
    widgets,
    hostFiles,
    hostFilesWritable: options.hostFiles?.write === true,
    maxHostFileBytes: options.hostFiles?.maxFileBytes ?? 1024 * 1024,
    maxHostDirEntries: options.hostFiles?.maxEntries ?? 5000,
    ripgrep: hostFiles ? resolveRipgrep(options.hostFiles?.ripgrep) : undefined,
    shells,
    generation,
    pricingOverrides: Object.keys(pricing.overrides).length > 0 ? pricing.overrides : undefined,
  }
  cuts.bind(ctx)
  const routes = httpRoutes(ctx)

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (answerCors(req, res, corsOrigins)) {
      return
    }
    const pathname = new URL(req.url ?? '/', 'http://internal').pathname
    if (mesh?.meshPrincipal(req) !== undefined) {
      json(res, 403, { error: 'a pair secret is valid on the mesh link only' })
      return
    }
    if (fallback && pathname !== basePath && !pathname.startsWith(basePath + '/')) {
      await fallback(req, res)
      return
    }
    await dispatchRoute(ctx, routes, req, res, lifecycle.draining())
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'internal error'
      if (!res.headersSent) {
        const code = error instanceof HttpError ? error.code : undefined
        const details = error instanceof HttpError ? error.details : undefined
        json(res, httpErrorStatus(error), { ...details, error: message, ...(code ? { code } : {}) })
      } else {
        res.end()
      }
    })
  })

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void (async () => {
      const pathname = new URL(req.url ?? '/', 'http://internal').pathname
      if (pathname === basePath + '/mesh' && mesh) {
        mesh.upgrade(req, socket, head)
        return
      }
      if (mesh?.meshPrincipal(req) !== undefined) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        socket.destroy()
        return
      }
      if (pathname === basePath + '/queue/ws') {
        await queueSockets.upgrade(req, socket, head)
        return
      }
      await upgradeSession(ctx, wss, req, socket, head)
    })().catch(() => socket.destroy())
  })

  const lifecycle = createServerLifecycle({
    server,
    wss,
    registry,
    parking,
    shells,
    queue,
    engineSleep,
    closeQueueSockets: queueSockets.clear,
    flushRecords: () => records.flush(),
    diagnose,
    releaseDirectories: () => {
      mesh?.close()
      accounts.close()
      const agentWrites = agents.close()
      ownPeers = undefined
      ownShells = undefined
      contextResets?.close()
      cuts.close()
      ownContextResets = undefined
      ownAvatarChanges = undefined
      ownPanels = undefined
      ownWidgets = undefined
      ownQuestions = undefined
      ownGoals = undefined
      ownLeadAgents = undefined
      return agentWrites
    },
  })

  // Read only, before every startup write: state this gateway cannot read refuses the start instead of being skipped.
  const preflight = async (): Promise<void> => {
    await records.list()
  }

  return {
    server,
    registry,
    queue,
    attached,
    parking,
    records,
    cuts,
    locks,
    shells,
    mesh,
    peers: ctx.peers,
    preflight,
    listen: async (port, host) => {
      await preflight()
      await questions.reconcile()
      await profiles.refreshStored()
      await profiles.seedStore()
      await agents.hydrate()
      await reconcileIdentity(ctx, (error) => diagnose(error, 'agent-index'), options.sessions?.store !== undefined)
      await agents.migrateFaces()
      await cuts.recover((error) => diagnose(error, 'conversation-cut'))
      await shells?.hydrate()
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          availability.preflight(profiles.all())
          profileModels.preflight(profiles.all())
          accounts.watchExpiry(() => profiles.all())
          mesh?.start()
          const address = server.address()
          resolve({ port: typeof address === 'object' && address ? address.port : port })
        })
      })
    },
    drain: lifecycle.drain,
    close: lifecycle.close,
  }
}

// The backstop behind the attach-time refresh, for the surface that reads the account number without opening a
// session at all. Fire and forget: this request still answers with what is known, and the newer reading arrives
// as a `rate_limit` event moments later. One session per profile is enough - the reading is account-level - and
// the runner's own throttle is what keeps a page of profiles from becoming a page of control requests.
function refreshStaleUsage(registry: SessionRegistry, profileUsage: ProfileUsageTracker, name: string, diagnose: DiagnosticSink): void {
  const held = profileUsage.usage(name)
  const newest = Math.max(0, ...Object.values(held ?? {}).map((window) => window.updatedAt ?? 0))
  if (Date.now() - newest < USAGE_STALE_MS) {
    return
  }
  for (const info of registry.list()) {
    if (info.profile !== name) {
      continue
    }
    const runner = registry.get(info.id)
    if (runner?.refreshUsage) {
      void runner.refreshUsage().catch((error: unknown) => diagnose(error, 'usage-refresh'))
      return
    }
  }
}

function answerCors(req: IncomingMessage, res: ServerResponse, corsOrigins: Set<string> | undefined): boolean {
  const origin = req.headers.origin
  const originAllowed = typeof origin === 'string' && corsOrigins !== undefined && corsOrigins.has(origin)
  if (originAllowed) {
    res.setHeader('access-control-allow-origin', origin)
    res.setHeader('vary', 'origin')
  }
  if (req.method !== 'OPTIONS' || req.headers['access-control-request-method'] === undefined) {
    return false
  }
  if (!originAllowed) {
    res.writeHead(403)
    res.end()
    return true
  }
  res.setHeader('access-control-allow-methods', 'GET, HEAD, POST, PATCH, PUT, DELETE')
  res.setHeader(
    'access-control-allow-headers',
    'authorization, content-type, x-workerdeck-key, x-workerdeck-person, x-workerdeck-generation',
  )
  res.setHeader('access-control-max-age', '600')
  // Chrome's Private Network Access: a public page reaching a private address (a tailnet, a LAN) preflights for this explicitly.
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('access-control-allow-private-network', 'true')
  }
  res.writeHead(204)
  res.end()
  return true
}

function shellRegistryFor(shell: NonNullable<WorkerServerOptions['shell']>, generation: string): ShellRegistry {
  return createShellRegistry({
    generation,
    artifactDir: shell.artifactDir ?? null,
    timeoutMs: shell.timeoutMs,
    artifactMaxBytes: shell.artifactMaxBytes,
    artifactTtlMs: shell.artifactTtlMs,
    maxRunningPerSession: shell.maxRunningPerSession,
    onError: (error, context) =>
      console.warn(`[workerdeck] shell ${context.op} error (${context.shellId ?? context.sessionId ?? '-'}): ${String(error)}`),
  })
}

// A dormant record holds only the config and the SDK id to resume from, so it goes back through the host's hook; a
// live one carries its own snapshot.
function rebuildRunner(factory: SessionFactory, record: StoredSessionRecord): Promise<Runner> {
  if (!isDormant(record)) {
    return factory.buildRunner(record.config, record.snapshot)
  }
  return factory.buildRunner(
    {
      ...factory.buildRunnerConfig({
        ...record.config,
        prompt: undefined,
        resume: record.sdkSessionId,
        // A record without an engine conversation wakes into a fresh one, never a fork of the id it was created from.
        ...(record.sdkSessionId === undefined ? { forkSession: undefined } : {}),
      }),
      // Applied after the host's hook, which is free to rebuild the config from the
      // request and would drop a field it has never heard of.
      epoch: (record.info.epoch ?? 0) + 1,
      ...(record.config.engineHome ? { engineHome: record.config.engineHome } : {}),
      ...(record.config.counterBase ? { counterBase: record.config.counterBase } : {}),
      ...(record.config.firstAuthor ? { firstAuthor: record.config.firstAuthor } : {}),
      ...(record.config.goal === undefined ? {} : { goal: record.config.goal }),
      fallbackTitle: record.info.title,
      startAsleep: true,
    },
    undefined,
    record.id,
  )
}
