import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { ENGINE_CAPABILITIES, type ProfileInfo } from '@workerdeck/protocol'
import type { EngineAdapter, EngineAvailability } from '../adapter.ts'
import { CodexRunner, type CodexRunnerConfig } from './runner.ts'
import { CODEX_CATALOG } from './catalog.ts'
import { refuseCodexMcpServers } from './mcp-config.ts'
import { composeInstructions } from '../../lib/instructions.ts'
import { codexChildEnv } from './connect.ts'
import { connectAppServer } from './process.ts'

const NOT_INSTALLED = '@openai/codex is not installed - add it (an optional peer of @workerdeck/core) to run codex profiles'

export function resolveBundledCodexExecutable(): string | undefined {
  const triple = targetTriple()
  if (!triple) {
    return undefined
  }
  try {
    // Two hops: the platform package is a dependency of @openai/codex, not of this one, so under
    // pnpm's strict layout it resolves only from @openai/codex's own location.
    const fromHere = createRequire(import.meta.url)
    const wrapper = fromHere.resolve('@openai/codex/package.json')
    const fromWrapper = createRequire(wrapper)
    const platformPackage = fromWrapper.resolve(`@openai/codex-${platformPackageSuffix()}/package.json`)
    const path = platformPackage.replace(/package\.json$/, `vendor/${triple}/bin/codex`)
    if (existsSync(path)) {
      return path
    }
  } catch {}
  return undefined
}

export function resolveBundledRipgrep(): string | undefined {
  const codex = resolveBundledCodexExecutable()
  if (!codex) {
    return undefined
  }
  const path = join(dirname(dirname(codex)), 'codex-path', process.platform === 'win32' ? 'rg.exe' : 'rg')
  return existsSync(path) ? path : undefined
}

function targetTriple(): string | undefined {
  const { platform, arch } = process
  if (platform === 'darwin') {
    return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  }
  if (platform === 'linux') {
    return arch === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl'
  }
  if (platform === 'win32') {
    return 'x86_64-pc-windows-msvc'
  }
  return undefined
}

function platformPackageSuffix(): string {
  return `${process.platform}-${process.arch}`
}

async function checkCodexAvailability(
  profile: ProfileInfo,
  env: Record<string, string | undefined>,
  options: { timeoutMs?: number } = {},
): Promise<EngineAvailability> {
  const executable = resolveBundledCodexExecutable()
  if (!executable) {
    return { available: false, reason: NOT_INSTALLED }
  }
  const childEnv = codexChildEnv(env, profile.codexHome)
  return new Promise((resolve) => {
    execFile(executable, ['login', 'status'], { env: childEnv, timeout: options.timeoutMs ?? 10_000 }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ available: true })
        return
      }
      // The verdict line lands on stderr (0.146.0); check both streams so a future move doesn't
      // degrade every verdict to 'unknown'. Neither stream may reach `reason`: the success line
      // carries a masked key fragment.
      if (`${stdout}\n${stderr}`.includes('Not logged in')) {
        // Presence checks on the NAMES only; values are never read.
        const hint = childEnv.CODEX_API_KEY
          ? ' CODEX_API_KEY is read only by `codex exec`, never by the app-server - run ' +
            '`codex login --with-api-key` under this profile’s CODEX_HOME to persist it.'
          : childEnv.OPENAI_API_KEY
            ? ' OPENAI_API_KEY is not used by codex - run `codex login --with-api-key` under this profile’s CODEX_HOME.'
            : ''
        resolve({
          available: false,
          reason:
            `codex is not logged in for this profile's environment - run \`codex login\`` +
            (profile.codexHome ? ` with CODEX_HOME=${profile.codexHome}` : '') +
            `.${hint}`,
        })
        return
      }
      // An errored probe (not a verdict) is not evidence of a missing login.
      resolve({ available: 'unknown' })
    })
  })
}

export type CodexAdapterConfig = Omit<CodexRunnerConfig, 'connectFn'>

export const codexAdapter: EngineAdapter<CodexAdapterConfig> = {
  engine: 'codex',
  capabilities: ENGINE_CAPABILITIES.codex,
  catalog: CODEX_CATALOG,
  checkAvailability: (profile, env) => checkCodexAvailability(profile, env),
  refuseRequest: (request) => refuseCodexMcpServers(request.mcpServers),
  createRunner({ config, profile, restore, id }) {
    if (restore) {
      throw new Error('the codex engine cannot rebuild a session from a snapshot')
    }
    const executable = config.codexPathOverride ?? resolveBundledCodexExecutable()
    if (!executable) {
      throw new Error(NOT_INSTALLED)
    }
    return new CodexRunner(
      {
        ...config,
        codexHome: profile?.codexHome,
        instructions: composeInstructions(profile?.session?.instructions, config.instructions),
        connectFn: (options) => connectAppServer({ executable, ...options }),
      },
      id,
    )
  },
}
