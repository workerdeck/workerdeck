import { signal, View, type InputRef, type JSX } from 'nsh'
import { Button as BaseButton, Input } from 'nsh/base'
import { Icon } from './Icon'
import { pressIcon } from './motion'

// Floating chrome: Liquid Glass on iOS 26 and later, a material blur over a translucent fill elsewhere.
const GLASS = {
  glassEffect: 'regular interactive',
  backdropFilter: 'blur(24px)',
} as const

export function Glass(props: { class?: string; children: JSX.Element }) {
  return (
    <View class={`overflow-hidden bg-elevated ${props.class ?? ''}`} style={GLASS} ios={{ backdropMaterial: 'regular' }}>
      {props.children}
    </View>
  )
}

// A round glass button for floating bars.
export function GlassButton(props: { icon: Parameters<typeof Icon>[0]['name']; label: string; onPress: () => void; testID?: string }) {
  return (
    <BaseButton
      onPress={props.onPress}
      accessibilityLabel={props.label}
      testID={props.testID}
      class={`size-12 items-center justify-center rounded-full bg-elevated ${pressIcon}`}
      style={GLASS}
      ios={{ backdropMaterial: 'regular' }}
    >
      <Icon name={props.icon} size="lg" tone="fg-1" />
    </BaseButton>
  )
}

// The list's search field, a glass capsule floating over the content: magnifier, field, and a clear button once typed.
export function SearchBar(props: { value: string; onChange: (value: string) => void; placeholder: string; testID?: string }) {
  const input = signal<InputRef>()
  return (
    <Glass class="h-12 flex-1 flex-row items-center gap-2 rounded-full ps-4 pe-1.5">
      <Icon name="search" size="md" tone="fg-3" />
      <Input
        ref={input}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        placeholder={props.placeholder}
        accessibilityLabel={props.placeholder}
        returnKeyType="search"
        autoCapitalize="none"
        testID={props.testID}
        class="h-11 flex-1 bg-transparent text-base text-foreground placeholder:text-fg-4"
      />
      <If when={props.value.length > 0}>
        <BaseButton
          onPress={() => {
            props.onChange('')
            input()?.blur()
          }}
          accessibilityLabel="Clear search"
          class={`size-9 items-center justify-center rounded-full ${pressIcon}`}
        >
          <Icon name="circle-x" size="md" tone="fg-3" />
        </BaseButton>
      </If>
    </Glass>
  )
}
