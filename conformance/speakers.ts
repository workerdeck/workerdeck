import { headingSpeaker, personHue, speakerKey, speakerLabel, turnSpeaker, type MessageAuthor } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'

import { terminalBlocks } from '../packages/ui/src/components/terminal/blocks.ts'
import type { TranscriptRow } from '../packages/ui/src/components/agent/transcript-rows.ts'
import { rowSpeech } from '../packages/ui/src/lib/speakers.ts'

// The speaker lane over the transcript's top-level rows: whose face opens a turn, the name line above a row and the
// hue of a person's band. An agent's hue needs its face, which has its own goldens, so only people carry one here.

const SELF_NAME = 'Agent'
const READER: MessageAuthor = { name: 'Ana', login: 'ana@example.com' }

type Variant = { you: MessageAuthor | null; recapAt: number | null }

function rowsOf(items: readonly TranscriptItem[], recapAt: number | null): TranscriptRow[] {
  if (recapAt === null) {
    return terminalBlocks(items)
  }
  return [...terminalBlocks(items.slice(0, recapAt)), { key: 'recap', line: 'recap' }, ...terminalBlocks(items.slice(recapAt), recapAt)]
}

function render(items: readonly TranscriptItem[], variant: Variant) {
  const you = variant.you ?? undefined
  const rows = rowsOf(items, variant.recapAt)
  const speech = rows.map((row) => rowSpeech(row, you))
  return {
    ...variant,
    rows: rows.map((row, index) => {
      const speaker = speech[index]!.speaker
      const heading = headingSpeaker(speech[index - 1], speech[index])
      return {
        key: row.key,
        speaker: speakerKey(speaker) ?? null,
        peerSend: speech[index]!.peerSend === true,
        face: speakerKey(turnSpeaker(speech[index - 1], speech[index])) ?? null,
        heading: heading ? { label: speakerLabel(heading, SELF_NAME, you), to: heading.kind === 'agent' ? SELF_NAME : null } : null,
        band: speaker?.kind === 'person' ? personHue(speaker.author) : null,
      }
    }),
  }
}

export function speakersGolden(items: readonly TranscriptItem[]): unknown[] {
  const recapAt = items.length >= 4 ? Math.floor(items.length / 2) : null
  const variants: Variant[] = [
    { you: null, recapAt: null },
    { you: READER, recapAt },
  ]
  return variants.map((variant) => render(items, variant))
}
