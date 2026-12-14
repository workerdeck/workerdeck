import type { IncomingMessage } from 'node:http'
import { boundedAuthor, type MessageAuthor, PERSON_HEADER, PERSON_QUERY } from '@workerdeck/protocol'
import type { PeopleOptions } from '../options.ts'

export const LOCAL_OPERATOR: MessageAuthor = { name: 'local operator' }

// `tailscale serve` sends a display name with non-ASCII characters as an RFC 2047 encoded word.
export function decodeEncodedWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (whole, charset: string, encoding: string, text: string) => {
    try {
      const bytes =
        encoding.toUpperCase() === 'B'
          ? Buffer.from(text, 'base64')
          : Buffer.from(
              text.replace(/_/g, ' ').replace(/=([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
              'latin1',
            )
      return new TextDecoder(charset.toLowerCase()).decode(bytes)
    } catch {
      return whole
    }
  })
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name]
  return typeof value === 'string' ? value : undefined
}

function clientPerson(req: IncomingMessage): MessageAuthor | undefined {
  const sent = header(req, PERSON_HEADER)
  if (sent === undefined) {
    return boundedAuthor(new URL(req.url ?? '/', 'http://internal').searchParams.get(PERSON_QUERY))
  }
  try {
    return boundedAuthor(decodeURIComponent(sent))
  } catch {
    return undefined
  }
}

// Serve headers, then what the client says, then the gateway's default person. Every source but the first is
// self-asserted, and a local process can forge the first too: this names, it never grants.
export function resolvePerson(
  req: IncomingMessage,
  options: PeopleOptions,
  onPicture?: (person: MessageAuthor, url: string) => void,
): MessageAuthor {
  if (options.identityHeaders) {
    const login = header(req, 'tailscale-user-login')
    const name = header(req, 'tailscale-user-name')
    const served = login ? boundedAuthor(name === undefined ? undefined : decodeEncodedWords(name), login) : undefined
    if (served) {
      const picture = header(req, 'tailscale-user-profile-pic')
      if (picture) {
        onPicture?.(served, picture)
      }
      return served
    }
  }
  return clientPerson(req) ?? options.default ?? LOCAL_OPERATOR
}
