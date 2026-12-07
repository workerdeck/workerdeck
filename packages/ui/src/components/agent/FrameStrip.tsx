import type { ReactNode } from 'react'
import { Ink, Row } from '../terminal/row.tsx'
import { TerminalSurface } from '../terminal/surface.tsx'
import { WithActions } from '../terminal/affordances.tsx'

export type FrameKind = 'shell' | 'subagent'

export interface FrameStripProps {
  kind: FrameKind
  name: string
  status?: string
  detail?: string
  failed: boolean
  live: boolean
  onBack: () => void
  // Drawn at the strip's trailing edge, hung inline, which is why only the name stays the Back target.
  actions?: ReactNode
  fontSize?: number
  lineHeight?: number
}

const TERMINAL_TONE = { shell: { name: 'magenta', live: 'magenta' }, subagent: { name: 'green', live: 'mark' } } as const

export function FrameStrip({ kind, name, status, detail, failed, live, onBack, actions, fontSize, lineHeight }: FrameStripProps) {
  const tones = TERMINAL_TONE[kind]
  const line = (label: ReactNode) => (
    <Row glyph="←" glyphTone="dim" indent={1} tone={failed ? 'red' : tones.name}>
      {label}
      {status ? <Ink tone={failed ? 'red' : live ? tones.live : 'dim'}> · {status}</Ink> : null}
      {detail ? <Ink tone="faint"> · {detail}</Ink> : null}
    </Row>
  )
  return (
    <TerminalSurface fontSize={fontSize} lineHeight={lineHeight} className="shrink-0">
      {actions === undefined ? (
        <button type="button" onClick={onBack} aria-label="Back to the session" className="block w-full cursor-pointer text-left">
          {line(name)}
        </button>
      ) : (
        <WithActions placement="inline" actions={actions}>
          {line(
            <button type="button" onClick={onBack} aria-label="Back to the session" className="cursor-pointer text-left">
              {name}
            </button>,
          )}
        </WithActions>
      )}
    </TerminalSurface>
  )
}
