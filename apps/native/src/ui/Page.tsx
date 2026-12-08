import { Text, View, type JSX } from 'nsh'
import { NavPage } from 'nsh/base'
import { IconButton } from './Button'

// One screen of a NavStack: the system header on phones in the app's colors, the drawn header on the desktop dev
// window, which has no system header.
export function Page(props: { title: string; onBack?: () => void; actions?: JSX.Element; children: JSX.Element }) {
  return (
    <NavPage
      title={props.title}
      headerClass="bg-background text-foreground tint-primary"
      headerRight={props.actions}
      header={
        <View class="h-12 flex-row items-center gap-1 border-b border-border px-2">
          <If when={props.onBack}>{(back) => <IconButton icon="chevron-left" label="Back" onPress={back()} />}</If>
          <Text role="header" class="line-clamp-1 flex-1 px-2 text-lg font-semibold text-foreground">
            {props.title}
          </Text>
          {props.actions}
        </View>
      }
      class="flex-1 bg-background"
    >
      {props.children}
    </NavPage>
  )
}
