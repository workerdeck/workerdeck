import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { modelFor, withAccountModels } from '../lib/models.ts'
import { isOwnerName, isSharing, supportsPermissionMode, type ProfileEngine, type ProfileInfo } from '@workerdeck/protocol'
import type { EngineAdapter, EngineAvailability } from '@workerdeck/core'
import type { Refusal } from '../lib/http.ts'
import { engineOf, isProviderProfile, offeredCapabilities } from '../lib/profile-env.ts'
import { cwdAllowed } from './cwd-roots.ts'
import type { ProfileStore } from './profile-store.ts'

export type { Refusal }

export type ProfileServiceOptions = {
  declared: ProfileInfo[]
  seed?: ProfileInfo[]
  store?: ProfileStore
  allowedConfigDirRoots?: string[]
  disableBypassPermissions?: boolean | 'sessions'
  hasEngineRunnerFactory: boolean
  adapterFor: (engine: ProfileEngine | undefined) => EngineAdapter
  decorate: {
    availability: (name: string) => EngineAvailability | undefined
    usage: (name: string) => ProfileInfo['usage'] | undefined
    spend?: (name: string) => ProfileInfo['spend'] | undefined
    account?: (profile: ProfileInfo) => ProfileInfo['account'] | undefined
    models?: (name: string) => ProfileInfo['models'] | undefined
  }
}

export class ProfileService {
  readonly #declared: ProfileInfo[]
  readonly #declaredByName: Map<string, ProfileInfo>
  readonly #stored = new Map<string, ProfileInfo>()
  readonly #opts: ProfileServiceOptions

  constructor(opts: ProfileServiceOptions) {
    this.#opts = opts
    this.#declared = opts.declared
    this.#declaredByName = new Map(opts.declared.map((p) => [p.name, p]))
    if (this.#declaredByName.size !== opts.declared.length) {
      throw new Error('createWorkerServer: duplicate profile names in `profiles`')
    }
  }

  validate(p: ProfileInfo): string | null {
    const { adapterFor, disableBypassPermissions, hasEngineRunnerFactory } = this.#opts
    if (isProviderProfile(p)) {
      if (!p.provider?.id) {
        return `provider profile '${p.name}' is missing provider.id`
      }
      if (!hasEngineRunnerFactory) {
        return `profile '${p.name}' uses engine 'provider' but no ` + '`createEngineRunner` was provided to build one'
      }
    } else if (p.engine === 'codex') {
      if (p.codexHome && !existsSync(p.codexHome)) {
        return `profile '${p.name}' codexHome does not exist: ${p.codexHome}`
      }
    } else if (p.engine === 'gemini') {
      if (p.geminiHome && !existsSync(p.geminiHome)) {
        return `profile '${p.name}' geminiHome does not exist: ${p.geminiHome}`
      }
      if (p.gcpProject !== undefined && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(p.gcpProject)) {
        return `profile '${p.name}' gcpProject is not a Google Cloud project id: ${p.gcpProject}`
      }
      if (p.gcpLocation !== undefined && (!p.gcpProject || !/^[a-z0-9-]{1,40}$/.test(p.gcpLocation))) {
        return `profile '${p.name}' gcpLocation must be a region such as 'global' or 'us-central1', with a gcpProject`
      }
    } else if (!p.configDir || !existsSync(p.configDir)) {
      return `profile '${p.name}' configDir does not exist: ${p.configDir}`
    }
    if (disableBypassPermissions && p.defaults?.permissionMode === 'bypassPermissions') {
      return `profile '${p.name}' defaults to bypassPermissions but disableBypassPermissions is set`
    }
    if (p.owner !== undefined && !isOwnerName(p.owner)) {
      return `profile '${p.name}' owner must be 1 to 32 lowercase letters, digits or dashes`
    }
    if (p.connectors !== undefined && typeof p.connectors !== 'boolean') {
      return `profile '${p.name}' connectors must be a boolean`
    }
    if (p.defaults?.sharing !== undefined && !isSharing(p.defaults.sharing)) {
      return `profile '${p.name}' defaults.sharing must be 'private' or 'shared'`
    }
    const efforts = p.defaults?.efforts
    if (efforts !== undefined && !isEffortMap(efforts)) {
      return `profile '${p.name}' defaults.efforts must map model names to effort levels`
    }
    const fallbackMode = p.defaults?.permissionMode
    if (fallbackMode && !supportsPermissionMode(p.engine, fallbackMode)) {
      return (
        `profile '${p.name}' defaults to permission mode '${fallbackMode}', which engine ` +
        `'${engineOf(p)}' does not support (supported: ` +
        `${adapterFor(engineOf(p)).capabilities.permissionModes.join(', ')})`
      )
    }
    return null
  }

  async refreshStored(): Promise<void> {
    if (!this.#opts.store) {
      return
    }
    this.#stored.clear()
    for (const p of await this.#opts.store.list()) {
      this.#stored.set(p.name, p)
    }
  }

  // Auto-detected profiles land in the store, not in `declared`, so the first thing an operator sees
  // is a profile they can rename, retarget or delete. Seeding only an empty store is what keeps it a
  // first-launch act: once a profile exists, detection never writes again.
  async seedStore(): Promise<void> {
    const seed = this.#opts.seed ?? []
    if (!this.#opts.store || seed.length === 0 || this.#stored.size > 0) {
      return
    }
    for (const p of seed) {
      if (this.validate(p) === null) {
        await this.#opts.store.save(this.#withModel(p))
      }
    }
    await this.refreshStored()
  }

