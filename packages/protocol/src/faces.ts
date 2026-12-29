export const FACE_SWATCHES = [
  'blue',
  'indigo',
  'violet',
  'rose',
  'coral',
  'copper',
  'amber',
  'olive',
  'green',
  'mint',
  'teal',
  'steel',
] as const
export type FaceSwatch = (typeof FACE_SWATCHES)[number]

export const FACE_TONES = ['wash', 'base', 'deep', 'soft', 'glow', 'screen', 'ink'] as const
export type FaceTone = (typeof FACE_TONES)[number]

export const FACE_ANIMALS = [
  'fox',
  'hare',
  'bear',
  'cat',
  'hound',
  'mouse',
  'elephant',
  'owl',
  'koala',
  'bat',
  'deer',
  'lynx',
  'ram',
] as const
export type FaceAnimal = (typeof FACE_ANIMALS)[number]

export type AgentFace = { v: 2; animal: FaceAnimal; color?: FaceSwatch }
export const AVATAR_SEED_MAX = 64
export type AvatarChoice = { seed?: string; animal?: FaceAnimal; color?: FaceSwatch }

export const PROJECT_SWATCHES: readonly FaceSwatch[] = ['blue', 'violet', 'green', 'copper', 'rose', 'teal', 'olive', 'indigo']

export function fnv1a(key: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193)
  }
  return hash >>> 0
}

export function projectSwatch(key: string): FaceSwatch {
  return PROJECT_SWATCHES[fnv1a(key) % PROJECT_SWATCHES.length]!
}

export function isFaceSwatch(value: unknown): value is FaceSwatch {
  return (FACE_SWATCHES as readonly unknown[]).includes(value)
}

export function isFaceTone(value: unknown): value is FaceTone {
  return (FACE_TONES as readonly unknown[]).includes(value)
}

function isFaceAnimal(value: unknown): value is FaceAnimal {
  return (FACE_ANIMALS as readonly unknown[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function agentFaceError(value: unknown): string | undefined {
  if (!isRecord(value) || value.v !== 2) {
    return 'face.v must be 2'
  }
  if (!isFaceAnimal(value.animal)) {
    return 'Unknown face animal'
  }
  if (value.color !== undefined && !isFaceSwatch(value.color)) {
    return 'Unknown face color'
  }
  return Object.keys(value).every((key) => ['v', 'animal', 'color'].includes(key)) ? undefined : 'Unexpected face field'
}

export function avatarChoiceError(value: unknown): string | undefined {
  if (!isRecord(value) || Object.keys(value).some((key) => !['seed', 'animal', 'color'].includes(key))) {
    return 'Invalid avatar choice'
  }
  if (value.seed !== undefined && (typeof value.seed !== 'string' || !value.seed.trim() || value.seed.length > AVATAR_SEED_MAX)) {
    return 'Invalid avatar seed'
  }
  if (value.animal !== undefined && !isFaceAnimal(value.animal)) {
    return 'Unknown face animal'
  }
  return value.color !== undefined && !isFaceSwatch(value.color) ? 'Unknown face color' : undefined
}

export function resolveAgentFace(face: unknown, agentId: string): AgentFace {
  const stored = isRecord(face) ? face : {}
  const animal = isFaceAnimal(stored.animal) ? stored.animal : FACE_ANIMALS[fnv1a(agentId) % FACE_ANIMALS.length]!
  return { v: 2, animal, ...(isFaceSwatch(stored.color) ? { color: stored.color } : {}) }
}
