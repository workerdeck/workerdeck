import { readPref, writePref } from './storage.ts'

export type DefaultsKind = 'session' | 'job'

const FONT_SIZE_KEY = 'workerdeck.font-size'

export function getFontSize(): number | undefined {
  const raw = readPref(FONT_SIZE_KEY)
  if (raw === undefined) {
    return undefined
  }
  const n = Number(raw)
  return Number.isFinite(n) && n >= 8 && n <= 24 ? Math.round(n) : undefined
}

export function setFontSize(size: number | undefined): void {
  writePref(FONT_SIZE_KEY, size === undefined ? undefined : String(Math.round(size)))
}

export type CatchUp = 'on' | 'off'

const CATCH_UP_KEY = 'workerdeck.catch-up'

export function getCatchUp(): CatchUp {
  return readPref(CATCH_UP_KEY) === 'off' ? 'off' : 'on'
}

export function setCatchUp(mode: CatchUp): void {
  writePref(CATCH_UP_KEY, mode)
}

export type ActionStyle = 'icons' | 'labeled'

const ACTION_STYLE_KEY = 'workerdeck.action-style'

export function getActionStyle(): ActionStyle {
  return readPref(ACTION_STYLE_KEY) === 'labeled' ? 'labeled' : 'icons'
}

export function setActionStyle(style: ActionStyle): void {
  writePref(ACTION_STYLE_KEY, style)
}

export type ThinkingPref = 'show' | 'hide'

const THINKING_KEY = 'workerdeck.thinking'

export function getThinking(): ThinkingPref {
  return readPref(THINKING_KEY) === 'hide' ? 'hide' : 'show'
}

export function setThinking(mode: ThinkingPref): void {
  writePref(THINKING_KEY, mode)
}

const PERSON_KEY = 'workerdeck.person'

export function getPersonName(): string {
  return readPref(PERSON_KEY) ?? ''
}

export function writePersonName(name: string): void {
  writePref(PERSON_KEY, name.trim() || undefined)
}
