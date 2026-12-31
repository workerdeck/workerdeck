import { existsSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import {
  createFileAgentStore,
  createFileProjectRootsStore,
  createFileProfileStore,
  createFileSessionRecordStore,
  createFileMeshPairStore,
  createFileSpendStore,
  createWorkerServer,
  loadGatewayIdentity,
  renameGateway,
  type PeopleOptions,
  type WorkerServer,
  type WorkerServerOptions,
} from '@workerdeck/server'
import { boundedAuthor, type ShellInfo } from '@workerdeck/protocol'
import { dashboardDir } from '@workerdeck/web'
import { materializeAuthKey, type MaterializedAuthKey } from '../auth/auth-key.ts'
import { createAuthSessionStore } from '../auth/auth-sessions.ts'
import { createCliAuth, type CliAuth } from '../auth/auth.ts'
import { hostnameOf, isLoopbackHostname, type ResolvedConfig } from '../config.ts'
import { renderLoginPage } from '../auth/login-page.ts'
import { createWakeLock, driveWakeLock, sessionsNeedTheMachine, type WakeLock } from './keep-awake.ts'
import { looksLikeAsset, resolveWithinRoot, sendHtml, serveFile } from './static.ts'
import { gatewayRoute, tailnetOwner, type RouteState } from './tailscale.ts'
import { migrateStateTo5, type Migration5 } from './migrate-5.ts'

// The backstop, not the mechanism: the lock is driven by session transitions, and this only has to catch a release
// that no event announced. Long, because holding a laptop awake for one extra minute is the cheap failure.
const WAKE_SWEEP_MS = 20_000

export type StartOptions = {
  quiet?: boolean
}

export type Instance = {
  server: WorkerServer
  url: string
  port: number
  closed: Promise<void>
  // Let running turns finish before `close()`. See `WorkerServer.drain`.
  drain: WorkerServer['drain']
  close: () => Promise<void>
}

export function resolveWebRoot(): string {
  if (existsSync(join(dashboardDir, 'index.html'))) {
    return dashboardDir
  }
  throw new Error(`no dashboard build at ${dashboardDir}\n` + `  in a checkout: pnpm --filter @workerdeck/web run build`)
}

// Loopback *names* are what is checked, never the socket: a DNS-rebinding attacker's connection really does arrive
// on 127.0.0.1, and the browser's Host header is the one thing they cannot control.
export function createHostGuard(allowedHosts: Set<string> | null): (req: IncomingMessage) => boolean {
  if (allowedHosts === null) {
    return () => true
  }
  return (req) => {
    const header = req.headers.host
    // No Host at all is an HTTP/1.0 client or a script, never a browser being driven cross-origin.
    if (header === undefined) {
      return true
    }
    const hostname = hostnameOf(header)
    if (hostname === '') {
      return false
    }
    return isLoopbackHostname(hostname) || allowedHosts.has(hostname)
  }
}

// The order here is the contract: auth endpoints first (they are how a browser gets a session at all), then assets
// - ungated, being the app's own code - and documents last, the one place the auth decision is made.
function createFallback(
  auth: CliAuth,
  webRoot: string | undefined,
  hostAllowed: (req: IncomingMessage) => boolean,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (!hostAllowed(req)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(
        'unrecognised Host header.\n\nThis instance runs without auth, so it only answers to ' +
          'loopback host names and the ones it was told to expect. Declare this name with ' +
          '--insecure-host <name> (which also lets it be bound without a key), or set --auth-key.\n',
      )
      return
    }
    if (await auth.handleAuthRequest(req, res)) {
      return
    }

    // Below the auth routes, because turning the *dashboard* off must not turn off the gateway's own surfaces.
    if (webRoot === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('the web dashboard is disabled on this gateway\n')
      return
    }

    const pathname = new URL(req.url ?? '/', 'http://internal').pathname

    if (looksLikeAsset(pathname)) {
      const filePath = resolveWithinRoot(webRoot, pathname)
      if (!filePath) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('bad request')
        return
      }
      const result = await serveFile(req, res, filePath, {
        immutable: pathname.startsWith('/assets/'),
      })
      if (result === 'served') {
        return
      }
      if (result === 'method-not-allowed') {
        res.writeHead(405, { allow: 'GET, HEAD' })
        res.end()
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }

    if (auth.enabled && !auth.hasValidSession(req)) {
      sendHtml(req, res, 401, renderLoginPage(auth.loginPage(req)), 'no-store')
      return
    }

    const entry = join(webRoot, 'index.html')
    const result = await serveFile(req, res, entry, { immutable: false })
    if (result !== 'served') {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('dashboard build is missing its entry document')
    }
  }
}

