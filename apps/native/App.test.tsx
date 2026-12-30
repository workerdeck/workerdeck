import { expect, open, test, type StubRequest, type StubResponse } from 'nsh/test'

async function gallery() {
  const app = await open('./App.tsx')
  await app.press('id:more >> nth=1')
  await app.press('Gallery')
  await app.waitFor('WorkerDeck, protocol 1')
  return app
}

const lead = {
  id: 's1',
  status: 'idle',
  cwd: '/work/app',
  createdAt: 1000,
  lastSeq: 4,
  pendingPermissionCount: 0,
  agent: { id: 'L', name: 'WD-Lead', leads: true },
}

// A grip lifts its row after a 250 ms rest: a drag that means to move one rests first.
const HELD = { hold: 300 }

test('no gateway: the empty state adds one, and its agents show', async () => {
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.waitFor('No gateways')
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
  expect(app.shows('No gateways')).toBe(false)
})

test('context fills span whole rows for named and plain sessions from twenty percent', async () => {
  const usage = (percentage: number) => ({ totalTokens: percentage, maxTokens: 100, percentage })
  const sessions = [
    { ...lead, contextUsage: usage(20) },
    { ...lead, id: 's2', agent: undefined, title: 'Plain', contextUsage: usage(30) },
    { ...lead, id: 's3', agent: undefined, title: 'Full', engineAsleep: true, contextUsage: usage(105) },
    { ...lead, id: 'member', agent: { id: 'M', name: 'Member', lead: 'L' }, contextUsage: usage(49.99) },
    { ...lead, id: 's4', agent: undefined, title: 'Low', contextUsage: usage(19.99) },
  ]
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await withGateway(app)
  await app.waitFor('Low')
  expect(app.count('id:context-neutral')).toBe(1)
  expect(app.count('id:context-amber')).toBe(1)
  expect(app.count('id:context-coral')).toBe(1)
  const row = app.layout('label:Full, 100% context, Asleep')!
  const full = app.layout('id:context-coral')!
  expect([full.x, full.y, full.width, full.height]).toEqual([row.x, row.y, row.width, row.height])
  const leadFill = app.layout('id:context-neutral')!
  expect(leadFill.x).toBe(row.x)
  expect(Math.abs(leadFill.width - row.width / 5) < 1).toBe(true)
  await app.press('label:Show the whole team')
  await app.waitFor('Member')
  expect(app.count('id:context-amber')).toBe(2)
  const memberRow = app.layout('label:Member, 49% context, Idle')!
  const fills = [app.layout('id:context-amber >> nth=0')!, app.layout('id:context-amber >> nth=1')!]
  const member = fills.find((fill) => fill.y === memberRow.y)!
  expect([member.x, member.height]).toEqual([memberRow.x, memberRow.height])
  expect(Math.abs(member.width - row.width * 0.49) < 1).toBe(true)
})

test('auto-compact tracks start at the row edge and show usage below twenty percent', async () => {
  const sessions = [
    { ...lead, contextUsage: { totalTokens: 10, maxTokens: 100, percentage: 10, autoCompactAt: 75 } },
    { ...lead, id: 'near', agent: undefined, title: 'Near', contextUsage: { totalTokens: 60, maxTokens: 100, percentage: 60, autoCompactAt: 75 } },
  ]
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await withGateway(app)
  await app.waitFor('Near')
  expect(app.count('id:context-track')).toBe(2)
  const row = app.layout('label:Near, 60% context, Idle')!
  const tracks = [app.layout('id:context-track >> nth=0')!, app.layout('id:context-track >> nth=1')!]
  const track = tracks.find((item) => item.y === row.y)!
  expect([track.x, track.height]).toEqual([row.x, row.height])
  expect(Math.abs(track.width - row.width * 0.75) < 1).toBe(true)
  expect(Math.abs(app.layout('id:context-neutral')!.width - row.width * 0.1) < 1).toBe(true)
  expect(Math.abs(app.layout('id:context-amber')!.width - row.width * 0.6) < 1).toBe(true)
})

test('a sleeping plain row redraws its amber fill as context grows', async () => {
  let percentage = 31
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': () => ({
        body: {
          sessions: [
            lead,
            { ...lead, id: 'labelled', agent: undefined, title: 'Notes', engineAsleep: true, statusLabel: { text: 'Drafting', setAt: 1000 } },
            { ...lead, id: 'nap', agent: undefined, title: 'Draft', engineAsleep: true, contextUsage: { percentage, totalTokens: percentage, maxTokens: 100 } },
          ],
        },
      }),
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await withGateway(app)
  await app.waitFor('text:Asleep')
  expect(app.shows('label:Notes, Asleep · Drafting')).toBe(true)
  const width = () => app.layout('id:context-amber')!.width
  const before = width()
  percentage = 49
  await app.waitUntil(() => width() > before, { timeout: 8000 })
  expect(Math.abs(width() - (before * 49) / 31) < 2).toBe(true)
})

test('a card opens its session: the composer, and the connection while the socket is down', async () => {
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.press('WD-Lead')
  await app.waitFor('label:Message')
  await app.waitFor('Gateway unreachable')
  expect(app.enabled('id:composer-attach')).toBe(false)
  expect(app.enabled('id:composer-send')).toBe(false)
  await app.type('label:Message', 'hi')
  expect(app.enabled('id:composer-send')).toBe(true)
  await app.press('role:button[Retry]')
  await app.press('role:button[Back]')
  await app.waitFor('WD-Lead')
})

test('the session header lists its More menu, which opens the info and context sheets', async () => {
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.press('WD-Lead')
  await app.waitFor('label:Message')
  await app.press(`id:session-more >> nth=${app.count('id:session-more') - 1}`)
  await app.waitFor('New conversation')
  await app.waitFor('Delete agent')
  await app.press('Session info')
  await app.waitFor('text:http://localhost:9999')
  await app.press('role:button[Close]')
  await app.press(`id:session-more >> nth=${app.count('id:session-more') - 1}`)
  await app.press('Context')
  await app.waitFor('No reading yet')
})

test('folds, filters and read marks are kept in the app storage, and a relaunch starts from them', async () => {
  const network = {
    'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
    'GET http://localhost:9999/v1/meta': { body: {} },
  }
  const app = await open('./App.tsx', { network })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.press('label:App, unfolded')
  await app.waitUntil(() => (app.storage()['sessions.config'] ?? '').includes('collapsedGroups'))
  const config = JSON.parse(app.storage()['sessions.config']!) as { collapsedGroups: string[] }
  expect(config.collapsedGroups.length).toBe(1)
  await app.press('label:App, folded')
  await app.press('WD-Lead')
  await app.waitUntil(() => (app.storage()['sessions.marks'] ?? '{}') !== '{}')
  const again = await open('./App.tsx', { network, storage: { 'sessions.config': JSON.stringify({ ...config, search: 'zzz' }) } })
  await again.waitUntil(() => !again.storage()['sessions.config']!.includes('zzz'))
  expect(again.storage()['sessions.config']).toContain('collapsedGroups')
})

test('a pasted pairing link fills the address and the key the gateway is asked with', async () => {
  const seen: string[] = []
  const answer = (request: StubRequest) => {
    seen.push(request.headers.authorization ?? '')
    return { body: { sessions: [lead] } }
  }
  const app = await open('./App.tsx', {
    network: { 'GET https://mac.example.ts.net/v1/sessions': answer, 'GET https://mac.example.ts.net/v1/meta': { body: {} } },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'https://mac.example.ts.net/#pair=abcdef123456abcdef')
  await app.waitUntil(() => app.value('label:Auth key') === 'abcdef123456abcdef')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
  expect(seen[0]).toBe('Bearer abcdef123456abcdef')
  await app.press('id:more >> nth=1')
  await app.press('Gateways')
  await app.waitFor('text:https://mac.example.ts.net')
})

test('adding a gateway at a saved address updates that one instead of adding another', async () => {
  const app = await open('./App.tsx', { network: { 'GET https://mac.example.ts.net/v1/sessions': { body: { sessions: [lead] } }, 'GET https://mac.example.ts.net/v1/meta': { body: {} } } })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'https://mac.example.ts.net/#pair=abcdef123456abcdef')
  await app.type('label:Name', 'Studio')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
  await app.press('id:more >> nth=1')
  await app.press('Gateways')
  await app.press('role:button[Add gateway] >> nth=1')
  await app.type('label:Address', 'https://mac.example.ts.net/#pair=fedcba654321fedcba')
  await app.press('role:button[Save]')
  await app.waitFor('text:Studio')
  expect(app.count('text:Studio')).toBe(1)
  expect(app.count('text:https://mac.example.ts.net')).toBe(1)
})

