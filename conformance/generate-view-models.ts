import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import * as protocol from '@workerdeck/protocol'
import type { SessionTask, ViewConfig, Watermark } from '@workerdeck/protocol'

import {
  applyEvent,
  hydrateShellOutput,
  hydrateShellRow,
  hydrateToolResult,
  initialTranscriptState,
  seedFromSessionInfo,
  type TranscriptState,
} from '../packages/react/src/lib/transcript.ts'
import { goalBudgetChange } from '../packages/protocol/src/goal.ts'
import { projectTranscript } from '../packages/react/src/lib/transcript-projection.ts'
import { permissionPromptModel } from '../packages/ui/src/lib/permission-prompt.ts'
import { shellProposalInput, shellRequestLines } from '../packages/ui/src/lib/shell-request.ts'
import { faceStateOf, faceSvg, type FaceSvgOptions } from '../packages/ui/src/lib/face-svg.ts'
import { groupSlot, originSlot, sessionTarget, type DragRow, type DragTarget, type SessionDragContext } from '../packages/ui/src/lib/row-drag.ts'
import { placeMember } from '../packages/ui/src/lib/team-drop.ts'
import { packAnswer } from '../packages/ui/src/lib/parked-questions.ts'
import { answerFor, EMPTY_SELECTION, toggleLabel, toggleOther, type Selection } from '../packages/ui/src/lib/question-answers.ts'
import { agentStatus } from '../packages/ui/src/lib/agent-status.ts'
import { liveCardStatus } from '../packages/ui/src/lib/live-card-status.ts'
import { agentHue, nameHue } from '../packages/ui/src/lib/identity-hue.ts'
import { humanProjectName } from '../packages/ui/src/lib/project-name.ts'
import { hasCompany, liveBarViewers, typingBarCh, typists, viewersLabel } from '../packages/ui/src/components/agent/presence-view.ts'
import { cardViewers } from '../packages/ui/src/lib/viewers.ts'
import { DraftTracker } from '../packages/ui/src/components/agent/draft-report.ts'

import { watchActivity, type LiveSource } from '../packages/ui/src/lib/live-watch.ts'
import { AGENT_PROMPT_PREVIEW_LINES, agentCreateRuntime, agentPromptLines, agentRunsUnsupervised } from '../packages/ui/src/lib/agent-create.ts'
import { agentSettingLabel, agentSettingValue, agentUpdateAlso } from '../packages/ui/src/lib/agent-update.ts'
import { caseEvents } from './corpus.ts'
import { VM_CORPUS } from './view-models.ts'

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'crates', 'core', 'tests', 'view-models')

type Fn = (...args: never[]) => unknown

function expandedStepsScript(initial: ViewConfig, ops: [string, string, protocol.FoldableStepKind][]) {
  let config = initial
  return ops.map(([hostId, id, kind]) => {
    config = protocol.toggleStepsExpanded(config, { hostId, info: { id } as protocol.SessionInfo }, kind)
    return { expandedSteps: config.expandedSteps, s1: protocol.expandedStepsOf(config, { hostId, info: { id: 's1' } as protocol.SessionInfo }) }
  })
}

function filterEngagement(config: ViewConfig) {
  return {
    hasFacetFilter: protocol.hasFacetFilter(config),
    facetFilterCount: protocol.facetFilterCount(config),
  }
}

function watermarkScript(initial: Record<string, Watermark>, ops: unknown[][]) {
  const writes: Record<string, Watermark>[] = []
  const marks = new protocol.Watermarks({ read: () => initial, write: (next) => writes.push(structuredClone(next)) })
  const results = ops.map(([op, host, session, seen, now]) => {
    const before = writes.length
    if (op === 'mark') {
      return marks.mark(host as string, session as string, seen as Parameters<protocol.Watermarks['mark']>[2], now as number)
    }
    marks.forget(host as string, session as string)
    return writes.length > before
  })
  return { results, writes, marks: marks.all() }
}

