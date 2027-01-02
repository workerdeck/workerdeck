import { describe, expect, it } from 'vitest'
import { reactionTargets, transcriptActivity, transcriptContent, transcriptProse, ENGINE_CAPABILITIES } from '@workerdeck/protocol'
import type { SessionEvent, SessionEventBody, SessionInfo } from '@workerdeck/protocol'
import { applyEvent, initialTranscriptState, liveThoughtIds, seedFromSessionInfo, type TranscriptState } from '../src/lib/transcript.ts'

let seq = 0
function ev(body: SessionEventBody): SessionEvent {
  return { ...body, seq: ++seq, ts: 0 }
}

function run(state: TranscriptState, bodies: SessionEventBody[]): TranscriptState {
  return bodies.reduce((s, body) => applyEvent(s, ev(body)), state)
}

describe('transcript reducer', () => {
  it('uses only stable top-level rows as reaction targets', () => {
    const user = { type: 'user_message', message: { role: 'user', content: 'hi' }, parentToolUseId: null, uuid: 'u' } as const
    const assistant: SessionEventBody = {
      type: 'assistant_message',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'wait' },
          { type: 'text', text: 'done' },
          { type: 'tool_use', id: 't', name: 'foo', input: {} },
        ],
      },
      parentToolUseId: null,
      uuid: 'a',
    }
    const rows = run(initialTranscriptState, [user, assistant])
      .items.filter((item) => item.kind !== 'thinking')
      .map(({ kind, id }) => ({ kind, id }))
    expect([user, assistant].flatMap(reactionTargets)).toEqual(rows)
    expect(rows).toEqual([
      { kind: 'user', id: 'u' },
      { kind: 'assistant_text', id: 'a-1' },
      { kind: 'tool_call', id: 't' },
    ])
    const excluded: SessionEventBody[] = [
      { ...user, synthetic: true },
      { ...user, uuid: undefined },
      { ...user, uuid: 'u'.repeat(257) },
      { ...user, message: { role: 'user', content: '<local-command-stdout>output</local-command-stdout>' } },
      { ...assistant, parentToolUseId: 'nested' },
      { type: 'stream_delta', event: { type: 'content_block_delta' }, uuid: 'd', parentToolUseId: null },
    ]
    expect(excluded.flatMap(reactionTargets)).toEqual([])
  })
  it('builds a transcript from a full turn', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'system_init',
        sdkSessionId: 'sdk-1',
        model: 'claude-test-1',
        cwd: '/tmp/p',
        apiKeySource: 'user',
        tools: [],
        skills: [],
        slashCommands: [],
        permissionMode: 'default',
        claudeCodeVersion: '2.0.0',
        mcpServers: [],
      },
      { type: 'status_changed', status: 'running' },
      { type: 'user_message', message: { role: 'user', content: 'run ls' }, parentToolUseId: null, uuid: 'u1' },
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Sure, ' } },
        parentToolUseId: null,
        uuid: 's1',
      },
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'running.' } },
        parentToolUseId: null,
        uuid: 's2',
      },
      {
        type: 'assistant_message',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Sure, running.' },
            { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' } },
          ],
        },
        parentToolUseId: null,
        uuid: 'a1',
      },
      {
        type: 'user_message',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'file.txt' }],
        },
        parentToolUseId: null,
        synthetic: true,
        uuid: 'u2',
      },
      {
        type: 'turn_result',
        subtype: 'success',
        isError: false,
        durationMs: 900,
        numTurns: 1,
        totalCostUsd: 0.02,
        result: 'done',
      },
    ])

    expect(state.model).toBe('claude-test-1')
    expect(state.status).toBe('running')
    expect(state.totalCostUsd).toBeCloseTo(0.02)
    const kinds = state.items.map((i) => i.kind)
    expect(kinds).toEqual(['user', 'assistant_text', 'tool_call', 'turn_result'])
    const tool = state.items.find((i) => i.kind === 'tool_call')
    expect(tool).toMatchObject({ name: 'Bash', result: { text: 'file.txt', isError: false } })
    const texts = state.items.filter((i) => i.kind === 'assistant_text')
    expect(texts).toHaveLength(1)
    expect(texts[0]).toMatchObject({ text: 'Sure, running.', streaming: false })
  })

  it('accumulates stream deltas into one streaming item', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } },
        parentToolUseId: null,
        uuid: 's1',
      },
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'b' } },
        parentToolUseId: null,
        uuid: 's2',
      },
    ])
    expect(state.items).toEqual([{ kind: 'assistant_text', id: 'streaming', text: 'ab', streaming: true, parentToolUseId: null }])
  })

  it('finalizes an interrupted turn’s streamed text on turn_result', () => {
    seq = 0
    const delta = (text: string, uuid: string): SessionEventBody => ({
      type: 'stream_delta',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      parentToolUseId: null,
      uuid,
    })
    const interrupted = run(initialTranscriptState, [
      delta('a long ', 's1'),
      delta('poem', 's2'),
      {
        type: 'turn_result',
        subtype: 'error_during_execution',
        isError: true,
        durationMs: 31_000,
        numTurns: 1,
        totalCostUsd: 0,
        errors: ['interrupted'],
      },
    ])
    const partial = interrupted.items.find((i) => i.kind === 'assistant_text')
    expect(partial).toMatchObject({ text: 'a long poem', streaming: false })
    expect(partial?.id).not.toBe('streaming')

    const next = run(interrupted, [
      delta('short', 's3'),
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'short' }] },
        parentToolUseId: null,
        uuid: 'a2',
      },
    ])
    const texts = next.items.filter((i) => i.kind === 'assistant_text')
    expect(texts.map((t) => t.text)).toEqual(['a long poem', 'short'])
  })

  it('tracks pending approvals and ignores duplicate seq', () => {
    seq = 0
    const request = {
      id: 'req-1',
      toolName: 'Bash',
      input: { command: 'ls' },
      toolUseId: 'tool-1',
    }
    const first = applyEvent(initialTranscriptState, ev({ type: 'permission_requested', request }))
    expect(first.pendingApprovals).toHaveLength(1)
    expect(applyEvent(first, { type: 'permission_requested', request, seq: 1, ts: 0 })).toBe(first)
    const resolved = applyEvent(first, ev({ type: 'permission_resolved', requestId: 'req-1', behavior: 'deny', resolvedBy: 'timeout' }))
    expect(resolved.pendingApprovals).toHaveLength(0)
  })

  it('stamps who answered an approval on its tool row', () => {
    seq = 0
    const request = { id: 'req-1', toolName: 'Bash', input: { command: 'ls' }, toolUseId: 'tool-1' }
    const ben = { name: 'Ben' }
    const state = run(initialTranscriptState, [
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' } }] },
        parentToolUseId: null,
        uuid: 'a1',
      },
      { type: 'permission_requested', request },
      { type: 'permission_resolved', requestId: 'req-1', behavior: 'allow', resolvedBy: 'client', author: ben },
    ])
    const tool = state.items.find((item) => item.kind === 'tool_call')
    expect(tool?.kind === 'tool_call' ? tool.answeredBy : undefined).toEqual({ author: ben, behavior: 'allow' })
  })

  it('accumulates thinking deltas and supersedes them with the full message', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Hmm, ' } },
        parentToolUseId: null,
        uuid: 's1',
      },
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'ok.' } },
        parentToolUseId: null,
        uuid: 's2',
      },
    ])
    expect(state.items).toEqual([{ kind: 'thinking', id: 'streaming-thinking', text: 'Hmm, ok.', parentToolUseId: null }])

    const done = applyEvent(
      state,
      ev({
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Hmm, ok.' }] },
        parentToolUseId: null,
        uuid: 'a1',
      }),
    )
    expect(done.items).toHaveLength(1)
    expect(done.items[0]).toMatchObject({ kind: 'thinking', id: 'a1-0', text: 'Hmm, ok.' })
  })

  it('carries the engine addressed stamp onto the thinking item', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'reasoning' }] },
        parentToolUseId: null,
        uuid: 'a1',
      },
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Two decisions from you.', addressed: true }] },
        parentToolUseId: null,
        uuid: 'a2',
      },
    ])
    expect(state.items).toEqual([
      { kind: 'thinking', id: 'a1-0', text: 'reasoning', parentToolUseId: null },
      { kind: 'thinking', id: 'a2-0', text: 'Two decisions from you.', parentToolUseId: null, addressed: true },
    ])
  })

  it('keeps streamed thinking when the full message ships a signature-only block', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Weighing it.' } },
        parentToolUseId: null,
        uuid: 's1',
      },
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'Eu8E' }] },
        parentToolUseId: null,
        uuid: 'a1',
      },
    ])
    expect(state.items).toEqual([{ kind: 'thinking', id: 'a1-0', text: 'Weighing it.', parentToolUseId: null }])
  })

  it('drops thinking blocks that carry no summary at all', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'Eu8E' }] },
        parentToolUseId: null,
        uuid: 'a1',
      },
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'EpIC' }] },
        parentToolUseId: null,
        uuid: 'a2',
      },
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
        parentToolUseId: null,
        uuid: 'a3',
      },
    ])
    expect(state.items).toEqual([{ kind: 'assistant_text', id: 'a3-0', text: 'Done.', streaming: false, parentToolUseId: null }])
  })

  it('drops streamed thinking that never carries visible text, even past turn_result', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '' } },
        parentToolUseId: null,
        uuid: 's1',
      },
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '  \n' } },
        parentToolUseId: null,
        uuid: 's2',
      },
      {
        type: 'turn_result',
        subtype: 'success',
        isError: false,
        durationMs: 10,
        numTurns: 1,
        totalCostUsd: 0.1,
      },
    ])
    expect(state.items.filter((item) => item.kind === 'thinking')).toEqual([])
  })

  it('still builds a thinking row once a delta carries real text', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'stream_delta',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '  ' } },
        parentToolUseId: null,
        uuid: 's1',
      },
      {
        type: 'stream_delta',
        event: {
          type: 'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'Weighing it.' },
        },
        parentToolUseId: null,
        uuid: 's2',
      },
    ])
    expect(state.items).toEqual([{ kind: 'thinking', id: 'streaming-thinking', text: 'Weighing it.', parentToolUseId: null }])
  })

  it('treats turn_result cost as session-cumulative (last-seen, not summed)', () => {
    seq = 0
    const turn = (totalCostUsd: number): SessionEventBody => ({
      type: 'turn_result',
      subtype: 'success',
      isError: false,
      durationMs: 100,
      numTurns: 1,
      totalCostUsd,
      result: 'ok',
    })
    const state = run(initialTranscriptState, [turn(0.02), turn(0.05)])
    expect(state.totalCostUsd).toBeCloseTo(0.05)
  })

  it('dedupes backfilled history against SDK-replayed user messages by uuid', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: { role: 'user', content: 'earlier prompt' },
        parentToolUseId: null,
        replay: true,
        uuid: 'u-hist-1',
      },
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'earlier reply' }] },
        parentToolUseId: null,
        replay: true,
        uuid: 'a-hist-1',
      },
      {
        type: 'user_message',
        message: { role: 'user', content: 'earlier prompt' },
        parentToolUseId: null,
        replay: true,
        uuid: 'u-hist-1',
      },
    ])
    expect(state.items.filter((i) => i.kind === 'user')).toHaveLength(1)
    expect(state.items.map((i) => i.kind)).toEqual(['user', 'assistant_text'])
  })

  it('renders a delivered file as a download card item', () => {
    seq = 0
    const state = run(initialTranscriptState, [{ type: 'file_delivered', path: '/SUMMARY.md', bytes: 42, description: 'the summary' }])
    expect(state.items).toEqual([
      {
        kind: 'file_delivered',
        id: 'file-1',
        path: '/SUMMARY.md',
        bytes: 42,
        description: 'the summary',
      },
    ])
  })

  it('renders local-command output as a notice, not a user bubble', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: {
          role: 'user',
          content: '<local-command-stdout>Set model to sonnet</local-command-stdout>',
        },
        parentToolUseId: null,
        uuid: 'lc-1',
      },
    ])
    expect(state.items).toEqual([{ kind: 'notice', id: 'lc-1', level: 'info', text: 'Set model to sonnet' }])
  })

  it('renders local-command output even when the message is synthetic', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: { role: 'user', content: '<local-command-stdout>$ ls\nREADME.md</local-command-stdout>' },
        parentToolUseId: null,
        synthetic: true,
        uuid: 'sh-1',
      },
      {
        type: 'user_message',
        message: { role: 'user', content: '<local-command-stderr>$ nope\nnot found</local-command-stderr>' },
        parentToolUseId: null,
        synthetic: true,
        uuid: 'sh-2',
      },
    ])
    expect(state.items).toEqual([
      { kind: 'notice', id: 'sh-1', level: 'info', text: '$ ls\nREADME.md' },
      { kind: 'notice', id: 'sh-2', level: 'error', text: '$ nope\nnot found' },
    ])
  })

  it('splits a resumed shell flush into notices and keeps the user text beside it', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: {
          role: 'user',
          content: [
            {
              type: 'text',
              text:
                '<local-command-caveat>Caveat: …</local-command-caveat>\n' +
                '<local-command-stdout>$ ls\nREADME.md</local-command-stdout>\n' +
                '<local-command-stderr>$ nope\nnot found</local-command-stderr>',
            },
            { type: 'text', text: 'what did that print?' },
          ],
        },
        parentToolUseId: null,
        synthetic: true,
        uuid: 'mix-1',
      },
    ])
    expect(state.items).toEqual([
      { kind: 'notice', id: 'mix-1#0', level: 'info', text: '$ ls\nREADME.md' },
      { kind: 'notice', id: 'mix-1#1', level: 'error', text: '$ nope\nnot found' },
      { kind: 'user', id: 'mix-1', text: 'what did that print?', attachments: undefined },
    ])
  })

  it('still drops other synthetic text', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: { role: 'user', content: '<local-command-caveat>Caveat: …</local-command-caveat>' },
        parentToolUseId: null,
        synthetic: true,
        uuid: 'cav-1',
      },
    ])
    expect(state.items).toEqual([])
  })

  it('renders a slash command as the command line, not as the wrapper it is stored in', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: {
          role: 'user',
          content:
            '<command-message>wrapup</command-message>\n<command-name>/dev:wrapup</command-name>\n<command-args>(commit only)</command-args>',
        },
        parentToolUseId: null,
        uuid: 'cmd-1',
      },
      {
        type: 'user_message',
        message: { role: 'user', content: 'compare <a> and <b>' },
        parentToolUseId: null,
        uuid: 'cmd-2',
      },
    ])
    expect(state.items).toEqual([
      { kind: 'user', id: 'cmd-1', text: '/dev:wrapup (commit only)', attachments: undefined },
      { kind: 'user', id: 'cmd-2', text: 'compare <a> and <b>', attachments: undefined },
    ])
  })

  it('carries a message’s attachments as references on the user item', () => {
    seq = 0
    const attachments = [
      { id: 'att-1', name: 'shot.png', mediaType: 'image/png', bytes: 1024 },
      { id: 'att-2', name: 'notes.txt', mediaType: 'text/plain', bytes: 12 },
    ]
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: { role: 'user', content: 'what is this?' },
        parentToolUseId: null,
        attachments,
        uuid: 'u-att',
      },
    ])
    expect(state.items).toEqual([{ kind: 'user', id: 'u-att', text: 'what is this?', attachments }])
  })

  it('keeps the user item for a message that is attachments alone', () => {
    seq = 0
    const attachments = [{ id: 'att-1', name: 'shot.png', mediaType: 'image/png', bytes: 1024 }]
    const state = run(initialTranscriptState, [
      {
        type: 'user_message',
        message: { role: 'user', content: '' },
        parentToolUseId: null,
        attachments,
        uuid: 'u-only',
      },
    ])
    expect(state.items).toEqual([{ kind: 'user', id: 'u-only', text: '', attachments }])
  })

  it('tracks capabilities and model changes', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'capabilities',
        models: [{ value: 'claude-opus-4-8', displayName: 'Opus 4.8' }],
        commands: [{ name: 'compact', description: 'Compact the conversation' }],
      },
      { type: 'model_changed', model: 'claude-opus-4-8' },
    ])
    expect(state.models).toEqual([{ value: 'claude-opus-4-8', displayName: 'Opus 4.8' }])
    expect(state.commands?.map((c) => c.name)).toEqual(['compact'])
    expect(state.model).toBe('claude-opus-4-8')

    const after = applyEvent(state, ev({ type: 'model_changed', model: undefined }))
    expect(after.model).toBe('claude-opus-4-8')
  })

  it('replaces the skill list whole, and keeps it out of commands', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'capabilities',
        models: [],
        commands: [{ name: 'compact' }],
      },
      {
        type: 'skills',
        skills: [
          { name: 'imagegen', description: 'Make a picture', enabled: true },
          { name: 'pdf-fill', enabled: false },
        ],
      },
    ])
    expect(state.skills?.map((s) => s.name)).toEqual(['imagegen', 'pdf-fill'])
    expect(state.commands?.map((c) => c.name)).toEqual(['compact'])

    const after = applyEvent(state, ev({ type: 'skills', skills: [{ name: 'imagegen', enabled: true }] }))
    expect(after.skills?.map((s) => s.name)).toEqual(['imagegen'])
  })

  it('indexes produced files by path, idempotently', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'file_produced',
        fileId: 'abc123',
        path: '/home/me/.codex/generated_images/flower.png',
        mediaType: 'image/png',
        bytes: 2048,
        toolUseId: 'turn:g1',
      },
      {
        type: 'file_produced',
        fileId: 'abc123',
        path: '/home/me/.codex/generated_images/flower.png',
        mediaType: 'image/png',
        bytes: 2048,
      },
      { type: 'file_produced', fileId: 'def456', path: '/home/me/out/chart.png' },
    ])
    expect(Object.keys(state.producedFiles ?? {})).toEqual(['/home/me/.codex/generated_images/flower.png', '/home/me/out/chart.png'])
    expect(state.producedFiles?.['/home/me/.codex/generated_images/flower.png']).toEqual({
      fileId: 'abc123',
      mediaType: 'image/png',
      bytes: 2048,
    })
    expect(state.producedFiles?.['/home/me/out/chart.png']).toEqual({ fileId: 'def456' })
  })

  it('seeds permissionMode from system_init and follows permission_mode_changed', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'system_init',
        sdkSessionId: 'sdk-1',
        model: 'claude-test-1',
        cwd: '/tmp/p',
        apiKeySource: 'user',
        tools: [],
        skills: [],
        slashCommands: [],
        permissionMode: 'default',
        claudeCodeVersion: '2.0.0',
        mcpServers: [],
      },
    ])
    expect(state.permissionMode).toBe('default')
    const switched = applyEvent(state, ev({ type: 'permission_mode_changed', mode: 'acceptEdits' }))
    expect(switched.permissionMode).toBe('acceptEdits')
  })

  it('tracks context usage and per-window rate limits', () => {
    seq = 0
    const usage = {
      categories: [{ name: 'System prompt', tokens: 3000, color: '#888' }],
      totalTokens: 42_000,
      maxTokens: 200_000,
      percentage: 21,
      model: 'claude-test-1',
    }
    const state = run(initialTranscriptState, [
      { type: 'context_usage', usage },
      {
        type: 'rate_limit',
        info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 30, resetsAt: 1_800_000_000 },
      },
      {
        type: 'rate_limit',
        info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 23, resetsAt: 1_800_500_000 },
      },
      {
        type: 'rate_limit',
        info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 85, resetsAt: 1_800_000_000 },
      },
      { type: 'rate_limit', info: { status: 'allowed' } },
    ])
    expect(state.contextUsage).toEqual(usage)
    expect(state.rateLimits?.five_hour).toMatchObject({ utilization: 85, status: 'allowed_warning' })
    expect(state.rateLimits?.seven_day).toMatchObject({ utilization: 23 })
    expect(Object.keys(state.rateLimits ?? {})).toHaveLength(2)
  })

  it('learns the default model from capabilities, before any system_init', () => {
    const state = run(initialTranscriptState, [
      {
        type: 'capabilities',
        models: [{ value: 'opus[1m]', displayName: 'Opus 5' }],
        commands: [],
        defaultModel: 'claude-opus-5[1m]',
      },
    ])
    expect(state.defaultModel).toBe('claude-opus-5[1m]')
    expect(state.model).toBeUndefined()
  })

  it('context_compacted appends a boundary and keeps the history a reset would have discarded', () => {
    seq = 0
    const before = run(initialTranscriptState, [
      { type: 'user_message', message: { role: 'user', content: 'a long conversation' }, parentToolUseId: null, uuid: 'u1' },
      { type: 'context_usage', usage: { totalTokens: 240_000, maxTokens: 258_400, percentage: 93, categories: [] } },
    ])
    const state = run(before, [{ type: 'context_compacted', uuid: 'c1' }])

    expect(state.items.map((i) => i.kind)).toEqual(['user', 'compaction'])
    expect(state.items[0]).toMatchObject({ kind: 'user' })
    expect(state.contextUsage?.percentage).toBe(93)
    expect(run(state, [{ type: 'context_compacted', uuid: 'c1' }]).items).toHaveLength(2)
  })

  it('a compaction announces itself and settles the same row', () => {
    seq = 0
    const pending = run(initialTranscriptState, [{ type: 'context_compacted', uuid: 'c1', pending: true }])
    expect(pending.items).toMatchObject([{ kind: 'compaction', id: 'c1', pending: true }])

    const settled = run(pending, [{ type: 'context_compacted', uuid: 'c1', trigger: 'auto', preTokens: 148_000, postTokens: 32_000 }])
    expect(settled.items).toHaveLength(1)
    expect(settled.items[0]).toMatchObject({ kind: 'compaction', preTokens: 148_000, postTokens: 32_000, trigger: 'auto' })
    expect((settled.items[0] as { pending?: boolean }).pending).toBeUndefined()
  })

  it('keeps parked questions across a reset until the next complete queue replaces them', () => {
    const question = {
      id: 'q1',
      state: 'open' as const,
      askedAt: 1,
      updatedAt: 1,
      askedBy: { sessionId: 's1', name: 'Builder' },
      items: [{ header: 'Storage', question: 'Which database?', options: [{ label: 'SQLite' }] }],
    }
    const state = run(initialTranscriptState, [{ type: 'questions', open: [question] }, { type: 'conversation_reset' }])
    expect(state.questions).toEqual([question])
    const edited = { ...question, updatedAt: 2, context: 'For local builds' }
    const next = run(state, [{ type: 'questions', open: [edited] }])
    expect(next.questions).toEqual([edited])
    expect(next.items).toEqual([])
    expect(run(next, [{ type: 'questions', open: [] }]).questions).toBeUndefined()
  })

  it('conversation_reset empties the transcript and keeps session-scoped state', () => {
    seq = 0
    const before = run(initialTranscriptState, [
      {
        type: 'system_init',
        sdkSessionId: 'sdk-1',
        model: 'claude-test-1',
        cwd: '/tmp/p',
        apiKeySource: 'user',
        tools: [],
        skills: [],
        slashCommands: [],
        permissionMode: 'acceptEdits',
        claudeCodeVersion: '2.0.0',
        mcpServers: [],
      },
      {
        type: 'capabilities',
        models: [{ value: 'opus', displayName: 'Opus 5' }],
        commands: [{ name: 'clear' }],
        defaultModel: 'claude-opus-5',
      },
      { type: 'user_message', message: { role: 'user', content: 'hi' }, parentToolUseId: null, uuid: 'u1' },
      {
        type: 'assistant_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
        parentToolUseId: null,
        uuid: 'a1',
      },
      {
        type: 'context_usage',
        usage: { categories: [], totalTokens: 90_000, maxTokens: 200_000, percentage: 45 },
      },
      { type: 'rate_limit', info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 12 } },
      {
        type: 'file_produced',
        fileId: 'f1',
        path: '/home/u/.codex/generated_images/x.png',
      },
      { type: 'turn_result', subtype: 'success', isError: false, durationMs: 1, numTurns: 1, totalCostUsd: 0.5 },
    ])
    expect(before.items.length).toBeGreaterThan(0)

    const state = run(before, [{ type: 'conversation_reset', sdkSessionId: 'sdk-2' }])
    expect(state.items).toEqual([])
    expect(state.sdkSessionId).toBe('sdk-2')
    expect(state.contextUsage).toBeUndefined()
    expect(state.models).toHaveLength(1)
    expect(state.commands).toHaveLength(1)
    expect(state.cwd).toBe('/tmp/p')
    expect(state.model).toBe('claude-test-1')
    expect(state.permissionMode).toBe('acceptEdits')
    expect(state.producedFiles).toBeDefined()
    expect(state.rateLimits?.five_hour?.utilization).toBe(12)
    expect(state.totalCostUsd).toBe(0.5)
  })

  it('an agent-requested reset leaves one notice naming the reason in the emptied transcript', () => {
    seq = 0
    const before = run(initialTranscriptState, [
      { type: 'user_message', message: { role: 'user', content: 'hi' }, parentToolUseId: null, uuid: 'u1' },
    ])
    const state = run(before, [{ type: 'conversation_reset', agentReason: 'context at 80%' }])
    expect(state.items).toEqual([{ kind: 'notice', id: 'reset-2', level: 'info', text: 'The agent cleared its context: context at 80%' }])
  })

  it('holds the checklist the engine last wrote, and drops it on a reset', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      { type: 'checklist', items: [{ text: 'read', status: 'completed' }] },
      {
        type: 'checklist',
        items: [
          { text: 'read', status: 'completed' },
          { text: 'write', status: 'in_progress' },
        ],
      },
    ])
    expect(state.checklist).toEqual([
      { text: 'read', status: 'completed' },
      { text: 'write', status: 'in_progress' },
    ])
    expect(run(state, [{ type: 'checklist', items: [] }]).checklist).toBeUndefined()
    expect(run(state, [{ type: 'conversation_reset' }]).checklist).toBeUndefined()
  })

  it('holds the goal and draws a row only for a notice', () => {
    seq = 0
    const goal = { text: 'tests green', state: 'active', setAt: 1, setBy: { kind: 'agent', sessionId: 'lead', name: 'WD-Lead' } } as const
    const state = run(initialTranscriptState, [
      { type: 'goal_changed', goal, notice: 'set' },
      { type: 'goal_changed', goal: { ...goal, tokensUsed: 10 } },
      { type: 'goal_changed', goal: { ...goal, state: 'failed', lastReason: 'no CI' }, notice: 'failed' },
    ])
    expect(state.goal).toMatchObject({ state: 'failed' })
    expect(state.items).toEqual([
      { kind: 'notice', id: 'goal-1', level: 'info', text: '🎯 Goal set (set by WD-Lead): tests green' },
      { kind: 'notice', id: 'goal-3', level: 'error', text: '🎯 Goal failed: no CI' },
    ])
    expect(run(state, [{ type: 'goal_changed', goal: null, notice: 'cleared' }]).goal).toBeNull()
  })

  it('draws a context notice as an info line that scores nothing, and a reset clears it', () => {
    seq = 0
    const notice = { type: 'context_notice', uuid: 'n1', level: 'caution', text: 'Your context is at 31%.' } as const
    const state = run(initialTranscriptState, [notice])
    expect(state.items).toEqual([{ kind: 'notice', id: 'n1', level: 'info', text: 'Context notice to the agent: Your context is at 31%.' }])
    expect([transcriptActivity(notice), transcriptProse(notice), transcriptContent(notice)]).toEqual([0, 0, true])
    expect(run(state, [{ type: 'conversation_reset' }]).items).toEqual([])
  })

  it('seeds the goal from the snapshot until an event names one', () => {
    seq = 0
    const goal = { text: 'x', state: 'paused', setAt: 1, setBy: { kind: 'human' } } as const
    const info: SessionInfo = { id: 's', status: 'idle', cwd: '/w', createdAt: 0, lastSeq: 0, pendingPermissionCount: 0, goal }
    expect(seedFromSessionInfo(initialTranscriptState, info).goal).toEqual(goal)
    const cleared = run(initialTranscriptState, [{ type: 'goal_changed', goal: null, notice: 'cleared' }])
    expect(seedFromSessionInfo(cleared, info).goal).toBeNull()
  })

  it('drops the goal on a reset, keeps it dropped on a reattach, and takes the next one', () => {
    seq = 0
    const goal = { text: 'old', state: 'active', setAt: 1, setBy: { kind: 'human' } } as const
    const reset = run(initialTranscriptState, [{ type: 'goal_changed', goal, notice: 'set' }, { type: 'conversation_reset' }])
    expect(reset.goal).toBeNull()
    const info: SessionInfo = { id: 's', status: 'idle', cwd: '/w', createdAt: 0, lastSeq: 0, pendingPermissionCount: 0 }
    expect(seedFromSessionInfo(reset, info).goal).toBeNull()
    const next = { ...goal, text: 'new' }
    expect(run(reset, [{ type: 'goal_changed', goal: next, notice: 'set' }]).goal).toEqual(next)
  })

  it('conversation_reset without a new id keeps the known one, and resets stack', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'system_init',
        sdkSessionId: 'sdk-1',
        model: 'm',
        cwd: '/tmp/p',
        apiKeySource: 'user',
        tools: [],
        skills: [],
        slashCommands: [],
        permissionMode: 'default',
        claudeCodeVersion: '2.0.0',
        mcpServers: [],
      },
      { type: 'user_message', message: { role: 'user', content: 'one' }, parentToolUseId: null, uuid: 'u1' },
      { type: 'conversation_reset' },
      { type: 'user_message', message: { role: 'user', content: 'two' }, parentToolUseId: null, uuid: 'u2' },
      { type: 'conversation_reset', sdkSessionId: 'sdk-3' },
      { type: 'user_message', message: { role: 'user', content: 'three' }, parentToolUseId: null, uuid: 'u3' },
    ])
    expect(state.items).toEqual([{ kind: 'user', id: 'u3', text: 'three', attachments: undefined }])
    expect(state.sdkSessionId).toBe('sdk-3')
  })

  it('conversation_reset leaves pending approvals pending - the runner still holds them', () => {
    seq = 0
    const state = run(initialTranscriptState, [
      {
        type: 'permission_requested',
        request: { id: 'req-1', toolName: 'Bash', input: {}, toolUseId: 't1' },
      },
      { type: 'conversation_reset' },
    ])
    expect(state.pendingApprovals).toHaveLength(1)
  })

  it('records the plan the rate-limit windows belong to', () => {
    const state = run(initialTranscriptState, [{ type: 'plan_info', subscriptionType: 'max' }])
    expect(state.subscriptionType).toBe('max')
    expect(initialTranscriptState.subscriptionType).toBeUndefined()
  })

  it('seeds from the attach snapshot without overriding event-derived state', () => {
    seq = 0
    const info: SessionInfo = {
      id: 'srv-1',
      status: 'idle',
      cwd: '/tmp/p',
      engine: 'provider',
      model: 'sonnet',
      permissionMode: 'acceptEdits',
      createdAt: 0,
      lastSeq: 0,
      pendingPermissionCount: 0,
    }
    const seeded = seedFromSessionInfo(initialTranscriptState, info)
    expect(seeded).toMatchObject({
      status: 'idle',
      model: 'sonnet',
      permissionMode: 'acceptEdits',
      cwd: '/tmp/p',
      engine: 'provider',
    })

    const live = run(seeded, [
      {
        type: 'system_init',
        sdkSessionId: 'sdk-1',
        model: 'claude-sonnet-4-6',
        cwd: '/tmp/p',
        apiKeySource: 'user',
        tools: [],
        skills: [],
        slashCommands: [],
        permissionMode: 'default',
        claudeCodeVersion: '2.0.0',
        mcpServers: [],
      },
      { type: 'status_changed', status: 'running' },
    ])
    const reseeded = seedFromSessionInfo(live, info)
    expect(reseeded.status).toBe('running')
    expect(reseeded.model).toBe('claude-sonnet-4-6')
    expect(reseeded.permissionMode).toBe('default')
  })

  it('resolves the capability record: wire copy wins, else the engine default', () => {
    const info: SessionInfo = {
      id: 'srv-1',
      status: 'idle',
      cwd: '/tmp/p',
      engine: 'codex',
      createdAt: 0,
      lastSeq: 0,
      pendingPermissionCount: 0,
    }
    expect(initialTranscriptState.capabilities).toEqual(ENGINE_CAPABILITIES.claude)

    const seeded = seedFromSessionInfo(initialTranscriptState, info)
    expect(seeded.capabilities).toEqual(ENGINE_CAPABILITIES.codex)
    expect(seeded.capabilities.mcpStatus).toBe(true)
    expect(seeded.capabilities.mcpServerActions).toBe(false)
    expect(seeded.session).toBe(info)

    const reported = seedFromSessionInfo(initialTranscriptState, {
      ...info,
      capabilities: { ...ENGINE_CAPABILITIES.codex, mcpServerActions: true },
    })
    expect(reported.capabilities.mcpServerActions).toBe(true)
  })

  describe('tool-call execution states', () => {
    const toolUse = (id: string): SessionEventBody => ({
      type: 'assistant_message',
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'eval_script', input: { script: '1+1' } }] },
      parentToolUseId: null,
      uuid: `a-${id}`,
    })
    const call = (state: TranscriptState) => state.items.find((i) => i.kind === 'tool_call')

    it('starts a tool call as running', () => {
      seq = 0
      const state = run(initialTranscriptState, [toolUse('t1')])
      expect(call(state)).toMatchObject({ status: 'running' })
      expect(call(state)).not.toHaveProperty('result.text')
    })

    it('moves to pending when dispatched, then settles with the result', () => {
      seq = 0
      const dispatched = run(initialTranscriptState, [
        toolUse('t1'),
        { type: 'execution_dispatched', executionId: 't1', toolName: 'eval_script', backend: 'managed' },
      ])
      expect(call(dispatched)).toMatchObject({ status: 'pending', backend: 'managed', executionId: 't1' })

      const settled = run(dispatched, [
        { type: 'execution_result', executionId: 't1', output: { type: 'json', value: { n: 2 } }, logs: ['[log] hi'] },
      ])
      expect(call(settled)).toMatchObject({
        status: 'settled',
        result: { text: '{"n":2}', isError: false },
        logs: ['[log] hi'],
      })
    })

    it('renders an execution failure as a failed call carrying the reason', () => {
      seq = 0
      const state = run(initialTranscriptState, [
        toolUse('t1'),
        { type: 'execution_dispatched', executionId: 't1', toolName: 'eval_script', backend: 'managed' },
        { type: 'execution_failed', executionId: 't1', reason: 'timeout', error: 'guest exceeded its deadline' },
      ])
      expect(call(state)).toMatchObject({
        status: 'failed',
        result: { text: 'timeout: guest exceeded its deadline', isError: true },
      })
    })

    it('settles via a tool_result block too (the Claude engine path)', () => {
      seq = 0
      const ok = run(initialTranscriptState, [
        toolUse('t1'),
        {
          type: 'user_message',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'done' }] },
          parentToolUseId: null,
          synthetic: true,
          uuid: 'r1',
        },
      ])
      expect(call(ok)).toMatchObject({ status: 'settled', result: { text: 'done', isError: false } })

      seq = 0
      const failed = run(initialTranscriptState, [
        toolUse('t2'),
        {
          type: 'user_message',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'nope', is_error: true }] },
          parentToolUseId: null,
          synthetic: true,
          uuid: 'r2',
        },
      ])
      expect(call(failed)).toMatchObject({ status: 'failed', result: { isError: true } })
    })

    it('carries the file patch onto the call it belongs to', () => {
      seq = 0
      const patch = {
        path: '/repo/a.ts',
        kind: 'update' as const,
        hunks: [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: ['-a', '+b'] }],
      }
      const state = run(initialTranscriptState, [
        toolUse('t1'),
        {
          type: 'user_message',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'updated' }] },
          parentToolUseId: null,
          synthetic: true,
          patch,
          uuid: 'r1',
        },
      ])
      expect(call(state)).toMatchObject({ status: 'settled', patch })
    })

    it('leaves a result with no patch alone rather than carrying an empty one', () => {
      seq = 0
      const state = run(initialTranscriptState, [
        toolUse('t1'),
        {
          type: 'user_message',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
          parentToolUseId: null,
          synthetic: true,
          uuid: 'r1',
        },
      ])
      expect(call(state)).not.toHaveProperty('patch')
    })

    it('ignores execution events for an unknown id instead of inventing an item', () => {
      seq = 0
      const state = run(initialTranscriptState, [{ type: 'execution_result', executionId: 'ghost', output: { type: 'text', value: 'x' } }])
      expect(state.items).toHaveLength(0)
    })
  })

  describe('subagents', () => {
    const textDelta = (text: string, parentToolUseId: string | null): SessionEventBody => ({
      type: 'stream_delta',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      parentToolUseId,
      uuid: `d${seq}`,
    })
    const texts = (state: TranscriptState) =>
      state.items.filter((item) => item.kind === 'assistant_text').map((item) => (item as { text: string }).text)

    it('keeps two agents’ streamed text in separate rows', () => {
      seq = 0
      const state = run(initialTranscriptState, [
        textDelta('Main ', null),
        textDelta('Sub ', 'toolu_a'),
        textDelta('thread.', null),
        textDelta('agent.', 'toolu_a'),
      ])
      expect(texts(state)).toEqual(['Main thread.', 'Sub agent.'])
    })

    it('does not let a subagent’s finished message wipe its parent’s in-flight text', () => {
      seq = 0
      const state = run(initialTranscriptState, [
        textDelta('Half a sentence', null),
        {
          type: 'assistant_message',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Subagent done.' }] },
          parentToolUseId: 'toolu_a',
          uuid: 'a-sub',
        },
      ])
      expect(texts(state)).toEqual(['Half a sentence', 'Subagent done.'])
    })

    it('finalizes every agent’s stream at the turn’s end, under distinct ids', () => {
      seq = 0
      const state = run(initialTranscriptState, [
        textDelta('Main.', null),
        textDelta('Sub.', 'toolu_a'),
        {
          type: 'turn_result',
          subtype: 'error_during_execution',
          isError: true,
          durationMs: 1,
          totalCostUsd: 0,
          numTurns: 1,
        },
      ])
      const finalized = state.items.filter((item) => item.kind === 'assistant_text')
      expect(finalized.map((item) => (item as { streaming: boolean }).streaming)).toEqual([false, false])
      expect(new Set(finalized.map((item) => item.id)).size).toBe(2)
      expect(texts(state)).toEqual(['Main.', 'Sub.'])
    })

    it('stamps a subagent’s brief with its parent, and leaves a human prompt unstamped', () => {
      seq = 0
      const state = run(initialTranscriptState, [
        { type: 'user_message', message: { role: 'user', content: 'find it' }, parentToolUseId: null, uuid: 'u1' },
        {
          type: 'user_message',
          message: { role: 'user', content: 'Search the repo for X.' },
          parentToolUseId: 'toolu_a',
          uuid: 'u2',
        },
      ])
      const prompts = state.items.filter((item) => item.kind === 'user')
      expect(prompts).toHaveLength(2)
      expect(prompts[0]).not.toHaveProperty('parentToolUseId')
      expect((prompts[1] as { parentToolUseId?: string }).parentToolUseId).toBe('toolu_a')
    })
  })
})

