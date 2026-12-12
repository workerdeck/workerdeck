export function humanProjectName(label: string, root: string | undefined): string {
  const base = root
    ?.replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop()
  if (!label || label !== base) {
    return label
  }
  const words = label.split(/[-_.\s]+/).filter(Boolean)
  return words.length ? words.map((word) => word[0]!.toUpperCase() + word.slice(1)).join(' ') : label
}
