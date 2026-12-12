export type ChoiceKey = {
  key: string
  repeat?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  isComposing?: boolean
}

export type ChoiceKeyAction = { kind: 'move'; delta: 1 | -1 } | { kind: 'choose'; index: number } | { kind: 'swallow' }

const MAX_DIGIT_CHOICES = 9

// A key held down across two prompts must not answer the second: a repeated activation key is swallowed, never acted on.
export function choiceKeyAction(event: ChoiceKey, count: number): ChoiceKeyAction | undefined {
  const digit = /^[1-9]$/.test(event.key) ? Number(event.key) : undefined
  const chooses = digit !== undefined && digit <= Math.min(count, MAX_DIGIT_CHOICES)
  if (event.repeat && (chooses || event.key === 'Enter' || event.key === ' ')) {
    return { kind: 'swallow' }
  }
  if (event.key === 'ArrowDown') {
    return { kind: 'move', delta: 1 }
  }
  if (event.key === 'ArrowUp') {
    return { kind: 'move', delta: -1 }
  }
  if (chooses && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
    return { kind: 'choose', index: digit - 1 }
  }
  return undefined
}
