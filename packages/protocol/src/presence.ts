export const PRESENCE_RENEW_MS = 15_000
export const PRESENCE_LEASE_MS = 45_000
export const TYPING_INTERVAL_MS = 3_000
export const TYPING_TTL_MS = 6_000
export const TYPING_LENGTH_MAX = 4096

export type Person = { key: string; name: string; hue: number; picture?: string }
export type TypingSample = { key: string; length: number; ttlMs: number }
export type PresenceFrame = {
  type: 'presence'
  pictureVersion?: number
  conversation: number
  ended?: true
  viewers: Person[]
  typing: TypingSample[]
}
export type PresenceCommand = { type: 'presence'; focused: boolean } | { type: 'typing'; length: number }

export const PERSON_PICTURE_MAX = 512 * 1024
export const PICTURE_LOOKUP_MAX = 128
export type PictureLookup = { authors: string[]; keys: string[] }
export type PictureRef = { key: string; picture: string }
export type PictureLookupResponse = { authors: Record<string, PictureRef>; keys: Record<string, PictureRef> }

export function personPictureType(bytes: Uint8Array): string | undefined {
  const matches = (offset: number, ...signature: number[]) => signature.every((byte, i) => bytes[offset + i] === byte)
  if (matches(0, 137, 80, 78, 71, 13, 10, 26, 10)) {
    return 'image/png'
  }
  if (matches(0, 255, 216, 255)) {
    return 'image/jpeg'
  }
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return 'image/gif'
  }
  if (header.startsWith('RIFF') && header.endsWith('WEBP') && header.length === 12) {
    return 'image/webp'
  }
  return undefined
}
