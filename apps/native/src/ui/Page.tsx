import { Text, token, View, type JSX } from 'nsh'
import { NavPage } from 'nsh/base'
import type { HeaderItem } from 'nsh'
import { IconButton } from './Button'

// One screen of a NavStack: the system header on phones in the app's colors, the drawn header on the desktop dev
// window, which has no system header. On iOS `items` / `leadingItems` become UIKit bar buttons (SF Symbols, iOS 26
// glass, native menus); `actions` / `leading` stay the drawn fallback everywhere else. A `hero` page draws its own
// large title in its content (`Hero`), so the bar shows only its buttons. A page with leading items gives the pages it
// pushes a chevron-only back button: iOS 27 morphs a leading item into a titled back button and swells it as the push
// lands, in plain UIKit too.
export function Page(props: {
  title: string
  titleView?: JSX.Element
  onBack?: () => void
  actions?: JSX.Element
  leading?: JSX.Element
  items?: HeaderItem[]
  leadingItems?: HeaderItem[]
  hero?: boolean
  zoomFrom?: string
  children: JSX.Element
}) {
  return (
    <NavPage
      title={props.hero ? '' : props.title}
      headerBackTitle={props.leadingItems ? undefined : props.title}
      headerTitle={props.titleView}
      headerClass="bg-background text-foreground tint-primary"
      headerStyle={{ color: token('foreground') }}
      headerRight={props.actions}
      headerLeft={props.leading}
      headerShadowVisible={false}
      ios={{ headerRightItems: props.items, headerLeftItems: props.leadingItems, zoomTransition: props.zoomFrom }}
      header={
        <View class="h-12 flex-row items-center gap-1 border-b border-border px-2">
          <If when={props.onBack}>{(back) => <IconButton icon="chevron-left" label="Back" onPress={back()} />}</If>
          {props.leading}
          <If
            when={props.titleView}
            else={
              <Text role="header" class="line-clamp-1 flex-1 px-2 text-lg font-semibold text-foreground">
                {props.title}
              </Text>
            }
          >
            <View class="flex-1 flex-row px-2">{props.titleView}</View>
          </If>
          {props.actions}
        </View>
      }
      class="flex-1 bg-background"
    >
      {props.children}
    </NavPage>
  )
}

// A hero page's large title and the line under it, at the top of its content.
export function Hero(props: { title: string; subtitle?: string }) {
  return (
    <View class="gap-0.5 px-5 pb-1 pt-1">
      <Text role="header" class="text-[34px] leading-[41px] font-bold text-foreground">
        {props.title}
      </Text>
      <If when={props.subtitle}>
        <Text class="text-sm text-fg-3">{props.subtitle}</Text>
      </If>
    </View>
  )
}
