import { isFaceSwatch, type FaceAnimal, type FaceSwatch, type ActivityKind } from '@workerdeck/protocol'
import { faceOklch, type FaceState, type FaceTheme } from './face-svg.ts'
export type FoldState = FaceState | ActivityKind
export interface FoldOptions {
  animal: FaceAnimal
  swatch: FaceSwatch
  state?: FoldState
  size: number
}
type Shape = { ear: string; shade: string; head: string; chin: string; y: number; scale: number; antlers?: string }
type Stroke = [x: number, y: number, length: number, width: number, angle?: number]
type Pose = Exclude<FoldState, 'working' | 'closed'>
const shapes: Record<FaceAnimal, Shape> = {
  fox: {
    ear: '1 2 14 10 5 16',
    shade: '1 2 10 11 5 16',
    head: '0 20 6 10 16 7 26 10 32 20 16 32',
    chin: '4 23 16 27 28 23 16 32',
    y: 17,
    scale: 1,
  },
  hare: {
    ear: '4 0 10 2 14 16 7 17',
    shade: '4 0 10 6 12 15 7 17',
    head: '3 23 6 14 16 11 26 14 29 23 22 31 10 31',
    chin: '4.75 25 16 28 27.25 25 22 31 10 31',
    y: 20,
    scale: 0.9,
  },
  bear: {
    ear: '1 9 4 3 10 3 14 9 8 17 2 15',
    shade: '3 9 6 6 11 8 8 15 4 13',
    head: '2 16 8 9 16 7 24 9 30 16 29 25 23 30 9 30 3 25',
    chin: '3 25 16 26 29 25 23 30 9 30',
    y: 17,
    scale: 1,
  },
  cat: {
    ear: '3 1 14 11 3 18',
    shade: '3 1 8 12 3 18',
    head: '2 21 4 11 16 9 28 11 30 21 21 29 11 29',
    chin: '4.25 23 16 26 27.75 23 21 29 11 29',
    y: 17.5,
    scale: 1,
  },
  hound: {
    ear: '0 14 6 6 13 10 5 27 1 23',
    shade: '0 14 6 6 5 27 1 23',
    head: '6 7 16 5 26 7 25 23 20 31 12 31 7 23',
    chin: '7 23 16 25 25 23 20 31 12 31',
    y: 16,
    scale: 0.88,
  },
  mouse: {
    ear: '0 7 5 1 12 2 15 9 11 16 3 15',
    shade: '2 8 6 4 11 5 12 13 5 13',
    head: '4 20 9 12 16 9 23 12 28 20 16 31',
    chin: '7 22.75 16 26 25 22.75 16 31',
    y: 18,
    scale: 0.87,
  },
  elephant: {
    ear: '0 10 6 5 13 11 10 23 3 27 0 22',
    shade: '0 10 9 15 3 27 0 22',
    head: '6 13 10 7 22 7 26 13 24 23 19 25 18 32 14 32 13 25 8 23',
    chin: '8 23 16 24 24 23 19 25 18 32 14 32 13 25',
    y: 16,
    scale: 0.86,
  },
  owl: {
    ear: '0 5 15 10 4 16',
    shade: '0 5 11 11 4 16',
    head: '2 14 16 8 30 14 29 24 22 30 10 30 3 24',
    chin: '3 24 10 26 16 25.6 22 26 29 24 22 30 10 30',
    y: 17.5,
    scale: 1,
  },
  koala: {
    ear: '0 10 4 6 11 7 12 18 5 22 0 18',
    shade: '0 10 8 10 5 22 0 18',
    head: '5 19 9 10 16 7 23 10 27 19 26 26 16 30 6 26',
    chin: '6 26 16 25 26 26 16 30',
    y: 17,
    scale: 0.94,
  },
  bat: {
    ear: '0 0 10 6 13 16 4 20',
    shade: '0 0 8 10 4 20',
    head: '2 20 10 11 16 12 22 11 30 20 24 28 16 31 8 28',
    chin: '5 24 16 27 27 24 24 28 16 31 8 28',
    y: 19.5,
    scale: 0.86,
  },
  deer: {
    ear: '0 5 7 5 13 13 6 14',
    shade: '0 5 9 10 6 14',
    head: '5 15 10 9 22 9 27 15 20 30 12 30',
    chin: '9.2 24 16 26 22.8 24 20 30 12 30',
    y: 17,
    scale: 0.85,
    antlers: 'M13 11L10 6V1M19 11L22 6V1M10 6L6 2M22 6L26 2',
  },
  lynx: {
    ear: '3 0 7 5 14 11 5 15',
    shade: '3 0 7 11 5 15',
    head: '0 17 7 9 16 7 25 9 32 17 28 18 31 24 16 31 1 24 4 18',
    chin: '1 24 16 27 31 24 16 31',
    y: 17,
    scale: 1,
  },
  ram: {
    ear: '0 12 5 5 12 6 13 13 7 22 3 21 2 16 6 13 0 17',
    shade: '0 12 5 5 7 11 6 13 0 17',
    head: '6 17 10 8 22 8 26 17 21 29 16 32 11 29',
    chin: '9 24.2 16 26 23 24.2 21 29 16 32 11 29',
    y: 17,
    scale: 0.89,
  },
}
const glyphs: Record<Pose, Stroke[]> = {
  idle: [
    [-6, 0, 6, 4, -28],
    [6, 0, 6, 4, 28],
    [0, 3, 3, 3, 45],
  ],
  thinking: [
    [-5.6, 0, 4, 4, 45],
    [0, -2, 4, 4, 45],
    [5.6, 0, 4, 4, 45],
  ],
  reading: [
    [-5, 0, 6, 3, 65],
    [5, 0, 6, 3, 115],
    [0, 3, 3, 3, 45],
  ],
  writing: [
    [1.1, -1.25, 9.2, 3.9, 42],
    [-3.55, 3.35, 2.8, 2.8, 45],
  ],
  command: [
    [-4, -2, 8, 3, -50],
    [-4, 2, 8, 3, 50],
    [5, 3, 7, 3, 90],
  ],
  attention: [
    [0, -2.5, 8, 4],
    [0, 4.4, 3.3, 3.3, 45],
  ],
  asleep: [
    [-5.2, 1.6, 6.3, 2.5, 105],
    [5.2, 1.6, 6.3, 2.5, 75],
  ],
  starting: [
    [-5, 1, 5, 3.5, 0],
    [5, 1, 5, 3.5, 0],
    [0, -3.5, 4, 4, 45],
  ],
  failed: [
    [0, 0, 14, 3.5, -50],
    [0, 0, 14, 3.5, 50],
  ],
}

