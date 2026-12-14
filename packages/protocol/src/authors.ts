import { fnv1a } from './faces.ts'

// The person who wrote a message or approved a tool. Attribution, never authorization: every source but the
// `tailscale serve` headers is self-asserted.
export type MessageAuthor = { name: string; login?: string }

export const PERSON_HUES = [82, 355, 128, 205, 302, 32, 250, 174, 58, 278, 152, 330] as const
export const DEFAULT_PERSON_HUE = 128
export const AUTHOR_NAME_MAX = 64
export const AUTHOR_LOGIN_MAX = 128
export const PERSON_HEADER = 'x-workerdeck-person'
export const PERSON_QUERY = 'person'

export function authorKey(author: MessageAuthor): string {
  return author.login ? author.login.toLowerCase() : `name:${author.name}`
}

export function personHue(author: MessageAuthor | undefined): number {
  return author ? PERSON_HUES[fnv1a(authorKey(author)) % PERSON_HUES.length]! : DEFAULT_PERSON_HUE
}

export function sameAuthor(a: MessageAuthor | undefined, b: MessageAuthor | undefined): boolean {
  return a !== undefined && b !== undefined && authorKey(a) === authorKey(b)
}

function bounded(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  // oxlint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return clean ? clean.slice(0, max) : undefined
}

export function boundedAuthor(name: unknown, login?: unknown): MessageAuthor | undefined {
  const boundedLogin = bounded(login, AUTHOR_LOGIN_MAX)
  const boundedName = bounded(name, AUTHOR_NAME_MAX) ?? boundedLogin?.split('@')[0]
  if (!boundedName) {
    return undefined
  }
  return boundedLogin ? { name: boundedName, login: boundedLogin } : { name: boundedName }
}

export function readAuthor(value: unknown): MessageAuthor | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const { name, login } = value as { name?: unknown; login?: unknown }
  return boundedAuthor(name, login)
}
