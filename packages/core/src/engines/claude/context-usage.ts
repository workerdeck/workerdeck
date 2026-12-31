import { homedir } from 'node:os'
import type { SDKControlGetContextUsageResponse } from '@anthropic-ai/claude-agent-sdk'
import type { ContextUsageCategory, ContextUsageItem } from '@workerdeck/protocol'
import { contextItems, sumByName } from '../../lib/context-breakdown.ts'

type RawContext = Pick<SDKControlGetContextUsageResponse, 'categories' | 'totalTokens'> & Partial<SDKControlGetContextUsageResponse>
type RawCategory = RawContext['categories'][number]

export type ContextBaseline = { totalTokens: number; categories: Array<ContextUsageCategory & { id?: string }> }

const IDS_BY_NAME: Record<string, string> = {
  'System prompt': 'system_prompt',
  'System tools': 'system_tools',
  'MCP tools': 'mcp_tools',
  'MCP server instructions': 'mcp_instructions',
  'MCP tools (deferred)': 'mcp_tools_deferred',
  'System tools (deferred)': 'system_tools_deferred',
  'Custom agents': 'custom_agents',
  'Memory files': 'memory_files',
  Skills: 'skills',
  Messages: 'messages',
  'Free space': 'free_space',
}

function shortPath(path: string): string {
  const home = homedir()
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

// The CLI also counts memory files and skill lists as attachments, so only what the Messages row has left over is one.
function messageItems(raw: RawContext, rowTokens: number): ContextUsageItem[] {
  const breakdown = raw.messageBreakdown
  if (!breakdown) {
    return []
  }
  const items = [
    { name: 'User messages', tokens: breakdown.userMessageTokens },
    { name: 'Agent replies', tokens: breakdown.assistantMessageTokens },
    ...(breakdown.toolCallsByType ?? []).map((tool) => ({ name: `Tool: ${tool.name}`, tokens: tool.callTokens + tool.resultTokens })),
  ]
  const left = rowTokens - items.reduce((sum, item) => sum + item.tokens, 0)
  return [...items, { name: 'Attachments', tokens: Math.min(breakdown.attachmentTokens, left) }]
}

function itemsFor(id: string | undefined, rowTokens: number, raw: RawContext): ContextUsageItem[] {
  const mcpTools = (loaded: boolean): ContextUsageItem[] =>
    sumByName(
      (raw.mcpTools ?? [])
        .filter((tool) => (tool.isLoaded ?? true) === loaded)
        .map((tool) => ({ name: tool.serverName, tokens: tool.tokens })),
    )
  switch (id) {
    case 'system_prompt': {
      return raw.systemPromptSections ?? []
    }
    case 'system_tools': {
      return raw.systemTools ?? []
    }
    case 'system_tools_deferred': {
      return (raw.deferredBuiltinTools ?? []).filter((tool) => !tool.isLoaded)
    }
    case 'mcp_tools': {
      return mcpTools(true)
    }
    case 'mcp_tools_deferred': {
      return mcpTools(false)
    }
    case 'mcp_instructions': {
      return (raw.mcpInstructions ?? []).map((server) => ({ name: server.serverName, tokens: server.tokens }))
    }
    case 'custom_agents': {
      return (raw.agents ?? []).map((agent) => ({ name: agent.agentType, tokens: agent.tokens }))
    }
    case 'memory_files': {
      return (raw.memoryFiles ?? []).map((file) => ({ name: shortPath(file.path), tokens: file.tokens }))
    }
    case 'skills': {
      return raw.skills?.skillFrontmatter ?? []
    }
    case 'messages': {
      return messageItems(raw, rowTokens)
    }
    default: {
      return []
    }
  }
}

function kindOf(category: RawCategory): ContextUsageCategory['kind'] {
  return category.kind ?? (category.isDeferred ? 'deferred' : undefined)
}

export function contextBaseline(raw: RawContext): ContextBaseline {
  return {
    totalTokens: raw.totalTokens,
    categories: raw.categories.map((category) => {
      const id = category.id ?? IDS_BY_NAME[category.name]
      const kind = kindOf(category)
      const items = contextItems(itemsFor(id, category.tokens, raw).map(({ name, tokens }) => ({ name, tokens })))
      return {
        ...(id === undefined ? {} : { id }),
        name: category.name,
        tokens: category.tokens,
        color: category.color,
        ...(kind === undefined ? {} : { kind }),
        ...(items.length > 0 ? { items } : {}),
      }
    }),
  }
}

// Between two exact readings only the conversation grows, so the difference belongs to Messages and comes out of the free space.
export function categoriesAt(baseline: ContextBaseline | undefined, totalTokens: number): ContextUsageCategory[] {
  const grown = totalTokens - (baseline?.totalTokens ?? 0)
  return (baseline?.categories ?? []).map(({ id, ...category }) => {
    if (id === 'messages' && grown !== 0) {
      const items =
        grown > 0 && category.items ? [...category.items, { name: 'Since the last full reading', tokens: grown }] : category.items
      return { ...category, tokens: Math.max(0, category.tokens + grown), ...(items ? { items } : {}) }
    }
    if (id === 'free_space') {
      return { ...category, tokens: Math.max(0, category.tokens - grown) }
    }
    return category
  })
}
