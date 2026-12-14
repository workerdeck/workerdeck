import { useState } from 'react'
import type { AgentSettingChange, PermissionMode, PermissionRequest } from '@workerdeck/protocol'
import { agentRunsUnsupervised } from '../../lib/agent-create.ts'
import { agentSettingLabel, agentSettingValue, agentUpdateAlso } from '../../lib/agent-update.ts'
import { permissionPromptModel } from '../../lib/permission-prompt.ts'
import { permissionModeMeta } from '../agent/PermissionModeSelect.tsx'
import { Choices, Hint, PromptInput, PromptTitle, Rule } from './prompt.tsx'
import { Blank, Ink, Row } from './row.tsx'

export interface TerminalAgentUpdatePromptProps {
  request: PermissionRequest
  onApprove: (requestId: string, updatedInput?: Record<string, unknown>) => void
  onDeny: (requestId: string, message?: string, interrupt?: boolean) => void
  className?: string
}

function shown(change: AgentSettingChange, value: string | undefined): string {
  if (change.setting === 'permissionMode' && value !== undefined) {
    return permissionModeMeta(value as PermissionMode)?.label ?? value
  }
  return agentSettingValue(change.setting, value)
}

export function TerminalAgentUpdatePrompt({ request, onApprove, onDeny, className }: TerminalAgentUpdatePromptProps) {
  const [focused, setFocused] = useState(0)
  const [denying, setDenying] = useState(false)
  const [reason, setReason] = useState('')
  const model = permissionPromptModel(request)
  const proposal = model.agentUpdate
  if (!proposal) {
    return null
  }

  const deny = () => {
    const message = reason.trim()
    onDeny(request.id, message || undefined)
    setReason('')
    setDenying(false)
  }

  const title = model.heading
  const also = agentUpdateAlso(proposal)
  const reasonInput = denying ? (
    <PromptInput
      value={reason}
      onChange={setReason}
      onSubmit={deny}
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
      data-kind="agent-update"
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          deny()
        }
      }}
    >
      <Rule />
      <PromptTitle title={title} />
      <Blank />
      {model.description ? <Row tone="dim">{model.description}</Row> : null}
      {proposal.changes.map((change) => {
        const unsupervised = change.setting === 'permissionMode' && agentRunsUnsupervised(change.after as PermissionMode | undefined)
        return (
          <Row key={change.setting} tone={unsupervised ? 'yellow' : undefined}>
            <Ink tone="faint">{agentSettingLabel(change.setting)} </Ink>
            <Ink tone="dim">{shown(change, change.before)}</Ink>
            <Ink tone="faint">{' → '}</Ink>
            {unsupervised ? '⚠ ' : ''}
            {shown(change, change.after)}
            {unsupervised ? ': never asks you before it acts' : ''}
          </Row>
        )
      })}
      {also.length > 0 ? <Row tone="faint">{`also ${also.join(', ')}`}</Row> : null}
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
          }
        }}
      />
      <Blank />
      <Hint>
        {denying
          ? 'Enter to send · Shift+Enter for a new line · Esc to go back'
          : 'Enter to select · ↑/↓ to navigate · 1-2 to choose · Esc to cancel'}
      </Hint>
    </div>
  )
}
