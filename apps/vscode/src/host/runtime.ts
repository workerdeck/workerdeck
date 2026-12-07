import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'

export type LaunchSpec = {
  command: string
  readyTimeoutMs: number
}

const READY_TIMEOUT_MS = 30_000

const WINDOWS_EXTENSIONS = ['.cmd', '.exe', '.bat', '']

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// VS Code resolves the user's login-shell environment for the extension host, so PATH here is the
// PATH that also has `claude` and `codex` on it - the two binaries the server goes on to spawn.
export function onPath(name: string): string | undefined {
  const extensions = process.platform === 'win32' ? WINDOWS_EXTENSIONS : ['']
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const path = join(dir, `${name}${extension}`)
      if (executable(path)) {
        return path
      }
    }
  }
  return undefined
}

export function resolveLaunch(options: { binaryPath?: string }): LaunchSpec | { error: string } {
  if (options.binaryPath) {
    return executable(options.binaryPath)
      ? { command: options.binaryPath, readyTimeoutMs: READY_TIMEOUT_MS }
      : { error: `no executable at \`${options.binaryPath}\` (\`workerdeck.host.binaryPath\`)` }
  }
  const installed = onPath('workerdeck')
  return installed ? { command: installed, readyTimeoutMs: READY_TIMEOUT_MS } : { error: 'the `workerdeck` command is not on this machine’s PATH' }
}
