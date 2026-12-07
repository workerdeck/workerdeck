import type { QuestionBehavior } from '@workerdeck/protocol'

export type QuestionBehaviorMeta = {
  value: QuestionBehavior
  label: string
  description: string
}

export const QUESTION_BEHAVIORS: QuestionBehaviorMeta[] = [
  { value: 'auto', label: 'Auto-answer', description: 'pick each question’s recommended option' },
  { value: 'ask', label: 'Ask', description: 'wait for a watcher or webhook controller to answer' },
  { value: 'deny', label: 'Disabled', description: 'the agent is told to decide on its own' },
]
