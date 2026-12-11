import { useState } from 'react'
import type { PermissionRequest } from '@workerdeck/protocol'
import { AGENT_PROMPT_PREVIEW_LINES, agentCreateRuntime, agentPromptLines, agentRunsUnsupervised } from '../../lib/agent-create.ts'
import { permissionPromptModel } from '../../lib/permission-prompt.ts'
import { permissionModeMeta } from '../agent/PermissionModeSelect.tsx'
import { Choices, Hint, PromptInput, PromptTitle, Rule } from './prompt.tsx'
import { Blank, Ink, Row } from './row.tsx'

const PROMPT_SCROLL = { maxHeight: 'min(20rem, 40vh)', overflowY: 'auto' } as const

export interface TerminalAgentCreatePromptProps {
  request: PermissionRequest
  onApprove: (requestId: string, updatedInput?: Record<string, unknown>) => void
  onDeny: (requestId: string, message?: string, interrupt?: boolean) => void
  className?: string
}

export function TerminalAgentCreatePrompt({ request, onApprove, onDeny, className }: TerminalAgentCreatePromptProps) {
  const [focused, setFocused] = useState(0)
  const [denying, setDenying] = useState(false)
  const [reason, setReason] = useState('')
  const [expanded, setExpanded] = useState(false)
  const model = permissionPromptModel(request)
  const proposal = model.agent
  if (!proposal) {
    return null
  }

  const deny = (interrupt: boolean) => {
    const message = reason.trim()
    onDeny(request.id, message || undefined, interrupt || undefined)
    setReason('')
    setDenying(false)
  }

  const title = model.heading
  const mode = proposal.permissionMode
  const unsupervised = agentRunsUnsupervised(mode)
  const promptLines = agentPromptLines(proposal.prompt)
  const long = promptLines.length > AGENT_PROMPT_PREVIEW_LINES
  const shown = long && !expanded ? promptLines.slice(0, AGENT_PROMPT_PREVIEW_LINES) : promptLines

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
      data-kind="agent-create"
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          deny(false)
        }
      }}
    >
      <Rule />
      <PromptTitle title={title} />
      <Blank />
      {model.description ? <Row tone="dim">{model.description}</Row> : null}
      <Row>
        <Ink tone="faint">runs on </Ink>
        {agentCreateRuntime(proposal)}
      </Row>
      {mode ? (
        <Row tone={unsupervised ? 'yellow' : undefined}>
          <Ink tone="faint">permissions </Ink>
          {unsupervised ? '⚠ ' : ''}
          {permissionModeMeta(mode)?.label ?? mode}
          {unsupervised ? ': never asks you before it acts' : ''}
        </Row>
      ) : null}
      <Row>
        <Ink tone="faint">in </Ink>
        {proposal.cwd}
      </Row>
      {proposal.temporary ? <Row tone="magenta">temporary: reports back with agent_done, then retires</Row> : null}
      <Blank />
      <Row tone="faint">first prompt</Row>
      <div style={expanded ? PROMPT_SCROLL : undefined} data-slot="agent-create-prompt">
        {shown.map((line, index) => (
          <Row key={index} bold indent={1}>
            {line === '' ? ' ' : line}
          </Row>
        ))}
      </div>
      {long ? (
        <Row tone="faint">
          <button type="button" className="term-press term-link" onClick={() => setExpanded((open) => !open)}>
            {expanded ? 'show less' : `… +${promptLines.length - AGENT_PROMPT_PREVIEW_LINES} lines - show all`}
          </button>
        </Row>
      ) : null}
      <Blank />
      <Rule dashed />
      {model.decisionReason ? <Row tone="faint">{model.decisionReason}</Row> : null}
      <Row>{model.question}</Row>
      <Choices
        label={title}
        options={options}
        focused={focused}
        onFocus={setFocused}
        active={!denying}
        onChoose={(index) => {
          const key = options[index]?.key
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
    </div>
  )
}
