import {
  Animated,
  AnimatedValue,
  Canvas,
  colorScheme,
  computed,
  effect,
  untracked,
  Path2D,
  reduceMotion,
  type AnimatedNode,
  type CanvasNumber,
  type CanvasRenderingContext2D,
} from 'nsh'
import { Faces, type Face as FaceRecipe, type FaceMove, type FacePicture, type FaceStep, type MotionTrack } from 'wd-core'

export type { FaceRecipe }

// The overlays (bubble, ring, chip) reach past the 32-unit box; the canvas keeps this margin around it, as iOS does.
const MARGIN = 4

let tracks: Map<string, MotionTrack> | null = null

function track(kind: string) {
  tracks ??= new Map(Faces.motions().map((t) => [t.kind, t]))
  return tracks.get(kind)
}

type Pose = { tx: CanvasNumber; ty: CanvasNumber; sx: CanvasNumber; sy: CanvasNumber; turn: CanvasNumber; alpha: CanvasNumber }

const REST: number[] = [0, 0, 1, 1, 0, 1]

function pose(move: FaceMove, progress: AnimatedNode): Pose {
  const channels: CanvasNumber[] = [...REST]
  for (const c of track(move.kind)?.channels ?? []) {
    const values = c.channel === 4 ? c.values.map((v) => (v * Math.PI) / 180) : c.values
    channels[c.channel] = progress.interpolate({ inputRange: c.offsets, outputRange: values })
  }
  return { tx: channels[0], ty: channels[1], sx: channels[2], sy: channels[3], turn: channels[4], alpha: channels[5] }
}

function moveKey(m: FaceMove) {
  return `${m.kind}/${m.duration}/${m.delay}/${m.iterations}/${m.reverse}/${m.originX}/${m.originY}`
}

function times(a: CanvasNumber, b: CanvasNumber): CanvasNumber {
  if (typeof a === 'number' && typeof b === 'number') {
    return a * b
  }
  if (typeof a === 'number') {
    return a === 1 ? b : Animated.multiply(b as AnimatedNode, a)
  }
  return b === 1 ? a : Animated.multiply(a, b)
}

function add(a: number, b: CanvasNumber): CanvasNumber {
  return typeof b === 'number' ? a + b : Animated.add(b, a)
}

function clipTo(cx: CanvasRenderingContext2D, step: FaceStep) {
  const path = new Path2D()
  for (const c of step.clip) {
    path.roundRect(c.x, c.y, c.width, c.height, Math.min(c.radius, c.width / 2, c.height / 2))
  }
  cx.clip(path)
}

function paint(cx: CanvasRenderingContext2D, step: FaceStep, shape: Path2D, alpha: CanvasNumber) {
  cx.globalAlpha = times(alpha, step.opacity)
  if (step.fill) {
    cx.fillStyle = step.fill
    cx.fill(shape)
  }
  if (step.stroke) {
    cx.strokeStyle = step.stroke
    cx.lineWidth = step.strokeWidth
    cx.lineCap = step.roundCap ? 'round' : 'butt'
    cx.lineJoin = step.roundJoin ? 'round' : 'miter'
    cx.stroke(shape)
  }
}

function draw(cx: CanvasRenderingContext2D, picture: FacePicture, poses: Map<number, Pose[]>) {
  const alphas: CanvasNumber[] = [1]
  picture.steps.forEach((step, index) => {
    const alpha = alphas[alphas.length - 1]
    switch (step.op) {
      case 'push': {
        cx.save()
        const [a, b, c, d, e, f] = step.transform
        cx.transform(a, b, c, d, e, f)
        if (step.clip.length > 0) {
          clipTo(cx, step)
        }
        let next = alpha
        step.moves.forEach((move, i) => {
          const p = poses.get(index)?.[i]
          if (!p) {
            return
          }
          cx.translate(add(move.originX, p.tx), add(move.originY, p.ty))
          cx.rotate(p.turn)
          cx.scale(p.sx, p.sy)
          cx.translate(-move.originX, -move.originY)
          next = times(next, p.alpha)
        })
        alphas.push(next)
        return
      }
      case 'pop': {
        cx.restore()
        alphas.pop()
        return
      }
      case 'rect': {
        const shape = new Path2D()
        shape.roundRect(step.x, step.y, step.width, step.height, Math.min(step.radius, step.width / 2, step.height / 2))
        paint(cx, step, shape, alpha)
        return
      }
      case 'path': {
        paint(cx, step, new Path2D(step.d), alpha)
        return
      }
    }
  })
}

// An agent's face: the core's drawing on a Canvas, its motions running as native keyframe animations (no JS per
// frame). `quiet` greys out a face with nothing for the reader, so the ones that want attention stand out.
export function Face(props: { face: FaceRecipe; size: number; context?: boolean; quiet?: boolean; class?: string }) {
  const picture = computed(() => Faces.drawing(props.face, props.size, colorScheme() === 'dark', props.context ?? false))
  // The motion clock survives redraws (a poll, the context fill, the appearance): only a new set of motions (a state
  // change) restarts it, as the Swift renderer keeps its start time.
  const motionKey = computed(() =>
    reduceMotion()
      ? ''
      : picture()
          .steps.map((step, i) => (step.moves.length === 0 ? '' : `${i}:${step.moves.map(moveKey).join(',')}`))
          .join('|'),
  )
  const poses = computed(() => {
    const key = motionKey()
    const map = new Map<number, Pose[]>()
    const runs: ReturnType<typeof Animated.keyframes>[] = []
    if (!key) {
      return { map, runs }
    }
    untracked(picture).steps.forEach((step, index) => {
      if (step.op !== 'push' || step.moves.length === 0) {
        return
      }
      map.set(
        index,
        step.moves.map((move) => {
          const progress = new AnimatedValue(0)
          runs.push(
            Animated.keyframes(progress, {
              keyframes: [0, 1],
              duration: move.duration * 1000,
              delay: move.delay * 1000,
              easing: 'linear',
              iterations: move.iterations === 0 ? 'infinite' : move.iterations,
              direction: move.reverse ? 'reverse' : 'normal',
              frameRate: 30,
            }),
          )
          return pose(move, progress)
        }),
      )
    })
    return { map, runs }
  })
  effect(() => {
    const { runs } = poses()
    for (const run of runs) {
      void run.start()
    }
    return () => {
      for (const run of runs) {
        run.stop()
      }
    }
  })
  const outer = () => (props.size * (32 + 2 * MARGIN)) / 32
  return (
    <Canvas
      accessibilityElementsHidden
      class={props.class}
      style={{
        pointerEvents: 'none',
        width: outer(),
        height: outer(),
        margin: -(outer() - props.size) / 2,
        opacity: picture().opacity * (props.quiet ? 0.5 : 1),
        filter: props.quiet ? 'grayscale(1)' : undefined,
      }}
      draw={(cx, { width }) => {
        cx.scale(width / (32 + 2 * MARGIN), width / (32 + 2 * MARGIN))
        cx.translate(MARGIN, MARGIN)
        draw(cx, picture(), poses().map)
      }}
    />
  )
}