export async function startInstance(config: ResolvedConfig, options: StartOptions = {}): Promise<Instance> {
  const webRoot = config.web ? (config.webRoot ?? resolveWebRoot()) : undefined
  const generated: MaterializedAuthKey | null =
    config.generateAuthKey && !config.hostAuthenticates ? await materializeAuthKey(config.stateDir) : null
  const authOptions = config.hostAuthenticates
    ? { ...config.auth, secret: undefined }
    : generated
      ? { ...config.auth, secret: generated.key }
      : config.auth
  const sessions =
    authOptions.secret !== undefined && config.stateDir ? await createAuthSessionStore({ stateDir: config.stateDir }) : undefined
  const auth = createCliAuth({ ...authOptions, ...(sessions ? { sessions } : {}), remote: config.remote })
  // The tailnet reaches a remote gateway through a loopback proxy, so every check keyed on "loopback means local" is
  // void there; only the key stands between the tailnet and a shell.
  if (config.remote && (!auth.enabled || config.hostAuthenticates)) {
    throw new Error('refusing to serve: remote mode needs the built-in key, and this instance resolved none')
  }
  // Keep this assert: it is the only thing between "the config stood the Host-header guard down expecting auth" and
  // "createCliAuth got no secret", which is an instance wide open while reporting itself authenticated.
  if (config.allowedHosts === null && !config.hostAuthenticates && !auth.enabled) {
    throw new Error(
      'refusing to serve: the resolved config expects auth but no shared secret was ' +
        'materialized - this instance would be open while believing itself authenticated',
    )
  }
  // Sibling of the assert above: CORS on an open gateway lets any allowlisted page drive it with no credential.
  if (config.corsOrigins.length > 0 && !config.hostAuthenticates && !auth.enabled) {
    throw new Error(
      'refusing to serve: corsOrigins is set but this instance has no auth - ' +
        'a cross-origin page could drive it with no credential. Set --auth-key.',
    )
  }
  const hostAllowed = createHostGuard(config.allowedHosts)

  const authenticateRequest = config.hostAuthenticates ? config.options.authenticate! : auth.authenticate

  const fallback = createFallback(auth, webRoot, hostAllowed)

  const { agentStore, profileStore, projectArchiveStore, projectStore, sessions: sessionRecords, shell, spend } = stateDirDefaults(config)

  let wake: WakeLock | undefined
  let ownUrl: string | undefined = config.publicUrl ?? undefined
  const mesh = config.options.mesh ?? meshFor(config.stateDir, () => ownUrl)
  const people = peopleFor(config)
  const server = createWorkerServer({
    ...config.options,
    people,
    keepsAwake: () => (wake?.available === true ? config.keepAwake : false),
    ...(profileStore ? { profileStore } : {}),
    agentStore,
    ...(mesh ? { mesh } : {}),
    ...(projectArchiveStore ? { projectArchiveStore } : {}),
    ...(projectStore ? { projectStore } : {}),
    // On by default here, off in the library: a mispointed config dir should say so at startup.
    checkCredentials: config.options.checkCredentials ?? true,
    probeModels: config.options.probeModels ?? true,
    sessions: sessionRecords,
    shell,
    spend,
    fallback,
    ...(config.corsOrigins.length ? { cors: { origins: config.corsOrigins } } : {}),
    // A config file's own `authenticate` wins outright: mixing two auth schemes on one hook is a bypass nobody meant to
    // write. The unauthenticated case still supplies one rather than `allowUnauthenticated`, so the Host check covers `/v1`.
    authenticate: (req) => (hostAllowed(req) ? authenticateRequest(req) : null),
  })

  wake = config.keepAwake
    ? createWakeLock({
        onUnavailable: (reason) => {
          if (!options.quiet) {
            process.stderr.write(`[workerdeck] not holding the machine awake: ${reason}\n`)
          }
        },
      })
    : undefined
  let sweep: ReturnType<typeof setInterval> | undefined
  const lock = wake
  if (lock && config.keepAwake === 'always') {
    lock.set(true)
  } else if (lock) {
    const shells = (): ShellInfo[] => server.shells?.running() ?? []
    driveWakeLock({ list: () => server.registry.list(), observe: (listener) => server.registry.observe(listener), shells }, lock)
    sweep = setInterval(() => lock.set(sessionsNeedTheMachine(server.registry.list(), shells())), WAKE_SWEEP_MS)
    sweep.unref()
  }

  try {
    await server.preflight()
  } catch (error) {
    await server.close()
    throw error
  }

  let port: number
  try {
    ;({ port } = await server.listen(config.port, config.host))
  } catch (error) {
    await server.close()
    throw error
  }
  const displayHost = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host
  const url = `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${port}`

  let resolveClosed: () => void = () => {}
  const closed = new Promise<void>((r) => {
    resolveClosed = r
  })

  if (!options.quiet) {
    const route = config.publicUrl
      ? ({ published: true, url: config.publicUrl } as const)
      : config.remote
        ? await routeWithin(port, 3_000)
        : undefined
    if (route?.published) {
      ownUrl = route.url
    }
    process.stdout.write(bannerLines({ url, config, generated, authEnabled: auth.enabled, route }).join('\n') + '\n')
  }

  return {
    server,
    url,
    port,
    closed,
    drain: (drainOptions) => server.drain(drainOptions),
    close: async () => {
      if (sweep) {
        clearInterval(sweep)
      }
      wake?.release()
      await server.close()
      // The session table's writes are queued rather than awaited by the request that caused them, so a last-moment
      // login is lost unless the queue drains here.
      await sessions?.flush?.()
      resolveClosed()
    },
  }
}

