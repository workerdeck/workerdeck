import { useState } from 'react'
import type { PermissionRequest, UserQuestion } from '@workerdeck/protocol'
import { parseUserQuestions } from '@workerdeck/protocol'
import { cn } from '../../lib/utils.ts'
import { answerFor, answersFor, useQuestionAnswers, type Selection } from '../../lib/question-answers.ts'
import { Box, Choices, PromptInput, Rule, TabStrip, type Choice } from './prompt.tsx'
import { Blank, Ink, Row } from './row.tsx'

export interface TerminalQuestionPromptProps {
  tabEscapes?: boolean
  request: PermissionRequest
  onAnswer: (requestId: string, updatedInput: Record<string, unknown>) => void
  onDismiss: (requestId: string, message?: string) => void
  className?: string
}

export function TerminalQuestionPrompt({ request, onAnswer, onDismiss, tabEscapes, className }: TerminalQuestionPromptProps) {
  const questions = parseUserQuestions(request.input)
  return (
    <QuestionForm
      tabEscapes={tabEscapes}
      questions={questions}
      onSubmit={(selections) => onAnswer(request.id, { ...request.input, answers: answersFor(questions, selections) })}
      onDismiss={() => onDismiss(request.id, 'Question dismissed by user')}
      className={className}
    />
  )
}

export interface QuestionFormProps {
  questions: UserQuestion[]
  onSubmit: (selections: Selection[]) => void
  // Absent: the form offers no way out but an answer.
  onDismiss?: () => void
  // Tab past the last tab, or Shift+Tab before the first, leaves the form instead of stopping there.
  tabEscapes?: boolean
  className?: string
}

export function QuestionForm({ questions, onSubmit, onDismiss, tabEscapes = false, className }: QuestionFormProps) {
  const { selections, selectionFor, answered, complete, update, toggle, toggleOther } = useQuestionAnswers(questions)
  const [cursors, setCursors] = useState<number[]>(() => questions.map(() => 0))
  const [tab, setTab] = useState(0)
  const [reviewCursor, setReviewCursor] = useState(0)

  const review = tab >= questions.length
  const selection = selectionFor(tab)

  const submit = () => onSubmit(selections)

  const move = (delta: number) => setTab((current) => Math.min(questions.length, Math.max(0, current + delta)))

  return (
    <div
      data-slot="question-prompt"
      className={cn('flex flex-col', className)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onDismiss) {
          event.preventDefault()
          onDismiss()
          return
        }
        if (event.key === 'Tab') {
          if (tabEscapes && (event.shiftKey ? tab === 0 : tab === questions.length)) {
            return
          }
          event.preventDefault()
          move(event.shiftKey ? -1 : 1)
        }
      }}
    >
      <div key={tab} className="mx-[-1ch] flex-auto overflow-y-auto px-[1ch]">
        <Rule />
        <TabStrip
          tabs={[
            ...questions.map((question, index) => ({
              key: `q${index}`,
              label: question.header || `Question ${index + 1}`,
              glyph: answered(index) ? '▣' : '▢',
            })),
            { key: 'submit', label: 'Submit', glyph: '✓' },
          ]}
          active={tab}
          onSelect={setTab}
        />
        <Blank />
        {review ? (
          <ReviewStep questions={questions} answers={questions.map((_, index) => answerFor(selectionFor(index)))} complete={complete} />
        ) : (
          <QuestionStep
            question={questions[tab]!}
            selection={selection}
            cursor={cursors[tab] ?? 0}
            onCursor={(next) => setCursors((prev) => prev.map((c, i) => (i === tab ? next : c)))}
            onToggle={(label) => toggle(tab, label)}
            onOther={(patch) => update(tab, patch)}
            onToggleOther={() => toggleOther(tab)}
            onAdvance={() => move(1)}
            onDismiss={onDismiss}
          />
        )}
      </div>
      <div className="shrink-0">
        <Rule dashed />
        {review ? (
          <Choices
            label="Submit answers"
            options={[
              { key: 'submit', label: complete ? 'Submit answers' : 'Submit anyway' },
              ...(onDismiss ? [{ key: 'cancel', label: 'Cancel', danger: true }] : []),
            ]}
            focused={reviewCursor}
            onFocus={setReviewCursor}
            onChoose={(index) => (index === 0 ? submit() : onDismiss?.())}
          />
        ) : (
          <div className="flex justify-end">
            <button type="button" className="term-tab term-tab-active" onClick={() => move(1)}>
              Next →
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function QuestionStep({
  question,
  selection,
  cursor,
  onCursor,
  onToggle,
  onOther,
  onToggleOther,
  onAdvance,
  onDismiss,
}: {
  question: UserQuestion
  selection: Selection
  cursor: number
  onCursor: (index: number) => void
  onToggle: (label: string) => void
  onOther: (patch: Partial<Selection>) => void
  onToggleOther: () => void
  onAdvance: () => void
  onDismiss?: () => void
}) {
  const multiSelect = question.multiSelect === true

  const options: Choice[] = [
    ...question.options.map((option, index): Choice => {
      const selected = selection.labels.includes(option.label)
      return {
        key: option.label,
        label: option.label,
        description: option.description,
        checked: multiSelect ? selected : undefined,
        marker: 'check',
        selected: !multiSelect && selected,
        detail:
          option.preview && cursor === index ? (
            <Box>
              {option.preview.split('\n').map((line, row) => (
                <Row key={row} columns={0} tone="dim">
                  {line || ' '}
                </Row>
              ))}
            </Box>
          ) : undefined,
      }
    }),
    {
      key: '__other',
      label: 'Other…',
      checked: selection.otherActive,
      marker: 'check' as const,
      detail: selection.otherActive ? (
        <PromptInput
          value={selection.other}
          onChange={(value) => onOther({ other: value })}
          onSubmit={onAdvance}
          onCancel={() => onOther({ otherActive: false, other: '' })}
          placeholder="Type your own answer"
        />
      ) : undefined,
    },
    ...(multiSelect ? [{ key: '__next', label: 'Next' }] : []),
    ...(onDismiss ? [{ key: '__chat', label: 'Chat about this' }] : []),
  ]

  return (
    <>
      <Row bold tone="bright">
        {question.question}
      </Row>
      <Blank />
      <Choices
        label={question.question}
        options={options}
        focused={cursor}
        active={!selection.otherActive}
        onFocus={onCursor}
        onChoose={(index) => {
          if (index < question.options.length) {
            onToggle(question.options[index]!.label)
            if (!multiSelect) {
              onAdvance()
            }
            return
          }
          if (index === question.options.length) {
            onToggleOther()
            return
          }
          if (multiSelect && index === question.options.length + 1) {
            onAdvance()
            return
          }
          onDismiss?.()
        }}
      />
    </>
  )
}

function ReviewStep({ questions, answers, complete }: { questions: UserQuestion[]; answers: string[]; complete: boolean }) {
  return (
    <>
      <Row bold tone="bright">
        Review your answers
      </Row>
      <Blank />
      {questions.map((question, index) => (
        <div key={index}>
          <Row glyph="●" glyphTone="dim">
            {question.question}
          </Row>
          <Row indent={1} glyph="→" glyphTone="green">
            <Ink tone={answers[index] ? 'green' : 'faint'}>{answers[index] || 'not answered'}</Ink>
          </Row>
        </div>
      ))}
      <Blank />
      <Row>{complete ? 'Ready to submit your answers?' : 'Some questions are unanswered.'}</Row>
    </>
  )
}