test('a gateway that fails shows a banner, and the editor removes it', async () => {
  const app = await open('./App.tsx', { network: { 'GET http://localhost:9999/v1/sessions': { status: 500, body: 'boom' } } })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.type('label:Name', 'Studio')
  await app.press('role:button[Save]')
  await app.waitFor('Studio does not answer')
  await app.waitFor('No agents')
  await app.press('id:more >> nth=1')
  await app.press('Gateways')
  await app.press('Studio')
  app.onDialog(() => 'Remove')
  await app.press('role:button[Remove gateway]')
  await app.waitFor('No gateways')
})

test('a public plain-http address is refused', async () => {
  const app = await open('./App.tsx')
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://example.com')
  await app.press('role:button[Save]')
  await app.waitFor('Use https for a gateway outside your LAN or tailnet: plain http would send the auth key in the clear')
  expect(app.shows('No gateways')).toBe(false)
})

test('the editor opens the pairing scanner and comes back from it', async () => {
  const app = await open('./App.tsx')
  await app.press('role:button[Add gateway]')
  await app.press('role:button[Scan pairing code]')
  await app.waitFor('Point the camera at the QR code from `workerdeck pair-link` or the VS Code remote access page.')
  await app.press('role:button[Back]')
  await app.waitFor('Paste pairing link')
})

test('the app links the Rust core', async () => {
  await gallery()
})

test('a menu item reaches its handler, a submenu opens in place', async () => {
  const app = await gallery()
  await app.press('role:button[Agent actions]')
  await app.press('Rename…')
  await app.waitFor('Rename')
  await app.press('role:button[Agent actions]')
  await app.press('Move to')
  await app.press('silkweave')
  await app.waitFor('Move to silkweave')
})

test('a destructive alert answers by its action', async () => {
  const app = await gallery()
  app.onDialog(() => 'Remove')
  await app.press('role:button[Alert]')
  await app.waitFor('Removed')
  app.onDialog(() => 'Cancel')
  await app.press('role:button[Alert]')
  await app.waitFor('Kept')
})

test('the sheet and the dialog open and close', async () => {
  const app = await gallery()
  await app.press('role:button[Sheet]')
  await app.waitFor('Conversations')
  await app.press('role:button[Close]')
  await app.waitUntil(() => !app.shows('Conversations'))
  await app.press('role:button[Dialog]')
  await app.waitFor('New project')
  await app.press('id:dialog-cancel')
  await app.waitUntil(() => !app.shows('New project'))
})

test('a field shows its error after a submit, and the select changes its value', async () => {
  const app = await gallery()
  expect(app.shows('Enter a name.')).toBe(false)
  await app.type('label:Name', 'x')
  await app.clear('label:Name')
  await app.keyboard.press('Enter')
  await app.waitFor('Enter a name.')
  await app.press('label:Engine')
  await app.press('Codex')
  await app.waitFor('Codex')
})

test('a loading button and a disabled one take no presses', async () => {
  const app = await gallery()
  expect(app.enabled('role:button[Sending]')).toBe(false)
  expect(app.enabled('role:button[Disabled]')).toBe(false)
  expect(app.enabled('role:button[Create]')).toBe(true)
})

test('an approval: Deny opens the reason, Allow and Stop reach the session', async () => {
  const calls: string[] = []
  const app = await open('./App.tsx', {
    modules: {
      'wd-core': {
        'Session.approve': (_handle: number, id: string) => void calls.push(`approve ${id}`),
        'Session.deny': (_handle: number, id: string, message: string | null, interrupt: boolean) =>
          void calls.push(`deny ${id} ${message} ${interrupt}`),
      },
    },
  })
  await app.press('id:more >> nth=1')
  await app.press('Gallery')
  await app.waitFor('pnpm --filter @workerdeck/web run build')
  await app.waitFor('+1 waiting')
  await app.press('id:prompt-deny')
  await app.type('id:prompt-reason', 'use turbo')
  await app.submit('id:prompt-reason')
  await app.press('id:prompt-allow')
  await app.press('id:prompt-stop')
  expect(calls).toEqual(['deny shell use turbo false', 'approve shell', 'deny shell use turbo true'])
})

test('a question fits its content, grows for Other and keeps the draft on a downward swipe', async () => {
  const app = await gallery()
  await app.press('id:sample-question')
  await app.waitFor('id:prompt-header')
  const top = () => app.layout('id:prompt-header')!.y
  const before = top()
  const footer = app.layout('id:prompt-next')!.y
  expect(app.layout('id:prompt-chat')!.y).toBe(footer)
  await app.press('id:prompt-other')
  await app.waitFor('id:prompt-text')
  expect(top()).toBeLessThan(before)
  expect(app.layout('id:prompt-next')!.y).toBe(footer)
  await app.type('id:prompt-text', 'Keep this answer')
  await app.drag('id:prompt-header', { x: 0, y: 200 })
  await app.waitFor('id:prompt-header', { state: 'gone' })
  expect(app.shows('label:? 1 question')).toBe(true)
  expect(app.layout('id:prompt-open')!.height).toBe(44)
  await app.press('id:prompt-open')
  await app.press('id:prompt-review')
  await app.waitFor('Keep this answer')
})

test('a question: one step each, a multi-select, then the review submits every answer', async () => {
  let sent: unknown = null
  const app = await open('./App.tsx', {
    modules: { 'wd-core': { 'Session.answer': (_handle: number, _id: string, answers: unknown) => void (sent = answers) } },
  })
  await app.press('id:more >> nth=1')
  await app.press('Gallery')
  await app.press('id:sample-question')
  await app.waitFor('Which order for the next steps?')
  await app.press('Prompts first')
  await app.waitFor('Where should it be checked?')
  await app.press('iPhone')
  await app.press('Android emulator')
  await app.press('id:prompt-next')
  await app.waitFor('Review your answers')
  await app.waitFor('iPhone, Android emulator')
  await app.press('id:prompt-submit')
  expect(sent).toEqual([
    { labels: ['Prompts first'], other: '', otherActive: false },
    { labels: ['iPhone', 'Android emulator'], other: '', otherActive: false },
  ])
})

test('the session opens a blocking question first and offers parked questions when it clears', async () => {
  const app = await open('./test/PromptBar.tsx', { platform: 'ios' })
  await app.waitFor('Blocking question')
  await app.press('id:prompt-minimize')
  await app.waitFor('id:prompt-header', { state: 'gone' })
  expect(app.shows('label:? 2 questions')).toBe(true)
  expect(app.shows('id:parked-open')).toBe(false)
  const bar = app.layout('id:live-bar')!
  const button = app.layout('id:prompt-open')!
  expect(Math.abs(bar.y + bar.height / 2 - button.y - button.height / 2)).toBeLessThan(1)
  await app.press('id:prompt-open')
  await app.waitFor('Blocking question')
  await app.press('id:prompt-minimize')
  await app.waitFor('id:prompt-header', { state: 'gone' })
  await app.press('id:clear-blocking')
  await app.waitFor('id:parked-open')
  expect(app.shows('id:prompt-open')).toBe(false)
  expect(app.shows('label:? 1 question')).toBe(true)
  await app.press('id:parked-open')
  await app.waitFor('Parked question')
})

test('a parked question scrolls on a short screen without moving the footer', async () => {
  const app = await open('./test/Parked.tsx', { platform: 'ios', height: 320, width: 375 })
  expect(app.shows('label:? 2 questions')).toBe(true)
  await app.press('id:parked-open')
  await app.waitFor('Parked q1, 1 of 1')
  const footer = () => app.layout('id:prompt-skip')!
  const before = footer()
  expect(before.y + before.height).toBeLessThan(321)
  expect(app.layout('id:prompt-header')!.y).toBeGreaterThan(0)
  await app.scroll('id:prompt', 150)
  expect(footer().y).toBe(before.y)
  await app.press('id:prompt-skip')
  await app.waitFor('Skipped')
})