  withManagedFlag(p: ProfileInfo): ProfileInfo {
    return this.#declaredByName.has(p.name) ? p : { ...p, managed: true }
  }

  forResponse(p: ProfileInfo): ProfileInfo {
    const { adapterFor, decorate } = this.#opts
    const adapter = adapterFor(p.engine)
    const base: ProfileInfo = {
      ...this.withManagedFlag(p),
      capabilities: offeredCapabilities(p, adapter.capabilities),
    }
    const models = withAccountModels(adapter.catalog.models, decorate.models?.(p.name))
    if (models.length > 0) {
      base.models = models
    }
    const defaultModel = modelFor(adapter, p, undefined)
    if (defaultModel) {
      base.defaultModel = defaultModel
    }
    const probed = decorate.availability(p.name)
    if (probed && probed.available !== 'unknown') {
      base.available = probed.available
      if (probed.available === false) {
        base.unavailableReason = probed.reason
      }
    }
    const usage = decorate.usage(p.name)
    if (usage) {
      base.usage = usage
    }
    const spend = decorate.spend?.(p.name)
    if (spend) {
      base.spend = spend
    }
    const account = decorate.account?.(p)
    if (account) {
      base.account = account
    }
    return base
  }

  all(): ProfileInfo[] {
    return [...this.#declared, ...[...this.#stored.values()].filter((p) => !this.#declaredByName.has(p.name))]
  }

  get(name: string): ProfileInfo | undefined {
    return this.#declaredByName.get(name) ?? this.#stored.get(name)
  }

  manageGuard(auth: { canManageProfiles?: boolean }): Refusal | null {
    if (!this.#opts.store) {
      return { status: 404, error: 'profile management is not enabled on this server' }
    }
    if (!auth.canManageProfiles) {
      return { status: 403, error: 'not allowed to manage profiles' }
    }
    return null
  }

  declaredGuard(profile: ProfileInfo): Refusal | null {
    return this.#declaredByName.has(profile.name)
      ? {
          status: 403,
          error:
            `profile '${profile.name}' is declared in server options and cannot be changed ` +
            'over the API - edit the `profiles` option instead',
        }
      : null
  }

  configDirGuard(profile: ProfileInfo): Refusal | null {
    if (isProviderProfile(profile)) {
      return null
    }
    const key = homeKey(profile)
    const dir = profile[key]
    // A codex or Gemini profile that names no home runs on the server's own environment, which every
    // session already inherits - there is no separate credential store for the roots to bound.
    if (key !== 'configDir' && !dir) {
      return null
    }
    const roots = this.#opts.allowedConfigDirRoots
    if (!roots || roots.length === 0) {
      return {
        status: 403,
        error: 'managed Claude and Codex profiles are disabled: set `allowedConfigDirRoots` to the ' + 'directories they may point at',
      }
    }
    return dir && cwdAllowed(dir, roots) ? null : { status: 403, error: `${key} is outside the allowed roots` }
  }

  async saveManaged(incoming: ProfileInfo): Promise<{ ok: true; profile: ProfileInfo } | ({ ok: false } & Refusal)> {
    const { managed: _clientClaim, account: _derived, ...profile } = incoming
    if (!isProviderProfile(profile)) {
      const key = homeKey(profile)
      const raw = profile[key]
      if (raw !== undefined) {
        const home = raw === '~' ? homedir() : raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : raw
        if (!isAbsolute(home)) {
          return { ok: false, status: 400, error: `${key} must be an absolute path (or start with ~/): ${raw}` }
        }
        profile[key] = home
      }
    }
    const refused = this.configDirGuard(profile)
    if (refused) {
      return { ok: false, ...refused }
    }
    // Inside the allowed roots a missing home is made, empty and private: each engine's sign-in fills it.
    const home = isProviderProfile(profile) ? undefined : profile[homeKey(profile)]
    if (home && !existsSync(home)) {
      try {
        await mkdir(home, { recursive: true, mode: 0o700 })
      } catch {
        return { ok: false, status: 400, error: `could not create ${homeKey(profile)}: ${home}` }
      }
    }
    const invalid = this.validate(profile)
    if (invalid) {
      return { ok: false, status: 400, error: invalid }
    }
    const saved = this.#withModel(profile)
    await this.#opts.store!.save(saved)
    await this.refreshStored()
    return { ok: true, profile: this.withManagedFlag(saved) }
  }

  // A stored profile always names its default model, exactly: a session that asks for none runs that one.
  #withModel(p: ProfileInfo): ProfileInfo {
    // A provider profile's default is `provider.model` itself; a copy would outlive an edit to it.
    if (isProviderProfile(p)) {
      return p
    }
    const model = modelFor(this.#opts.adapterFor(p.engine), p, undefined)
    return model === undefined || model === p.defaults?.model ? p : { ...p, defaults: { ...p.defaults, model } }
  }
}

function homeKey(profile: ProfileInfo): 'codexHome' | 'geminiHome' | 'configDir' {
  const engine = engineOf(profile)
  return engine === 'codex' ? 'codexHome' : engine === 'gemini' ? 'geminiHome' : 'configDir'
}

export function isEffortMap(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.entries(value).every(([model, effort]) => model !== '' && typeof effort === 'string' && effort !== '')
  )
}
