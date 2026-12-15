import { Canvas, Path2D, token, type CanvasRenderingContext2D, type Tokens } from 'nsh'
import { lucide, type IconName, type LucideElement } from './lucide'

export type { IconName }

export type Tone = {
  [K in keyof Tokens]: Tokens[K] extends string ? K : never
}[keyof Tokens]

export type IconSize = 'xs' | 'sm' | 'md' | 'lg'

const POINTS: Record<IconSize, number> = { xs: 12, sm: 16, md: 18, lg: 20 }

function pairs(list: string): number[] {
  return list
    .trim()
    .split(/[\s,]+/)
    .map(Number)
}

function stroke(cx: CanvasRenderingContext2D, el: LucideElement, color: string) {
  switch (el.tag) {
    case 'path': {
      cx.stroke(new Path2D(el.d))
      return
    }
    case 'circle': {
      cx.beginPath()
      cx.arc(el.cx, el.cy, el.r, 0, Math.PI * 2)
      if (el.fill) {
        cx.fillStyle = color
        cx.fill()
      }
      break
    }
    case 'ellipse': {
      cx.beginPath()
      cx.ellipse(el.cx, el.cy, el.rx, el.ry, 0, 0, Math.PI * 2)
      break
    }
    case 'rect': {
      cx.beginPath()
      cx.roundRect(el.x, el.y, el.width, el.height, el.rx ?? 0)
      break
    }
    case 'line': {
      cx.beginPath()
      cx.moveTo(el.x1, el.y1)
      cx.lineTo(el.x2, el.y2)
      break
    }
    case 'polyline':
    case 'polygon': {
      const p = pairs(el.points)
      cx.beginPath()
      cx.moveTo(p[0], p[1])
      for (let i = 2; i < p.length; i += 2) {
        cx.lineTo(p[i], p[i + 1])
      }
      if (el.tag === 'polygon') {
        cx.closePath()
      }
      break
    }
    default: {
      return
    }
  }
  cx.stroke()
}

export function iconPoints(size: IconSize | undefined): number {
  return POINTS[size ?? 'md']
}

// A Lucide icon on its 24 grid, stroked in a theme token; decorative unless the caller names it.
export function Icon(props: { name: IconName; size?: IconSize; tone?: Tone; color?: string; class?: string }) {
  return (
    <Canvas
      class={props.class}
      accessibilityElementsHidden
      style={{ pointerEvents: 'none', width: iconPoints(props.size), height: iconPoints(props.size) }}
      draw={(cx, { width }) => {
        cx.scale(width / 24, width / 24)
        const color = props.color ?? token(props.tone ?? 'foreground')
        cx.strokeStyle = color
        cx.lineWidth = 2
        cx.lineCap = 'round'
        cx.lineJoin = 'round'
        for (const el of lucide[props.name] as LucideElement[]) {
          stroke(cx, el, color)
        }
      }}
    />
  )
}
