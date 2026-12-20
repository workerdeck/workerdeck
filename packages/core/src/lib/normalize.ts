import type { McpServerStatus, SDKMessage, SDKRateLimitInfo, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import { type ByModel, canonicalModel, emptyTokenUsage, sanitizeToolTitle } from '@workerdeck/protocol'
import type {
  ApiMessage,
  ContentBlock,
  McpServerStatusInfo,
  ModelOption,
  RateLimitInfo,
  SessionEventBody,
  TextBlock,
} from '@workerdeck/protocol'
import { filePatchFromToolResult } from './patch.ts'

export function byModelFromSdk(modelUsage: SDKResultMessage['modelUsage'] | undefined): ByModel | undefined {
  if (!modelUsage) {
    return undefined
  }
  const out: ByModel = {}
  for (const [model, entry] of Object.entries(modelUsage)) {
    out[entry.canonicalModel ?? canonicalModel(model)] = {
      ...emptyTokenUsage(),
      input: Math.max(0, entry.inputTokens ?? 0),
      output: Math.max(0, entry.outputTokens ?? 0),
      cacheWrite5m: Math.max(0, entry.cacheCreationInputTokens ?? 0),
      cacheRead: Math.max(0, entry.cacheReadInputTokens ?? 0),
      // Absent until the process has priced a request for the model, which the SDK says to read as 'list'.
      costBasis: entry.costBasis,
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

const FAMILY_ORDER = ['fable', 'opus', 'sonnet', 'haiku']

function singleToolResult(message: ApiMessage): boolean {
  const content = message.content
  if (!Array.isArray(content)) {
    return false
  }
  return content.filter((block) => block.type === 'tool_result').length === 1
}

// The goal pair: a failed `/goal` check, and the hook's own start prompt (`isMeta`, which a resumed transcript drops).
const SYNTHETIC_USER_PREFIXES = [
  '<task-notification>',
  '<local-command-caveat>',
  '<shell-exited>',
  'Stop hook feedback:\n[',
  'A session-scoped Stop hook is now active with condition:',
]

export function isSyntheticUserText(message: ApiMessage): boolean {
  const content = message.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.find((block): block is TextBlock => block.type === 'text')?.text
        : undefined
  if (typeof text !== 'string') {
    return false
  }
  const head = text.trimStart()
  return SYNTHETIC_USER_PREFIXES.some((prefix) => head.startsWith(prefix))
}

export function toApiMessage(message: unknown): ApiMessage {
  const m = message as {
    role?: 'user' | 'assistant'
    content: string | ContentBlock[]
    model?: string
    stop_reason?: string | null
    usage?: ApiMessage['usage']
  }
  return {
    role: m.role ?? 'assistant',
    content: m.content,
    model: m.model,
    stop_reason: m.stop_reason,
    usage: m.usage,
  }
}

export type UsageRateLimits = {
  subscription_type?: string | null
  rate_limits_available?: boolean
  rate_limits?: {
    five_hour?: UsageWindow
    seven_day?: UsageWindow
    seven_day_opus?: UsageWindow
    seven_day_sonnet?: UsageWindow
    seven_day_oauth_apps?: UsageWindow
    model_scoped?: Array<{ display_name?: unknown; utilization: number | null; resets_at?: string | null } | null>
  } | null
}

type UsageWindow = { utilization: number | null; resets_at?: string | null } | null | undefined

// The turn's rate_limit_event reports a fraction (0.93); the protocol and the `/usage` poll speak percent (93).
function pushedPercent(fraction: number | undefined): number | undefined {
  return fraction !== undefined && Number.isFinite(fraction) ? Math.round(fraction * 1000) / 10 : undefined
}

// The push names the per-model weekly bucket only as overage-included; Fable is the one model in it (2026-12-18), and
// the `/usage` poll, which a setup-token profile cannot reach, keys the same window `seven_day_fable`.
const PUSHED_WINDOW_KEYS: Record<string, string> = { seven_day_overage_included: 'seven_day_fable' }

type PushedWindow = { utilization?: number; resetsAt?: number; status?: RateLimitInfo['status'] }

export function rateLimitEventsFromPush(info: SDKRateLimitInfo): SessionEventBody[] {
  const primary: SessionEventBody = {
    type: 'rate_limit',
    info: {
      status: info.status,
      rateLimitType: info.rateLimitType && (PUSHED_WINDOW_KEYS[info.rateLimitType] ?? info.rateLimitType),
      utilization: pushedPercent(info.utilization),
      resetsAt: info.resetsAt,
      isUsingOverage: info.isUsingOverage,
    },
  }
  const unified = (info as { unifiedWindows?: Record<string, PushedWindow | null> }).unifiedWindows ?? {}
  const others = Object.entries(unified).flatMap(([type, window]): SessionEventBody[] =>
    !window || type === info.rateLimitType || !window.status
      ? []
      : [
          {
            type: 'rate_limit',
            info: {
              status: window.status,
              rateLimitType: PUSHED_WINDOW_KEYS[type] ?? type,
              utilization: pushedPercent(window.utilization),
              resetsAt: window.resetsAt,
            },
          },
        ],
  )
  return [primary, ...others]
}

export function rateLimitEventsFromUsage(usage: UsageRateLimits): SessionEventBody[] {
  if (!usage.rate_limits_available || !usage.rate_limits) {
    return []
  }
  const limits = usage.rate_limits
  const windows = new Map<string, RateLimitInfo>()
  const push = (rateLimitType: string, window: UsageWindow): void => {
    if (!window || windows.get(rateLimitType)?.utilization !== undefined) {
      return
    }
    const resetsAt = typeof window.resets_at === 'string' ? Date.parse(window.resets_at) : NaN
    const utilization = Number.isFinite(window.utilization) ? window.utilization : null
    if (utilization === null && !Number.isFinite(resetsAt)) {
      return
    }
    const reset = Number.isFinite(resetsAt) ? resetsAt / 1000 : windows.get(rateLimitType)?.resetsAt
    windows.set(rateLimitType, {
      status: utilization === null ? 'unknown' : 'allowed',
      rateLimitType,
      ...(utilization !== null ? { utilization } : {}),
      ...(reset !== undefined ? { resetsAt: reset } : {}),
    })
  }
  push('five_hour', limits.five_hour)
  push('seven_day', limits.seven_day)
  push('seven_day_opus', limits.seven_day_opus)
  push('seven_day_sonnet', limits.seven_day_sonnet)
  push('seven_day_oauth_apps', limits.seven_day_oauth_apps)
  for (const bucket of Array.isArray(limits.model_scoped) ? limits.model_scoped : []) {
    if (typeof bucket?.display_name !== 'string') {
      continue
    }
    const slug = bucket.display_name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
    if (slug) {
      push(`seven_day_${slug}`, bucket)
    }
  }
  return Array.from(windows.values(), (info) => ({ type: 'rate_limit', info }))
}

// `config` carries a stdio server's env and an HTTP server's headers, routinely API tokens:
// this is the one place they are dropped, and they must stay dropped.
export function mcpStatusInfo(status: McpServerStatus): McpServerStatusInfo {
  const config = status.config as { type?: string; command?: string; args?: string[]; url?: string } | undefined
  const transport = config?.type ?? (config?.command ? 'stdio' : undefined)
  return {
    name: status.name,
    status: status.status,
    scope: status.scope,
    error: status.error,
    serverInfo: status.serverInfo,
    transport: transport === 'stdio' || transport === 'http' || transport === 'sse' || transport === 'sdk' ? transport : undefined,
    command: config?.command,
    args: config?.args,
    url: config?.url,
    tools: status.tools?.map((tool) => {
      // The SDK's own type stops at the three hints, but the CLI forwards the server's tool
      // record whole, so a spec `title` is worth probing for and never worth relying on.
      const probe = tool as { title?: unknown; annotations?: { title?: unknown } }
      const title = probe.title ?? probe.annotations?.title
      return {
        name: tool.name,
        title: sanitizeToolTitle(typeof title === 'string' ? title : undefined, tool.name),
        description: tool.description,
        annotations: tool.annotations,
      }
    }),
  }
}

export type SdkModelInfo = {
  value: string
  resolvedModel?: string
  displayName: string
  description?: string
  supportedEffortLevels?: string[]
  supportsEffort?: boolean
}

export function defaultModelFromSdk(models: readonly SdkModelInfo[]): string | undefined {
  return models.find((model) => model.value === 'default')?.resolvedModel
}

export function modelOptionsFromSdk(models: readonly SdkModelInfo[]): ModelOption[] {
  const rows = models.filter((model) => model.value !== 'default')
  const derivedCounts = new Map<string, number>()
  for (const model of rows) {
    const derived = friendlyModelName(model.resolvedModel ?? model.value)
    if (derived) {
      derivedCounts.set(derived, (derivedCounts.get(derived) ?? 0) + 1)
    }
  }

  const seenFamilies = new Set<string>()
  const options: ModelOption[] = rows.map((model) => {
    const family = modelFamily(model.resolvedModel ?? model.value)
    const primary = !seenFamilies.has(family)
    seenFamilies.add(family)
    const derived = friendlyModelName(model.resolvedModel ?? model.value)
    return {
      value: model.value,
      resolvedModel: model.resolvedModel,
      displayName: derived && derivedCounts.get(derived) === 1 ? derived : model.displayName,
      description: model.description,
      primary,
      reasoningEfforts: model.supportedEffortLevels ?? (model.supportsEffort === true ? undefined : []),
    }
  })

  return options
    .map((option, index) => ({ option, index }))
    .sort((a, b) => {
      const rankA = familyRank(a.option)
      const rankB = familyRank(b.option)
      return rankA === rankB ? a.index - b.index : rankA - rankB
    })
    .map(({ option }) => option)
}

function familyRank(option: ModelOption): number {
  const rank = FAMILY_ORDER.indexOf(modelFamily(option.resolvedModel ?? option.value))
  return rank === -1 ? FAMILY_ORDER.length : rank
}

// The shared id-parsing prelude: strip the '[variant]' suffix, lowercase, split on '-', drop the 'claude' prefix.
function modelIdParts(id: string): string[] {
  const withoutVariant = id.split('[')[0] ?? id
  const parts = withoutVariant.toLowerCase().split('-').filter(Boolean)
  if (parts[0] === 'claude') {
    parts.shift()
  }
  return parts
}

export function friendlyModelName(id: string): string | null {
  const parts = modelIdParts(id)
  const family = parts.shift()
  if (!family) {
    return null
  }
  const version = parts.filter((part) => !/^\d{8}$/.test(part))
  if (version.length === 0 || version.some((part) => !/^\d+$/.test(part))) {
    return null
  }
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.join('.')}`
}

function modelFamily(id: string): string {
  const parts = modelIdParts(id)
  return parts[0] ?? id
}

export function writesLostNotice(code: string, lost: readonly string[]): string {
  const cause = code === 'EDQUOT' ? 'the disk quota is used up' : code === 'ENOSPC' ? 'the disk is full' : code
  const what = [
    lost.includes('transcript') ? 'part of the session transcript' : undefined,
    lost.includes('global_config') ? 'changes to ~/.claude.json' : undefined,
  ]
    .filter(Boolean)
    .join(' and ')
  const resume = lost.includes('transcript') ? ' Resuming this conversation later may miss part of it.' : ''
  return `Claude Code could not save ${what || 'its session data'} (${cause}).${resume}`
}

export function normalizeSdkMessage(msg: SDKMessage): SessionEventBody | null {
  switch (msg.type) {
    case 'assistant': {
      return {
        type: 'assistant_message',
        message: toApiMessage(msg.message),
        parentToolUseId: msg.parent_tool_use_id,
        uuid: msg.uuid,
      }
    }
    case 'user': {
      const message = toApiMessage(msg.message)
      return {
        type: 'user_message',
        message,
        parentToolUseId: msg.parent_tool_use_id,
        replay: 'isReplay' in msg && msg.isReplay === true ? true : undefined,
        synthetic: msg.isSynthetic === true || msg.origin?.kind === 'task-notification' || isSyntheticUserText(message) ? true : undefined,
        patch: singleToolResult(message) ? filePatchFromToolResult(msg.tool_use_result) : undefined,
        uuid: msg.uuid,
      }
    }
    case 'stream_event': {
      return {
        type: 'stream_delta',
        event: msg.event as { type: string; [key: string]: unknown },
        parentToolUseId: msg.parent_tool_use_id,
        uuid: msg.uuid,
      }
    }
    case 'result': {
      return {
        type: 'turn_result',
        subtype: msg.subtype,
        isError: msg.is_error,
        durationMs: msg.duration_ms,
        numTurns: msg.num_turns,
        totalCostUsd: msg.total_cost_usd,
        result: msg.subtype === 'success' ? msg.result : undefined,
        errors: msg.subtype === 'success' ? undefined : msg.errors,
        usage: msg.usage,
        usageByModel: byModelFromSdk(msg.modelUsage),
      }
    }
    case 'conversation_reset': {
      return { type: 'conversation_reset', sdkSessionId: msg.new_conversation_id }
    }
    case 'rate_limit_event': {
      return rateLimitEventsFromPush(msg.rate_limit_info)[0] ?? null
    }
    case 'system': {
      if (msg.subtype === 'init' || msg.subtype === 'session_state_changed') {
        return null
      }
      if (msg.subtype === 'session_writes_lost') {
        return { type: 'session_error', message: writesLostNotice(msg.error_code, msg.lost) }
      }
      return { type: 'sdk_event', payload: msg as unknown as { type: string } }
    }
    default: {
      return { type: 'sdk_event', payload: msg as unknown as { type: string } }
    }
  }
}
