export type AgentLabel = { sessionId: string; name: string }

export type QuestionItem = {
  header: string
  question: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}

export type QuestionAnswerItem = { choices: string[]; text?: string; skipped?: true }

export type QuestionAnswer = { items: QuestionAnswerItem[]; updatedAt?: number }

export type ParkedQuestion = {
  id: string
  items: QuestionItem[]
  context?: string
  askedBy: AgentLabel
  askedAt: number
  updatedAt: number
  updatedBy?: AgentLabel
  state: 'open' | 'answered' | 'withdrawn'
  answer?: { items: QuestionAnswerItem[]; at: number }
  withdrawn?: { reason: string; by: AgentLabel; at: number }
}
