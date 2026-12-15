import { Canvas, Text, token } from 'nsh'
import { Button as BaseButton } from 'nsh/base'
import type { Tone } from './Icon'

// A progress ring with its label inside: the context window, a plan window. The ring is the reading, the label says
// what is read; a barely used meter still shows a mark. A press opens what it measures.
export function Ring(props: { fraction: number | null; label?: string; tone?: Tone; dim?: boolean; accessibilityLabel: string; onPress?: () => void }) {
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={!props.onPress}
      accessibilityLabel={props.accessibilityLabel}
      hitSlop={12}
      class={`size-5 items-center justify-center active:opacity-60 ${props.dim ? 'opacity-50' : ''}`}
    >
      <Canvas
        class="absolute inset-0"
        accessibilityElementsHidden
        style={{ pointerEvents: 'none' }}
        draw={(cx, { width }) => {
          const center = width / 2
          const radius = center - 1.25
          cx.lineWidth = 2.5
          cx.strokeStyle = token('border-strong')
          cx.beginPath()
          cx.arc(center, center, radius, 0, Math.PI * 2)
          cx.stroke()
          if (props.fraction === null) {
            return
          }
          const share = Math.max(0.02, Math.min(Math.max(props.fraction, 0), 1))
          cx.strokeStyle = token(props.tone ?? 'fg-3')
          cx.lineCap = 'round'
          cx.beginPath()
          cx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + share * Math.PI * 2)
          cx.stroke()
        }}
      />
      <If when={props.label}>
        <Text class="text-[9px] font-semibold text-fg-3">{props.label}</Text>
      </If>
    </BaseButton>
  )
}
