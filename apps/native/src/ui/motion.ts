// The app's motion tokens. Durations follow the web theme (`--motion-fast|base|slow` in theme.css): fast for washes,
// base for presses and state changes, slow for reveals and moves. nsh's Tailwind has no duration theme key, so the
// numbers live here and nowhere else.
export const confettiMs = { min: 900, max: 1400 }
export const fast = 'duration-120'
export const base = 'duration-150'
export const slow = 'duration-220'
export const settle = 'ease-settle'

const reduce = 'motion-reduce:transition-none'
export const wash = `transition-colors ${fast} ease-out ${reduce}`
export const press = `transition-transform ${base} ${settle} active:scale-[0.97] ${reduce} motion-reduce:active:scale-100`
export const pressIcon = `transition-transform ${base} ${settle} active:scale-[0.95] ${reduce} motion-reduce:active:scale-100`
export const slide = `transition-transform ${base} ease-in-out ${reduce}`
export const tint = `transition-colors ${base} ease-in-out ${reduce}`
export const reveal = `transition ${slow} ease-out ${reduce}`
export const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
