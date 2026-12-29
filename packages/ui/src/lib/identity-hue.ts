import { fnv1a, PERSON_HUES, resolveAgentFace, type SessionInfo } from '@workerdeck/protocol'
import { FACE_HUES, faceProjectOf } from './face-svg.ts'

export { DEFAULT_PERSON_HUE, personHue } from '@workerdeck/protocol'

export function agentHue(info: SessionInfo): number {
  const face = resolveAgentFace(info.agent?.face, info.agent?.id ?? info.id)
  return FACE_HUES[face.color ?? faceProjectOf(info)]
}

export function nameHue(name: string): number {
  return PERSON_HUES[fnv1a(`name:${name}`) % PERSON_HUES.length]!
}
