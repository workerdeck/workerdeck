import { describe, expect, it } from 'vitest'
import { toolActivity, type SessionEventBody } from '@workerdeck/protocol'
import { EventLog } from '../src/lib/event-log.ts'

function tools(blocks: { name: string; input?: unknown }[], parentToolUseId: string | null = null): SessionEventBody {
  return {
    type: 'assistant_message',
    uuid: 'u',
    parentToolUseId,
    message: { role: 'assistant', content: blocks.map((block, i) => ({ type: 'tool_use', id: `t${i}`, name: block.name, input: block.input ?? {} })) },
  } as SessionEventBody
}

describe('toolActivity', () => {
  it('names a file tool by the basename only', () => {
    expect(toolActivity('Read', { file_path: '/Users/someone/secret/project/src/main.ts' })).toBe('Reading main.ts')
    expect(toolActivity('Edit', { file_path: 'C:\\work\\a.ts' })).toBe('Editing a.ts')
    expect(toolActivity('Write', {})).toBe('Writing')
  })

  it('uses the Bash description and never the command', () => {
    expect(toolActivity('Bash', { command: 'curl -H "Authorization: x" host', description: 'Fetch the status' })).toBe('Fetch the status')
    expect(toolActivity('Bash', { command: 'export TOKEN=abc' })).toBe('Running a command')
  })

  it('caps the text at 80 characters on one line', () => {
    const text = toolActivity('Bash', { description: `line one\n${'x'.repeat(200)}` })
    expect([...text]).toHaveLength(80)
    expect(text.startsWith('line one x')).toBe(true)
    expect(text.endsWith('…')).toBe(true)
  })

  it('falls back to builtin titles and the bare MCP tool name', () => {
    expect(toolActivity('mcp__workerdeck__peers_send', {})).toBe('Messaging a peer session')
    expect(toolActivity('mcp__team-box__WikiSearch', {})).toBe('WikiSearch')
    expect(toolActivity('Grep', { pattern: 'password' })).toBe('Searching code')
  })
})

describe('EventLog.activity', () => {
  it('starts on a run, follows top-level tools, and clears when the run ends', () => {
    const log = new EventLog()
    log.append(tools([{ name: 'Read', input: { file_path: '/a/b.ts' } }]))
    expect(log.activity).toBeUndefined()
    log.append({ type: 'status_changed', status: 'running' })
    const since = log.activity!.since
    expect(log.activity).toEqual({ text: 'Thinking', since })
    log.append(tools([{ name: 'Read', input: { file_path: '/a/b.ts' } }]))
    expect(log.activity).toEqual({ text: 'Reading b.ts', since })
    log.append(tools([{ name: 'Bash', input: { description: 'Sub work' } }], 'parent'))
    expect(log.activity?.text).toBe('Reading b.ts')
    log.append({ type: 'status_changed', status: 'awaiting_approval' })
    expect(log.activity).toEqual({ text: 'Reading b.ts', since })
    log.append({ type: 'status_changed', status: 'idle' })
    expect(log.activity).toBeUndefined()
  })

  it('clears on a sleep and a close', () => {
    for (const end of [{ type: 'engine_sleep', asleep: true }, { type: 'session_closed', reason: 'client' }] as SessionEventBody[]) {
      const log = new EventLog()
      log.append({ type: 'status_changed', status: 'running' })
      log.append(end)
      expect(log.activity).toBeUndefined()
    }
  })
})
