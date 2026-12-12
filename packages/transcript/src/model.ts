export type Author = {
  id?: string
  name: string
  kind?: 'person' | 'agent'
}

export type Attachment = {
  name?: string
  mediaType: string
  url?: string
  bytes?: number
}

export type ImageRef = {
  url: string
  mediaType?: string
  alt?: string
  bytes?: number
}

export type PatchHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export type FilePatch = {
  path?: string
  kind?: 'create' | 'update'
  hunks: PatchHunk[]
  truncated?: boolean
}

export type ToolStatus = 'pending' | 'running' | 'awaiting-approval' | 'done' | 'error' | 'denied'

export type ToolOutput = {
  text?: string
  images?: ImageRef[]
  truncated?: boolean
  totalChars?: number
}

type Base = {
  id: string
  parentId?: string
  at?: number
}

export type MessageItem = Base & {
  kind: 'message'
  role: 'user' | 'assistant'
  text: string
  author?: Author
  streaming?: boolean
  attachments?: Attachment[]
  queued?: boolean
}

export type ReasoningItem = Base & {
  kind: 'reasoning'
  text: string
  streaming?: boolean
}

export type ToolItem = Base & {
  kind: 'tool'
  name: string
  title?: string
  input: unknown
  status: ToolStatus
  output?: ToolOutput
  error?: string
  patch?: FilePatch
  live?: string
  endedAt?: number
  answeredBy?: { author: Author; decision: 'allow' | 'deny' }
}

export type NoticeItem = Base & {
  kind: 'notice'
  level: 'info' | 'warning' | 'error'
  text: string
}

export type TurnEndItem = Base & {
  kind: 'turn-end'
  durationMs?: number
  costUsd?: number
  error?: string
}

export type CompactionItem = Base & {
  kind: 'compaction'
  pending?: boolean
  tokensBefore?: number
  tokensAfter?: number
}

export type FileItem = Base & {
  kind: 'file'
  name: string
  url?: string
  bytes?: number
  description?: string
}

export type CustomItem = Base & {
  kind: 'custom'
  type: string
  data: unknown
}

export type TranscriptItem =
  | MessageItem
  | ReasoningItem
  | ToolItem
  | NoticeItem
  | TurnEndItem
  | CompactionItem
  | FileItem
  | CustomItem

export type PromptOption = { id: string; label: string; tone?: 'allow' | 'deny' }

export type ApprovalPrompt = {
  kind: 'approval'
  id: string
  toolId?: string
  title?: string
  detail?: string
  options: PromptOption[]
}

export type QuestionPrompt = {
  kind: 'question'
  id: string
  questions: { header?: string; question: string; options: { label: string; description?: string }[]; multiSelect?: boolean }[]
}

export type Prompt = ApprovalPrompt | QuestionPrompt

export type PromptAnswer =
  | { kind: 'option'; optionId: string; note?: string }
  | { kind: 'answers'; answers: string[][] }
  | { kind: 'dismiss'; note?: string }

export type LiveStatus = {
  state: 'idle' | 'starting' | 'working'
  since?: number
  activity?: string
  tokens?: number
}

export type Transcript = {
  items: TranscriptItem[]
  live?: LiveStatus
  prompts?: Prompt[]
}
