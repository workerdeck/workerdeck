import { Text, View, type JSX } from 'nsh'
import { Icon, type IconName, type Tone } from './Icon'

export type BannerTone = 'info' | 'warning' | 'danger'

const SURFACE: Record<BannerTone, string> = { info: 'bg-info-bg', warning: 'bg-warning-bg', danger: 'bg-danger-bg' }
const TONE: Record<BannerTone, Tone> = { info: 'info', warning: 'warning', danger: 'danger' }
const GLYPH: Record<BannerTone, IconName> = { info: 'info', warning: 'triangle-alert', danger: 'circle-alert' }

// An exceptional state in the current task (offline, a failed request); never a container for ordinary text.
export function Banner(props: { tone: BannerTone; title: string; description?: string; action?: JSX.Element }) {
  return (
    <View
      role="alert"
      accessibilityLiveRegion="polite"
      class={`flex-row items-start gap-3 rounded-(--radius-lg) px-4 py-3 ${SURFACE[props.tone]}`}
    >
      <Icon name={GLYPH[props.tone]} size="md" tone={TONE[props.tone]} class="mt-0.5" />
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
        <If when={props.description}>
          <Text class="text-sm text-muted-foreground">{props.description}</Text>
        </If>
      </View>
      {props.action}
    </View>
  )
}
