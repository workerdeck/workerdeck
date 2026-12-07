export { startInstance, resolveWebRoot, createHostGuard } from './lib/instance.ts'
export type { Instance } from './lib/instance.ts'
export {
  ConfigError,
  defaultStateDir,
  hostnameOf,
  isLoopback,
  isLoopbackHostname,
  loadConfigFile,
  parseArgs,
  resolveInstanceConfig,
} from './config.ts'
export type { WorkerDeckConfig, CliFlags, LoadedConfig, ResolvedConfig } from './config.ts'
export { runGuard } from './lib/guard.ts'
export { materializeAuthKey } from './auth/auth-key.ts'
export type { MaterializedAuthKey } from './auth/auth-key.ts'
export { createCliAuth } from './auth/auth.ts'
export type { CliAuth, CliAuthOptions, CliPrincipal, CliSessionStore, StoredSession } from './auth/auth.ts'
export { createAuthSessionStore } from './auth/auth-sessions.ts'
export type { AuthSessionStoreOptions } from './auth/auth-sessions.ts'
export { renderLoginPage } from './auth/login-page.ts'
export type { LoginPageOptions } from './auth/login-page.ts'
