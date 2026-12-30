import {
  FACE_SWATCHES,
  FACE_TONES,
  projectSwatch,
  type ContextReading,
  type FaceSwatch,
  type FaceTone,
  type SessionInfo,
  type SessionRow,
  type SessionState,
} from '@workerdeck/protocol'

export type FaceState = 'idle' | 'asleep' | 'starting' | 'working' | 'attention' | 'failed' | 'closed'
export type FaceTheme = 'dark' | 'light'

export const CONTEXT_VISIBLE = 0.2
export const CONTEXT_CAUTION = 0.3
export const CONTEXT_CRITICAL = 0.5

export function contextPercent(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(Math.min(100, Math.max(0, value))) : undefined
}

export function contextWarning(context: number | undefined): 'amber' | 'coral' | undefined {
  if (context === undefined || context < CONTEXT_CAUTION) {
    return undefined
  }
  return context >= CONTEXT_CRITICAL ? 'coral' : 'amber'
}

export function contextFill(context: number | undefined): 'neutral' | 'amber' | 'coral' | undefined {
  return context !== undefined && context >= CONTEXT_VISIBLE ? (contextWarning(context) ?? 'neutral') : undefined
}

export const COMPACT_NEAR = 0.8

export type ContextGauge = {
  percent: number | undefined
  fill: 'neutral' | 'amber' | 'coral' | undefined
  marker: number | undefined
}

export function contextGauge(usage: ContextReading | undefined): ContextGauge {
  const percent = contextPercent(usage?.percentage)
  const at = usage?.autoCompactAt
  if (!usage || percent === undefined || at === undefined || at <= 0 || at >= usage.maxTokens) {
    return { percent, fill: contextFill(percent === undefined ? undefined : percent / 100), marker: undefined }
  }
  return { percent, fill: usage.totalTokens >= at * COMPACT_NEAR ? 'amber' : 'neutral', marker: (at / usage.maxTokens) * 100 }
}

export function faceProjectOf(info: SessionInfo): FaceSwatch {
  return projectSwatch(info.project?.root ?? info.cwd ?? info.id)
}

export function faceStateOf(row: SessionRow, state: SessionState = row.state): FaceState {
  const { info } = row
  if (state === 'attention') {
    return 'attention'
  }
  if (state === 'ended') {
    return info.status === 'failed' ? 'failed' : 'closed'
  }
  if (state === 'working') {
    return info.status === 'starting' ? 'starting' : 'working'
  }
  return info.engineAsleep ? 'asleep' : 'idle'
}

export const FACE_HUES: Record<FaceSwatch, number> = {
  blue: 250,
  indigo: 278,
  violet: 302,
  rose: 355,
  coral: 32,
  copper: 58,
  amber: 82,
  olive: 120,
  green: 152,
  mint: 174,
  teal: 205,
  steel: 250,
}

export const FACE_TONE_VALUES: Record<FaceTheme, Record<FaceTone, [number, number]>> = {
  dark: {
    wash: [0.34, 0.05],
    base: [0.64, 0.095],
    deep: [0.48, 0.08],
    soft: [0.82, 0.05],
    glow: [0.86, 0.15],
    screen: [0.25, 0.025],
    ink: [0.23, 0.03],
  },
  light: {
    wash: [0.91, 0.045],
    base: [0.7, 0.11],
    deep: [0.54, 0.1],
    soft: [0.93, 0.04],
    glow: [0.8, 0.16],
    screen: [0.3, 0.03],
    ink: [0.27, 0.035],
  },
}

export function faceOklch(swatch: FaceSwatch, tone: FaceTone, theme: FaceTheme): string {
  const [l, c] = FACE_TONE_VALUES[theme][tone]
  return `oklch(${l} ${(swatch === 'steel' ? c * 0.18 : c).toFixed(3)} ${FACE_HUES[swatch]})`
}

export function faceThemeDeclarations(theme: FaceTheme): string {
  const tones = FACE_SWATCHES.flatMap((swatch) => FACE_TONES.map((tone) => `--sw-${swatch}-${tone}: ${faceOklch(swatch, tone, theme)};`))
  tones.push(`--face-bubble: ${theme === 'light' ? '#f0a020' : '#f5a623'};`)
  return tones.join('\n')
}
