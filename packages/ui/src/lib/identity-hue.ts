import { authorKey, fnv1a, resolveAgentFace, resolveFaceColor, type MessageAuthor, type SessionInfo } from '@workerdeck/protocol'
import { FACE_HUES, faceProjectOf } from './face-svg.ts'

const PERSON_HUES: readonly number[] = [82, 355, 128, 205, 302, 32, 250, 174, 58, 278, 152, 330]

export const DEFAULT_PERSON_HUE = 128

// One hue per identity, the same in every client and every session; lightness and chroma belong to the theme.
export function personHue(author: MessageAuthor | undefined): number {
  return author ? PERSON_HUES[fnv1a(authorKey(author)) % PERSON_HUES.length]! : DEFAULT_PERSON_HUE
}

// An agent's hue is its face's head colour, so the name beside a face agrees with it. A steel head is neutral: then
// the backdrop carries the colour.
export function agentHue(info: SessionInfo): number {
  const project = faceProjectOf(info)
  const face = resolveAgentFace(info.agent?.face)
  const head = resolveFaceColor(face.tile.color, project, 'base').swatch
  return FACE_HUES[head === 'steel' ? resolveFaceColor(face.backdrop, project, 'base').swatch : head]
}

export function nameHue(name: string): number {
  return PERSON_HUES[fnv1a(`name:${name}`) % PERSON_HUES.length]!
}
