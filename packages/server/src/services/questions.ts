import { QUESTION_TOOLS, type QuestionDirectory, type QuestionRequest, type Runner } from '@workerdeck/core'
import { qualifyAgent, sameTeam, type AgentLabel, type MessageAuthor, type ParkedQuestion, type SessionInfo } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail } from '../lib/http.ts'
import { refuseJobInput } from '../lib/permissions.ts'
import { scopeMatches } from '../lib/scope.ts'
import { meshTargetTeammates, type MeshSender } from '../mesh/policy.ts'
import { restored } from '../routes/session-upgrade.ts'
import { answerWaiting } from './answer-waiting.ts'
import { CUT_IN_PROGRESS } from './lifecycle-locks.ts'
import { attribute } from './people.ts'
import { QuestionStore, answerMessage, openQuestion, readAnswer, resolveQuestion, type QuestionQueue } from './question-store.ts'

const UNREACHABLE = 'Choose your own session or a teammate by name or session id.'

export class QuestionService implements QuestionDirectory {
  #ctx: () => ServerContext
  #store: QuestionStore
  #report: (error: unknown) => void

  constructor(ctx: () => ServerContext, dir: string | undefined, report: (error: unknown) => void) {
    this.#ctx = ctx
    this.#store = new QuestionStore(dir)
    this.#report = report
  }

  delete(id: string): void {
    this.#store.delete(id)
  }

  async reconcile(): Promise<void> {
    const ctx = this.#ctx()
    for (const { id, runtime } of await ctx.records.list()) {
      if (!runtime) {
        continue
      }
      const count = this.#store.get(id).open.length
      if (runtime.info.openQuestions !== (count || undefined)) {
        await this.#setCount(id, count)
      }
    }
  }

