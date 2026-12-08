import { signal, Text, View, type InputRef, type ViewRef } from 'nsh'
import { Input } from 'nsh/base'
import { focusRing, wash } from './motion'

export function Field(props: {
  label: string
  value: string
  onChange: (value: string) => void
  error?: string | null
  help?: string
  placeholder?: string
  multiline?: boolean
  masked?: boolean
  keyboardType?: 'default' | 'url' | 'email-address' | 'decimal-pad'
  returnKeyType?: 'next' | 'done'
  autoCapitalize?: 'none' | 'sentences'
  onSubmit?: () => void
  ref?: (input: InputRef) => void
  testID?: string
}) {
  const line = signal<ViewRef>()
  const message = () => props.error ?? props.help
  return (
    <View class="gap-1.5">
      <Text class="text-sm font-medium text-foreground">{props.label}</Text>
      <Input
        ref={props.ref}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={() => props.onSubmit?.()}
        placeholder={props.placeholder}
        accessibilityLabel={props.label}
        accessibilityState={{ invalid: !!props.error }}
        accessibilityDescribedBy={message() ? (line() ?? null) : null}
        multiline={props.multiline}
        masked={props.masked}
        keyboardType={props.keyboardType}
        returnKeyType={props.returnKeyType}
        autoCapitalize={props.autoCapitalize}
        testID={props.testID}
        class={`rounded-(--radius) border bg-background px-3 text-base text-foreground placeholder:text-fg-4 ${wash} ${focusRing} ${
          props.multiline ? 'min-h-24 py-2.5' : 'h-11'
        } ${props.error ? 'border-destructive' : 'border-input focus:border-ring'}`}
      />
      <If when={message()}>
        <Text ref={line} class={`text-sm ${props.error ? 'text-destructive' : 'text-muted-foreground'}`}>
          {message()}
        </Text>
      </If>
    </View>
  )
}
