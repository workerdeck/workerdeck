import { execFile } from 'node:child_process'

const GIT_TIMEOUT_MS = 10_000
const GIT_MAX_BUFFER = 8 * 1024 * 1024
const SAFE_GIT_FLAGS = [
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'status.showUntrackedFiles=normal',
]
const FILTER_KEYS_RE = '^filter\\..*\\.(clean|smudge|process)$'
const TRUSTED_CONFIG_SCOPES = new Set(['system', 'global', 'command'])
const GIT_ENV_DROPPED = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_CEILING_DIRECTORIES']

export type GitResult = { ok: boolean; code: number | null; stdout: string; stderr: string }

export type ConfigOverrides = ReadonlyArray<readonly [key: string, value: string]>

export type GitOptions = { timeoutMs?: number; config?: ConfigOverrides }

export type GitRunner = (cwd: string, args: readonly string[], options?: GitOptions) => Promise<GitResult>

export function runGit(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<GitResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  for (const key of GIT_ENV_DROPPED) {
    delete env[key]
  }
  // Keys travel verbatim through GIT_CONFIG_KEY_n, where `-c` would split a name containing `=`; child gits inherit them.
  const base = Number.parseInt(env.GIT_CONFIG_COUNT ?? '', 10) || 0
  const config = options.config ?? []
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${base + i}`] = key
    env[`GIT_CONFIG_VALUE_${base + i}`] = value
  })
  if (config.length > 0) {
    env.GIT_CONFIG_COUNT = String(base + config.length)
  }
  return new Promise((resolve) => {
    execFile(
      'git',
      [...SAFE_GIT_FLAGS, ...args],
      { cwd, env, timeout: options.timeoutMs ?? GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
        resolve({ ok: !error, code, stdout, stderr })
      },
    )
  })
}

// Filter drivers a repository declares for itself run on `status`; an empty override keeps them from running here.
export async function filterOverrides(git: GitRunner, path: string): Promise<ConfigOverrides | undefined> {
  const result = await git(path, ['config', '--show-scope', '-z', '--get-regexp', FILTER_KEYS_RE])
  if (!result.ok) {
    return result.code === 1 ? [] : undefined
  }
  const names = new Set<string>()
  const fields = result.stdout.split('\0')
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const key = fields[i + 1]!.split('\n')[0]!
    if (!TRUSTED_CONFIG_SCOPES.has(fields[i]!)) {
      names.add(key.slice('filter.'.length, key.lastIndexOf('.')))
    }
  }
  return [...names].flatMap((name) =>
    ['clean', 'smudge', 'process', 'required'].map((key) => [`filter.${name}.${key}`, key === 'required' ? 'false' : ''] as const),
  )
}
