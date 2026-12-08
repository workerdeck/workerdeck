import { Text, View, type JSX } from 'nsh'
import { Button as BaseButton } from 'nsh/base'
import { Icon } from './Icon'
import { focusRing, wash } from './motion'

// One row of a list: leading slot, title and subtitle, trailing slot, an optional disclosure chevron. Rows deepen
// their wash when pressed instead of scaling.
export function ListRow(props: {
  title: string
  subtitle?: string
  leading?: JSX.Element
  trailing?: JSX.Element
  chevron?: boolean
  selected?: boolean
  indent?: boolean
  disabled?: boolean
  onPress?: () => void
  testID?: string
}) {
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.subtitle ? `${props.title}, ${props.subtitle}` : props.title}
      testID={props.testID}
      class={`min-h-14 flex-row items-center gap-3 py-2 pe-4 ${props.indent ? 'ps-10' : 'ps-4'} hover:bg-row-hover active:bg-row-hover selected:bg-row-selected disabled:opacity-50 ${wash} ${focusRing}`}
    >
      <If when={props.leading}>
        <View class="size-8 items-center justify-center">{props.leading}</View>
      </If>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="line-clamp-1 text-base text-foreground">{props.title}</Text>
        <If when={props.subtitle}>
          <Text class="line-clamp-1 text-sm text-muted-foreground">{props.subtitle}</Text>
        </If>
      </View>
      {props.trailing}
      <If when={props.chevron}>
        <Icon name="chevron-right" size="sm" tone="fg-4" />
      </If>
    </BaseButton>
  )
}

export function SectionHeader(props: { title: string; trailing?: JSX.Element }) {
  return (
    <View class="min-h-11 flex-row items-center gap-2 px-4 pt-4">
      <Text role="header" class="line-clamp-1 flex-1 text-sm font-medium text-muted-foreground">
        {props.title}
      </Text>
      {props.trailing}
    </View>
  )
}

export function Separator(props: { inset?: boolean }) {
  return <View class={`h-px bg-border ${props.inset ? 'ms-4' : ''}`} />
}