  async #setCount(id: string, count: number): Promise<void> {
    const ctx = this.#ctx()
    await ctx.parking.flush(id)
    await ctx.records.transact(id, (current) => {
      const runtime = current?.runtime
      if (!current || !runtime || ctx.registry.get(id) || runtime.info.openQuestions === (count || undefined)) {
        return undefined
      }
      const info = { ...runtime.info }
      if (count) {
        info.openQuestions = count
      } else {
        delete info.openQuestions
      }
      return { ...current, runtime: { ...runtime, info } }
    })
  }

  watch(runner: Runner): () => void {
    const { id } = runner
    const seed = () => {
      try {
        const queue = this.#store.get(id)
        if (queue.next > 1 || (runner.info().engine === 'provider' && runner.info().lastSeq > 0)) {
          runner.setQuestions?.(queue.open)
        }
      } catch (error) {
        this.#report(error)
      }
    }
    const scheduleNotices = () => {
      if (this.#store.hasNotices(id)) {
        void this.#ctx()
          .locks.run([id], async () => {
            if (this.#ctx().registry.get(id) === runner) {
              this.#deliverNotices(id)
            }
          })
          .catch(this.#report)
      }
    }
    seed()
    if (runner.info().status === 'idle') {
      scheduleNotices()
    }
    return runner.subscribe((event) => {
      if (event.type === 'conversation_reset') {
        queueMicrotask(() => {
          if (this.#ctx().registry.get(id) === runner) {
            seed()
          }
        })
      }
      if (event.type === 'status_changed' && event.status === 'idle') {
        scheduleNotices()
      }
    }, runner.info().lastSeq)
  }

  #deliverNotices(id: string): void {
    const ctx = this.#ctx()
    const runner = ctx.registry.get(id)
    if (!runner || ctx.locks.gated(id) || refuseJobInput(runner.info(), ctx.options.disableBypassPermissions)) {
      return
    }
    const queue = this.#store.get(id)
    if (!queue.notices.length) {
      return
    }
    for (const { text, by } of queue.notices) {
      runner.sendMessage(text, undefined, { origin: { kind: 'peer', ...by } })
    }
    this.#store.save(id, { ...queue, notices: [] })
  }

  async answer(id: string, qid: string, input: unknown, guard: () => void | Promise<void>, person?: MessageAuthor): Promise<void> {
    const ctx = this.#ctx()
    readAnswer(openQuestion(this.#store.get(id), qid), input)
    const info = await this.#info(id)
    const locked = refuseJobInput(info, ctx.options.disableBypassPermissions)
    if (locked) {
      fail(409, locked)
    }
    const runner = await ctx.parking.ensureLive(id)
    if (!runner) {
      fail(409, 'The session could not be woken.')
    }
    await restored(runner)
    await ctx.locks.run([id], async () => {
      await guard()
      const refusal = refuseJobInput(runner.info(), ctx.options.disableBypassPermissions)
      if (refusal) {
        fail(409, refusal)
      }
      const queue = this.#store.get(id)
      const question = openQuestion(queue, qid)
      const items = readAnswer(question, input)
      const text = answerMessage(question, items)
      const options = person ? await attribute(ctx.records, id, person, text) : undefined
      if (ctx.locks.gated(id) || ctx.registry.get(id) !== runner) {
        fail(409, CUT_IN_PROGRESS)
      }
      const next = resolveQuestion(queue, { ...question, state: 'answered', answer: { items, at: Date.now() } })
      this.#store.save(id, next)
      try {
        runner.sendMessage(text, undefined, options)
      } catch (error) {
        this.#store.save(id, queue)
        throw error
      }
      runner.setQuestions?.(next.open)
      answerWaiting(runner)
    })
  }

  async perform(from: string, request: QuestionRequest): Promise<string> {
    const ctx = this.#ctx()
    const caller = ctx.registry.get(from)
    if (!caller || ctx.agents.tombstone(from) || ctx.locks.gated(from)) {
      throw new Error(UNREACHABLE)
    }
    const target = request.kind === 'ask' ? undefined : request.target
    const wanted = target?.toLowerCase()
    const me = ctx.agents.decorate(caller.info())
    const self = !wanted || wanted === from.toLowerCase() || wanted === me.agent?.name.toLowerCase()
    const member =
      !self &&
      me.agent &&
      ctx.agents
        .list()
        .find(
          (agent) =>
            (agent.id.toLowerCase() === wanted || agent.name.toLowerCase() === wanted) &&
            sameTeam(me.agent, { ...agent, leads: ctx.agents.hasMembers(agent.id) ? true : undefined }),
        )
    if (!self && !member) {
      return this.#remote(caller, request, wanted!)
    }
    const id = member ? member.id : from
    return ctx.locks.run([from, id], async () => {
      const info = await this.#info(id)
      const current = ctx.agents.decorate(caller.info())
      if (
        ctx.registry.get(from) !== caller ||
        ctx.locks.gated(from) ||
        ctx.agents.tombstone(from) ||
        (!self && (!sameTeam(current.agent, info.agent) || !scopeMatches(current.scope, info.scope)))
      ) {
        throw new Error(UNREACHABLE)
      }
      return this.#apply(id, request, { sessionId: from, name: current.agent?.name ?? current.title ?? from })
    })
  }

  async #info(id: string): Promise<SessionInfo> {
    const ctx = this.#ctx()
    const info = ctx.registry.get(id)?.info() ?? (await ctx.parking.get(id))?.info
    if (!info || ctx.agents.tombstone(id) || ctx.locks.gated(id)) {
      throw new Error(UNREACHABLE)
    }
    return ctx.agents.decorate(info)
  }

  async #remote(caller: Runner, request: QuestionRequest, wanted: string): Promise<string> {
    const ctx = this.#ctx()
    const mesh = ctx.mesh
    if (!mesh || caller.info().scope !== undefined || request.kind === 'ask') {
      throw new Error(UNREACHABLE)
    }
    const gateways = await mesh.rows()
    const me = ctx.agents.decorate(caller.info()).agent
    if (!me || ctx.registry.get(caller.id) !== caller || ctx.locks.gated(caller.id)) {
      throw new Error(UNREACHABLE)
    }
    const matches = gateways.flatMap(({ gatewayId, rows }) =>
      rows.flatMap(({ session, agent }) => {
        if (!agent || !sameTeam(qualifyAgent(me, mesh.identity.gatewayId), qualifyAgent(agent, gatewayId))) {
          return []
        }
        return [`${gatewayId}:${session.id}`, agent.name].some((value) => value.toLowerCase() === wanted)
          ? [{ gatewayId, id: session.id }]
          : []
      }),
    )
    if (matches.length !== 1) {
      throw new Error(UNREACHABLE)
    }
    const { gatewayId, id } = matches[0]!
    const by: MeshSender = { sessionId: caller.id, agentId: me.id, name: me.name, lead: me.lead }
    const result = await mesh.request<unknown>(gatewayId, 'question', { target: id, by, request })
    if (typeof result !== 'string') {
      throw new Error('The gateway did not return a question result.')
    }
    return result
  }

  async meshChange(asker: string, id: string, by: MeshSender, raw: Record<string, unknown>, valid: () => boolean): Promise<string> {
    const ctx = this.#ctx()
    const name = `question_${raw.kind}`
    if (!QUESTION_TOOLS.is(name) || name === 'question_ask' || by.sessionId !== by.agentId) {
      throw new Error(UNREACHABLE)
    }
    const directory: QuestionDirectory = {
      perform: async (_from, request) =>
        ctx.locks.run([id], async () => {
          const info = await this.#info(id)
          const agent = ctx.agents.get(id)
          if (!valid() || info.scope !== undefined || !agent || !meshTargetTeammates(agent, asker, by, (key) => ctx.agents.get(key))) {
            throw new Error(UNREACHABLE)
          }
          return this.#apply(id, request, { sessionId: `${asker}:${by.sessionId}`, name: by.name ?? by.sessionId })
        }),
    }
    const result = await QUESTION_TOOLS.run(directory, by.sessionId, name, raw)
    if (result.isError) {
      throw new Error(result.text)
    }
    return result.text
  }

  async #apply(id: string, request: QuestionRequest, by: AgentLabel): Promise<string> {
    const queue = this.#store.get(id)
    if (request.kind === 'list') {
      return JSON.stringify({ open: queue.open, resolved: queue.resolved })
    }
    const now = Date.now()
    if (request.kind === 'ask') {
      const question: ParkedQuestion = {
        id: `q${queue.next}`,
        items: request.items,
        context: request.context,
        askedBy: by,
        askedAt: now,
        updatedAt: now,
        state: 'open',
      }
      await this.#publish(id, { ...queue, next: queue.next + 1, open: [...queue.open, question] })
      return `Parked as ${question.id}. Keep working; the answer arrives as a message.`
    }
    const closed = request.kind === 'withdraw' ? queue.resolved.find((entry) => entry.id === request.id) : undefined
    if (closed) {
      return `${closed.id} is already ${closed.state}; nothing to withdraw.`
    }
    const question = openQuestion(queue, request.id)
    const teammate = by.sessionId !== id
    if (request.kind === 'update') {
      const edited = {
        ...question,
        items: request.items ?? question.items,
        context: request.context ?? question.context,
        updatedAt: Math.max(now, question.updatedAt + 1),
        updatedBy: teammate ? by : undefined,
      }
      await this.#publish(id, { ...queue, open: queue.open.map((entry) => (entry === question ? edited : entry)) })
      return `Updated ${question.id}.`
    }
    const next = resolveQuestion(queue, { ...question, state: 'withdrawn', withdrawn: { reason: request.reason, by, at: now } })
    if (teammate) {
      next.notices = [...next.notices, { text: `${question.id} withdrawn by ${by.name}: ${request.reason}`, by }]
    }
    await this.#publish(id, next)
    if (teammate) {
      this.#deliverNotices(id)
    }
    return `Withdrew ${question.id}.`
  }

  async #publish(id: string, queue: QuestionQueue): Promise<void> {
    const ctx = this.#ctx()
    this.#store.save(id, queue)
    const runner = ctx.registry.get(id)
    if (runner) {
      runner.setQuestions?.(queue.open)
    } else {
      await this.#setCount(id, queue.open.length)
    }
  }
}
