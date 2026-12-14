// pnpm smoke:lead-agents [claude|codex|all]   - costs a few short turns per engine.
//
// `agent_create` and `agent_done` against real engines. Spawns its OWN gateway and never touches a running instance.
// Per engine: a lead in bypassPermissions still gets a card from the tool itself; the smoke allows it; the temporary
// member calls agent_done, the lead receives the handoff, and the member retires keeping it. Then a declined create.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import type { AgentInfo, PermissionMode, PermissionRequest, RetiredAgentInfo, ServerFrame } from '@workerdeck/protocol'
import { conversationOf, generationHeaders } from './lib/generation.ts'
import { fail, finish, note, ok, step } from './lib/report.ts'

type Engine = 'claude' | 'codex'

type Decision = { behavior: 'allow' | 'deny'; updatedInput?: Record<string, unknown> }

type Turn = { text: string; cards: PermissionRequest[]; policy: string[]; raw: string; done: boolean }

const arg = process.argv[2] ?? 'all'
const engines: readonly Engine[] = arg === 'all' ? ['claude', 'codex'] : [arg === 'codex' ? 'codex' : 'claude']

const PORT = 8794
const base = `http://127.0.0.1:${PORT}/v1`

const root = mkdtempSync(join(tmpdir(), 'wd-lead-agents-'))
const stateDir = join(root, 'state')
const workDir = join(root, 'work')
const configPath = join(root, 'gateway.config.mjs')
mkdirSync(workDir, { recursive: true })

let child: ChildProcess | undefined

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const stamp = await generationHeaders(base, path, init?.method)
  const res = await fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...stamp, ...init?.headers } })
  if (!res.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${path} → ${res.status} ${await res.text()}`)
  }
  return (await res.json()) as T
}

async function startGateway(): Promise<void> {
  writeFileSync(
    configPath,
    `export default {\n  profiles: [\n    { name: 'claude', configDir: \`\${process.env.HOME}/.claude\` },\n` +
      `    { name: 'codex', engine: 'codex' },\n  ],\n  allowedCwdRoots: [${JSON.stringify(root)}],\n}\n`,
  )
  child = spawn(
    process.execPath,
    [
      '--conditions=@workerdeck/source',
      '--import',
      '@swc-node/register/esm-register',
      'packages/cli/src/cli.ts',
      '--config',
      configPath,
      '--port',
      String(PORT),
      '--host',
      '127.0.0.1',
      '--state-dir',
      stateDir,
      '--no-web',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WORKERDECK_AUTH_KEY: undefined } },
  )
  child.stderr?.on('data', (d) => {
    const text = String(d).trim()
    if (text && process.env.WD_SMOKE_DEBUG) {
      console.log(`    \u001b[2m[gateway] ${text}\u001b[0m`)
    }
  })
  const deadline = Date.now() + 120_000
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error('gateway did not come up within 120s')
    }
    try {
      if ((await fetch(`${base}/sessions`)).ok) {
        return
      }
    } catch {}
    await sleep(200)
  }
}

async function stopGateway(): Promise<void> {
  if (!child) {
    return
  }
  const dead = new Promise<void>((r) => child!.once('exit', () => r()))
  child.kill('SIGINT')
  await Promise.race([dead, sleep(10_000)])
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
  }
  child = undefined
}

function bare(name: string): string {
  return name.replace(/^mcp__workerdeck__/, '')
}

async function lead(engine: Engine, mode: PermissionMode): Promise<string> {
  const created = await api<{ agent: AgentInfo }>('/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: `SmokeLead-${engine}`,
      config: { cwd: workDir, profile: engine, permissionMode: mode, ...(engine === 'claude' ? { model: 'sonnet' } : {}) },
    }),
  })
  return created.agent.id
}

async function agents(): Promise<AgentInfo[]> {
  return (await api<{ agents: AgentInfo[] }>('/agents')).agents
}

async function retired(): Promise<RetiredAgentInfo[]> {
  return (await api<{ retired: RetiredAgentInfo[] }>('/agents?retired=1')).retired
}

