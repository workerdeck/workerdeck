import type { ShellInfo } from '@workerdeck/protocol'
import {
  shellAgentWriteLabel,
  shellGrantable,
  shellInfoFailed,
  shellInfoStatusText,
  shellKeepAwakeLabel,
  shellTitle,
} from '../terminal/shell-row.ts'
import { AgentWriteAction, KeepAwakeAction, KillShellAction } from '../terminal/affordances.tsx'
import { FrameStrip } from './FrameStrip.tsx'

export interface ShellStripProps {
  shell: ShellInfo | undefined
  label: string
  cols?: number
  onBack: () => void
  onKill?: () => void
  onAgentWrite?: (enabled: boolean) => void
  onKeepAwake?: (enabled: boolean) => void
  fontSize?: number
  lineHeight?: number
}

export function ShellStrip(props: ShellStripProps) {
  const { shell, label, cols, onBack, onKill, onAgentWrite, onKeepAwake, fontSize, lineHeight } = props
  const running = shell?.status === 'running'
  const failed = shell ? shellInfoFailed(shell) : false
  const name = shell ? shellTitle(shell) : label
  const status = shell ? shellInfoStatusText(shell) : undefined
  const width = cols ?? shell?.cols
  const detail = width === undefined ? undefined : `${width} cols`
  const granted = shell?.agentWrite === true
  const grant = shell && onAgentWrite && shellGrantable(shell) ? () => onAgentWrite(!granted) : undefined
  const held = shell?.keepAwake === true
  const hold = running && onKeepAwake ? () => onKeepAwake(!held) : undefined

  const actions = (
    <>
      {grant && shell ? <AgentWriteAction granted={granted} label={shellAgentWriteLabel(shell)} onToggle={grant} /> : null}
      {hold && shell ? <KeepAwakeAction held={held} label={shellKeepAwakeLabel(shell)} onToggle={hold} /> : null}
      {running && onKill ? <KillShellAction onKill={onKill} /> : null}
    </>
  )

  return (
    <FrameStrip
      kind="shell"
      name={name}
      status={status}
      detail={detail}
      failed={failed}
      live={running}
      onBack={onBack}
      actions={actions}
      fontSize={fontSize}
      lineHeight={lineHeight}
    />
  )
}
