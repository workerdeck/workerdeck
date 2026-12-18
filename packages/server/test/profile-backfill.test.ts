import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeHistoryFor } from '../src/services/history-reader.ts'

const dirs: string[] = []
const ID = '9e0e0e0e-0000-4000-8000-000000000001'

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  dirs.push(dir)
  return dir
}

function transcript(configDir: string, cwd: string): void {
  const project = join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(project, { recursive: true })
  const base = { isSidechain: false, sessionId: ID, cwd, userType: 'external', version: '2.1.308' }
  const lines = [
    {
      ...base,
      parentUuid: null,
      type: 'user',
      uuid: 'u1',
      timestamp: '2026-12-18T08:00:00.000Z',
      message: { role: 'user', content: 'hello' },
    },
    {
      ...base,
      parentUuid: 'u1',
      type: 'assistant',
      uuid: 'a1',
      timestamp: '2026-12-18T08:00:01.000Z',
      message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'hi there' }] },
    },
  ]
  writeFileSync(join(project, `${ID}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
}

describe('a woken Claude session on a profile with its own config dir', () => {
  it('reads in process when the profile shares the gateway config dir', () => {
    const shared = temp('wd-pb-shared-')
    expect(claudeHistoryFor(shared, { CLAUDE_CONFIG_DIR: shared }, { CLAUDE_CONFIG_DIR: shared })).toBeUndefined()
  })

  it("reads the profile's own transcript in a child, which the gateway's config dir does not hold", async () => {
    const gateway = temp('wd-pb-gateway-')
    const profile = temp('wd-pb-profile-')
    const cwd = temp('wd-pb-cwd-')
    transcript(profile, cwd)
    const read = claudeHistoryFor(profile, { ...process.env, CLAUDE_CONFIG_DIR: profile }, { CLAUDE_CONFIG_DIR: gateway })
    const messages = await read!(ID, { dir: cwd })
    expect(messages.map((m) => [m.type, m.uuid])).toEqual([
      ['user', 'u1'],
      ['assistant', 'a1'],
    ])
  })
})
