// One faulty session must not take every other session down with the process: Node exits on an unhandled rejection
// or an uncaught exception, so once the gateway serves, both are logged with their stack and the gateway keeps running.
export type CrashGuardOptions = {
  log?: (text: string) => void
}

function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

export function installCrashGuard({ log = (text) => void process.stderr.write(`${text}\n`) }: CrashGuardOptions = {}): () => void {
  const rejection = (reason: unknown): void => {
    log(`[workerdeck] unhandled rejection, the gateway keeps running: ${describe(reason)}`)
  }
  const exception = (error: unknown): void => {
    log(`[workerdeck] uncaught exception, the gateway keeps running: ${describe(error)}`)
  }
  process.on('unhandledRejection', rejection)
  process.on('uncaughtException', exception)
  return () => {
    process.off('unhandledRejection', rejection)
    process.off('uncaughtException', exception)
  }
}
