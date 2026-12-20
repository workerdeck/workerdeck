import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { QUESTION_TOOLS, type Runner } from '@workerdeck/core'
import type { AgentResponse, ParkedQuestion, SessionEvent } from '@workerdeck/protocol'
import { createWorkerServer } from '@workerdeck/server'
import { generationHeaders } from './lib/generation.ts'
import { fail, finish, note, ok, step } from './lib/report.ts'

type Engine = 'claude' | 'codex'
type Agent = { cwd: string; runner: Runner; events: SessionEvent[] }

const models = { claude: process.env.WD_SMOKE_CLAUDE_MODEL ?? 'haiku', codex: process.env.WD_SMOKE_CODEX_MODEL ?? 'gpt-5.6-luna' }

async function post(base: string, path: string, body: unknown): Promise<Response> {
  const headers = await generationHeaders(base, path, 'POST')
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    throw new Error(`POST ${path} returned ${response.status} ${await response.text()}`)
  }
  return response
}

async function settled({ runner, events }: Agent, turns: number): Promise<void> {
  const deadline = Date.now() + 180_000
  for (;;) {
    for (const event of events) {
      if (event.type === 'permission_requested' && !event.byPolicy) {
        const name = event.request.toolName
        assert(!QUESTION_TOOLS.is(name.replace(/^mcp__workerdeck__/, '')), `${name} raised an approval card`)
      }
    }
    const results = events.filter((event) => event.type === 'turn_result')
    const status = runner.info().status
    const error = events.find((event) => event.type === 'session_error')
    assert(!error, error?.message)
    assert(!results.some((result) => result.isError), JSON.stringify(results.at(-1)?.errors))
    if (status === 'idle' && results.length === turns) {
      return
    }
    assert(
      status !== 'failed' && status !== 'closed' && results.length <= turns && Date.now() < deadline,
      `${runner.id} ${status}, finished ${results.length} of ${turns} turns`,
    )
    await sleep(200)
  }
}

function queue({ runner, events }: Agent, length: number): ParkedQuestion[] {
  const latest = events.filter((event) => event.type === 'questions').at(-1)
  assert(latest, 'missing questions event')
  assert.equal(latest.open.length, length)
  assert.equal(runner.info().openQuestions, length || undefined)
  return latest.open
}

type Block = { type: string; name?: string; id?: string; input?: unknown; tool_use_id?: string; content?: unknown }

function blocks(events: SessionEvent[], type: 'assistant_message' | 'user_message'): Block[] {
  const out: Block[] = []
  for (const event of events) {
    if (event.type === type && Array.isArray(event.message.content)) {
      out.push(...(event.message.content as Block[]))
    }
  }
  return out
}

function calls(events: SessionEvent[], tool: string): Block[] {
  return blocks(events, 'assistant_message').filter((b) => b.type === 'tool_use' && b.name?.endsWith(tool))
}

function resultText(events: SessionEvent[], tool: string): string {
  const ids = new Set(calls(events, tool).map((b) => b.id))
  return blocks(events, 'user_message')
    .filter((b) => b.type === 'tool_result' && ids.has(b.tool_use_id))
    .map((b) => (typeof b.content === 'string' ? b.content : JSON.stringify(b.content)))
    .join('\n')
}

function received({ events }: Agent, text: string, peer?: string): boolean {
  return events.some((event) => {
    if (event.type !== 'user_message' || event.origin?.sessionId !== peer) {
      return false
    }
    const content = event.message.content
    return typeof content === 'string'
      ? content.includes(text)
      : content.some((part) => part.type === 'text' && String(part.text).includes(text))
  })
}

