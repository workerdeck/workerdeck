import { Text, token, View, type JSX } from 'nsh'
import { NavPage } from 'nsh/base'
import type { HeaderItem } from 'nsh'
import { IconButton } from './Button'

// One screen of a NavStack: the system header on phones in the app's colors, the drawn header on the desktop dev
// window, which has no system header. On iOS `items` / `leadingItems` become UIKit bar buttons (SF Symbols, iOS 26
// glass, native menus); `actions` / `leading` stay the drawn fallback everywhere else.
export function Page(props: {
  title: string
  titleView?: JSX.Element
  onBack?: () => void
  actions?: JSX.Element
  leading?: JSX.Element
  items?: HeaderItem[]
  leadingItems?: HeaderItem[]
  largeTitle?: boolean
  zoomFrom?: string
  children: JSX.Element
}) {
  return (
    <NavPage
      title={props.title}
      headerTitle={props.titleView}
      headerClass="bg-background text-foreground tint-primary"
      headerStyle={{ color: token('foreground') }}
      headerRight={props.actions}
      headerLeft={props.leading}
      headerLargeTitle={props.largeTitle}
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