describe('liveThoughtIds', () => {
  const running: TranscriptState = { ...initialTranscriptState, status: 'running' }
  function thought(text: string, parentToolUseId: string | null = null): SessionEventBody {
    return {
      type: 'stream_delta',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: text } },
      parentToolUseId,
      uuid: 'd',
    }
  }
  function said(text: string, parentToolUseId: string | null = null): SessionEventBody {
    return { type: 'stream_delta', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } }, parentToolUseId, uuid: 'd' }
  }

  it('names the thought that is streaming in a running turn', () => {
    const state = run(running, [thought('hm')])
    expect(liveThoughtIds(state)).toEqual([state.items[0]!.id])
  })

  it('names nothing once the turn no longer runs', () => {
    const state = run(running, [thought('hm')])
    expect(liveThoughtIds({ ...state, status: 'idle' })).toEqual([])
    expect(liveThoughtIds({ ...state, status: 'awaiting_approval' })).toEqual([])
  })

  it('lets go of a thought once text streams after it', () => {
    expect(liveThoughtIds(run(running, [thought('hm'), said('so')]))).toEqual([])
  })

  it('keeps a thought that streams after text', () => {
    const state = run(running, [said('so'), thought('hm')])
    expect(liveThoughtIds(state)).toHaveLength(1)
  })

  it('never names a thought the engine delivered whole', () => {
    const whole: SessionEventBody = {
      type: 'assistant_message',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'done thinking' }] },
      parentToolUseId: null,
      uuid: 'w',
    }
    expect(liveThoughtIds(run(running, [thought('hm'), whole]))).toEqual([])
  })

  it('judges the main turn and each subagent on their own', () => {
    const state = run(running, [thought('main'), thought('sub', 'task-1'), said('sub says', 'task-1')])
    expect(liveThoughtIds(state)).toEqual([state.items.find((item) => item.kind === 'thinking' && item.parentToolUseId === null)!.id])
  })
})
