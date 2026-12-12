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

  function append({ id: messageId, parts, role }: UIMessageLike) {
    const attachments: Attachment[] = []
    let firstMessage: MessageItem | undefined
    for (const [index, part] of parts.entries()) {
      const id = `${messageId}:${index}`
      if ('toolCallId' in part) {
        items.push(toolItem(part, prompts))
      } else if (part.type === 'text') {
        if (role === 'system') {
          items.push({ id, kind: 'notice', level: 'info', text: part.text })
        } else {
          const message: MessageItem = { id, kind: 'message', role, text: part.text, streaming: part.state === 'streaming' }
          firstMessage ??= message
          items.push(message)
        }
      } else if (part.type === 'reasoning') {
        items.push({ id, kind: 'reasoning', text: part.text, streaming: part.state === 'streaming' })
      } else if (part.type === 'file' || part.type === 'reasoning-file') {
        if (role === 'user') {
          attachments.push({ name: part.filename, mediaType: part.mediaType, url: part.url })
        } else {
          items.push({ id, kind: 'file', name: part.filename ?? part.mediaType, url: part.url })
        }
      } else if (part.type === 'source-url') {
        items.push({ id, kind: 'file', name: part.title ?? part.url, url: part.url })
      } else if (part.type === 'source-document') {
        items.push({ id, kind: 'file', name: part.filename ?? part.title, description: part.title })
      } else if (part.type === 'steering-message') {
        append({ id, role: 'user', parts: part.parts })
      } else if (part.type === 'custom') {
        items.push({ id, kind: 'custom', type: part.kind, data: part })
      } else if ('data' in part) {
        items.push({ id, kind: 'custom', type: part.type, data: part.data })
      }
    }
    if (attachments.length) {
      if (firstMessage) {
        firstMessage.attachments = attachments
      } else {
        items.push({ id: `${messageId}:files`, kind: 'message', role: 'user', text: '', attachments })
      }
    }
  }

  for (const message of messages) {
    append(message)
  }
  return { items, live: options.live, prompts: prompts.length ? prompts : undefined }
}

function toolItem(part: ToolPart, prompts: ApprovalPrompt[]): ToolItem {
  const { toolCallId: id, title, approval } = part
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
