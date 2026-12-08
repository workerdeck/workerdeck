import { Text, View } from 'nsh'
import { Select as BaseSelect } from 'nsh/base'
import { Icon } from './Icon'
import { focusRing, wash } from './motion'
import { backdrop, popup, popupEnding, popupMotion, popupStarting } from './surface'

export type SelectOption = { value: string; title: string; group?: string; disabled?: boolean }

export function Select(props: {
  label: string
  value: string | null
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  testID?: string
}) {
  const current = () => props.options.find((option) => option.value === props.value)
  return (
    <View class="gap-1.5">
      <Text class="text-sm font-medium text-foreground">{props.label}</Text>
      <BaseSelect
        items={props.options}
        value={props.value}
        onChange={({ value }) => value !== null && props.onChange(value)}
        placeholder={props.placeholder}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        testID={props.testID}
        popupClass={`${popup} ${popupMotion}`}
        popupStartingClass={popupStarting}
        popupEndingClass={popupEnding}
        backdropClass={backdrop}
        itemClass="min-h-11 rounded-(--radius) px-3 py-2.5 text-base text-foreground hover:bg-surface-hover active:bg-row-hover selected:bg-row-selected disabled:opacity-50"
        trigger={
          <View
            class={`h-11 flex-row items-center gap-2 rounded-(--radius) border border-input bg-background px-3 hover:bg-surface-hover active:bg-row-hover ${wash} ${focusRing}`}
          >
            <Text class={`line-clamp-1 flex-1 text-base ${current() ? 'text-foreground' : 'text-fg-4'}`}>
              {current()?.title ?? props.placeholder ?? ''}
            </Text>
            <Icon name="chevron-down" size="sm" tone="muted-foreground" />
          </View>
        }
      />
    </View>
  )
}