test('parked answers carry the displayed version, notes and explicit skips, with a readable conflict', async () => {
  let sent: unknown
  const app = await open('./App.tsx', {
    modules: {
      'wd-core': {
        'Session.answerQuestion': async (...args: unknown[]) => {
          sent = args
          throw new Error('The question was edited. Review it again before answering.')
        },
      },
    },
  })
  await app.press('id:more >> nth=1')
  await app.press('Gallery')
  await app.press('id:parked-open')
  await app.waitFor('Plan the release')
  await app.press('Prompts first')
  await app.type('id:prompt-note', 'please')
  await app.press('id:prompt-minimize')
  await app.waitFor('id:prompt-header', { state: 'gone' })
  await app.press('id:parked-open')
  await app.press('id:prompt-next')
  await app.press('id:prompt-back')
  await app.press('id:prompt-next')
  await app.press('id:prompt-skip')
  await app.waitFor('Skipped')
  await app.press('id:prompt-submit')
  await app.waitFor('The question was edited. Review it again before answering.')
  expect(sent).toEqual([
    0,
    'q1',
    1234,
    [
      { choices: ['Prompts first'], text: 'please', skipped: false },
      { choices: [], text: '', skipped: true },
    ],
  ])
})

test('a parked draft and a late conflict stay with their own pack', async () => {
  const app = await open('./test/Parked.tsx', { clock: {} })
  await app.press('id:parked-open')
  await app.press('Prompts')
  await app.press('id:prompt-next')
  await app.press('id:prompt-submit')
  await app.press('q2')
  await app.waitFor('Pack q2')
  await app.wait(1100)
  await app.waitFor('What comes first?')
  expect(app.count('Review the edited question')).toBe(0)
  await app.press('q1')
  await app.waitFor('Review the edited question')
  await app.waitFor('Review your answers')
  await app.waitFor('Prompts')
})

test('the model and mode sheet: a pick reaches the session and closes it, a greyed mode takes no press', async () => {
  const calls: string[] = []
  const app = await open('./App.tsx', {
    modules: {
      'wd-core': {
        'Session.setModel': (_handle: number, model: string | null) => void calls.push(`model ${model}`),
        'Session.setEffort': (_handle: number, effort: string | null) => void calls.push(`effort ${effort}`),
        'Session.setMode': (_handle: number, mode: string) => void calls.push(`mode ${mode}`),
      },
    },
  })
  await app.press('id:more >> nth=1')
  await app.press('Gallery')
  await app.press('id:pickers')
  await app.waitFor('More models')
  expect(app.enabled('id:mode-bypassPermissions')).toBe(false)
  await app.press('id:model-claude-haiku-5-5')
  await app.press('id:pickers')
  await app.press('id:effort-default')
  await app.press('id:pickers')
  await app.press('id:mode-default')
  expect(calls).toEqual(['model claude-haiku-5-5', 'effort null', 'mode default'])
})

test('the goal sheet: a replaced goal opens prefilled, a refusal shows under the field, a save closes it', async () => {
  const calls: string[] = []
  const app = await open('./App.tsx', {
    modules: {
      'wd-core': {
        'Session.setGoal': async (_handle: number, text: string, budget: string) => {
          calls.push(`${text} | ${budget}`)
          if (calls.length === 1) {
            throw new Error('The token budget must be at least 1000')
          }
        },
      },
    },
  })
  await app.press('id:more >> nth=1')
  await app.press('Gallery')
  await app.press('id:sample-goal')
  await app.waitUntil(() => app.value('id:goal-text') === 'All tests in packages/core pass')
  expect(app.value('id:goal-budget')).toBe('50000')
  await app.type('id:goal-budget', '12k')
  await app.press('id:goal-save')
  await app.waitFor('The token budget must be at least 1000')
  await app.press('id:goal-save')
  await app.waitUntil(() => !app.shows('id:goal-save'))
  expect(calls).toEqual(['All tests in packages/core pass | 5000012', 'All tests in packages/core pass | 5000012'])
})

test('the MCP servers sheet: a row opens its facts, an action answers the list and its refusal', async () => {
  const server = (status: string) => ({
    name: 'linear',
    status,
    tint: status === 'connected' ? 'connected' : 'failed',
    tools: status === 'connected' ? '3 tools' : null,
    facts: [{ label: 'Transport', value: 'http', alert: false }],
    actions: ['reconnect', 'disable'],
  })
  const calls: string[] = []
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
    modules: {
      'wd-core': {
        'Session.mcpServers': async () => ({ supported: true, sections: [{ title: 'Project', servers: [server('connected')] }], error: null }),
        'Session.mcpAction': async (_handle: number, name: string, action: string) => {
          calls.push(`${action} ${name}`)
          return { supported: true, sections: [{ title: 'Project', servers: [server('failed')] }], error: 'Could not connect to linear' }
        },
      },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.press('WD-Lead')
  await app.waitFor('label:Message')
  await app.press(`id:session-more >> nth=${app.count('id:session-more') - 1}`)
  await app.press('MCP servers')
  await app.waitFor('3 tools')
  await app.press('id:mcp-linear')
  await app.waitFor('Transport')
  await app.press('id:mcp-reconnect')
  await app.waitFor('Could not connect to linear')
  expect(calls).toEqual(['reconnect linear'])
})

test('New project: browse to a folder, name it, and the gateway is asked to register it', async () => {
  let created: unknown = null
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'GET http://localhost:9999/v1/fs/roots': { body: { roots: [{ path: '/work', name: 'work' }], canWrite: false } },
      'GET http://localhost:9999/v1/fs/list?path=%2Fwork': {
        body: { path: '/work', entries: [{ name: 'shop', path: '/work/shop', type: 'dir' }, { name: 'notes.md', path: '/work/notes.md', type: 'file' }] },
      },
      'GET http://localhost:9999/v1/fs/list?path=%2Fwork%2Fshop': { body: { path: '/work/shop', entries: [] } },
      'POST http://localhost:9999/v1/projects': (request: StubRequest) => {
        created = JSON.parse(request.body ?? 'null')
        return { body: { project: { root: '/work/shop', name: 'Shop' } } }
      },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
  await app.press('id:new-project')
  await app.press('id:project-browse')
  await app.press('id:folder-work')
  await app.waitFor('shop')
  expect(app.shows('notes.md')).toBe(false)
  await app.press('id:folder-shop')
  await app.waitFor('No folders in here.')
  await app.press('id:folder-choose')
  await app.waitUntil(() => app.value('id:project-folder') === '/work/shop')
  await app.type('id:project-name', 'Shop')
  await app.press('id:project-create')
  await app.waitFor('WD-Lead')
  expect(created).toEqual({ dir: '/work/shop', name: 'Shop' })
})

test('a project heading adds an agent: the form takes a name and a mode, and the gateway is asked for it', async () => {
  let created: Record<string, unknown> | null = null
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'GET http://localhost:9999/v1/profiles': { body: { profiles: [{ name: 'default', engine: 'claude' }] } },
      'POST http://localhost:9999/v1/agents': (request: StubRequest) => {
        created = JSON.parse(request.body ?? 'null')
        return { body: { session: { ...lead, id: 's2', agent: { id: 'R', name: 'Reviewer' } } } }
      },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
  await app.press('id:heading-add')
  await app.waitFor('In App')
  expect(app.enabled('id:agent-create')).toBe(false)
  await app.type('id:agent-name', 'Reviewer')
  await app.press('id:agent-create')
  await app.waitFor('WD-Lead')
  expect(created).toMatchObject({ name: 'Reviewer', config: { cwd: '/work/app' } })
})

test('cards carry worktree and temp chips, an approval says so in place of its chips, and a fold keeps it', async () => {
  const builder = {
    ...lead,
    id: 's2',
    agent: { id: 'B', name: 'Opus-Builder', temporary: true },
    worktree: { root: '/work/app-list', main: '/work/app', name: 'app-list', primary: false, branch: 'list' },
  }
  const waiting = { ...lead, id: 's3', status: 'running', pendingPermissionCount: 1, agent: { id: 'W', name: 'Sonnet-Waiter' } }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead, builder, waiting] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Opus-Builder')
  expect(app.shows('id:chip-worktree')).toBe(true)
  expect(app.shows('id:chip-temp')).toBe(true)
  await app.waitFor('Waiting for approval')
  expect(app.shows('Approval')).toBe(false)
  await app.press('label:App, unfolded')
  await app.waitFor('label:App, folded')
  expect(app.shows('Opus-Builder')).toBe(false)
  expect(app.shows('Sonnet-Waiter')).toBe(true)
})