async function turn(id: string, prompt: string, decide: (request: PermissionRequest) => Decision): Promise<Turn> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/v1/sessions/${id}/ws?afterSeq=0`)
  const conversation = conversationOf(ws)
  let generation = 0
  let live = false
  const result: Turn = { text: '', cards: [], policy: [], raw: '', done: false }
  const settled = new Promise<void>((resolveTurn) => {
    const timer = setTimeout(resolveTurn, 240_000)
    ws.on('message', (data) => {
      result.raw += String(data)
      const frame = JSON.parse(String(data)) as ServerFrame
      if (frame.type !== 'event' || !live) {
        return
      }
      const event = frame.event
      if (event.type === 'permission_requested') {
        if (event.byPolicy) {
          result.policy.push(bare(event.request.toolName))
          return
        }
        result.cards.push(event.request)
        const decision = decide(event.request)
        ws.send(
          JSON.stringify({
            type: 'permission_decision',
            requestId: event.request.id,
            generation,
            ...decision,
            ...(decision.behavior === 'deny' ? { message: 'declined by the smoke' } : {}),
          }),
        )
        return
      }
      if (event.type === 'assistant_message' && Array.isArray(event.message.content)) {
        for (const part of event.message.content) {
          if (part.type === 'text') {
            result.text += part.text
          }
        }
      }
      if (event.type === 'turn_result') {
        result.done = true
        clearTimeout(timer)
        resolveTurn()
      }
    })
  })
  await new Promise<void>((r, j) => {
    ws.once('open', () => r())
    ws.once('error', j)
  })
  generation = await conversation
  await sleep(1_500)
  live = true
  ws.send(JSON.stringify({ type: 'user_message', text: prompt, generation }))
  await settled
  ws.close()
  if (process.env.WD_SMOKE_DEBUG) {
    note(`cards ${result.cards.map((c) => bare(c.toolName)).join(', ') || 'none'}; text ${JSON.stringify(result.text.slice(0, 200))}`)
  }
  return result
}

async function temporaryRoundTrip(engine: Engine, id: string): Promise<void> {
  step(`${engine}: a lead in bypassPermissions creates a temporary member behind a card; it reports and retires`)
  const name = `SmokeTemp-${engine}`
  const run = await turn(
    id,
    'This is an automated test of agent_create. Call agent_create exactly once with name "' +
      name +
      '", temporary ' +
      'true, and prompt "This is an automated test. Do nothing else: call agent_done once with summary ' +
      '`smoke handoff ok` and open [`nothing`], then end your turn." Do not set any other field. Then reply ' +
      'with one line saying whether it was created.',
    (request) => ({ behavior: bare(request.toolName) === 'agent_create' ? 'allow' : 'deny' }),
  )
  const card = run.cards.find((c) => bare(c.toolName) === 'agent_create')
  if (card && card.input.name === name && card.input.temporary === true && card.input.engine === engine && card.input.cwd === workDir) {
    ok('the create raised its own card with the resolved proposal', JSON.stringify(card.input).slice(0, 240))
  } else {
    fail(
      'the create raised its own card with the resolved proposal',
      `cards: ${JSON.stringify(run.cards.map((c) => c.input)).slice(0, 300)}`,
    )
  }
  if (run.policy.includes('agent_create')) {
    fail('the engine never resolved the create by policy', 'a policy card for agent_create was recorded')
  }
  const member = (await agents()).find((agent) => agent.name === name)
  const gone = (await retired()).find((agent) => agent.name === name)
  const created = member ?? gone
  if (created && (member?.lead === id || gone !== undefined)) {
    ok("the member exists in the lead's team", `${created.id}`)
  } else {
    fail("the member exists in the lead's team", JSON.stringify((await agents()).map((a) => a.name)))
    return
  }
  const deadline = Date.now() + 240_000
  let row: RetiredAgentInfo | undefined
  while (Date.now() < deadline) {
    row = (await retired()).find((agent) => agent.id === created.id)
    if (row) {
      break
    }
    await sleep(2_000)
  }
  if (row?.temporary === true && row.handoff?.summary.includes('smoke handoff ok')) {
    ok('the member called agent_done, retired, and kept its handoff', JSON.stringify(row.handoff))
  } else {
    fail('the member called agent_done, retired, and kept its handoff', JSON.stringify(row ?? 'still not retired'))
  }
  const log = await turnLog(id)
  if (log.includes(`${name} is done.`)) {
    ok('the lead received the handoff as a message')
  } else {
    fail('the lead received the handoff as a message', "not in the lead's log")
  }
}

async function declined(engine: Engine, id: string): Promise<void> {
  step(`${engine}: a declined create makes nothing`)
  const name = `SmokeDenied-${engine}`
  const run = await turn(
    id,
    'This is an automated test of agent_create. Call agent_create exactly once with name "' +
      name +
      '" and prompt ' +
      '"say hi". If the person does not create it, do not retry: reply with one line saying so.',
    () => ({ behavior: 'deny' }),
  )
  if (run.cards.some((c) => bare(c.toolName) === 'agent_create')) {
    ok('the create raised a card')
  } else {
    fail('the create raised a card', 'no card')
  }
  if (!(await agents()).some((agent) => agent.name === name)) {
    ok('a declined create made no agent')
  } else {
    fail('a declined create made no agent', 'the agent exists')
  }
  if (run.done) {
    ok('the turn still finished')
  } else {
    fail('the turn still finished', 'no turn_result')
  }
}

// A fresh attach replays the whole log.
async function turnLog(id: string): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/v1/sessions/${id}/ws?afterSeq=0`)
  let raw = ''
  ws.on('message', (data) => {
    raw += String(data)
  })
  await new Promise<void>((r, j) => {
    ws.once('open', () => r())
    ws.once('error', j)
  })
  await sleep(2_000)
  ws.close()
  return raw
}

async function main(): Promise<void> {
  try {
    await startGateway()
    for (const engine of engines) {
      const id = await lead(engine, 'bypassPermissions')
      note(`lead ${id}`)
      await temporaryRoundTrip(engine, id)
      await declined(engine, id)
    }
  } finally {
    await stopGateway()
    rmSync(root, { recursive: true, force: true })
  }
}

main()
  .catch((error: unknown) => {
    fail('the smoke ran to the end', error instanceof Error ? error.message : String(error))
  })
  .finally(() => finish())
