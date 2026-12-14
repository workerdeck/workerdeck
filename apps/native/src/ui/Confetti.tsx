import { Animated, AnimatedValue, Canvas, colorScheme, effect, lifecycle, reduceMotion, signal } from 'nsh'
import { Faces, type FreshAllows } from 'wd-core'
import { confettiMs } from './motion'

const glyphs = ['✦', '+', '·', '*', '✓', '˙', '✶']
const accents = [160, 250, 32]

function Burst(props: { batch: FreshAllows; done: () => void }) {
  const progress = new AnimatedValue(0)
  const bits = Array.from({ length: 18 }, (_, i) => {
    const end = (confettiMs.min + Math.random() * (confettiMs.max - confettiMs.min)) / confettiMs.max
    const inputRange = [0, end * 0.45, end]
    const flight = (...outputRange: number[]) => progress.interpolate({ inputRange, outputRange })
    const drift = Math.random() - 0.5
    return {
      glyph: glyphs[i % glyphs.length],
      hue: i % 4 === 0 ? props.batch.hues[Math.floor(i / 4) % props.batch.hues.length] : accents[(i % 4) - 1],
      start: Math.random(),
      drift,
      rise: flight(0, -40 - Math.random() * 100, 60 + Math.random() * 60),
      scale: flight(0.4, 1.2, 0.8),
      alpha: flight(1, 1, 0),
      turn: flight(0, drift * 6, drift * 12),
      travel: flight(0, 0.6, 1),
    }
  })
  effect(() => {
    const run = Animated.keyframes(progress, { keyframes: [0, 1], duration: confettiMs.max, easing: [0.2, 0.6, 0.4, 1] })
    void run.start()
    const timer = setTimeout(props.done, confettiMs.max)
    return () => {
      clearTimeout(timer)
      run.stop()
    }
  })
  return (
    <Canvas
      testID="approval-confetti"
      accessibilityElementsHidden
      class="absolute inset-x-0"
      style={{ pointerEvents: 'none', bottom: '100%', height: 280 }}
      draw={(cx, { width, height }) => {
        cx.font = 'bold 15px monospace'
        cx.textAlign = 'center'
        for (const bit of bits) {
          const x = 60 + bit.start * Math.min(160, width / 2)
          cx.save()
          cx.translate(x, height - 120)
          cx.translate(bit.travel.mul(bit.drift * Math.min(420, width)), bit.rise)
          cx.rotate(bit.turn)
          cx.scale(bit.scale, bit.scale)
          cx.globalAlpha = bit.alpha
          cx.fillStyle = Faces.nameColor(bit.hue, colorScheme() === 'dark')
          cx.fillText(bit.glyph, 0, 0)
          cx.restore()
        }
      }}
    />
  )
}

export function Confetti(props: { fresh?: FreshAllows | null }) {
  const bursts = signal<FreshAllows[]>([])
  let seen: number | undefined
  effect(() => {
    const batch = props.fresh
    if (reduceMotion() || lifecycle() !== 'active') {
      seen = batch?.serial
      bursts.set([])
      return
    }
    if (!batch || seen === batch.serial) {
      return
    }
    seen = batch.serial
    if (Date.now() - batch.at < confettiMs.max && batch.hues.length) {
      bursts.update((active) => [...active, batch])
    }
  })
  return (
    <Each of={bursts()} key={(batch) => batch.serial}>
      {(batch) => <Burst batch={batch()} done={() => bursts.update((active) => active.filter((item) => item.serial !== batch().serial))} />}
    </Each>
  )
}
