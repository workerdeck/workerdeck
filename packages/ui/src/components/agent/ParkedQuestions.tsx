import { useState } from 'react'
import type { ParkedQuestion, QuestionAnswer, QuestionAnswerItem } from '@workerdeck/protocol'
import { answered, chooseOption, packAnswer } from '../../lib/parked-questions.ts'
import { TerminalMarkdown } from '../terminal/markdown.tsx'
import { Choices, Rule } from '../terminal/prompt.tsx'
import { Ink, Row } from '../terminal/row.tsx'
import { TerminalSurface, type TerminalSurfaceProps } from '../terminal/surface.tsx'

interface ParkedQuestionsProps extends Pick<TerminalSurfaceProps, 'fontSize' | 'lineHeight' | 'affordances'> {
  open: ParkedQuestion[]
  width?: number
  minimized?: boolean
  blocking?: boolean
  buttonElsewhere?: boolean
  onReopen: () => void
  disabled?: boolean
  sending?: string
  onMinimize: () => void
  onAnswer: (id: string, answer: QuestionAnswer) => void
}

export function ParkedQuestionsButton({ count, blocking, onReopen }: { count: number; blocking?: boolean; onReopen: () => void }) {
  const label = `${count} ${count === 1 ? 'question' : 'questions'}`
  const action = blocking ? 'Open parked questions after approval' : 'Open parked questions'
  return (
    <button
      type="button"
      title={action}
      aria-label={`${action} (${label})`}
      onClick={onReopen}
      className="shrink-0 bg-(--term-yellow) px-[1ch] whitespace-nowrap text-bg hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--term-yellow)"
    >
      ? {label}
    </button>
  )
}

export function ParkedQuestions({ open, minimized, blocking, buttonElsewhere, onReopen, ...props }: ParkedQuestionsProps) {
  const [selected, setSelected] = useState<string>()
  const index = Math.max(
    0,
    open.findIndex((pack) => pack.id === selected),
  )
  const hidden = blocking || minimized
  return (
    <>
      {hidden && !buttonElsewhere && open.length > 0 ? (
        <div data-terminal className="flex shrink-0 justify-end px-3 py-1">
          <ParkedQuestionsButton count={open.length} blocking={blocking} onReopen={onReopen} />
        </div>
      ) : null}
      {open.map((pack, position) => (
        <Pack
          key={`${pack.id}:${pack.updatedAt}`}
          pack={pack}
          hidden={hidden || position !== index}
          open={open}
          index={position}
          select={setSelected}
          {...props}
        />
      ))}
    </>
  )
}

interface PackProps extends Omit<ParkedQuestionsProps, 'minimized' | 'blocking' | 'buttonElsewhere' | 'onReopen'> {
  hidden?: boolean
  pack: ParkedQuestion
  index: number
  select: (id: string) => void
}