test('a project moves by its grip: every project folds to its heading, the other makes room at once, and the drop keeps the order and unfolds them', async () => {
  const shop = { ...lead, id: 's7', cwd: '/work/shop', agent: { id: 'S', name: 'Shop-Lead', leads: true } }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead, shop] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Shop-Lead')
  const order = () => ['App', 'Shop'].sort((a, b) => app.layout(`id:grip-${a}`)!.y - app.layout(`id:grip-${b}`)!.y)
  const [upper, lower] = order()
  await app.dragAndHold(`id:grip-${upper}`, { x: 0, y: app.layout(`id:grip-${lower}`)!.y - app.layout(`id:grip-${upper}`)!.y + 130 }, HELD)
  await app.waitFor('id:project-lifted')
  await app.waitUntil(() => order()[0] === lower)
  expect(app.shows('WD-Lead')).toBe(false)
  expect(app.shows('Shop-Lead')).toBe(false)
  expect(app.storage()['sessions.config'] ?? '').not.toContain('groupOrder')
  await app.drop()
  await app.waitUntil(() => (app.storage()['sessions.config'] ?? '').includes('groupOrder'))
  await app.waitFor('WD-Lead')
  expect(app.shows('Shop-Lead')).toBe(true)
  expect(app.shows('id:project-lifted')).toBe(false)
  expect(order()).toEqual([lower, upper])
})

test('a held grip folds the projects and moves none, a project short of its neighbour keeps its place, and a drag past the last project lands last', async () => {
  const second = { ...lead, id: 's2', agent: { id: 'B', name: 'App-Builder' } }
  const shop = { ...lead, id: 's7', cwd: '/work/shop', agent: { id: 'S', name: 'Shop-Lead', leads: true } }
  const zoo = { ...lead, id: 's8', cwd: '/work/zoo', agent: { id: 'Z', name: 'Zoo-Lead', leads: true } }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead, second, shop, zoo] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Zoo-Lead')
  const order = () => ['App', 'Shop', 'Zoo'].sort((a, b) => app.layout(`id:grip-${a}`)!.y - app.layout(`id:grip-${b}`)!.y)
  const [first, middle] = order()
  await app.dragAndHold(`id:grip-${middle}`, { x: 0, y: 0 }, HELD)
  await app.waitFor('id:project-lifted')
  await app.wait(400)
  expect(app.shows('WD-Lead')).toBe(false)
  expect(order()[1]).toBe(middle)
  await app.drop()
  await app.waitFor('WD-Lead')
  expect(order()[1]).toBe(middle)
  await app.dragAndHold(`id:grip-${middle}`, { x: 0, y: 20 }, HELD)
  await app.wait(500)
  expect(order()[1]).toBe(middle)
  await app.drop()
  await app.wait(200)
  expect(app.storage()['sessions.config'] ?? '').not.toContain('groupOrder')
  await app.dragAndHold(`id:grip-${first}`, { x: 0, y: 500 }, HELD)
  await app.waitUntil(() => order()[2] === first)
  await app.drop()
  await app.waitUntil(() => (app.storage()['sessions.config'] ?? '').includes('groupOrder'))
  expect(order()[2]).toBe(first)
})

test('the grip holds the list still under any drag, while a drag on the rest of the row scrolls it', async () => {
  const project = (n: number) => ({ ...lead, id: `p${n}`, cwd: `/work/p${n}`, agent: { id: `P${n}`, name: `Lead-${n}`, leads: true } })
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: Array.from({ length: 14 }, (_, n) => project(n)) } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Lead-0')
  const tops = Array.from({ length: 14 }, (_, n) => [n, app.layout(`id:grip-P${n}`)?.y ?? Infinity] as const).sort((a, b) => a[1] - b[1])
  const [third] = tops[2]!
  const [fourth] = tops[3]!
  const at = () => app.layout(`id:grip-P${fourth}`)!.y
  const rest = at()
  await app.drag(`id:grip-P${third}`, { x: 80, y: -20 })
  await app.wait(400)
  expect(at()).toBe(rest)
  await app.drag(`id:grip-P${third}`, { x: 0, y: -20 }, { hold: 0 })
  await app.wait(400)
  expect(at()).toBe(rest)
  await app.dragAndHold(`id:grip-P${third}`, { x: 0, y: 60 })
  await app.wait(400)
  expect([app.shows('id:project-lifted'), at()]).toEqual([false, rest])
  await app.drop()
  expect(app.storage()['sessions.config'] ?? '').not.toContain('groupOrder')
  await app.drag(`label:P${third}, unfolded`, { x: 0, y: -100 })
  await app.wait(200)
  expect(at()).toBeLessThan(rest - 50)
})

test('a grip held still in a scrolled list moves nothing, and a project carried to the foot of the list lands last', async () => {
  const project = (n: number) => ({ ...lead, id: `p${n}`, cwd: `/work/p${n}`, agent: { id: `P${n}`, name: `Lead-${n}`, leads: true } })
  const many = Array.from({ length: 14 }, (_, n) => project(n))
  const long = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: many } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await long.press('role:button[Add gateway]')
  await long.type('label:Address', 'http://localhost:9999')
  await long.press('role:button[Save]')
  await long.waitFor('Lead-0')
  const tops = many.map((_, n) => [n, long.layout(`id:grip-P${n}`)?.y ?? Infinity] as const).sort((a, b) => a[1] - b[1])
  const [second, top] = tops[1]!
  const list = long.layout('id:sessions')!
  await long.scroll('id:sessions', top - list.y - 20)
  await long.dragAndHold(`id:grip-P${second}`, { x: 0, y: 0 }, HELD)
  await long.waitFor('id:project-lifted')
  await long.wait(400)
  await long.drop()
  await long.wait(200)
  expect(long.storage()['sessions.config'] ?? '').not.toContain('groupOrder')

  const crew = Array.from({ length: 8 }, (_, n) => ({ ...lead, id: `c${n}`, agent: { id: `C${n}`, name: `Crew-${n}` } }))
  const few = [...crew, ...Array.from({ length: 4 }, (_, n) => project(n))]
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: few } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Lead-0')
  const names = ['App', 'P0', 'P1', 'P2', 'P3']
  const placed = () => {
    const config = JSON.parse(app.storage()['sessions.config'] ?? '{}') as { groupOrder?: string[] }
    return config.groupOrder ?? []
  }
  const shown = names.filter((name) => app.layout(`id:grip-${name}`))
  const grabbed = shown.sort((a, b) => app.layout(`id:grip-${a}`)!.y - app.layout(`id:grip-${b}`)!.y)[0]!
  const frame = app.layout('id:sessions')!
  const down = frame.y + frame.height - 20 - app.layout(`id:grip-${grabbed}`)!.y
  await app.dragAndHold(`id:grip-${grabbed}`, { x: 0, y: Math.max(40, down) }, HELD)
  await app.wait(800)
  await app.drop()
  await app.waitUntil(() => placed().length > 0)
  expect(placed().at(-1)).toContain(grabbed === 'App' ? '/work/app' : `/work/${grabbed.toLowerCase()}`)
})

test('a project dropped at the end lands there with the Archived section open: the section is out while it is lifted and back after', async () => {
  const shop = { ...lead, id: 's7', cwd: '/work/shop', agent: { id: 'S', name: 'Shop-Lead', leads: true } }
  const old = Array.from({ length: 12 }, (_, n) => ({ ...lead, id: `z${n}`, cwd: `/work/z${n}`, projectArchived: true, agent: { id: `Z${n}`, name: `Old-${n}` } }))
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead, shop, ...old] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Shop-Lead')
  await app.press('id:archived-section')
  await app.press('text:Z0')
  await app.waitFor('Old-0')
  const order = () => ['App', 'Shop'].sort((a, b) => app.layout(`id:grip-${a}`)!.y - app.layout(`id:grip-${b}`)!.y)
  const [upper, lower] = order()
  await app.dragAndHold(`id:grip-${upper}`, { x: 0, y: app.layout(`id:grip-${lower}`)!.y - app.layout(`id:grip-${upper}`)!.y + 130 }, HELD)
  await app.waitUntil(() => order()[0] === lower)
  expect(app.shows('Old-0')).toBe(false)
  await app.drop()
  await app.waitUntil(() => (app.storage()['sessions.config'] ?? '').includes('groupOrder'))
  await app.waitFor('Old-0')
  expect(app.shows('id:project-lifted')).toBe(false)
  expect(order()).toEqual([lower, upper])
})

