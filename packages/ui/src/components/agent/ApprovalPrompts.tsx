import type { ComponentType } from 'react'
import { parseUserQuestions, type PermissionRequest } from '@workerdeck/protocol'
import { TerminalPermissionPrompt } from '../terminal/PermissionPrompt.tsx'
import { TerminalShellProposalPrompt } from '../terminal/ShellProposalPrompt.tsx'
import { shellProposalOf } from '../../lib/shell-request.ts'
import { TerminalAgentCreatePrompt } from '../terminal/AgentCreatePrompt.tsx'
import { agentCreateProposalOf } from '../../lib/agent-create.ts'
import { TerminalAgentUpdatePrompt } from '../terminal/AgentUpdatePrompt.tsx'
import { agentUpdateProposalOf } from '../../lib/agent-update.ts'
import { TerminalQuestionPrompt } from '../terminal/QuestionPrompt.tsx'
import { TerminalSurface } from '../terminal/surface.tsx'
import type { TerminalAffordances } from '../terminal/affordances.tsx'

// Deliberately the built-in prompts' own callback shapes, so `TerminalPermissionPrompt` stays a
// drop-in fallback for an input a host declines to draw.
export interface ApprovalPromptProps {
  request: PermissionRequest
  onApprove: (requestId: string, updatedInput?: Record<string, unknown>) => void
  onDeny: (requestId: string, message?: string, interrupt?: boolean) => void
}

type ApprovalPromptsProps = {
  requests: readonly PermissionRequest[]
  width?: number
  fontSize?: number
  lineHeight?: number
  affordances?: TerminalAffordances | boolean
  hostPrompts?: Record<string, ComponentType<ApprovalPromptProps>>
  // The card form: yellow rules on a wash, and a plain permission says when it was asked.
  card?: { askedAt: (toolUseId: string) => number | undefined }
  onApprove: ApprovalPromptProps['onApprove']
  onDeny: ApprovalPromptProps['onDeny']
}

export function hasQuestion(requests: readonly PermissionRequest[], hostPrompts?: ApprovalPromptsProps['hostPrompts']) {
  return !hostPrompts?.AskUserQuestion && requests.some(isQuestion)
}

function isQuestion(request: PermissionRequest) {
  return request.toolName === 'AskUserQuestion' && parseUserQuestions(request.input).length > 0
}

export function ApprovalPrompts({
  requests,
  width,
  fontSize,
  lineHeight,
  affordances,
  hostPrompts,
  card,
  onApprove,
  onDeny,
}: ApprovalPromptsProps) {
  const dismissQuestion = (id: string) => onDeny(id, 'Question dismissed by user')
  const question = hasQuestion(requests, hostPrompts)
  return (
    <div
      style={{ width }}
      className={width ? 'absolute inset-y-0 right-0 flex flex-col' : question ? 'flex max-h-[55%] min-h-0 flex-col' : 'pb-2'}
      data-approval-card={card ? '' : undefined}
    >
      <TerminalSurface
        fontSize={fontSize}
        lineHeight={lineHeight}
        affordances={affordances}
        bleed="1ch"
        style={width ? { paddingTop: 0 } : undefined}
        className={question ? 'term-transcript flex min-h-0 flex-auto flex-col overflow-y-auto' : 'term-transcript'}
      >
        {requests.map((request) => {
          // A host's entry overrides the built-in entries rather than racing them.
          const HostPrompt = hostPrompts?.[request.toolName]
          if (HostPrompt) {
            return <HostPrompt key={request.id} request={request} onApprove={onApprove} onDeny={onDeny} />
          }
          if (shellProposalOf(request)) {
            return <TerminalShellProposalPrompt key={request.id} request={request} onApprove={onApprove} onDeny={onDeny} />
          }
          if (agentCreateProposalOf(request)) {
            return <TerminalAgentCreatePrompt key={request.id} request={request} onApprove={onApprove} onDeny={onDeny} />
          }
          if (agentUpdateProposalOf(request)) {
            return <TerminalAgentUpdatePrompt key={request.id} request={request} onApprove={onApprove} onDeny={onDeny} />
          }
          return isQuestion(request) ? (
            <TerminalQuestionPrompt
              tabEscapes={width !== undefined}
              className={requests.length === 1 ? 'min-h-0 flex-auto' : 'max-h-full shrink-0'}
              key={request.id}
              request={request}
              onAnswer={onApprove}
              onDismiss={dismissQuestion}
            />
          ) : (
            <TerminalPermissionPrompt
              key={request.id}
              request={request}
              onApprove={onApprove}
              onDeny={onDeny}
              card={card ? { askedAt: card.askedAt(request.toolUseId) } : undefined}
            />
          )
        })}
      </TerminalSurface>
    </div>
  )
}
