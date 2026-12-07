import { ATTENTION_LABELS, attentionTitle, type FleetRow, type SessionRow } from '@workerdeck/protocol'
import { useState } from 'react'
import { Ink, Row } from '../terminal/row.tsx'
import { TerminalSurface } from '../terminal/surface.tsx'

export interface FleetStripProps {
  fleet: readonly FleetRow[]
  peerRows?: Readonly<Record<string, SessionRow>>
  onOpen?: (sessionId: string) => void
  onRetry?: (row: FleetRow) => Promise<void>
  fontSize?: number
  lineHeight?: number
}

export function FleetStrip({ fleet, peerRows, onOpen, onRetry, fontSize, lineHeight }: FleetStripProps) {
  const [retrying, setRetrying] = useState<string>()
  if (fleet.length === 0) {
    return null
  }
  const retry = (row: FleetRow) => {
    if (!onRetry || retrying !== undefined) {
      return
    }
    setRetrying(row.key)
    void onRetry(row).finally(() => setRetrying(undefined))
  }
  const name = (row: FleetRow) =>
    onOpen ? (
      <button type="button" onClick={() => onOpen(row.id)} title={`Open ${row.name}`} className="cursor-pointer text-left hover:underline">
        {row.name}
      </button>
    ) : (
      <span>{row.name}</span>
    )
  const chipTitle = (row: FleetRow, reason: FleetRow['reasons'][number]) => {
    const info = peerRows?.[row.id]?.info
    return info ? attentionTitle(reason, info) : ATTENTION_LABELS[reason]
  }

  return (
    <TerminalSurface fontSize={fontSize} lineHeight={lineHeight} className="shrink-0" aria-label="Members that need you">
      {fleet.map((row) => {
        const failed = row.reasons[0] === 'failed'
        return (
          <Row key={row.key} glyph="!" glyphTone={failed ? 'red' : 'yellow'} indent={1}>
            {name(row)}
            {row.reasons.map((reason) => (
              <Ink key={reason} tone={reason === 'failed' ? 'red' : 'yellow'} title={chipTitle(row, reason)}>
                {' '}
                {ATTENTION_LABELS[reason].toLowerCase()}
              </Ink>
            ))}
            <Ink tone="faint"> · {row.text}</Ink>
            {onRetry && row.retry !== undefined ? (
              <button type="button" onClick={() => retry(row)} disabled={retrying !== undefined} className="cursor-pointer">
                <Ink tone="mark"> [{retrying === row.key ? 'retrying…' : 'retry'}]</Ink>
              </button>
            ) : null}
          </Row>
        )
      })}
    </TerminalSurface>
  )
}