// The gateway's mesh identity and pairs live in the state dir; without one there is no mesh.
function meshFor(stateDir: string | null, publicUrl: () => string | undefined): WorkerServerOptions['mesh'] {
  if (!stateDir) {
    return undefined
  }
  let identity = loadGatewayIdentity(stateDir)
  return {
    identity,
    pairs: createFileMeshPairStore(stateDir),
    rename: (name) => (identity = renameGateway(stateDir, identity, name)),
    publicUrl,
  }
}

type StateDirDefaults = Pick<
  WorkerServerOptions,
  'agentStore' | 'profileStore' | 'projectArchiveStore' | 'projectStore' | 'sessions' | 'shell' | 'spend'
>

// Everything the state dir backs by default. A config file's own store wins; with no state dir everything stays in memory,
// and profile management stays refused rather than silently forgetting every profile on restart.
export function stateDirDefaults(config: ResolvedConfig): StateDirDefaults {
  const { stateDir } = config
  const sessions = { ...config.options.sessions }
  const shell = { ...config.options.shell }
  const spend = { ...config.options.spend }
  if (!stateDir) {
    return { sessions, shell, spend }
  }
  reportMigration(migrateStateTo5(stateDir))
  sessions.store ??= createFileSessionRecordStore({
    dir: join(stateDir, 'sessions'),
    onError: (error, context) => {
      process.stderr.write(
        `[workerdeck] session record store ${context.op} failed for ${context.path}: ` +
          `${error instanceof Error ? error.message : String(error)}\n`,
      )
    },
  })
  sessions.questionDir ??= join(stateDir, 'questions')
  sessions.panelStateDir ??= stateDir
  sessions.widgetDir ??= join(stateDir, 'widgets')
  sessions.imageDir ??= join(stateDir, 'images')
  sessions.historyCacheDir ??= join(stateDir, 'history-cache')
  if (shell.artifactDir === undefined) {
    shell.artifactDir = join(stateDir, 'shells')
  }
  spend.store ??= createFileSpendStore(join(stateDir, 'spend.json'), (error) => {
    process.stderr.write(`[workerdeck] spend ledger write failed: ${error instanceof Error ? error.message : String(error)}\n`)
  })
  const profileStore = config.profileStore ? createFileProfileStore(join(stateDir, 'profiles.json')) : undefined
  const agentStore = config.options.agentStore ?? createFileAgentStore(join(stateDir, 'agents.json'))
  const projectArchiveStore = config.options.projectArchiveStore ?? createFileProjectRootsStore(join(stateDir, 'archived-projects.json'))
  const projectStore = config.options.projectStore ?? createFileProjectRootsStore(join(stateDir, 'projects.json'))
  return { sessions, shell, spend, agentStore, projectArchiveStore, projectStore, ...(profileStore ? { profileStore } : {}) }
}

