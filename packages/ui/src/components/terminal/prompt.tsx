import { useEffect, useRef, type ReactNode } from 'react'
import { choiceKeyAction } from '../../lib/choice-keys.ts'
import { cn } from '../../lib/utils.ts'
import { Blank, Ink, Row } from './row.tsx'

export function Rule({ dashed }: { dashed?: boolean }) {
  return <div className={cn('term-rule-row', dashed && 'term-rule-dashed')} aria-hidden />
}

export function Hint({ children }: { children: ReactNode }) {
  return <Row tone="faint">{children}</Row>
}

export function Box({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('term-box', className)}>{children}</div>
}

export function PromptTitle({ title, subject }: { title: string; subject?: string }) {
  return (
    <>
      <Row tone="blue" bold>
        {title}
      </Row>
      {subject ? <Row tone="dim">{subject}</Row> : null}
    </>
  )
}

export type Choice = {
  key: string
  label: string
  description?: string
  checked?: boolean
  marker?: 'check' | 'radio'
  selected?: boolean
  danger?: boolean
  detail?: ReactNode
}

const MARKERS = {
  check: ['[ ]', '[✓]'],
  radio: ['( )', '(•)'],
} as const

export interface ChoicesProps {
  options: Choice[]
  focused: number
  onFocus: (index: number) => void
  onChoose: (index: number) => void
  active?: boolean
  autoFocus?: boolean | 'idle'
  label: string
}

const RECOMMENDED = /\s*\(recommended\)\s*$/i

function ChoiceLabel({ label }: { label: string }) {
  const name = label.replace(RECOMMENDED, '')
  return name === label || !name ? (
    label
  ) : (
    <>
      {name} <Ink tone="blue">(recommended)</Ink>
    </>
  )
}

function isEditable(element: EventTarget | null): element is HTMLElement {
  return element instanceof HTMLElement && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable)
}

function isTyping(element: Element | null): boolean {
  if (!isEditable(element)) {
    return false
  }
  const text = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : (element.textContent ?? '')
  return text.trim().length > 0
}

function keyState(event: { key: string; repeat: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }) {
  const { key, repeat, ctrlKey, metaKey, altKey, shiftKey } = event
  return { key, repeat, ctrlKey, metaKey, altKey, shiftKey }
}

export function Choices({ options, focused, onFocus, onChoose, active = true, autoFocus = true, label }: ChoicesProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!active) {
      return
    }
    const focusIsInList = refs.current.some((row) => row !== null && row === document.activeElement)
    const editing = autoFocus === 'idle' ? isEditable(document.activeElement) : isTyping(document.activeElement)
    if (!focusIsInList && (!autoFocus || editing)) {
      return
    }
    refs.current[focused]?.focus()
  }, [active, focused, autoFocus])

  const move = (delta: number) => {
    if (options.length > 0) {
      onFocus((focused + delta + options.length) % options.length)
    }
  }

  return (
    <div
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        if (isEditable(event.target)) {
          return
        }
        const action = choiceKeyAction({ ...keyState(event), isComposing: event.nativeEvent.isComposing }, options.length)
        if (!action) {
          return
        }
        event.preventDefault()
        if (action.kind === 'move') {
          move(action.delta)
        } else if (action.kind === 'choose') {
          onFocus(action.index)
          onChoose(action.index)
        }
      }}
    >
      {options.map((option, index) => {
        const isFocused = index === focused
        return (
          <div key={option.key}>
            <button
              ref={(element) => {
                refs.current[index] = element
              }}
              type="button"
              tabIndex={isFocused ? 0 : -1}
              aria-pressed={option.checked}
              onFocus={() => onFocus(index)}
              onClick={() => onChoose(index)}
              className="term-press"
            >
              <Row
                columns={5}
                glyph={`${isFocused ? '❯' : ' '} ${index + 1}.`}
                glyphTone={isFocused ? 'fg' : 'faint'}
                tone={option.danger ? 'red' : option.selected ? 'green' : 'fg'}
                data-focused={isFocused ? '' : undefined}
              >
                {option.checked !== undefined ? (
                  <Ink tone={option.checked ? 'green' : 'faint'}>{MARKERS[option.marker ?? 'check'][option.checked ? 1 : 0]} </Ink>
                ) : null}
                <Ink bold={isFocused || option.selected}>
                  <ChoiceLabel label={option.label} />
                </Ink>
              </Row>
            </button>
            {option.description ? (
              <Row columns={5} tone="dim">
                {option.description}
              </Row>
            ) : null}
            {option.detail ? <div className="term-detail">{option.detail}</div> : null}
          </div>
        )
      })}
    </div>
  )
}

export function PromptInput({
  value,
  onChange,
  onSubmit,
  onCancel,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  placeholder?: string
}) {
  return (
    <Row columns={5} glyph="   ›" glyphTone="dim">
      <textarea
        autoFocus
        rows={1}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // The composer's contract, so the send key means the same thing everywhere:
          // Enter sends, Shift+Enter is the newline. `isComposing` keeps an IME's
          // candidate-confirming Enter from submitting a half-typed answer.
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            // The Enter that opened this input is still held: its repeats must not send it empty.
            if (!event.repeat) {
              onSubmit()
            }
          }
          if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
          }
        }}
        className="term-input"
      />
    </Row>
  )
}

export function TabStrip({
  tabs,
  active,
  onSelect,
}: {
  tabs: { key: string; label: string; glyph: string }[]
  active: number
  onSelect: (index: number) => void
}) {
  return (
    <Row glyph="←" glyphTone="faint">
      {tabs.map((tab, index) => (
        <button
          key={tab.key}
          type="button"
          tabIndex={-1}
          onClick={() => onSelect(index)}
          className={cn('term-tab', index === active && 'term-tab-active')}
        >
          {tab.glyph} {tab.label}
        </button>
      ))}
      <Ink tone="faint"> →</Ink>
    </Row>
  )
}

export { Blank }