export function foldDrawing({ animal, swatch, state = 'idle' }: FoldOptions, theme?: FaceTheme) {
  const shape = Object.hasOwn(shapes, animal) ? shapes[animal] : shapes.fox
  const color = isFaceSwatch(swatch) ? swatch : 'mint'
  const base = theme ? faceOklch(color, 'base', theme) : `var(--sw-${color}-base)`
  const light = `color-mix(in srgb,${base},white 68%)`
  const mode = state === 'working' || (state !== 'closed' && !Object.hasOwn(glyphs, state)) ? 'thinking' : state
  return { shape, base, light, mode, glyph: glyphs[mode === 'closed' ? 'idle' : mode] }
}

export function foldSvg({ animal, swatch, size, theme }: Omit<FoldOptions, 'state'> & { theme: FaceTheme }): string {
  const { shape, base, light, glyph } = foldDrawing({ animal, swatch, size }, theme)
  const ear = `<polygon points="${shape.ear}"/><polygon points="${shape.shade}" fill="#101923" opacity=".32"/>`
  const antlers = shape.antlers ? `<path d="${shape.antlers}" stroke="${base}" stroke-width="2" fill="none"/>` : ''
  const strokes = glyph
    .map(
      ([x, y, length, width, angle = 0]) =>
        `<rect transform="translate(${x} ${y}) rotate(${angle})" x="${-width / 2}" y="${-length / 2}" width="${width}" height="${length}"/>`,
    )
    .join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${Number(size)}" height="${Number(size)}" fill="${base}">` +
    `${ear}<g transform="translate(32 0) scale(-1 1)">${ear}</g>${antlers}<polygon points="${shape.head}"/><polygon points="${shape.chin}" fill="${light}"/>` +
    `<g fill="${light}" transform="translate(16 ${shape.y}) scale(${shape.scale})">${strokes}</g></svg>`
  )
}
