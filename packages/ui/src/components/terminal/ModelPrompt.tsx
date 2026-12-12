import { useState } from 'react'
import type { ApprovalPrompt, Prompt, PromptAnswer } from '@workerdeck/transcript'
import { Choices, Hint, PromptInput, PromptTitle, Rule } from './prompt.tsx'
import { QuestionForm } from './QuestionPrompt.tsx'
import { Blank, Row } from './row.tsx'

export interface ModelPromptProps {
  prompt: Prompt
  // What an approval is about when it carries no title of its own: the tool it gates.
  subject?: string
  onAnswer: (answer: PromptAnswer) => void
  className?: string
}

export function ModelPrompt({ prompt, subject, onAnswer, className }: ModelPromptProps) {
  if (prompt.kind === 'approval') {
    return <ApprovalForm prompt={prompt} subject={subject} onAnswer={onAnswer} className={className} />
  }
  return (
    <QuestionForm
      questions={prompt.questions.map((question) => ({ ...question, header: question.header ?? '' }))}
      onSubmit={(selections) =>
        onAnswer({
          kind: 'answers',
          answers: selections.map((selection) => {
            const other = selection.otherActive ? selection.other.trim() : ''
            return other ? [...selection.labels, other] : selection.labels
          }),
        })
      }
      onDismiss={() => onAnswer({ kind: 'dismiss' })}
      className={className}
    />
  )
}

function ApprovalForm({ prompt, subject, onAnswer, className }: Omit<ModelPromptProps, 'prompt'> & { prompt: ApprovalPrompt }) {
  const [focused, setFocused] = useState(0)
  const [noting, setNoting] = useState<string>()
  const [note, setNote] = useState('')

  const answer = (optionId: string, text = '') => onAnswer({ kind: 'option', optionId, ...(text && { note: text }) })

  return (
    <div
      data-slot="model-prompt"
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && noting !== undefined) {
          event.preventDefault()
          setNoting(undefined)
        }
      }}
    >
      <Rule />
      <PromptTitle title={prompt.title ?? 'Approval needed'} subject={subject} />
      <Blank />
      {prompt.detail ? (
        <>
          {prompt.detail.split('\n').map((line, index) => (
            <Row key={index} tone="dim">
              {line || ' '}
            </Row>
          ))}
          <Blank />
        </>
      ) : null}
      <Choices
        label={prompt.title ?? 'Approval needed'}
        options={prompt.options.map((option) => ({
          key: option.id,
          label: option.label,
          danger: option.tone === 'deny',
          detail:
            noting === option.id ? (
              <PromptInput
                value={note}
                onChange={setNote}
                onSubmit={() => answer(option.id, note.trim())}
                onCancel={() => setNoting(undefined)}
                placeholder="Say why (optional)"
              />
            ) : undefined,
        }))}
        focused={focused}
        onFocus={setFocused}
        active={noting === undefined}
        onChoose={(index) => {
          const option = prompt.options[index]
          if (!option) {
            return
          }
          if (option.tone === 'deny') {
            setNoting(option.id)
          } else {
            answer(option.id)
          }
        }}
      />
      <Blank />
      <Hint>
        {noting === undefined
          ? `Enter to select · ↑/↓ to navigate · 1-${Math.min(prompt.options.length, 9)} to choose`
          : 'Enter to send · Shift+Enter for a new line · Esc to go back'}
      </Hint>
    </div>
  )
}
