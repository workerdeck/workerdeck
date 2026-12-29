import type { SessionEvent } from './index.ts'
import { BUILTIN_TOOL_TITLES } from './tool-titles.ts'

export const ACTIVITY_KINDS = ['thinking', 'reading', 'writing', 'command', 'working'] as const
export type ActivityKind = (typeof ACTIVITY_KINDS)[number]

// `kind` is absent from a gateway older than the field; read it as `working`.
export type SessionActivity = { text: string; since: number; kind?: ActivityKind }

export const ACTIVITY_TEXT_MAX = 80

export const THINKING_ACTIVITY = 'Thinking'

const FILE_VERBS = new Map([
  ['Read', 'Reading'],
  ['Edit', 'Editing'],
  ['MultiEdit', 'Editing'],
  ['Write', 'Writing'],
  ['NotebookEdit', 'Editing'],
])

const PLAIN_ACTIVITIES = new Map([
  ['Bash', 'Running a command'],
  ['Grep', 'Searching code'],
  ['Glob', 'Finding files'],
  ['WebFetch', 'Fetching a web page'],
  ['WebSearch', 'Searching the web'],
  ['Task', 'Running a sub-agent'],
  ['Agent', 'Running a sub-agent'],
  ['TodoWrite', 'Updating the checklist'],
  ['ToolSearch', 'Loading tools'],
  ['Skill', 'Loading a skill'],
])

const TOOL_KINDS = new Map<string, ActivityKind>([
  ['Read', 'reading'],
  ['Grep', 'reading'],
  ['Glob', 'reading'],
  ['WebFetch', 'reading'],
  ['WebSearch', 'reading'],
  ['ToolSearch', 'reading'],
  ['CodexWebSearch', 'reading'],
  ['CodexImageView', 'reading'],
  ['fs_read', 'reading'],
  ['fs_list', 'reading'],
  ['web_search', 'reading'],
  ['web_fetch', 'reading'],
  ['download', 'reading'],
  ['read_file', 'reading'],
  ['view_file', 'reading'],
  ['list_dir', 'reading'],
  ['grep_search', 'reading'],
  ['find_by_name', 'reading'],
  ['search_web', 'reading'],
  ['read_url_content', 'reading'],
  ['acp_read', 'reading'],
  ['acp_search', 'reading'],
  ['acp_fetch', 'reading'],
  ['Edit', 'writing'],
  ['MultiEdit', 'writing'],
  ['Write', 'writing'],
  ['NotebookEdit', 'writing'],
  ['CodexFileChange', 'writing'],
  ['fs_write', 'writing'],
  ['write_file', 'writing'],
  ['write_to_file', 'writing'],
  ['replace_file_content', 'writing'],
  ['multi_replace_file_content', 'writing'],
  ['acp_edit', 'writing'],
  ['Bash', 'command'],
  ['PowerShell', 'command'],
  ['CodexCommand', 'command'],
  ['run_command', 'command'],
  ['acp_execute', 'command'],
  ['shell_list', 'command'],
  ['shell_read', 'command'],
  ['eval_script', 'command'],
  ['shell_run', 'command'],
  ['shell_write', 'command'],
  ['shell_kill', 'command'],
  ['shell_request_write', 'command'],
  ['shell_propose', 'command'],
])

const ACTIVE = new Set(['starting', 'running', 'awaiting_approval'])

export function toolActivity(name: string, input: unknown): string {
  const verb = FILE_VERBS.get(name)
  if (verb) {
    const fields = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    const file = basename(
      Object.hasOwn(fields, 'file_path') ? fields.file_path : Object.hasOwn(fields, 'notebook_path') ? fields.notebook_path : undefined,
    )
    return clampActivity(file ? `${verb} ${file}` : verb)
  }
  const known = PLAIN_ACTIVITIES.get(name) ?? (Object.hasOwn(BUILTIN_TOOL_TITLES, name) ? BUILTIN_TOOL_TITLES[name] : undefined)
  if (known) {
    return known
  }
  const mcp = /^mcp__.+?__(.+)$/.exec(name)
  return clampActivity(mcp ? mcp[1]! : name) || 'Using a tool'
}

// Top-level work only: a sub-agent's tool calls would make the row flicker between two threads of work.
export function foldActivity(previous: SessionActivity | undefined, event: SessionEvent): SessionActivity | undefined {
  if (event.type === 'status_changed') {
    if (!ACTIVE.has(event.status)) {
      return undefined
    }
    return event.fresh || !previous ? { text: THINKING_ACTIVITY, kind: 'thinking', since: event.ts } : previous
  }
  if (event.type === 'conversation_reset' || event.type === 'session_closed' || event.type === 'engine_sleep') {
    return undefined
  }
  if (!previous || (event.type !== 'assistant_message' && event.type !== 'stream_delta') || event.parentToolUseId != null) {
    return previous
  }
  let text = THINKING_ACTIVITY
  let kind: ActivityKind | undefined
  if (event.type === 'stream_delta') {
    const delta = event.event.delta as { type?: string } | undefined
    if (event.event.type === 'content_block_delta') {
      kind = delta?.type === 'text_delta' ? 'writing' : delta?.type === 'thinking_delta' ? 'thinking' : undefined
    }
  } else if (typeof event.message.content === 'string') {
    kind = event.message.content.trim() ? 'writing' : undefined
  } else {
    for (const block of event.message.content) {
      if (block.type === 'tool_use') {
        const name = String(block.name)
        text = toolActivity(name, block.input)
        kind = TOOL_KINDS.get(name.replace(/^mcp__workerdeck__/, '')) ?? 'working'
      } else if (block.type === 'thinking' || block.type === 'text') {
        text = THINKING_ACTIVITY
        kind = block.type === 'text' ? 'writing' : 'thinking'
      }
    }
  }
  return kind === undefined || (text === previous.text && kind === previous.kind) ? previous : { text, kind, since: previous.since }
}

function basename(path: unknown): string | undefined {
  if (typeof path !== 'string') {
    return undefined
  }
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || undefined
}

function clampActivity(text: string): string {
  const flat = [...text]
    .map((char) => (char < ' ' || char === '\u007f' ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  const points = [...flat]
  return points.length > ACTIVITY_TEXT_MAX ? points.slice(0, ACTIVITY_TEXT_MAX - 1).join('') + '…' : flat
}
