import { AVATAR_SEED_MAX, FACE_ANIMALS, FACE_SWATCHES, type AvatarChoice } from '@workerdeck/protocol'
import { z } from 'zod'
import { defineToolFamily, lateBoundDirectory, type GatewayToolOutput } from './gateway-tools.ts'

export interface AvatarDirectory {
  change(sessionId: string, request: AvatarRequest): Promise<string>
}

export const CHANGE_AVATAR_TOOL = 'change_avatar'
export { AVATAR_SEED_MAX }

const CHANGE_AVATAR_TOOL_SHAPES = {
  [CHANGE_AVATAR_TOOL]: {
    strict: true,
    description:
      'Change your animal avatar beside your name. Choose an animal or color to change just that field. A seed or no arguments rerolls both. Only change it when the human asks or you have a reason to.',
    shape: {
      seed: z.string().trim().min(1).max(AVATAR_SEED_MAX).optional(),
      animal: z.enum(FACE_ANIMALS).optional(),
      color: z.enum(FACE_SWATCHES).optional(),
    },
  },
} as const

const CHANGE_AVATAR_TOOLS = defineToolFamily<typeof CHANGE_AVATAR_TOOL_SHAPES, AvatarDirectory>(CHANGE_AVATAR_TOOL_SHAPES, {
  [CHANGE_AVATAR_TOOL]: async (directory, from, input) => ({ text: await directory.change(from, input), isError: false }),
})

export type AvatarRequest = AvatarChoice

export const CHANGE_AVATAR_TOOL_SHAPE = CHANGE_AVATAR_TOOL_SHAPES[CHANGE_AVATAR_TOOL]

export function isChangeAvatarToolName(name: string): name is typeof CHANGE_AVATAR_TOOL {
  return CHANGE_AVATAR_TOOLS.is(name)
}

export function runChangeAvatarTool(directory: AvatarDirectory, from: string, args: unknown): Promise<GatewayToolOutput> {
  return CHANGE_AVATAR_TOOLS.run(directory, from, CHANGE_AVATAR_TOOL, args)
}

export function avatarDirectoryHandle(own: () => AvatarDirectory | undefined): AvatarDirectory {
  return lateBoundDirectory<AvatarDirectory>(['change'], own, 'avatars are not available on this gateway')
}
