import { Text, View } from 'nsh'
import { Switch as BaseSwitch } from 'nsh/base'
import { focusRing, slide, tint } from './motion'

export function Switch(props: {
  label: string
  description?: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  testID?: string
}) {
  return (
    <BaseSwitch
      checked={props.checked}
      disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)}
      accessibilityLabel={props.label}
      testID={props.testID}
      class={`min-h-11 flex-row-reverse items-center gap-3 rounded-(--radius) disabled:opacity-50 ${focusRing}`}
      trackClass={`w-11 rounded-full bg-input p-0.5 checked:bg-primary ${tint}`}
      thumbClass={`size-6 rounded-full bg-primary-foreground shadow-sm checked:translate-x-4 ${slide}`}
    >
      <View class="flex-1 gap-0.5">
        <Text class="text-base text-foreground">{props.label}</Text>
        <If when={props.description}>
          <Text class="text-sm text-muted-foreground">{props.description}</Text>
        </If>
      </View>
    </BaseSwitch>
  )
}