function reportMigration(result: Migration5 | undefined): void {
  if (!result) {
    return
  }
  const lines = [
    `[workerdeck] state moved to the 5.0 layout (${result.agents} agents, ${result.records} session records); backup in ${result.backup}`,
  ]
  for (const link of result.droppedLinks) {
    lines.push(`[workerdeck] team link dropped: ${link}; pair the gateways and join it again`)
  }
  if (result.shared.length > 0) {
    lines.push(
      `[workerdeck] these agents were shared before 5.0 and are now exposed to nobody; review their exposure: ${result.shared.join(', ')}`,
    )
  }
  process.stderr.write(`${lines.join('\n')}\n`)
}

function remoteLine(route: RouteState | undefined): string {
  if (route === undefined) {
    return '  remote: on'
  }
  if (route.published) {
    return `  remote: ${route.url} - pair a device with \`workerdeck pair-link\``
  }
  if (route.reason !== undefined) {
    return `  remote: on, not published - ${route.reason}`
  }
  return '  remote: on, not published to your tailnet yet - `workerdeck remote enable`'
}

export type BannerInput = {
  url: string
  config: ResolvedConfig
  generated: MaterializedAuthKey | null
  authEnabled: boolean
  route?: RouteState | undefined
}

export function bannerLines({ url, config, generated, authEnabled, route }: BannerInput): string[] {
  const lines = ['', `  workerdeck  ${url}`]
  if (config.remote) {
    lines.push(remoteLine(route))
  } else if (config.publicUrl) {
    lines.push(`  public: ${config.publicUrl} - pair a device with \`workerdeck pair-link\``)
  }
  if (config.hostAuthenticates) {
    lines.push('  auth: the config file supplies its own `authenticate`')
  } else if (generated?.source === 'created') {
    lines.push(`  auth: generated key  ${generated.key}`, `        stored in ${generated.path} - later starts reuse it without printing it`)
  } else if (generated?.source === 'ephemeral') {
    lines.push(`  auth: generated key  ${generated.key}`, '        ephemeral - no state dir to keep it, so the next start mints a new one')
  } else if (generated?.source === 'stored') {
    lines.push(`  auth: shared key from ${generated.path}`)
  } else if (authEnabled) {
    lines.push('  auth: shared key - browsers sign in, services send a header')
  } else {
    lines.push('  NO AUTH - anyone who can reach this port gets a session')
  }
  if (!config.web) {
    lines.push('  dashboard: off - bare gateway, /v1 and /auth only')
  }
  if (!config.keepAwake) {
    lines.push('  keep-awake: off - this machine may sleep mid-turn')
  } else if (config.keepAwake === 'always') {
    lines.push('  keep-awake: always - idle sleep is blocked while the gateway runs')
  }
  if (config.corsOrigins.length) {
    lines.push(`  cors: ${config.corsOrigins.join(', ')} may call /v1 (still key-gated)`)
  }
  lines.push(
    config.stateDir
      ? `  session records persist in ${join(config.stateDir, 'sessions')}`
      : '  session records are in memory only - a restart drops them',
  )
  if (config.configPath) {
    lines.push(`  config ${config.configPath}`)
  }
  lines.push('')
  return lines
}

function routeWithin(port: number, ms: number): Promise<RouteState | undefined> {
  const late = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref())
  return Promise.race([gatewayRoute(port).catch(() => undefined), late])
}

// Read per request, so the tailnet owner fills in once `tailscale status` answers, without holding the start up.
function peopleFor(config: ResolvedConfig): PeopleOptions {
  const configured = config.options.people
  const people: PeopleOptions = {
    pictureDir: config.stateDir ? join(config.stateDir, 'pictures') : undefined,
    ...configured,
    identityHeaders: configured?.identityHeaders ?? config.remote,
  }
  if (configured?.default?.login === undefined) {
    void tailnetOwner().then((owner) => {
      if (owner) {
        people.default = boundedAuthor(configured?.default?.name ?? owner.name, owner.login) ?? people.default
      }
    })
  }
  return people
}
