import type { EngineCapabilities, ProfileConfigSnapshot, ProfileEngine, ProfileInfo } from '@workerdeck/protocol'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve as resolvePath, sep } from 'node:path'

export function isProviderProfile(profile: ProfileInfo): boolean {
  return profile.engine === 'provider'
}

// agy offers Auto only to a Google Cloud sign-in, so a key or cached-login Gemini profile never shows it.
export function offeredCapabilities(profile: ProfileInfo, capabilities: EngineCapabilities): EngineCapabilities {
  if (engineOf(profile) !== 'gemini' || profile.gcpProject) {
    return capabilities
  }
  return { ...capabilities, permissionModes: capabilities.permissionModes.filter((mode) => mode !== 'auto') }
}

export function engineOf(source: { engine?: ProfileEngine } | undefined): ProfileEngine {
  return source?.engine ?? 'claude'
}

export function cliConfigDir(env: Record<string, string | undefined>): string {
  return env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
}

export function codexHomeDir(env: Record<string, string | undefined>): string {
  return env.CODEX_HOME ?? join(homedir(), '.codex')
}

// Detection is by credential directory, not by binary: a directory that exists is one the operator
// has already logged into, and a profile pointing at an engine that is not installed reports itself
// unavailable rather than failing at session start.
export function detectDefaultProfiles(env: Record<string, string | undefined> = process.env): ProfileInfo[] {
  const detected: ProfileInfo[] = []
  const claude = cliConfigDir(env)
  if (existsSync(claude)) {
    detected.push({ name: 'default', configDir: claude })
  }
  const codex = codexHomeDir(env)
  if (existsSync(codex)) {
    detected.push({ name: 'codex', engine: 'codex', codexHome: codex })
  }
  return detected
}

export function cwdAllowed(cwd: string, roots: string[] | undefined): boolean {
  if (!roots || roots.length === 0) {
    return true
  }
  const resolved = canonicalPath(cwd)
  if (resolved === undefined) {
    return false
  }
  return roots.some((root) => {
    const r = canonicalPath(root)
    return r !== undefined && (resolved === r || resolved.startsWith(r + sep))
  })
}

// Symlinks resolve through the deepest existing ancestor, so a link inside a root that points outside does not pass
// and a path that does not exist yet is still judged by where it would land. An entry that exists but does not resolve
// (a dangling link, a loop, no permission) has no landing place and matches no root.
function canonicalPath(path: string): string | undefined {
  const absolute = resolvePath(path)
  const rest: string[] = []
  let existing = absolute
  for (;;) {
    try {
      return join(realpathSync(existing), ...rest)
    } catch {
      if (entryExists(existing)) {
        return undefined
      }
      const parent = dirname(existing)
      if (parent === existing) {
        return absolute
      }
      rest.unshift(basename(existing))
      existing = parent
    }
  }
}

function entryExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function listDirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

function listMd(path: string): string[] {
  try {
    return readdirSync(path)
      .filter((file) => file.endsWith('.md'))
      .map((file) => file.slice(0, -3))
      .sort()
  } catch {
    return []
  }
}

function count(rules: unknown): number {
  return Array.isArray(rules) ? rules.length : 0
}

// Env var VALUES are never read into this snapshot - names only.
export function readProfileConfig(profile: ProfileInfo): ProfileConfigSnapshot {
  const dir = profile.configDir
  if (!dir) {
    return { hasUserMemory: false, skills: [], agents: [], commands: [] }
  }
  const snapshot: ProfileConfigSnapshot = {
    hasUserMemory: ['CLAUDE.md', 'AGENTS.md'].some((name) => existsSync(join(dir, name))),
    skills: listDirs(join(dir, 'skills')),
    agents: listMd(join(dir, 'agents')),
    commands: listMd(join(dir, 'commands')),
  }
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>
    const permissions = (raw.permissions ?? {}) as Record<string, unknown>
    snapshot.settings = {
      model: typeof raw.model === 'string' ? raw.model : undefined,
      defaultPermissionMode: typeof permissions.defaultMode === 'string' ? permissions.defaultMode : undefined,
      permissionRules: {
        allow: count(permissions.allow),
        ask: count(permissions.ask),
        deny: count(permissions.deny),
      },
      envKeys: raw.env && typeof raw.env === 'object' ? Object.keys(raw.env).sort() : undefined,
      hooks: raw.hooks && typeof raw.hooks === 'object' ? Object.keys(raw.hooks).sort() : undefined,
    }
  } catch {}
  return snapshot
}
