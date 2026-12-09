import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const guard = fileURLToPath(new URL('../src/lib/crash-guard.ts', import.meta.url))

describe('installCrashGuard', () => {
  it('logs an unhandled rejection and an uncaught exception, and the process keeps running', () => {
    const script = `
      import { installCrashGuard } from ${JSON.stringify(guard)}
      const lines = []
      installCrashGuard({ log: (text) => lines.push(text) })
      Promise.reject(new Error('steer refused'))
      setTimeout(() => { throw new Error('boom') }, 5)
      setTimeout(() => { console.log(JSON.stringify(lines)); console.log('alive') }, 50)
    `
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    const [logged, alive] = out.trim().split('\n')
    expect(alive).toBe('alive')
    const lines = JSON.parse(logged!) as string[]
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('unhandled rejection, the gateway keeps running: Error: steer refused')
    expect(lines[1]).toContain('uncaught exception, the gateway keeps running: Error: boom')
  })
})
