import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const AGENT_SCHEMA_5 = 2
export const RECORD_FORMAT_5 = 2

export type Migration5 = { backup: string; agents: number; records: number; shared: string[]; droppedLinks: string[] }

const AGENT_DROPS = ['owner', 'sharing', 'roster', 'pendingJoin', 'remoteLead', 'remoteMembers', 'avatarRecipe', 'archivedAt', 'exposure'] as const

// 4.x state to 5.0, once, before any store opens: owners and sharing go, cross-gateway team links are dropped (the
// team re-joins after pairing), and the bumped versions keep a 4.x gateway from reading the result. Everything it
// rewrites is copied to `backup-5.0` first.
export function migrateStateTo5(stateDir: string, now = Date.now()): Migration5 | undefined {
  const agentsPath = join(stateDir, 'agents.json')
  const profilesPath = join(stateDir, 'profiles.json')
  const sessionsDir = join(stateDir, 'sessions')
  const agents = readJsonOrSkip(agentsPath)
  const recordFiles = existsSync(sessionsDir) ? readdirSync(sessionsDir).filter((name) => name.endsWith('.json')) : []
  const records = recordFiles.map((name) => ({ path: join(sessionsDir, name), value: readJsonOrSkip(join(sessionsDir, name)) }))
  const oldAgents = Array.isArray(agents) && agents.some((agent) => isObject(agent) && schemaOf(agent) < AGENT_SCHEMA_5)
  const oldRecords = records.filter((entry) => isObject(entry.value) && entry.value.version === 1)
  const profiles = readJsonOrSkip(profilesPath)
  const oldProfiles = Array.isArray(profiles) && profiles.some((profile) => isObject(profile) && hasProfilePolicy(profile))
  if (!oldAgents && oldRecords.length === 0 && !oldProfiles) {
    return undefined
  }
  const backup = claimBackupDir(stateDir, now)
  for (const path of [agentsPath, profilesPath]) {
    if (existsSync(path)) {
      cpSync(path, join(backup, path.slice(stateDir.length + 1)))
    }
  }
  if (existsSync(sessionsDir)) {
    cpSync(sessionsDir, join(backup, 'sessions'), { recursive: true })
  }
  const shared: string[] = []
  const dropped = new Set<string>()
  let migratedAgents = 0
  if (Array.isArray(agents)) {
    const next = agents.map((agent) => {
      if (!isObject(agent) || schemaOf(agent) >= AGENT_SCHEMA_5) {
        return agent
      }
      migratedAgents++
      if (agent.sharing === 'shared' && agent.retiredAt === undefined) {
        shared.push(String(agent.name))
      }
      return convertAgent(agent, dropped)
    })
    writeJson(agentsPath, next)
  }
  const indexed = new Set(Array.isArray(agents) ? agents.filter(isObject).map((agent) => agent.id) : [])
  for (const entry of oldRecords) {
    const envelope = entry.value as { record?: unknown }
    const record = isObject(envelope.record) ? { ...envelope.record } : envelope.record
    if (isObject(record)) {
      delete record.owner
      if (isObject(record.identity) && isObject(record.identity.agent)) {
        const pending = record.identity.agent
        record.identity = { ...record.identity, agent: convertAgent(pending, indexed.has(pending.id) ? new Set() : dropped) }
      }
    }
    writeJson(entry.path, { version: RECORD_FORMAT_5, record })
  }
  if (oldProfiles) {
    writeJson(
      profilesPath,
      profiles.map((profile) => {
        if (!isObject(profile)) {
          return profile
        }
        const { owner: _owner, ...rest } = profile
        if (isObject(rest.defaults)) {
          const { sharing: _sharing, ...defaults } = rest.defaults
          rest.defaults = defaults
        }
        return rest
      }),
    )
  }
  return { backup, agents: migratedAgents, records: oldRecords.length, shared, droppedLinks: [...dropped] }
}

// A named create's pending identity carries the same agent shape, so it converts the same way: a crash between the
// create's intent and its index row would otherwise restore the removed fields later. Exposure goes too: dropping a
// team edge must not leave a former member visible to paired gateways.
function convertAgent(agent: Record<string, unknown>, dropped: Set<string>): Record<string, unknown> {
  const name = String(agent.name)
  const out: Record<string, unknown> = { ...agent, schema: AGENT_SCHEMA_5 }
  for (const key of AGENT_DROPS) {
    delete out[key]
  }
  for (const member of Array.isArray(agent.remoteMembers) ? agent.remoteMembers : []) {
    dropped.add(`${isObject(member) && typeof member.name === 'string' ? member.name : 'a remote member'} from ${name}`)
  }
  if (typeof out.lead === 'string' && out.lead.includes(':')) {
    dropped.add(`${name} from its lead on another gateway`)
    delete out.lead
    delete out.order
  }
  if (isObject(agent.pendingJoin) && typeof agent.pendingJoin.lead === 'string' && agent.pendingJoin.lead.includes(':')) {
    dropped.add(`${name} from its lead on another gateway`)
  }
  return out
}

// Never reuses a directory: an earlier backup is the only copy of the state before it.
function claimBackupDir(stateDir: string, now: number): string {
  for (let attempt = 0; ; attempt++) {
    const dir = join(stateDir, attempt === 0 ? 'backup-5.0' : `backup-5.0-${now}-${attempt}`)
    try {
      mkdirSync(dir, { mode: 0o700 })
      return dir
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
    }
  }
}

// A file that does not parse is left untouched (and copied into any backup); its store decides what to do with it.
function readJsonOrSkip(path: string): unknown {
  try {
    return readJson(path)
  } catch {
    return undefined
  }
}

function readJson(path: string): unknown {
  if (!existsSync(path)) {
    return undefined
  }
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

function writeJson(path: string, value: unknown): void {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, path)
}

function hasProfilePolicy(profile: Record<string, unknown>): boolean {
  return 'owner' in profile || (isObject(profile.defaults) && 'sharing' in profile.defaults)
}

function schemaOf(agent: Record<string, unknown>): number {
  return typeof agent.schema === 'number' ? agent.schema : 0
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
