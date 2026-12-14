import { occurrenceIds, recordId, toolId } from './ids.ts'
import type { ApprovalPrompt, Attachment, LiveStatus, MessageItem, ToolItem, Transcript, TranscriptItem } from './model.ts'

type TextPart = { type: 'text' | 'reasoning'; text: string; state?: 'streaming' | 'done' }
type FilePart = { type: 'file' | 'reasoning-file'; mediaType: string; filename?: string; url: string }
type ToolPart = ({ type: `tool-${string}` } | { type: 'dynamic-tool'; toolName: string }) & {
  toolCallId: string
  title?: string
  input?: unknown
  rawInput?: unknown
  state:
    | 'input-streaming'
    | 'input-available'
    | 'approval-requested'
    | 'approval-responded'
    | 'output-available'
    | 'output-error'
    | 'output-denied'
  approval?: { id: string; approved?: boolean; requestReason?: string; reason?: string }
  output?: unknown
  preliminary?: boolean
  errorText?: string
}

type Part =
  | TextPart
  | FilePart
  | ToolPart
  | { type: 'source-url'; url: string; title?: string; sourceId: string }
  | { type: 'source-document'; title: string; filename?: string; sourceId: string; mediaType: string }
  | { type: 'step-start' }
  | { type: `data-${string}`; data: unknown; id?: string }
  | { type: 'custom'; kind: string }
  | { type: 'steering-message'; id: string; parts: readonly (TextPart | FilePart)[] }

export type UIMessageLike = {
  id: string
  role: 'system' | 'user' | 'assistant'
  parts: readonly Part[]
}

export type UIMessageOptions = { live?: LiveStatus }