// One reducer story: replays a conformance case's events, seeds an attach snapshot, hydrates. The Rust side reads the
// same events from the conformance goldens, so a case name is all a call carries.
function transcriptScript(ops: unknown[][]) {
  let state: TranscriptState = initialTranscriptState
  for (const [op, a, b] of ops) {
    if (op === 'events') {
      state = caseEvents(a as string).reduce(applyEvent, state)
    } else if (op === 'effort') {
      state = applyEvent(state, { type: 'effort_changed', effort: a as string | null, seq: state.lastSeq + 1, ts: 1 } as protocol.SessionEvent)
    } else if (op === 'seed') {
      state = seedFromSessionInfo(state, a as protocol.SessionInfo)
    } else if (op === 'hydrateResult') {
      state = hydrateToolResult(state, a as string, b as string)
    } else if (op === 'hydrateShell') {
      state = hydrateShellRow(state, a as string, (b ?? undefined) as protocol.ShellInfo | undefined)
    } else {
      state = hydrateShellOutput(state, a as string, b as string)
    }
  }
  return projectTranscript(state)
}

// A question's selection through a run of taps: each step reports the selection and the answer it reads as.
function selectionScript(multiSelect: boolean, ops: [string, string?][]) {
  let selection: Selection = EMPTY_SELECTION
  return ops.map(([op, value]) => {
    if (op === 'label') {
      selection = toggleLabel(selection, value!, multiSelect)
    } else if (op === 'other') {
      selection = toggleOther(selection, multiSelect)
    } else {
      selection = { ...selection, other: value! }
    }
    return { selection, answer: answerFor(selection) }
  })
}

function taskScript(info: Parameters<typeof protocol.sessionTasks>[0]) {
  const tasks: SessionTask[] = protocol.sessionTasks(info)
  const summary = protocol.taskSummary(tasks)
  return {
    summary,
  }
}

type FaceNode = { tag: string; attrs: Record<string, unknown>; children: FaceNode[] }

const PATH_NUMBER = /-?(?:\d+\.?\d*|\.\d+)/g

// A path's `d` as absolute M, L, Q and Z segments, so both sides compare geometry, not spelling.
function absolutePath(d: string): unknown[][] {
  const out: unknown[][] = []
  let [x, y, sx, sy] = [0, 0, 0, 0]
  let control: [number, number] | undefined
  for (const [, op, body] of d.matchAll(/([MmLlHhVvQqTtZz])([^MmLlHhVvQqTtZz]*)/g)) {
    const n = (body!.match(PATH_NUMBER) ?? []).map(Number)
    const rel = op === op!.toLowerCase()
    const upper = op!.toUpperCase()
    if (upper === 'Z') {
      out.push(['Z'])
      ;[x, y] = [sx, sy]
      control = undefined
      continue
    }
    const step = { M: 2, L: 2, H: 1, V: 1, Q: 4, T: 2 }[upper]!
    for (let i = 0; i < n.length; i += step) {
      const a = n.slice(i, i + step)
      if (upper === 'H') {
        x = rel ? x + a[0]! : a[0]!
        out.push(['L', x, y])
        control = undefined
      } else if (upper === 'V') {
        y = rel ? y + a[0]! : a[0]!
        out.push(['L', x, y])
        control = undefined
      } else if (upper === 'Q') {
        const c: [number, number] = rel ? [x + a[0]!, y + a[1]!] : [a[0]!, a[1]!]
        ;[x, y] = rel ? [x + a[2]!, y + a[3]!] : [a[2]!, a[3]!]
        out.push(['Q', c[0], c[1], x, y])
        control = c
      } else if (upper === 'T') {
        const c: [number, number] = control ? [2 * x - control[0], 2 * y - control[1]] : [x, y]
        ;[x, y] = rel ? [x + a[0]!, y + a[1]!] : [a[0]!, a[1]!]
        out.push(['Q', c[0], c[1], x, y])
        control = c
      } else {
        ;[x, y] = rel ? [x + a[0]!, y + a[1]!] : [a[0]!, a[1]!]
        const move = upper === 'M' && i === 0
        out.push([move ? 'M' : 'L', x, y])
        if (move) {
          ;[sx, sy] = [x, y]
        }
        control = undefined
      }
    }
  }
  return out
}

function faceAttr(name: string, value: string): unknown {
  if (name === 'd') {
    return absolutePath(value)
  }
  if (name === 'style') {
    return Object.fromEntries(
      value.split(';').filter(Boolean).map((decl) => {
        const [key, raw] = decl.split(':') as [string, string]
        const shift = /^translateY\((.+)px\)$/.exec(raw)
        return shift ? ['translateY', Number(shift[1])] : [key, Number(raw.replace(/s$/, ''))]
      }),
    )
  }
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : value
}