function Pack({ pack, open, index, select, hidden, width, sending, disabled, onAnswer, onMinimize, ...surface }: PackProps) {
  const [page, setPage] = useState(0)
  const [cursor, setCursor] = useState(0)
  const [items, setItems] = useState<QuestionAnswerItem[]>(() => pack.items.map(() => ({ choices: [] })))
  if (hidden) {
    return null
  }
  const question = pack.items[page]!
  const current = items[page]!
  const answer = packAnswer(pack, items)
  const go = (next: number) => {
    setCursor(0)
    setPage(next)
  }
  const update = (next: QuestionAnswerItem) => setItems(items.map((item, i) => (i === page ? next : item)))
  const move = (delta: number) => select(open[(index + delta + open.length) % open.length]!.id)
  const many = items.length > 1
  const next = many && !answer
  const inactive = next ? !answered(current) : sending === pack.id || disabled || !answer
  return (
    <TerminalSurface
      {...surface}
      data-slot="parked-questions"
      role="region"
      aria-label="Parked questions"
      bleed="1ch"
      style={width ? { width, paddingTop: 0 } : undefined}
      className={width ? 'term-transcript absolute inset-y-0 right-0 flex flex-col' : 'term-transcript flex max-h-[55%] min-h-0 flex-col'}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onMinimize()
        }
      }}
    >
      <div className="mx-[-1ch] flex-auto overflow-y-auto px-[1ch]">
        <Rule />
        <div className="flex flex-wrap items-center gap-x-[1ch] pl-[var(--term-cell)]">
          <Ink tone="blue" bold>
            Parked {pack.id}
            {many ? `, ${page + 1} of ${items.length}` : ''}
          </Ink>
          {pack.updatedBy ? <Ink tone="dim">edited by {pack.updatedBy.name}</Ink> : null}
          <span className="ml-auto flex items-center">
            {open.length > 1 ? (
              <>
                <button type="button" className="term-tab hover:underline" aria-label="Previous pack" onClick={() => move(-1)}>
                  ←
                </button>
                <Ink tone="dim">
                  {index + 1}/{open.length}
                </Ink>
                <button type="button" className="term-tab hover:underline" aria-label="Next pack" onClick={() => move(1)}>
                  →
                </button>
              </>
            ) : null}
            <button type="button" className="term-tab hover:underline" onClick={onMinimize}>
              Minimize
            </button>
          </span>
        </div>
        {pack.context ? <TerminalMarkdown className="pl-[var(--term-cell)]">{pack.context}</TerminalMarkdown> : null}
        <div className="my-[var(--term-line)] flex flex-wrap pl-[var(--term-cell)]">
          {pack.items.map(({ header }, i) => (
            <button
              key={i}
              type="button"
              className={i === page ? 'term-tab term-tab-active' : 'term-tab hover:underline'}
              aria-pressed={page === i}
              onClick={() => go(i)}
            >
              {items[i]?.skipped ? '↷' : answered(items[i]!) ? '▣' : '▢'} {header}
            </button>
          ))}
        </div>
        <Row bold tone="bright">
          {question.question}
        </Row>
        <Choices
          key={page}
          autoFocus="idle"
          label={question.question}
          options={question.options.map(({ label, description }, i) => ({
            key: label,
            label: i === 0 ? `${label} (recommended)` : label,
            description,
            checked: current.choices.includes(label),
            marker: question.multiSelect ? 'check' : 'radio',
          }))}
          focused={cursor}
          onFocus={setCursor}
          onChoose={(i) => update(chooseOption(current, question.options[i]!.label, question.multiSelect))}
        />
        <Row glyph="›" glyphTone="dim">
          <textarea
            className="term-input"
            rows={1}
            aria-label={`Answer or note for ${question.header}`}
            placeholder="Type an answer or add a note"
            value={current.text ?? ''}
            onChange={(event) => update({ choices: current.choices, text: event.target.value })}
          />
        </Row>
      </div>
      <div className="shrink-0">
        <Rule dashed />
        <div className="flex flex-wrap items-center gap-x-[1ch]">
          <button
            type="button"
            className="term-tab hover:underline"
            onClick={() => {
              update(current.skipped ? { choices: [] } : { choices: [], skipped: true })
              if (!current.skipped && page + 1 < items.length) {
                go(page + 1)
              }
            }}
          >
            {current.skipped ? 'Undo skip' : 'Skip'}
          </button>
          <span className="ml-auto" />
          <button
            type="button"
            className={inactive ? 'term-tab' : 'term-tab term-tab-active'}
            disabled={inactive}
            onClick={() => {
              if (answer) {
                onAnswer(pack.id, answer)
              } else {
                go(items.findIndex((item) => !answered(item)))
              }
            }}
          >
            <Ink tone={inactive ? 'faint' : undefined}>{next ? 'Next →' : many ? 'Submit answers' : 'Submit answer'}</Ink>
          </button>
        </div>
      </div>
    </TerminalSurface>
  )
}