test('a quick project drag lands where the finger let go, and one brought back to its place saves nothing', async () => {
  const shop = { ...lead, id: 's7', cwd: '/work/shop', agent: { id: 'S', name: 'Shop-Lead', leads: true } }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead, shop] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Shop-Lead')
  const order = () => ['App', 'Shop'].sort((a, b) => app.layout(`id:grip-${a}`)!.y - app.layout(`id:grip-${b}`)!.y)
  const [upper, lower] = order()
  const grip = app.layout(`id:grip-${upper}`)!
  const there = { x: 10, y: grip.height / 2 + 130 }
  await app.touch([{ id: 1, actions: [{ type: 'down', target: `id:grip-${upper}` }, { type: 'pause', duration: 300 }, { type: 'move', position: there }, { type: 'move', position: { x: 10, y: grip.height / 2 } }, { type: 'up' }] }])
  await app.waitFor('WD-Lead')
  await app.wait(300)
  expect(app.storage()['sessions.config'] ?? '').not.toContain('groupOrder')
  expect(order()).toEqual([upper, lower])
  await app.touch([{ id: 1, actions: [{ type: 'down', target: `id:grip-${upper}` }, { type: 'pause', duration: 300 }, { type: 'move', position: there }, { type: 'up' }] }])
  await app.waitUntil(() => (app.storage()['sessions.config'] ?? '').includes('groupOrder'))
  await app.waitFor('WD-Lead')
  expect(order()).toEqual([lower, upper])
})

type Answer = (agent: string) => StubResponse

function lead0(id: string) {
  return { ...lead, id: `m${id}` }
}

async function team(extra: object[] = [], answer: Answer = () => ({ body: {} }), mesh: Record<string, StubResponse> = {}) {
  const member = (id: string, order: number) => ({ ...lead, id: `m${id}`, agent: { id, name: `Member-${id}`, lead: 'L', order } })
  const solo = { ...lead, id: 's9', agent: { id: 'S', name: 'Solo' } }
  const patches: [string, unknown][] = []
  const patch = (request: StubRequest) => {
    const agent = request.url.split('/').pop()!
    patches.push([agent, JSON.parse(request.body ?? '{}')])
    return answer(agent)
  }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead, member('A', 0), member('B', 1), member('C', 2), solo, ...extra] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'PATCH http://localhost:9999/v1/agents/*': patch,
      ...mesh,
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Solo')
  const said: string[] = []
  app.onDialog((dialog) => (said.push(`${dialog.title}: ${dialog.message}`), 'OK'))
  return { app, patches, said }
}

// Lifts `name` by its grip and holds its top edge under the middle of `onto`, where the cards rest once its own
// place has closed: the stop that makes it the first member of that card.
async function carry(app: Awaited<ReturnType<typeof team>>['app'], name: string, onto: string) {
  const to = app.layout(onto)!
  const held = app.layout(`id:move-${name}`)!
  const closed = held.y < to.y ? held.height : 0
  await app.dragAndHold(`id:move-${name}`, { x: 0, y: to.y + to.height / 2 + 16 - closed - held.y }, HELD)
}

function above(app: Awaited<ReturnType<typeof team>>['app'], upper: string, lower: string) {
  return app.layout(`id:move-${upper}`)!.y < app.layout(`id:move-${lower}`)!.y
}

test('a member moves by its grip: held still it asks for nothing, dragged within its team the others make room and are renumbered at the drop', async () => {
  const { app, patches } = await team()
  expect(app.shows('id:move-WD-Lead')).toBe(false)
  await app.press('label:Show the whole team')
  await app.waitFor('Member-C')
  await app.dragAndHold('id:move-Member-A', { x: 0, y: 70 })
  await app.wait(400)
  expect([app.shows('id:card-lifted'), above(app, 'Member-A', 'Member-B')]).toEqual([false, true])
  await app.drop()
  await app.dragAndHold('id:move-Member-A', { x: 0, y: 0 }, HELD)
  await app.waitFor('id:card-lifted')
  await app.wait(300)
  expect(above(app, 'Member-A', 'Member-B')).toBe(true)
  await app.drop()
  await app.wait(300)
  expect(app.shows('id:card-lifted')).toBe(false)
  expect(patches).toEqual([])
  const down = app.layout('id:move-Member-C')!.y - app.layout('id:move-Member-A')!.y - 10
  await app.dragAndHold('id:move-Member-A', { x: 0, y: down }, HELD)
  await app.waitUntil(() => above(app, 'Member-C', 'Member-A'))
  expect(app.shows('id:card-lifted-member')).toBe(true)
  expect(above(app, 'Member-B', 'Member-C')).toBe(true)
  await app.drop()
  await app.waitUntil(() => patches.length === 3)
  expect(patches).toEqual([
    ['A', { lead: 'L', order: 2 }],
    ['B', { order: 0 }],
    ['C', { order: 1 }],
  ])
})

test('a member dragged out of its team leaves it', async () => {
  const { app, patches } = await team()
  await app.press('label:Show the whole team')
  await app.waitFor('Member-C')
  const last = app.layout('id:move-Member-C')!
  const held = app.layout('id:move-Member-B')!
  await app.dragAndHold('id:move-Member-B', { x: 0, y: last.y + last.height + 60 - (held.y + held.height / 2) }, HELD)
  await app.waitFor('id:card-lifted-out')
  await app.drop()
  await app.waitUntil(() => patches.length === 1)
  expect(patches).toEqual([['B', { lead: null }]])
})

test("a team's rail runs from its lead through the members shown, keeps the lifted member's gap and lets go of a member that leaves", async () => {
  const { app } = await team()
  expect(app.shows('id:rail-WD-Lead')).toBe(false)
  await app.press('label:Show the whole team')
  await app.waitFor('Member-C')
  for (const name of ['WD-Lead', 'Member-A', 'Member-B', 'Member-C']) {
    expect(app.count(`id:rail-${name}`)).toBe(1)
  }
  expect(app.shows('id:rail-Solo')).toBe(false)
  const rail = app.layout('id:rail-Member-C')!
  const grip = app.layout('id:move-Member-C')!
  expect([rail.x - grip.x, rail.width, rail.height]).toEqual([32, 16, grip.height])
  const stem = app.layout('id:rail-WD-Lead')!
  const down = app.layout('id:rail-WD-Lead-down')!
  const faceBottom = stem.y + (stem.height - 1) / 2 + 20
  expect([stem.height, down.y, down.y + down.height]).toEqual([65, faceBottom, stem.y + stem.height - 1])
  const through = app.layout('id:rail-Member-A-down')!
  expect([through.y - app.layout('id:rail-Member-A')!.y, through.height]).toEqual([grip.height / 2, grip.height / 2])
  await app.dragAndHold('id:move-Member-B', { x: 0, y: 0 }, HELD)
  await app.waitFor('id:card-lifted')
  expect(app.count('id:rail-Member-B')).toBe(1)
  await app.drop()
  await app.wait(300)
  const last = app.layout('id:move-Member-C')!
  const held = app.layout('id:move-Member-B')!
  await app.dragAndHold('id:move-Member-B', { x: 0, y: last.y + last.height + 60 - (held.y + held.height / 2) }, HELD)
  await app.waitFor('id:card-lifted-out')
  await app.waitUntil(() => !app.shows('id:rail-Member-B'))
  expect(app.shows('id:rail-Member-C')).toBe(true)
  await app.drop()
})

