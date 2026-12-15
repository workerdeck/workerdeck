import { Text, View } from 'nsh'

export type BadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger'

const SURFACE: Record<BadgeTone, string> = {
  neutral: 'bg-badge',
  primary: 'bg-primary-tint',
  success: 'bg-success-bg',
  warning: 'bg-warning-bg',
  danger: 'bg-danger-bg',
}
const INK: Record<BadgeTone, string> = {
  neutral: 'text-badge-fg',
  primary: 'text-primary-hover',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
}

export function Badge(props: { label: string; tone?: BadgeTone }) {
  return (
    <View class={`h-5 min-w-5 items-center justify-center rounded-(--radius-sm) px-1.5 ${SURFACE[props.tone ?? 'neutral']}`}>
      <Text class={`line-clamp-1 text-xs font-medium tabular-nums ${INK[props.tone ?? 'neutral']}`}>{props.label}</Text>
    </View>
  )
}
