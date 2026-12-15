import { Text, View, type JSX } from 'nsh'
import { Icon, type IconName } from './Icon'

export function Empty(props: { icon: IconName; title: string; description?: string; action?: JSX.Element }) {
  return (
    <View class="flex-1 items-center justify-center gap-3 p-8">
      <Icon name={props.icon} size="lg" tone="fg-4" />
      <View class="items-center gap-1">
        <Text class="text-center text-base font-medium text-foreground">{props.title}</Text>
        <If when={props.description}>
          <Text class="text-center text-sm text-muted-foreground">{props.description}</Text>
        </If>
      </View>
      {props.action}
    </View>
  )
}