test('a card lifted in a list scrolled to its end keeps every row still: the Archived section leaves its room behind', async () => {
  const crew = Array.from({ length: 10 }, (_, n) => ({ ...lead, id: `c${n}`, agent: { id: `C${n}`, name: `Crew-${n}` } }))
  const old = { ...lead, id: 'z1', cwd: '/work/old', projectArchived: true, pendingPermissionCount: 1, agent: { id: 'Z', name: 'Old-Hand' } }
  const { app, patches } = await team([...crew, old])
  await app.waitFor('id:archived-section')
  await app.scroll('id:sessions', 5000)
  await app.wait(200)
  const list = app.layout('id:sessions')!
  const seen = () =>
    crew
      .map((c) => [c.agent.name, app.layout(`id:move-${c.agent.name}`)?.y ?? Infinity] as const)
      .filter(([, y]) => y > list.y && y < list.y + list.height - 64)
      .sort((a, b) => a[1] - b[1])
  const before = seen()
  expect(before.length).toBeGreaterThan(1)
  expect(app.shows('Old-Hand')).toBe(true)
  await app.dragAndHold(`id:move-${before.at(-1)![0]}`, { x: 0, y: 0 }, HELD)
  await app.waitFor('id:card-lifted')
  await app.wait(300)
  expect(app.shows('id:archived-section')).toBe(false)
  expect(seen()).toEqual(before)
  await app.drop()
  await app.waitFor('id:archived-section')
  expect(seen()).toEqual(before)
  expect(patches).toEqual([])
})

test('an agent on its own dropped under another agent joins its team, at the end of a team that shows no member', async () => {
  const { app, patches } = await team()
  await carry(app, 'Solo', 'label:Show the whole team')
  await app.waitFor('id:card-lifted-member')
  await app.drop()
  await app.waitUntil(() => patches.length === 1)
  expect(patches).toEqual([['S', { lead: 'L', order: 3 }]])
  await app.waitUntil(() => !app.shows('id:card-lifted-member'))
})

test('a team member dropped under another agent moves to its team, and a card that cannot lead refuses without a leave', async () => {
  const plain = { ...lead, id: 's10', title: 'Plain-Session', agent: undefined }
  const { app, patches, said } = await team([plain])
  await app.press('label:Show the whole team')
  await app.waitFor('Member-C')
  await carry(app, 'Member-B', 'id:move-Solo')
  await app.waitFor('id:card-lifted-member')
  await app.drop()
  await app.waitUntil(() => patches.length === 1)
  expect(patches).toEqual([['B', { lead: 'S', order: 0 }]])
  await carry(app, 'Member-A', 'Plain-Session')
  await app.waitFor('Only an agent can lead a team')
  expect(app.shows('id:card-lifted-out')).toBe(false)
  await app.drop()
  await app.wait(300)
  expect(patches.length).toBe(1)
  expect(said).toEqual([])
})

test('a card let go on a team right after a card that refused it is read where it was let go', async () => {
  const plain = { ...lead, id: 's10', title: 'Plain-Session', agent: undefined }
  const { app, patches, said } = await team([plain])
  await app.press('label:Show the whole team')
  await app.waitFor('Member-C')
  const grip = app.layout('id:move-Member-A')!
  const under = (selector: string) => {
    const to = app.layout(selector)!
    return { x: 10, y: to.y + to.height / 2 + 16 - grip.height + grip.height / 2 - grip.y }
  }
  await app.touch([{ id: 1, actions: [{ type: 'down', target: 'id:move-Member-A' }, { type: 'pause', duration: 300 }, { type: 'move', position: under('Plain-Session') }] }])
  await app.waitFor('Only an agent can lead a team')
  await app.touch([{ id: 1, actions: [{ type: 'move', position: under('id:move-Solo') }, { type: 'up' }] }])
  await app.waitUntil(() => patches.length === 1)
  expect(patches).toEqual([['A', { lead: 'S', order: 0 }]])
  expect(said).toEqual([])
})

test('a card brought back to the place it rests in asks for nothing, whatever stop it showed on the way', async () => {
  const shop = { ...lead, id: 's7', cwd: '/work/shop', agent: { id: 'P', name: 'Shop-Agent' } }
  const { app, patches, said } = await team([shop])
  const grip = app.layout('id:move-Solo')!
  const chevron = app.layout('label:Show the whole team')!
  const under = { x: 10, y: chevron.y + chevron.height / 2 + 16 + grip.height / 2 - grip.y }
  await app.touch([{ id: 1, actions: [{ type: 'down', target: 'id:move-Solo' }, { type: 'pause', duration: 300 }, { type: 'move', position: under }] }])
  await app.waitFor('id:card-lifted-member')
  await app.touch([{ id: 1, actions: [{ type: 'move', position: { x: 10, y: grip.height / 2 } }, { type: 'pause', duration: 300 }] }])
  await app.waitFor('id:card-lifted')
  await app.touch([{ id: 1, actions: [{ type: 'up' }] }])
  await app.wait(400)
  expect(app.shows('id:card-lifted')).toBe(false)
  expect(patches).toEqual([])
  expect(said).toEqual([])
  await carry(app, 'Solo', 'label:Show the whole team')
  await app.waitFor('id:card-lifted-member')
  await app.drop()
  await app.waitUntil(() => patches.length === 1)
})

test("a team member on a second gateway is renumbered through its own gateway", async () => {
  const member = (id: string, lead: string, order: number) => ({ ...lead0(id), agent: { id, name: `Member-${id}`, lead, order } })
  const patches: string[] = []
  const patch = (request: StubRequest) => (patches.push(`${request.url.slice(17)} ${JSON.stringify(JSON.parse(request.body ?? '{}'))}`), { body: {} })
  const pairs = (own: string, other: string) => ({ body: { gatewayId: own, pairs: [{ gatewayId: other, name: other }] } })
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead, member('A', 'L', 1), member('B', 'L', 2)] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'GET http://localhost:9999/v1/mesh/pairs': pairs('mac-id', 'win-id'),
      'GET http://localhost:9999/v1/mesh/rows': { body: { rows: [] } },
      'PATCH http://localhost:9999/v1/agents/*': patch,
      'GET http://localhost:9998/v1/sessions': { body: { sessions: [member('W', 'mac-id:L', 0)] } },
      'GET http://localhost:9998/v1/meta': { body: {} },
      'GET http://localhost:9998/v1/mesh/pairs': pairs('win-id', 'mac-id'),
      'GET http://localhost:9998/v1/mesh/rows': { body: { rows: [] } },
      'PATCH http://localhost:9998/v1/agents/*': patch,
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
  await app.press('id:more >> nth=1')
  await app.press('Add gateway')
  await app.type('label:Address', 'http://localhost:9998')
  await app.press('role:button[Save]')
  await app.waitUntil(() => app.requests().some((r) => r.url === 'http://localhost:9998/v1/mesh/rows'))
  await app.press('label:Show the whole team')
  await app.waitFor('Member-W')
  const up = app.layout('id:move-Member-W')!.y - app.layout('id:move-Member-B')!.y - 10
  await app.dragAndHold('id:move-Member-B', { x: 0, y: up }, HELD)
  await app.waitUntil(() => app.layout('id:move-Member-B')!.y < app.layout('id:move-Member-W')!.y)
  await app.drop()
  await app.waitUntil(() => patches.length === 3)
  expect(patches).toEqual(['9999/v1/agents/B {"lead":"L","order":0}', '9998/v1/agents/W {"order":1}', '9999/v1/agents/A {"order":2}'])
})

test('a team order that saved in part says how many agents it missed', async () => {
  const { app, patches, said } = await team([], (agent) => (agent === 'B' ? { status: 409, body: { error: 'busy' } } : { body: {} }))
  await app.press('label:Show the whole team')
  await app.waitFor('Member-C')
  const down = app.layout('id:move-Member-C')!.y - app.layout('id:move-Member-A')!.y - 10
  await app.dragAndHold('id:move-Member-A', { x: 0, y: down }, HELD)
  await app.waitUntil(() => above(app, 'Member-C', 'Member-A'))
  await app.drop()
  await app.waitUntil(() => said.length === 1)
  expect(said).toEqual(['The team order was not saved: The team order of 1 agent was not saved; drag again to reorder.'])
  expect(patches.map(([agent]) => agent)).toEqual(['A', 'B', 'C'])
})

