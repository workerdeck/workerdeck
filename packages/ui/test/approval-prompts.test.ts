import { describe, expect, it } from 'vitest'
import type { ComponentType } from 'react'
import { TerminalPermissionPrompt } from '../src/components/terminal/PermissionPrompt.tsx'
import { TerminalShellProposalPrompt } from '../src/components/terminal/ShellProposalPrompt.tsx'
import type { ApprovalPromptProps } from '../src/components/agent/SessionPanel.tsx'

// The registry's whole fallback story is that a host registered for a tool can mount the
// built-in prompt for an input it does not want to draw. That only holds while both prompts
// stay assignable to the slot, and a stray required prop on either would break it silently.
describe('approvalPrompts', () => {
  it('accepts the built-in permission prompt as a drop-in fallback', () => {
    const prompt: ComponentType<ApprovalPromptProps> = TerminalPermissionPrompt
    expect(typeof prompt).toBe('function')
  })

  it('accepts the shell proposal prompt in the same slot, so a host can fall back to it for shell_propose', () => {
    const prompt: ComponentType<ApprovalPromptProps> = TerminalShellProposalPrompt
    expect(typeof prompt).toBe('function')
  })
})
