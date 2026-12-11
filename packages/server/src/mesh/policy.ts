import type { Exposure } from '@workerdeck/protocol'

export type MeshReach = 'peek' | 'send'

// MESH.md 5.4: teammates reach each other whatever their exposure; otherwise both sides must be exposed, and a send
// needs `full` on both so the reply can come back. Checked by the sending gateway and again by the target's.
export function meshAllows(reach: MeshReach, sender: Exposure | undefined, target: Exposure | undefined, teammates: boolean): boolean {
  if (teammates) {
    return true
  }
  if (reach === 'send') {
    return sender === 'full' && target === 'full'
  }
  return isExposed(sender) && isExposed(target)
}

export function isExposed(exposure: Exposure | undefined): boolean {
  return exposure === 'peek' || exposure === 'full'
}
