export type DraftSeen = { text: string; shellMode: boolean; reported: number }

// Only an ordinary edit reports: the restored draft a composer mounts with is none, and neither is the text shell mode hands back.
export function draftReport(seen: DraftSeen, text: string, shellMode: boolean): { seen: DraftSeen; length?: number } {
  if (seen.text === text && seen.shellMode === shellMode) {
    return { seen }
  }
  if (seen.shellMode && !shellMode) {
    return { seen: { text, shellMode, reported: seen.reported } }
  }
  const length = shellMode ? 0 : text.length
  const next = { text, shellMode, reported: length }
  return length === 0 && seen.reported === 0 ? { seen: next } : { seen: next, length }
}

// Unmounting (a shell terminal or a subagent taking the composer's place) clears a reported draft.
export class DraftTracker {
  #seen: DraftSeen | undefined
  #report: ((length: number) => void) | undefined

  update(text: string, shellMode: boolean, onDraftLength: ((length: number) => void) | undefined): void {
    this.#report = onDraftLength
    if (!onDraftLength) {
      this.#seen = undefined
      return
    }
    if (!this.#seen) {
      this.#seen = { text, shellMode, reported: -1 }
      return
    }
    const next = draftReport(this.#seen, text, shellMode)
    this.#seen = next.seen
    if (next.length !== undefined) {
      onDraftLength(next.length)
    }
  }

  dispose(): void {
    if ((this.#seen?.reported ?? 0) > 0) {
      this.#report?.(0)
    }
    this.#seen = undefined
  }
}
