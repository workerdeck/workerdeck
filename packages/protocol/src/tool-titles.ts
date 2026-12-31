export const TOOL_TITLE_MAX_CHARS = 64

// Capability tools the sandbox grants and the synthetic names the codex adapter invents: wire
// names with no public vocabulary behind them. An engine's own tool names (`Bash`, `Read`,
// `Task`) are deliberately absent - those are the CLI's published names and users read them.
export const BUILTIN_TOOL_TITLES: Record<string, string> = {
  fs_read: 'Reading a file',
  fs_write: 'Writing a file',
  fs_list: 'Listing files',
  eval_script: 'Running a script',
  web_fetch: 'Fetching a web page',
  web_search: 'Searching the web',
  deliver_file: 'Delivering a file',
  download: 'Downloading a file',
  CodexCommand: 'Running a command',
  CodexFileChange: 'Editing a file',
  CodexWebSearch: 'Searching the web',
  CodexImageGeneration: 'Generating an image',
  CodexImageView: 'Viewing an image',
  agent_create: 'Creating an agent',
  agent_update: 'Updating an agent',
  agent_remove: 'Removing an agent',
  agent_done: 'Reporting back to the lead',
  profiles_list: 'Listing profiles',
  mcp__workerdeck__agent_create: 'Creating an agent',
  mcp__workerdeck__agent_update: 'Updating an agent',
  mcp__workerdeck__agent_remove: 'Removing an agent',
  mcp__workerdeck__agent_done: 'Reporting back to the lead',
  mcp__workerdeck__profiles_list: 'Listing profiles',
  peers_list: 'Listing peer sessions',
  peers_peek: 'Peeking at a peer session',
  peers_send: 'Messaging a peer session',
  peers_reset: 'Resetting a team member',
  mcp__workerdeck__peers_list: 'Listing peer sessions',
  mcp__workerdeck__peers_peek: 'Peeking at a peer session',
  mcp__workerdeck__peers_send: 'Messaging a peer session',
  mcp__workerdeck__peers_reset: 'Resetting a team member',
  panel_guide: 'Reading panel guide',
  panel_list: 'Listing panels',
  panel_save: 'Saving panel',
  panel_remove: 'Removing panel',
  widget_guide: 'Reading widget guide',
  widget_show: 'Showing a widget',
  question_ask: 'Parking a question',
  question_list: 'Listing questions',
  question_update: 'Updating a question',
  question_withdraw: 'Withdrawing a question',
  mcp__workerdeck__panel_guide: 'Reading panel guide',
  mcp__workerdeck__panel_list: 'Listing panels',
  mcp__workerdeck__panel_save: 'Saving panel',
  mcp__workerdeck__panel_remove: 'Removing panel',
  mcp__workerdeck__widget_guide: 'Reading widget guide',
  mcp__workerdeck__widget_show: 'Showing a widget',
  mcp__workerdeck__question_ask: 'Parking a question',
  mcp__workerdeck__question_list: 'Listing questions',
  mcp__workerdeck__question_update: 'Updating a question',
  mcp__workerdeck__question_withdraw: 'Withdrawing a question',
  session_info: 'Checking session info',
  mcp__workerdeck__session_info: 'Checking session info',
  set_status: 'Setting status',
  mcp__workerdeck__set_status: 'Setting status',
  change_avatar: 'Changing avatar',
  mcp__workerdeck__change_avatar: 'Changing avatar',
  mcp_reconnect: 'Reconnecting MCP servers',
  mcp__workerdeck__mcp_reconnect: 'Reconnecting MCP servers',
  mcp_reload: 'Reloading MCP servers',
  mcp__workerdeck__mcp_reload: 'Reloading MCP servers',
}

export function toolTitle(name: string, titles?: Record<string, string>): string | undefined {
  return sanitizeToolTitle(titles?.[name] ?? BUILTIN_TOOL_TITLES[name], name)
}

// Titles reach here from remote MCP servers, so they are untrusted display text: one line,
// clamped, and never a restatement of the wire name the caller already has.
export function sanitizeToolTitle(title: string | undefined, name?: string): string | undefined {
  if (typeof title !== 'string') {
    return undefined
  }
  const flat = [...title]
    .map((char) => (char < ' ' || char === '\u007f' ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  if (flat === '' || flat === name) {
    return undefined
  }
  // By code point, not code unit: a clamp that splits a surrogate pair renders a replacement
  // character, and the clients that mirror this rule do not count in UTF-16.
  const points = [...flat]
  return points.length > TOOL_TITLE_MAX_CHARS ? points.slice(0, TOOL_TITLE_MAX_CHARS - 1).join('') + '…' : flat
}

// The peer tools both engines expose, under the bare name and the MCP-prefixed one. A client that
// draws peer traffic as its own kind of row has to recognise the call by name, so the list lives
// here rather than in any one client.
export const PEER_SEND_TOOLS = ['peers_send', 'mcp__workerdeck__peers_send'] as const

export function isPeerSendTool(name: string): boolean {
  return (PEER_SEND_TOOLS as readonly string[]).includes(name)
}