test('a move the gateway never answered may have gone through, a refused one did not, and neither renumbers the team', async () => {
  const lost = await team([], () => ({ status: 502, body: { error: 'bad gateway' } }))
  await lost.app.press('label:Show the whole team')
  await lost.app.waitFor('Member-C')
  const down = lost.app.layout('id:move-Member-C')!.y - lost.app.layout('id:move-Member-A')!.y - 10
  await lost.app.dragAndHold('id:move-Member-A', { x: 0, y: down }, HELD)
  await lost.app.waitUntil(() => above(lost.app, 'Member-C', 'Member-A'))
  await lost.app.drop()
  await lost.app.waitUntil(() => lost.said.length === 1)
  expect(lost.said).toEqual(['The move may have gone through: The gateway did not answer, so the move may still have gone through (bad gateway).'])
  expect(lost.patches.map(([agent]) => agent)).toEqual(['A'])

  const cut = await team([], () => ({ error: 'connection reset' }))
  await carry(cut.app, 'Solo', 'label:Show the whole team')
  await cut.app.waitFor('id:card-lifted-member')
  await cut.app.drop()
  await cut.app.waitUntil(() => cut.said.length === 1)
  expect(cut.said[0]).toMatch(/^The move may have gone through: The gateway did not answer/)

  const refused = await team([], () => ({ status: 409, body: { error: 'teams are one level deep' } }))
  await carry(refused.app, 'Solo', 'label:Show the whole team')
  await refused.app.waitFor('id:card-lifted-member')
  await refused.app.drop()
  await refused.app.waitUntil(() => refused.said.length === 1)
  expect(refused.said).toEqual(["That didn't work: Teams are one level deep."])
})

test("a folded project's waiting agent counts among the cards an agent on its own can join", async () => {
  const only = { ...lead, id: 's2', agent: { id: 'O', name: 'Only-One' } }
  const waiting = { ...lead, id: 's3', cwd: '/work/shop', status: 'running', pendingPermissionCount: 1, agent: { id: 'W', name: 'Shop-Waiter' } }
  const patches: [string, unknown][] = []
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [only, waiting] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'PATCH http://localhost:9999/v1/agents/*': (request: StubRequest) => {
        patches.push([request.url.split('/').pop()!, JSON.parse(request.body ?? '{}')])
        return { body: {} }
      },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Shop-Waiter')
  await app.press('label:Shop, unfolded')
  await app.waitFor('label:Shop, folded')
  expect(app.shows('id:move-Only-One')).toBe(true)
  expect(app.shows('id:move-Shop-Waiter')).toBe(true)
  await carry(app, 'Only-One', 'id:move-Shop-Waiter')
  await app.waitFor('id:card-lifted-member')
  await app.drop()
  await app.waitUntil(() => patches.length === 1)
  expect(patches).toEqual([['O', { lead: 'W', order: 0 }]])
})

test("a paired gateway's member keeps its place in the team order and is never written to", async () => {
  const session = { id: 'far:r', cwd: '/work/app', status: 'idle', pendingPermissionCount: 0 }
  const row = { gatewayId: 'far', gateway: 'Linux', online: true, agent: { id: 'far:R', name: 'Far-Member', lead: 'L', order: 0 }, session }
  const { app, patches } = await team([], undefined, {
    'GET http://localhost:9999/v1/mesh/pairs': { body: { gatewayId: 'mac-id', pairs: [{ gatewayId: 'far', name: 'Linux' }] } },
    'GET http://localhost:9999/v1/mesh/rows': { body: { rows: [row] } },
  })
  await app.press('label:Show the whole team')
  await app.waitFor('Far-Member')
  expect(app.shows('id:move-Far-Member')).toBe(false)
  const up = app.layout('id:move-Member-B')!.y - app.layout('id:move-Member-C')!.y - 10
  await app.dragAndHold('id:move-Member-C', { x: 0, y: up }, HELD)
  await app.waitUntil(() => above(app, 'Member-C', 'Member-B'))
  await app.drop()
  await app.waitUntil(() => patches.length === 3)
  await app.wait(300)
  expect(patches).toEqual([
    ['C', { lead: 'L', order: 2 }],
    ['A', { order: 1 }],
    ['B', { order: 3 }],
  ])
})

test("an agent's card shows the other people looking at it, never this app's own person", async () => {
  const people = [
    { key: 'me', name: 'Toby', hue: 30 },
    { key: 'dan', name: 'Dan', hue: 200 },
    { key: 'eve', name: 'eve', hue: 120 },
    { key: 'kai', name: 'Kai', hue: 300 },
  ]
  const watched = { ...lead, id: 's2', agent: { id: 'W', name: 'Opus-Watched' }, viewers: people, viewerSelfKey: 'me' }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [watched] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('label:Dan, eve and 1 more here')
  expect(app.shows('label:Toby')).toBe(false)
  expect(app.shows('E')).toBe(true)
  expect(app.shows('+1')).toBe(true)
})