// The face's SVG read back as a tree; the Rust renderer builds the same tree before lowering it to draw ops.
function faceTree(options: FaceSvgOptions): FaceNode {
  const root: FaceNode = { tag: '', attrs: {}, children: [] }
  const stack = [root]
  for (const [, close, tag, attrs, selfClose] of faceSvg(options).matchAll(/<(\/?)([a-zA-Z]+)((?:\s+[a-zA-Z:-]+="[^"]*")*)\s*(\/?)>/g)) {
    if (close) {
      stack.pop()
      continue
    }
    const node: FaceNode = {
      tag: tag!,
      attrs: Object.fromEntries([...attrs!.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)].map(([, k, v]) => [k!, faceAttr(k!, v!)])),
      children: [],
    }
    stack.at(-1)!.children.push(node)
    if (!selfClose) {
      stack.push(node)
    }
  }
  return root.children[0]!
}

// The drag context with `joinable` as a plain map, since a callback cannot be a golden's input.
function sessionTargetOf(rows: DragRow[], y: number, current: DragTarget, ctx: Omit<SessionDragContext, 'joinable'> & { joinable: Record<string, true | string> }) {
  return sessionTarget(rows, y, current, { ...ctx, joinable: (key) => ctx.joinable[key] })
}

function dragMember(id: string, order: number | null) {
  return { hostId: 'mac', info: { id, agent: { id, name: id, ...(order === null ? {} : { order }) } } } as unknown as protocol.SessionRow
}

// A team of members carrying these orders; the output names each renumbered sibling by its index.
function placeMemberOf(orders: (number | null)[], index: number) {
  const member = dragMember
  const others = orders.map((order, i) => member(`m${i}`, order))
  const move = placeMember(member('mover', null), member('lead', null), others, index)
  return { order: move.order, siblings: (move.siblings ?? []).map(({ row, order }) => ({ index: others.indexOf(row), order })) }
}

function identityColor(hue: number, theme: string, role: string) {
  const css = readFileSync(new URL('../packages/ui/src/styles/terminal.css', import.meta.url), 'utf8')
  const light = theme === 'light'
  const token = (name: string) => Number.parseFloat(css.split('--xp-' + name + ':')[light ? 2 : 1]!)
  let l = token('l')
  let c = token('c')
  if (role === 'band') {
    const mix = token('band-a') / 100
    l = token('band-l') * mix + (light ? 1 - mix : 0)
    c = Number(css.match(/var\(--xp-band-l\) ([\d.]+)/)![1]) * mix
  }
  const a = c * Math.cos(hue * Math.PI / 180)
  const b = c * Math.sin(hue * Math.PI / 180)
  const x = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const y = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const z = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const alpha = Math.round(255 * (role === 'faceWash' ? token('face-a') : 1))
  return [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ].reduce((argb, v) => {
    const channel = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055
    return argb * 256 + Math.round(255 * Math.min(1, Math.max(0, channel)))
  }, alpha)
}

const FNS: Record<string, Fn> = {
  ...(protocol as unknown as Record<string, Fn>),
  agentStatus,
  liveCardStatus,
  activityScript: (events: protocol.SessionEvent[]) => {
    let activity: protocol.SessionActivity | undefined
    return events.map((event) => (activity = protocol.foldActivity(activity, event)))
  },
  agentHue,
  nameHue,
  identityColor,
  humanProjectName,
  hasCompany,
  liveBarViewers,
  typists,
  viewersLabel,
  typingBarCh,
  cardViewers,
  pictureType: (bytes: number[]) => protocol.personPictureType(new Uint8Array(bytes)) ?? null,
  draftScript: (steps: ([string, boolean, boolean] | ['dispose'])[]) => {
    const tracker = new DraftTracker()
    const reports: number[] = []
    const report = (length: number) => reports.push(length)
    return steps.map((step) => {
      const before = reports.length
      if (step[0] === 'dispose' && step.length === 1) {
        tracker.dispose()
      } else {
        const [text, shellMode, reporting] = step as [string, boolean, boolean]
        tracker.update(text, shellMode, reporting ? report : undefined)
      }
      return reports.slice(before)
    })
  },
  cardChips: (session: protocol.SessionInfo) => [session.worktree?.primary ? null : session.worktree?.name, !!session.agent?.temporary],
  meshScript: (local: protocol.SessionRow[], hosts: protocol.MeshHost[], reports: Record<string, protocol.MeshReport>) => {
    const rows = protocol.meshListRows(local, hosts, reports)
    const groups = protocol.groupRows(rows, protocol.DEFAULT_VIEW_CONFIG)
    const teams = groups.flatMap(group => group.rows.map(lead => protocol.teamView(lead, protocol.DEFAULT_VIEW_CONFIG, undefined)))
    return { rows, groups, teams }
  },
  watchActivityScript: (session: protocol.SessionInfo, events: protocol.SessionEvent[]) => {
    let send: (event: protocol.SessionEvent) => void = () => {}
    let activity: protocol.SessionActivity | null = null
    const source: LiveSource = {
      everConnected: true,
      on(kind, listener) {
        if (kind === 'event') {
          send = listener as (event: protocol.SessionEvent) => void
        }
        return () => {}
      },
    }
    watchActivity(source, session, next => { activity = next })
    return events.map(event => {
      send(event)
      return agentStatus(session, { activity })
    })
  },
  agentPromptScript: (request: protocol.PermissionRequest) => {
    const model = permissionPromptModel(request)
    if (model.agent) {
      const agent = model.agent
      return {
        model,
        runtime: agentCreateRuntime(agent),
        lines: agentPromptLines(agent.prompt),
        previewLines: AGENT_PROMPT_PREVIEW_LINES,
        unsupervised: agentRunsUnsupervised(agent.permissionMode),
      }
    }
    if (model.agentUpdate) {
      const agent = model.agentUpdate
      return {
        model,
        also: agentUpdateAlso(agent),
        changes: agent.changes.map(c => [
          agentSettingLabel(c.setting),
          agentSettingValue(c.setting, c.before),
          agentSettingValue(c.setting, c.after),
          c.setting === 'permissionMode' && agentRunsUnsupervised(c.after as protocol.PermissionMode),
        ]),
      }
    }
    return null
  },
  sessionTargetOf,
  placeMemberOf,
  groupSlot,
  originSlot: (rows: DragRow[], key: string) => originSlot(rows, key) ?? null,
  filterEngagement,
  watermarkScript,
  taskScript,
  transcriptScript,
  permissionPromptModel,
  shellRequestLines,
  shellProposalInput: (proposed: string, command: string, stdin: string) => shellProposalInput(proposed, command, stdin) ?? null,
  packAnswer,
  selectionScript,
  faceTree,
  faceStateOf,
  expandedStepsScript,
  goalBudgetChangeOf: (field: string, shown: number | null) => {
    const change = goalBudgetChange(field, shown ?? undefined)
    return change === undefined ? 'untouched' : change
  },
  defaultPricing: () => protocol.DEFAULT_PRICING,
  pricingAge: (now: number, asOf?: string) => ({ days: protocol.pricingAgeDays(now, asOf), note: protocol.pricingAgeNote(now, asOf) ?? null }),
}

function render(fn: string, calls: unknown[][]): string {
  const run = FNS[fn]
  if (typeof run !== 'function') {
    throw new Error(`no view-model function ${fn}`)
  }
  const output = calls.map((args) => run(...(args as never[])) ?? null)
  return `${JSON.stringify({ input: { fn, calls }, output }, null, 2)}\n`
}

const check = process.argv.includes('--check')
const wanted = new Map(VM_CORPUS.map((entry) => [`${entry.module}.${entry.name}.json`, render(entry.fn, entry.calls)]))
const existing = existsSync(OUT) ? readdirSync(OUT).filter((file) => file.endsWith('.json')) : []
const stale = [...wanted]
  .filter(([file, body]) => !existsSync(join(OUT, file)) || readFileSync(join(OUT, file), 'utf8') !== body)
  .map(([file]) => file)
const orphans = existing.filter((file) => !wanted.has(file))

if (check) {
  if (stale.length > 0 || orphans.length > 0) {
    process.stderr.write(`View-model goldens are stale: ${[...stale, ...orphans].join(', ')}\nRun \`pnpm fixtures:vm\` and commit the result.\n`)
    process.exit(1)
  }
  process.stdout.write(`${VM_CORPUS.length} view-model cases up to date\n`)
} else {
  mkdirSync(OUT, { recursive: true })
  for (const file of orphans) {
    rmSync(join(OUT, file))
  }
  for (const file of stale) {
    writeFileSync(join(OUT, file), wanted.get(file)!)
  }
  process.stdout.write(`${VM_CORPUS.length} view-model cases, ${stale.length} files written, ${orphans.length} removed\n`)
}
