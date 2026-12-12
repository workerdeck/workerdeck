import { useState } from 'react'
import type { PermissionRequest } from '@workerdeck/protocol'
import { toolInputPreview } from '../../lib/format.ts'
import { permissionPromptModel } from '../../lib/permission-prompt.ts'
import { shellRequestLines } from '../../lib/shell-request.ts'
import { TerminalDiff, previewPatch } from './diff.tsx'
import { TerminalMarkdown } from './markdown.tsx'
import { Choices, Hint, PromptInput, PromptTitle, Rule } from './prompt.tsx'
import { Blank, Ink, Row } from './row.tsx'
import { useTicker } from './items.tsx'

const PLAN_SCROLL = { maxHeight: 'min(24rem, 50vh)', overflowY: 'auto' } as const

export interface TerminalPermissionPromptProps {
  request: PermissionRequest
  onApprove: (requestId: string) => void
  onDeny: (requestId: string, message?: string, interrupt?: boolean) => void
  // The card form: 'Approval needed · asked Ns ago' over `Name(command)`, in place of the title.
  card?: { askedAt?: number }
  className?: string
}

export function TerminalPermissionPrompt({ request, onApprove, onDeny, card, className }: TerminalPermissionPromptProps) {
  const [focused, setFocused] = useState(0)
  const [denying, setDenying] = useState(false)
  const [reason, setReason] = useState('')

  const deny = (interrupt: boolean) => {
    const message = reason.trim()
    onDeny(request.id, message || undefined, interrupt || undefined)
    setReason('')
    setDenying(false)
  }

  const model = permissionPromptModel(request)
  const { plan, shell, heading } = model
  const patch = plan || shell ? undefined : previewPatch(request.input)
  const summary = plan || shell ? '' : toolInputPreview(request.input)
  const subject = patch?.path ?? (summary || undefined)
  const carded = card !== undefined && !plan && !shell
  const said = (request.input as { description?: unknown } | null)?.description
  const description = model.description ?? (carded && typeof said === 'string' && said !== subject ? said : undefined)

  const reasonInput = denying ? (
    <PromptInput
      value={reason}
      onChange={setReason}
      onSubmit={() => deny(false)}
      onCancel={() => setDenying(false)}
      placeholder={model.denyPlaceholder}
    />
  ) : undefined

  const options = model.choices.map((choice) => ({
    key: choice.key,
    label: choice.option,
    danger: choice.danger,
    detail: choice.key === 'deny' ? reasonInput : undefined,
  }))

  return (
    <div
      data-slot="permission-prompt"
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          deny(false)
        }
      }}
    >
      <Rule />
      {carded ? <CardTitle request={request} subject={subject} description={description} askedAt={card?.askedAt} /> : <PromptTitle title={heading} subject={subject} />}
      <Blank />
      {plan ? (
        <>
          <div style={PLAN_SCROLL}>
            <TerminalMarkdown>{plan}</TerminalMarkdown>
          </div>
          <Blank />
          <Rule dashed />
        </>
      ) : shell ? (
        <>
          {shellRequestLines(shell).map((line, index) => (
            <Row key={index} bold>
              {line}
            </Row>
          ))}
          <Blank />
          <Rule dashed />
        </>
      ) : patch ? (
        <>
          <TerminalDiff patch={patch} />
          <Blank />
          <Rule dashed />
        </>
      ) : description && !carded ? (
        <>
          <Row tone="dim">{description}</Row>
          <Blank />
        </>
      ) : null}
      {model.decisionReason ? <Row tone="faint">{model.decisionReason}</Row> : null}
      <Row>{model.question}</Row>
      <Choices
        label={heading}
        options={options}
        focused={focused}
        onFocus={setFocused}
        active={!denying}
        onChoose={(index) => {
          const key = model.choices[index]?.key
          if (key === 'allow') {
            onApprove(request.id)
          } else if (key === 'deny') {
            setDenying(true)
          } else if (key === 'stop') {
            deny(true)
          }
        }}
      />
      <Blank />
      <Hint>
        {denying
          ? 'Enter to send · Shift+Enter for a new line · Esc to go back'
          : 'Enter to select · ↑/↓ to navigate · 1-3 to choose · Esc to cancel'}
      </Hint>
      {card ? <Rule /> : null}
    </div>
  )
}

function askedAgo(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) {
    return `${seconds}s`
  }
  return seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`
}

function CardTitle({ request, subject, description, askedAt }: { request: PermissionRequest; subject?: string; description?: string; askedAt?: number }) {
  const now = useTicker(askedAt !== undefined)
  return (
    <>
      <Row>
        <Ink tone="yellow" bold>
          Approval needed
        </Ink>
        {askedAt === undefined ? null : <Ink tone="dim"> · asked {askedAgo(now - askedAt)} ago</Ink>}
      </Row>
      <Row>
        <Ink tone="dim">{request.displayName ?? request.toolName}(</Ink>
        <Ink bold>{subject ?? request.title ?? ''}</Ink>
        <Ink tone="dim">)</Ink>
      </Row>
      {description ? <Row tone="dim">{description}</Row> : null}
    </>
  )
}
