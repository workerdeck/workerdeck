export const PRESENCE_RENEW_MS = 15_000
export const PRESENCE_LEASE_MS = 45_000
export const TYPING_INTERVAL_MS = 3_000
export const TYPING_TTL_MS = 6_000
export const TYPING_LENGTH_MAX = 4096

export type Person = { key: string; name: string; hue: number }
export type TypingSample = { key: string; length: number; ttlMs: number }
export type PresenceFrame = { type: 'presence'; conversation: number; ended?: true; viewers: Person[]; typing: TypingSample[] }
export type PresenceCommand = { type: 'presence'; focused: boolean } | { type: 'typing'; length: number }
