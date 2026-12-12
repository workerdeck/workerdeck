import { describe, expect, it } from 'vitest'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { SessionRunner, interruptDenying } from '../src/index.ts'
import { CodexRunner } from '../src/engines/codex/runner.ts'
import { fakeHarness, tick } from './helpers/claude-harness.ts'
import { scriptedPeer } from './helpers/codex-peer.ts'
import { eventually } from './helpers/wait.ts'

const DENIAL = 'denied by supervisor Sentry: stop'

const initMessage = {
  type: 'system',
  subtype: 'init',
  session_id: 'sdk-session-1',
  model: 'claude-test-1',
  cwd: '/tmp/project',
  tools: ['Bash'],
  permissionMode: 'default',
  claude_code_version: '2.0.0',
  mcp_servers: [],
  apiKeySource: 'user',
  output_style: 'default',
  plugins: [],
  uuid: 'uuid-init',
} as unknown as SDKMessage

describe('interruptDenying: a supervisor stop on a real runner', () => {
  it('claude: answers the pending tool with deny + interrupt, so the SDK stops instead of carrying on, then interrupts', async () => {
    const harness = fakeHarness()
    const runner = new SessionRunner({ cwd: '/tmp/project', queryFn: harness.queryFn })
    void runner.start()
    harness.emit(initMessage)
    await tick()
    const pendingAtInterrupt: number[] = []
    harness.interrupt.mockImplementation(async () => void pendingAtInterrupt.push(runner.pendingApprovals.length))
    const answer = harness.captured.options!.canUseTool!(
      'Bash',
      { command: 'git push --force' },
      { signal: new AbortController().signal, requestId: 'c1', toolUseID: 'tool-1' },
    )
    await eventually(() => expect(runner.pendingApprovals).toHaveLength(1))

    expect(await interruptDenying(runner, DENIAL)).toBe(1)
    await expect(answer).resolves.toMatchObject({ behavior: 'deny', interrupt: true, message: DENIAL })
    expect(pendingAtInterrupt).toEqual([0])
    expect(runner.pendingApprovals).toEqual([])
  })

  it('codex: cancels the pending approval and interrupts the turn, starting no turn until the reason arrives', async () => {
    const peer = scriptedPeer()
    const responses: unknown[] = []
    let turns = 0
    peer.respond('turn/start', () => {
      const id = `t${++turns}`
      peer.emit('turn/started', { threadId: 'thread-1', turn: { id, status: 'inProgress' } })
      if (turns === 1) {
        void peer
          .serverRequest('item/commandExecution/requestApproval', {
            threadId: 'thread-1',
            turnId: id,
            itemId: 'c1',
            command: 'git push --force',
            availableDecisions: ['accept', 'cancel'],
          })
          .then((response) => void responses.push(response))
      } else {
        peer.emit('turn/completed', { threadId: 'thread-1', turn: { id, status: 'completed' } })
      }
      return { turn: { id, status: 'inProgress' } }
    })
    peer.respond('turn/interrupt', () => {
      peer.emit('turn/completed', { threadId: 'thread-1', turn: { id: 't1', status: 'interrupted' } })
      return {}
    })
    const runner = new CodexRunner({ cwd: '/tmp', prompt: 'go', connectFn: peer.connectFn })
    void runner.start()
    await eventually(() => expect(runner.pendingApprovals).toHaveLength(1))

    expect(await interruptDenying(runner, DENIAL)).toBe(1)
    await eventually(() => expect(responses).toEqual([{ decision: 'cancel' }]))
    await eventually(() => expect(runner.status).toBe('idle'))
    const methods = () => peer.requests.map((request) => request.method)
    expect(methods().filter((method) => method === 'turn/interrupt')).toHaveLength(1)
    expect(methods().filter((method) => method === 'turn/start')).toHaveLength(1)

    runner.sendMessage('the reason')
    await eventually(() => expect(methods().filter((method) => method === 'turn/start')).toHaveLength(2))
  })
})
