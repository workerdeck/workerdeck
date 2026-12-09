import { keyboardFrame, View, type JSX } from 'nsh'
import { Input } from 'nsh/base'
import { IconButton } from './Button'
import { focusRing, wash } from './motion'

// The prompt box docked under a transcript: it rides the keyboard and keeps clear of the home indicator. The keyboard's
// height already spans the home indicator, so the safe area pads only while it is down.
export function Composer(props: {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  placeholder: string
  disabled?: boolean
  accessory?: JSX.Element
  testID?: string
}) {
  const empty = () => props.value.trim().length === 0
  return (
    <View
      class="gap-1 border-t border-border bg-background px-3 pt-2"
      style={{
        paddingBottom: keyboardFrame().height > 0 ? 8 : 'calc(env(safe-area-inset-bottom) + 8px)',
        marginBottom: 'env(keyboard-inset-height)',
      }}
    >
      {props.accessory}
      <View class="flex-row items-end gap-2">
        <Input
          value={props.value}
          onChange={({ value }) => props.onChange(value)}
          placeholder={props.placeholder}
          accessibilityLabel={props.placeholder}
          multiline
          testID={props.testID}
          class={`max-h-40 min-h-11 flex-1 rounded-(--radius) border border-input bg-background px-3 py-2.5 text-base text-foreground placeholder:text-fg-4 focus:border-ring ${wash} ${focusRing}`}
        />
        <IconButton
          icon="arrow-up"
          label="Send"
          variant="primary"
          disabled={props.disabled || empty()}
          onPress={props.onSend}
          testID={props.testID ? `${props.testID}-send` : undefined}
        />
      </View>
    </View>
  )
}
