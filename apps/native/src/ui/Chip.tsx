import { Text, View } from 'nsh'
import { Icon, type IconName } from './Icon'

// A card's small marker beside its name: plain (a worktree) or outlined (temp, a paired gateway, an away lead).
export function Chip(props: { label: string; icon?: IconName; outlined?: boolean; faint?: boolean; strong?: boolean; testID?: string }) {
  const tone = () => (props.strong ? 'foreground' : props.faint ? 'fg-4' : 'fg-3')
  return (
    <View
      testID={props.testID}
      class={`h-[18px] min-w-0 shrink flex-row items-center gap-1 ${props.outlined ? 'rounded-(--radius-sm) border border-border px-1' : ''}`}
    >
      <If when={props.icon}>{(icon) => <Icon name={icon()} size="xs" tone={tone()} />}</If>
      <Text class={`line-clamp-1 shrink text-xs font-medium ${props.strong ? 'text-foreground' : props.faint ? 'text-fg-4' : 'text-fg-3'}`}>{props.label}</Text>
    </View>
  )
}
