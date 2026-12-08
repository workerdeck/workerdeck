import { signal, Text, View, type JSX } from 'nsh'
import { Menu as BaseMenu, MenuItem as BaseMenuItem, MenuSeparator as BaseSeparator, Submenu as BaseSubmenu } from 'nsh/base'
import { Icon, type IconName } from './Icon'
import { wash } from './motion'
import { backdrop, popup, popupEnding, popupMotion, popupStarting, row } from './surface'

// A drop-down attached to its trigger: a popup on the desktops, a bottom sheet on phones. The trigger is a `ui`
// IconButton or Button, which stays selected while the menu is open.
export function Menu(props: { trigger: (open: () => boolean) => JSX.Element; children: JSX.Element; label?: string }) {
  const open = signal(false)
  return (
    <BaseMenu
      open={open()}
      onOpenChange={(e) => open.set(e.open)}
      offset={4}
      accessibilityLabel={props.label}
      popupClass={`${popup} ${popupMotion}`}
      popupStartingClass={popupStarting}
      popupEndingClass={popupEnding}
      backdropClass={backdrop}
      trigger={props.trigger(open)}
    >
      {props.children}
    </BaseMenu>
  )
}

export function MenuItem(props: {
  label: string
  onSelect: () => void
  icon?: IconName
  destructive?: boolean
  disabled?: boolean
  checked?: boolean
  ellipsis?: boolean
}) {
  return (
    <BaseMenuItem
      onSelect={props.onSelect}
      destructive={props.destructive}
      disabled={props.disabled}
      checked={props.checked ?? null}
      accessibilityLabel={props.label}
      class={`${row} hover:bg-surface-hover active:bg-row-hover disabled:opacity-50 ${wash}`}
    >
      <View class="size-5 items-center justify-center">
        <If
          when={props.checked}
          else={<If when={props.icon}>{(name) => <Icon name={name()} size="md" tone={props.destructive ? 'destructive' : 'fg-2'} />}</If>}
        >
          <Icon name="check" size="md" tone="primary" />
        </If>
      </View>
      <Text class={`line-clamp-1 flex-1 text-base ${props.destructive ? 'text-destructive' : 'text-foreground'}`}>
        {props.ellipsis ? `${props.label}…` : props.label}
      </Text>
    </BaseMenuItem>
  )
}

export function Submenu(props: { label: string; icon?: IconName; children: JSX.Element }) {
  return (
    <BaseSubmenu
      trigger={
        <View class={`${row} hover:bg-surface-hover active:bg-row-hover ${wash}`}>
          <View class="size-5 items-center justify-center">
            <If when={props.icon}>{(name) => <Icon name={name()} size="md" tone="fg-2" />}</If>
          </View>
          <Text class="line-clamp-1 flex-1 text-base text-foreground">{props.label}</Text>
          <Icon name="chevron-right" size="sm" tone="muted-foreground" />
        </View>
      }
      back={
        <View class={`${row} hover:bg-surface-hover active:bg-row-hover ${wash}`}>
          <View class="size-5 items-center justify-center">
            <Icon name="chevron-left" size="md" tone="fg-2" />
          </View>
          <Text class="line-clamp-1 flex-1 text-base font-medium text-foreground">{props.label}</Text>
        </View>
      }
    >
      {props.children}
    </BaseSubmenu>
  )
}

export function MenuSeparator() {
  return <BaseSeparator class="my-1 h-px bg-border" />
}
