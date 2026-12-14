export function toolId(raw: string): string {
  return raw.startsWith('~') ? `~t:${raw}` : raw
}

export function recordId(kind: 'm' | 'c', raw: string): string {
  return `~${kind}:${raw.replaceAll('%', '%25').replaceAll(':', '%3A')}`
}

export function occurrenceIds() {
  const counts = new Map<string, number>()
  return (id: string) => {
    const count = (counts.get(id) ?? 0) + 1
    counts.set(id, count)
    return count === 1 ? id : `~${count}:${id}`
  }
}