export function fromUIMessages<M extends UIMessageLike>(messages: readonly M[], options: UIMessageOptions = {}): Transcript {
  const items: TranscriptItem[] = []
  const prompts: ApprovalPrompt[] = []
  const nextId = occurrenceIds()

  function append({ id: messageId, parts, role }: UIMessageLike, steering = false) {
    const attachments: Attachment[] = []
    let firstMessage: MessageItem | undefined
    for (const [index, part] of parts.entries()) {
      if (!part || typeof part !== 'object' || Array.isArray(part) || typeof part.type !== 'string') {
        continue
      }
      if (steering && part.type !== 'text' && part.type !== 'file') {
        continue
      }
      const id = `${messageId}:${index}`
      if (isToolPart(part)) {
        items.push(toolItem(part, nextId(toolId(part.toolCallId)), prompts))
      } else if (part.type === 'text' && typeof part.text === 'string') {
        if (role === 'system') {
          items.push({ id, kind: 'notice', level: 'info', text: part.text })
        } else {
          const message: MessageItem = { id, kind: 'message', role, text: part.text, streaming: part.state === 'streaming' }
          firstMessage ??= message
          items.push(message)
        }
      } else if (part.type === 'reasoning' && typeof part.text === 'string') {
        items.push({ id, kind: 'reasoning', text: part.text, streaming: part.state === 'streaming' })
      } else if (part.type === 'file' || part.type === 'reasoning-file') {
        if (typeof part.url !== 'string' || typeof part.mediaType !== 'string' || !optionalString(part.filename)) {
          continue
        }
        const mediaType = part.mediaType === 'image' ? 'image/*' : part.mediaType
        if (role === 'user' || (role === 'assistant' && part.type === 'file' && mediaType.startsWith('image/'))) {
          attachments.push({ name: part.filename, mediaType, url: part.url })
        } else {
          items.push({ id, kind: 'file', name: part.filename ?? part.mediaType, url: part.url })
        }
      } else if (part.type === 'source-url' && typeof part.url === 'string' && optionalString(part.title)) {
        items.push({ id, kind: 'file', name: part.title ?? part.url, url: part.url })
      } else if (part.type === 'source-document' && typeof part.title === 'string' && optionalString(part.filename)) {
        items.push({ id, kind: 'file', name: part.filename ?? part.title, description: part.title })
      } else if (part.type === 'steering-message' && Array.isArray(part.parts)) {
        append({ id, role: 'user', parts: part.parts }, true)
      } else if (part.type === 'custom' && typeof part.kind === 'string') {
        items.push({ id, kind: 'custom', type: part.kind, data: part })
      } else if (part.type.startsWith('data-') && part.type.length > 5 && 'data' in part) {
        items.push({ id, kind: 'custom', type: part.type, data: part.data })
      }
    }
    if (attachments.length && role !== 'system') {
      if (firstMessage) {
        firstMessage.attachments = attachments
      } else {
        items.push({ id: `${messageId}:files`, kind: 'message', role, text: '', attachments })
      }
    }
  }

  if (!Array.isArray(messages)) {
    return { items }
  }
  for (const message of messages) {
    if (
      !message ||
      typeof message !== 'object' ||
      Array.isArray(message) ||
      typeof message.id !== 'string' ||
      !Array.isArray(message.parts)
    ) {
      continue
    }
    const { role, parts } = message
    if (role === 'user' || role === 'assistant' || role === 'system') {
      append({ id: nextId(recordId('m', message.id)), role, parts })
    }
  }
  return { items, live: options?.live, prompts: prompts.length ? prompts : undefined }
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isToolPart(part: Part): part is ToolPart {
  if (!('toolCallId' in part) || typeof part.toolCallId !== 'string' || !optionalString(part.title)) {
    return false
  }
  if (part.type === 'dynamic-tool' ? typeof part.toolName !== 'string' : !part.type.startsWith('tool-') || part.type.length === 5) {
    return false
  }
  const approval = part.approval
  if (
    approval !== undefined &&
    (!approval ||
      typeof approval !== 'object' ||
      Array.isArray(approval) ||
      typeof approval.id !== 'string' ||
      !optionalString(approval.reason) ||
      !optionalString(approval.requestReason))
  ) {
    return false
  }
  switch (part.state) {
    case 'input-streaming':
    case 'input-available':
    case 'output-available': {
      return true
    }
    case 'output-error': {
      return typeof part.errorText === 'string'
    }
    case 'approval-requested': {
      return !!approval
    }
    case 'approval-responded': {
      return typeof approval?.approved === 'boolean'
    }
    case 'output-denied': {
      return approval?.approved === false
    }
    default: {
      return false
    }
  }
}

function toolItem(part: ToolPart, id: string, prompts: ApprovalPrompt[]): ToolItem {
  const { title, approval } = part
  const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5)
  const input = part.input === undefined ? part.rawInput : part.input
  const tool: ToolItem = { kind: 'tool', id, name, title, input, status: 'running' }
  switch (part.state) {
    case 'input-streaming': {
      tool.status = 'pending'
      break
    }
    case 'approval-requested': {
      tool.status = 'awaiting-approval'
      if (approval) {
        prompts.push({
          kind: 'approval',
          id: approval.id,
          toolId: id,
          title: title ?? name,
          detail: approval.requestReason,
          options: [
            { id: 'allow', label: 'Allow', tone: 'allow' },
            { id: 'deny', label: 'Deny', tone: 'deny' },
          ],
        })
      }
      break
    }
    case 'approval-responded':
    case 'output-denied': {
      if (part.state === 'output-denied' || approval?.approved === false) {
        tool.status = 'denied'
        tool.error = approval?.reason
      }
      break
    }
    case 'output-available': {
      const text = outputText(part.output)
      if (part.preliminary) {
        tool.live = text
      } else {
        tool.status = 'done'
        tool.output = { text }
      }
      break
    }
    case 'output-error': {
      tool.status = 'error'
      tool.error = part.errorText
      break
    }
  }
  return tool
}

function outputText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return '[Unserializable tool output]'
  }
}