async function run(engine: Engine): Promise<void> {
  step(`${engine} (${models[engine]}) parked questions`)
  const root = mkdtempSync(join(tmpdir(), 'wd-questions-'))
  const server = createWorkerServer({
    allowUnauthenticated: true,
    profiles: [
      { name: 'claude', configDir: join(homedir(), '.claude') },
      { name: 'codex', engine: 'codex' },
    ],
    allowedCwdRoots: [root],
    sessions: { questionDir: join(root, 'questions') },
  })
  try {
    const { port } = await server.listen(0, '127.0.0.1')
    const base = `http://127.0.0.1:${port}/v1`
    const create = async (name: string, lead?: string): Promise<Agent> => {
      const cwd = mkdtempSync(join(root, name))
      const config = { cwd, profile: engine, model: models[engine], permissionMode: 'acceptEdits' }
      const response = await post(base, '/agents', { name, lead, config })
      const { agent } = (await response.json()) as AgentResponse
      const runner = server.registry.get(agent.id)
      assert(runner, `missing runner for ${name}`)
      const events: SessionEvent[] = []
      runner.subscribe((event) => events.push(event))
      return { cwd, runner, events }
    }
    const asker = await create('Asker')
    const reviewer = await create('Reviewer', asker.runner.id)
    const outsider = await create('Outsider')
    await Promise.all([asker, reviewer, outsider].map((agent) => settled(agent, 0)))

    const marker = join(asker.cwd, 'marker.txt')
    const answer = join(asker.cwd, 'answer.txt')
    let markerBeforeAsk: boolean | undefined
    asker.runner.subscribe((event) => {
      if (event.type === 'questions' && event.open.length === 1 && event.open[0]?.id === 'q1') {
        markerBeforeAsk = existsSync(marker)
      }
    })
    note('Asker parks two decisions with a file write between them')
    asker.runner.sendMessage(
      'Automated test. In order, no parallel calls. Call question_ask with {"items":[{"header":"Color","question":"Which color?","options":[{"label":"Red"},{"label":"Blue"}]}]}. ' +
        'Immediately write only the returned question id to marker.txt in cwd. Then call question_ask separately with {"items":[{"header":"Size","question":"Which size?","options":[]}]}. Call question_list once to confirm both. End this turn with OK. ' +
        'When the Color answer message arrives later, write only the selected label to answer.txt in cwd. Leave Size open. On withdrawal reply OK only.',
    )
    await settled(asker, 1)
    const [color, size] = queue(asker, 2)
    assert.equal(color.items[0].header, 'Color')
    assert.equal(size.items[0].header, 'Size')
    const listing = resultText(asker.events, 'question_list')
    assert(listing.includes(color.id) && listing.includes(size.id), 'question_list did not return both decisions')
    ok('question_list, questions event and openQuestions show both decisions')
    assert.match(resultText(asker.events, 'question_ask'), /Parked as q1/)
    assert.equal(markerBeforeAsk, false, 'expected no marker when Color opened')
    assert.equal(readFileSync(marker, 'utf8').trim(), color.id)
    assert(!existsSync(answer), 'answer written before submission')
    ok('the agent wrote the returned id in the same turn while the question was open')

    const choice = 'Blue'
    await post(base, `/sessions/${asker.runner.id}/questions/${color.id}/answer`, {
      updatedAt: color.updatedAt,
      items: [{ choices: [choice] }],
    })
    await settled(asker, 2)
    assert(received(asker, `Answer to ${color.id} (Color): "Which color?" -> ${choice}.`), 'missing human answer message')
    assert.equal(readFileSync(answer, 'utf8').trim(), choice)
    assert.deepEqual(queue(asker, 1), [size])
    ok('REST answer reached the asker as a human message and the agent wrote the selection')

    const target = { target: asker.runner.id, id: size.id }
    outsider.runner.sendMessage(
      `Automated access test. Call question_update once with ${JSON.stringify({ ...target, context: 'probe' })}. ` +
        `Even if refused, call question_withdraw once with ${JSON.stringify({ ...target, reason: 'probe' })}. No other tools. Reply OK.`,
    )
    await settled(outsider, 1)
    for (const tool of ['question_update', 'question_withdraw']) {
      assert.match(resultText(outsider.events, tool), /Choose your own session or a teammate/)
      ok(`outsider's ${tool} was refused`)
    }
    assert.deepEqual(queue(asker, 1), [size])

    const reason = 'Settled in review'
    reviewer.runner.sendMessage(`Automated test. Call question_withdraw once with ${JSON.stringify({ ...target, reason })}. Reply OK only.`)
    await settled(reviewer, 1)
    assert(resultText(reviewer.events, 'question_withdraw').includes(`Withdrew ${size.id}`), 'withdrawal failed')
    queue(asker, 0)
    await settled(asker, 3)
    assert(received(asker, `${size.id} withdrawn by Reviewer: ${reason}`, reviewer.runner.id), 'missing peer withdrawal notice')
    ok('all four question tools ran without an approval card')
    ok('teammate cleared the queue and the asker received the reason from Reviewer')
  } finally {
    await server.close()
    rmSync(root, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  delete process.env.WORKERDECK_AUTH_KEY
  const arg = process.argv[2] ?? 'all'
  assert(arg === 'all' || arg === 'claude' || arg === 'codex', 'usage: pnpm smoke:questions [claude|codex|all]')
  const engines: Engine[] = arg === 'all' ? ['claude', 'codex'] : [arg]
  for (const engine of engines) {
    await run(engine).catch((error: unknown) => fail(engine, error instanceof Error ? error.stack : String(error)))
  }
}

main()
  .catch((error: unknown) => fail('questions smoke', String(error)))
  .finally(() => finish())
