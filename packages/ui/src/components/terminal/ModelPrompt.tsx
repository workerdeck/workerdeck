import { useState } from 'react'
import type { ApprovalPrompt, Prompt, PromptAnswer } from '@workerdeck/transcript'
import { safeJson } from '../../lib/format.ts'
import { Choices, Hint, PromptInput, PromptTitle, Rule } from './prompt.tsx'
import { QuestionForm } from './QuestionPrompt.tsx'
import { Blank, Row } from './row.tsx'

const INPUT_SCROLL = { maxHeight: 'min(20rem, 40vh)', overflowY: 'auto' } as const

export interface ModelPromptProps {
  prompt: Prompt
  // What an approval is about: the tool it gates, in one line.
  subject?: string
  // The gated tool's whole input, behind a disclosure: the one-line subject cannot tell two long inputs apart.
  input?: unknown
  onAnswer: (answer: PromptAnswer) => void
  className?: string
}

export function ModelPrompt({ prompt, subject, input, onAnswer, className }: ModelPromptProps) {
  if (prompt.kind === 'approval') {
    return <ApprovalForm prompt={prompt} subject={subject} input={input} onAnswer={onAnswer} className={className} />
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
      tabEscapes
      className={className}
    />
  )
}

function ApprovalForm({ prompt, subject, input, onAnswer, className }: Omit<ModelPromptProps, 'prompt'> & { prompt: ApprovalPrompt }) {
  const [focused, setFocused] = useState(0)
  const [noting, setNoting] = useState<string>()
  const [note, setNote] = useState('')
  const [showInput, setShowInput] = useState(false)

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
      {input === undefined ? null : (
        <>
          <Row tone="faint">
            <button
              type="button"
              className="term-press term-link"
              aria-expanded={showInput}
              onClick={() => setShowInput((shown) => !shown)}
            >
              {showInput ? '▾ hide full input' : '▸ show full input'}
            </button>
          </Row>
          {showInput ? (
            <div style={INPUT_SCROLL}>
              {safeJson(input, 2)
                .split('\n')
                .map((line, index) => (
                  <Row key={index} tone="dim">
                    <span className="whitespace-pre-wrap">{line || ' '}</span>
                  </Row>
                ))}
            </div>
          ) : null}
        </>
      )}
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
