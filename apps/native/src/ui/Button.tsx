import { Text, View, type JSX } from 'nsh'
import { Button as BaseButton } from 'nsh/base'
import { Icon, type IconName, type IconSize, type Tone } from './Icon'
import { focusRing, press, pressIcon, wash } from './motion'
import { Spinner } from './Spinner'

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

const SURFACE: Record<ButtonVariant, string> = {
  primary: 'bg-primary hover:bg-primary-hover active:bg-primary-hover',
  secondary: 'border border-border bg-secondary hover:bg-surface-hover active:bg-row-hover selected:bg-row-hover',
  outline: 'border border-input hover:bg-surface-hover active:bg-row-hover selected:bg-row-hover',
  ghost: 'hover:bg-surface-hover active:bg-row-hover selected:bg-row-hover',
  danger: 'bg-destructive active:opacity-90',
}

const INK: Record<ButtonVariant, string> = {
  primary: 'text-primary-foreground',
  secondary: 'text-secondary-foreground',
  outline: 'text-foreground',
  ghost: 'text-foreground',
  danger: 'text-destructive-foreground',
}

const TONE: Record<ButtonVariant, Tone> = {
  primary: 'primary-foreground',
  secondary: 'secondary-foreground',
  outline: 'foreground',
  ghost: 'foreground',
  danger: 'destructive-foreground',
}

// Touch first: md and lg meet the 44pt target, sm reaches it through hitSlop.
const FRAME: Record<ButtonSize, string> = {
  sm: 'h-9 px-3 gap-1.5',
  md: 'h-11 px-4 gap-2',
  lg: 'h-12 px-5 gap-2',
}
const LABEL: Record<ButtonSize, string> = { sm: 'text-sm', md: 'text-base', lg: 'text-base' }
const GLYPH: Record<ButtonSize, IconSize> = { sm: 'sm', md: 'md', lg: 'lg' }
const SQUARE: Record<ButtonSize, string> = { sm: 'size-9', md: 'size-11', lg: 'size-12' }
const SLOP: Record<ButtonSize, number> = { sm: 4, md: 0, lg: 0 }

export function Button(props: {
  label: string
  onPress?: () => void
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: IconName
  trailingIcon?: IconName
  disabled?: boolean
  loading?: boolean
  selected?: boolean
  class?: string
  testID?: string
}) {
  const variant = () => props.variant ?? 'secondary'
  const size = () => props.size ?? 'md'
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled || props.loading}
      busy={props.loading}
      selected={props.selected}
      accessibilityLabel={props.label}
      hitSlop={SLOP[size()]}
      testID={props.testID}
      class={`flex-row items-center justify-center rounded-(--radius) ${FRAME[size()]} ${SURFACE[variant()]} ${wash} ${press} ${focusRing} disabled:opacity-50 ${props.loading ? 'opacity-80' : ''} ${props.class ?? ''}`}
    >
      <If
        when={props.loading}
        else={<If when={props.icon}>{(name) => <Icon name={name()} size={GLYPH[size()]} tone={TONE[variant()]} />}</If>}
      >
        <Spinner size={GLYPH[size()]} tone={TONE[variant()]} />
      </If>
      <Text class={`line-clamp-1 font-medium ${LABEL[size()]} ${INK[variant()]}`}>{props.label}</Text>
      <If when={props.trailingIcon}>{(name) => <Icon name={name()} size={GLYPH[size()]} tone={TONE[variant()]} />}</If>
    </BaseButton>
  )
}

export function IconButton(props: {
  icon: IconName
  label: string
  onPress?: () => void
  variant?: Exclude<ButtonVariant, 'danger'>
  size?: ButtonSize
  disabled?: boolean
  selected?: boolean
  class?: string
  testID?: string
}) {
  const variant = () => props.variant ?? 'ghost'
  const size = () => props.size ?? 'md'
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.label}
      hitSlop={SLOP[size()]}
      testID={props.testID}
      class={`items-center justify-center rounded-(--radius) ${SQUARE[size()]} ${SURFACE[variant()]} ${wash} ${pressIcon} ${focusRing} disabled:opacity-50 ${props.class ?? ''}`}
    >
      <Icon name={props.icon} size={GLYPH[size()]} tone={TONE[variant()]} />
    </BaseButton>
  )
}

export function ButtonRow(props: { children: JSX.Element }) {
  return <View class="flex-row items-center justify-end gap-2">{props.children}</View>
}