test("a viewer's picture loads once while list polls bring fresh snapshots of the same revision", async () => {
  const people = [
    { key: 'me', name: 'Toby', hue: 30 },
    { key: 'dan', name: 'Dan', hue: 200, picture: 'r1' },
  ]
  const watched = { ...lead, id: 's2', agent: { id: 'W', name: 'Opus-Watched' }, viewers: people, viewerSelfKey: 'me' }
  const asked: string[] = []
  const app = await open('./App.tsx', {
    clock: {},
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [watched] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
    modules: {
      'wd-core': {
        'Pictures.src': (_hostId: string, key: string, picture: string) => {
          asked.push(`${key}@${picture}`)
          return 'data:image/png;base64,iVBORw0KGgo='
        },
      },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('label:Dan here')
  await app.wait(16_000)
  expect(asked).toEqual(['dan@r1'])
})

test('a permission reads as the approval card, a lead proposal shows its member and its changes', async () => {
  const app = await gallery()
  await app.press('id:sample-permission')
  await app.waitFor('id:prompt-allow')
  const card = app.texts().join('|')
  expect(card).toMatch(/Approval needed/)
  expect(card).toMatch(/asked \d+s ago/)
  expect(card).toMatch('apps/native/src/pages/Prompt.tsx')
  expect(card).toMatch('Draw the approval card')
  await app.press('id:sample-agentCreate')
  await app.waitFor('id:prompt-expand')
  const create = app.texts().join('|')
  expect(create).toMatch('~/projects/ai/workerdeck-native')
  expect(create).toMatch('never asks you before it acts')
  expect(create).toMatch('temporary: reports back')
  expect(create).toMatch('+4 lines, show all')
  expect(create).not.toMatch('Step 14.')
  await app.press('id:prompt-expand')
  await app.waitUntil(() => app.texts().join('|').includes('Step 14.'))
  await app.press('id:sample-agentUpdate')
  await app.waitUntil(() => app.texts().join('|').includes('also renames it'))
  expect(app.texts().join('|')).toMatch('Sonnet 5.5')
})

test('a project heading archives its project, the Archived section folds it away, and Unarchive restores it', async () => {
  const requests: unknown[] = []
  let archived = false
  const old = { ...lead, id: 's9', cwd: '/work/old', agent: { id: 'O', name: 'Old-Hand' }, project: { name: 'Old', root: '/work/old' } }
  // The drawn menu: a headless phone never opens the system's context menu, and a macOS run keeps gateways in the Keychain.
  const app = await open('./App.tsx', {
    platform: 'linux',
    network: {
      'GET http://localhost:9999/v1/sessions': () => ({
        body: { sessions: [lead, archived ? { ...old, projectArchived: true } : old], projects: [] },
      }),
      'GET http://localhost:9999/v1/meta': { body: {} },
      'PUT http://localhost:9999/v1/projects/archive': (request: StubRequest) => {
        const body = JSON.parse(request.body ?? 'null')
        requests.push(body)
        archived = body.archived
        return { body }
      },
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('Old-Hand')
  expect(app.shows('id:archived-section')).toBe(false)
  await app.rightClick('text:Old')
  await app.press('Archive project')
  await app.waitFor('id:archived-section')
  expect(requests).toEqual([{ root: '/work/old', archived: true }])
  expect(app.shows('Old-Hand')).toBe(false)
  expect(app.shows('WD-Lead')).toBe(true)
  await app.press('id:archived-section')
  await app.press('text:Old')
  await app.waitFor('Old-Hand')
  await app.rightClick('text:Old')
  await app.press('Unarchive project')
  await app.waitUntil(() => !app.shows('id:archived-section'))
  expect(requests).toEqual([{ root: '/work/old', archived: true }, { root: '/work/old', archived: false }])
  expect(app.shows('Old-Hand')).toBe(true)
})

test('a headless run keeps saved gateways in memory, a macOS one too, so a test never writes the Keychain', async () => {
  const network = {
    'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
    'GET http://localhost:9999/v1/meta': { body: {} },
  }
  const app = await open('./App.tsx', { platform: 'macos', network })
  expect(await app.fake('wd-core/secrets', 'durable')).toBe(false)
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
  const again = await open('./App.tsx', { platform: 'macos', network })
  await again.waitFor('No gateways')
})

const oldHand = { ...lead, id: 's9', cwd: '/work/old', agent: { id: 'O', name: 'Old-Hand' }, project: { name: 'Old', root: '/work/old' } }

async function withGateway(app: Awaited<ReturnType<typeof open>>) {
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  await app.waitFor('WD-Lead')
}

test('an approval asked in an archived project shows under the closed Archived section and in the count', async () => {
  let asks = false
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': () => ({
        body: { sessions: [lead, { ...oldHand, projectArchived: true, pendingPermissionCount: asks ? 1 : 0 }], projects: [] },
      }),
      'GET http://localhost:9999/v1/meta': { body: {} },
    },
  })
  await withGateway(app)
  await app.waitFor('id:archived-section')
  expect(app.shows('Old-Hand')).toBe(false)
  asks = true
  await app.waitFor('Old-Hand', { timeout: 8000 })
  expect(app.shows('id:archived-summary')).toBe(true)
  expect(app.texts()).toContain('1 needs you')
  expect(app.shows('2 agents · 1 needs you')).toBe(true)
})

test('a poll that started before an archive and answers after it never brings the project back', async () => {
  let archived = false
  let slow = false
  let started = 0
  const app = await open('./App.tsx', {
    platform: 'linux',
    network: {
      'GET http://localhost:9999/v1/sessions': () => {
        started += 1
        const sessions = [lead, archived ? { ...oldHand, projectArchived: true } : oldHand]
        return { body: { sessions, projects: [] }, delay: slow ? 3000 : 0 }
      },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'PUT http://localhost:9999/v1/projects/archive': (request: StubRequest) => {
        archived = JSON.parse(request.body ?? '{}').archived
        slow = false
        return { body: { root: '/work/old', archived } }
      },
    },
  })
  await withGateway(app)
  await app.waitFor('Old-Hand')
  slow = true
  const before = started
  await app.waitUntil(() => started > before, { timeout: 8000 })
  await app.rightClick('text:Old')
  await app.press('Archive project')
  await app.waitFor('id:archived-section')
  expect(app.shows('Old-Hand')).toBe(false)
  await app.wait(3500)
  expect(app.shows('id:archived-section')).toBe(true)
  expect(app.shows('Old-Hand')).toBe(false)
})

test('a refresh that fails after an archive went through keeps the cards', async () => {
  let failing = false
  const app = await open('./App.tsx', {
    platform: 'linux',
    network: {
      'GET http://localhost:9999/v1/sessions': () => (failing ? { error: 'connection reset' } : { body: { sessions: [lead, oldHand], projects: [] } }),
      'GET http://localhost:9999/v1/meta': { body: {} },
      'PUT http://localhost:9999/v1/projects/archive': () => {
        failing = true
        return { body: { root: '/work/old', archived: true } }
      },
    },
  })
  await withGateway(app)
  await app.waitFor('Old-Hand')
  await app.rightClick('text:Old')
  await app.press('Archive project')
  await app.wait(200)
  expect(app.shows('WD-Lead')).toBe(true)
  expect(app.shows('Old-Hand')).toBe(true)
})

test('a slow poll that answers after a failed refresh leaves the newer error banner standing', async () => {
  let slow = false
  let failing = false
  let started = 0
  const app = await open('./App.tsx', {
    platform: 'linux',
    network: {
      'GET http://localhost:9999/v1/sessions': () => {
        started += 1
        if (failing) {
          return { error: 'connection reset' }
        }
        return { body: { sessions: [lead, oldHand], projects: [] }, delay: slow ? 3000 : 0 }
      },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'PUT http://localhost:9999/v1/projects/archive': () => {
        slow = false
        failing = true
        return { body: { root: '/work/old', archived: true } }
      },
    },
  })
  await withGateway(app)
  await app.waitFor('Old-Hand')
  slow = true
  const before = started
  await app.waitUntil(() => started > before, { timeout: 8000 })
  await app.rightClick('text:Old')
  await app.press('Archive project')
  const banner = () => app.texts().some((text) => text.endsWith('does not answer'))
  await app.waitUntil(banner)
  failing = false
  await app.wait(3200)
  expect(banner()).toBe(true)
  expect(app.shows('Old-Hand')).toBe(true)
})

test("a poll that stalled on one gateway asks an edited one with its new key, and its old key's answer never lands", async () => {
  const keyA = 'aaaaaaaaaaaaaaaaaaaaaaaa'
  const keyB = 'bbbbbbbbbbbbbbbbbbbbbbbb'
  let stall = false
  let stalled = 0
  const oldKeyAsks: number[] = []
  let edited = false
  const fresh = { ...lead, id: 's7', cwd: '/work/two', agent: { id: 'F', name: 'Fresh-Agent' } }
  const stale = { ...lead, id: 's8', cwd: '/work/two', agent: { id: 'S', name: 'Stale-Agent' } }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': () => {
        if (stall) {
          stall = false
          stalled += 1
          return { body: { sessions: [lead] }, delay: 3000 }
        }
        return { body: { sessions: [lead] } }
      },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'GET http://localhost:9998/v1/sessions': (request: StubRequest) => {
        const old = request.headers['authorization'] === `Bearer ${keyA}`
        if (old && edited) {
          oldKeyAsks.push(1)
        }
        return { body: { sessions: [old ? stale : fresh] } }
      },
      'GET http://localhost:9998/v1/meta': { body: {} },
    },
  })
  await withGateway(app)
  await app.press('id:more >> nth=1')
  await app.press('Gateways')
  await app.press('role:button[Add gateway] >> nth=1')
  await app.type('label:Address', `http://localhost:9998/#pair=${keyA}`)
  await app.type('label:Name', 'Two')
  await app.press('role:button[Save]')
  await app.waitFor('text:Two')
  stall = true
  await app.waitUntil(() => stalled > 0, { timeout: 8000 })
  edited = true
  await app.press('role:button[Add gateway] >> nth=1')
  await app.type('label:Address', `http://localhost:9998/#pair=${keyB}`)
  await app.press('role:button[Save]')
  await app.back()
  await app.waitFor('Fresh-Agent')
  await app.wait(3500)
  expect(oldKeyAsks).toEqual([])
  expect(app.shows('Stale-Agent')).toBe(false)
  expect(app.shows('Fresh-Agent')).toBe(true)
})

test('a gateway re-paired while its meta is out gets no more requests with the old key', async () => {
  const keyA = 'cccccccccccccccccccccccc'
  const keyB = 'dddddddddddddddddddddddd'
  let metaOut = false
  let edited = false
  const oldKeyAfterEdit: string[] = []
  const watch = (what: string, answer: StubResponse) => (request: StubRequest) => {
    if (edited && request.headers['authorization'] === `Bearer ${keyA}`) {
      oldKeyAfterEdit.push(what)
    }
    return answer
  }
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions: [lead] } },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'GET http://localhost:9998/v1/sessions': watch('sessions', { body: { sessions: [] } }),
      'GET http://localhost:9998/v1/meta': (request: StubRequest) => {
        metaOut = true
        return watch('meta', { body: {}, delay: 2000 })(request)
      },
      'GET http://localhost:9998/v1/mesh/pairs': watch('pairs', { body: { pairs: [] } }),
      'GET http://localhost:9998/v1/mesh/rows': watch('rows', { body: { rows: [] } }),
    },
  })
  await withGateway(app)
  await app.press('id:more >> nth=1')
  await app.press('Gateways')
  await app.press('role:button[Add gateway] >> nth=1')
  await app.type('label:Address', `http://localhost:9998/#pair=${keyA}`)
  await app.type('label:Name', 'Two')
  await app.press('role:button[Save]')
  await app.waitUntil(() => metaOut, { timeout: 8000 })
  edited = true
  await app.press('role:button[Add gateway] >> nth=1')
  await app.type('label:Address', `http://localhost:9998/#pair=${keyB}`)
  await app.press('role:button[Save]')
  await app.wait(2500)
  expect(oldKeyAfterEdit).toEqual([])
})
