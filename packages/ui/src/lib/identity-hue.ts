import { fnv1a, PERSON_HUES, resolveAgentFace, resolveFaceColor, type SessionInfo } from '@workerdeck/protocol'
import { FACE_HUES, faceProjectOf } from './face-svg.ts'

export { DEFAULT_PERSON_HUE, personHue } from '@workerdeck/protocol'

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
