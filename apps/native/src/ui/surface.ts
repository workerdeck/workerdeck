// One popup surface for menus, selects and popovers; one sheet surface for bottom sheets.
export const popup =
  'min-w-48 rounded-(--radius-lg) border border-border bg-popover p-1 pb-[calc(env(safe-area-inset-bottom)+4px)] shadow-lg'
export const popupStarting = 'opacity-0 scale-[0.97]'
export const popupEnding = 'opacity-0 scale-[0.97]'
export { reveal as popupMotion } from './motion'
export const backdrop = 'bg-black/40'
export const sheet = 'rounded-t-(--radius-lg) border-t border-border bg-popover pb-[env(safe-area-inset-bottom)]'
export const row = 'min-h-11 flex-row items-center gap-3 rounded-(--radius) px-3'
