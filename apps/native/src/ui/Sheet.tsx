import { safeArea, Text, View, windowSize, type JSX } from 'nsh'
import { Sheet as BaseSheet, type SheetDetent } from 'nsh/base'
import { IconButton } from './Button'
import { term, TermChip } from './Term'
import { backdrop, sheet } from './surface'

export function Sheet(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: JSX.Element
  footer?: JSX.Element
  terminal?: boolean
  detents?: SheetDetent[]
}) {
  return (
    <BaseSheet
      open={props.open}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      side="bottom"
      closeOnSwipe={props.terminal}
      detents={props.terminal ? [] : props.detents ?? ['medium', 'large']}
      popupStyle={props.terminal ? { maxHeight: windowSize().height - safeArea().top } : undefined}
      grabber
      grabberClass="mt-2 h-1 w-9 self-center rounded-full bg-border-strong"
      accessibilityLabel={props.title}
      popupClass={sheet}
      backdropClass={backdrop}
      footer={props.footer}
      footerClass={props.terminal ? 'border-t border-term-faint px-2 py-1' : 'flex-row justify-end gap-2 border-t border-border px-4 py-3'}
    >
      <If
        when={props.terminal}
        else={
          <View class="flex-row items-center gap-2 pe-2 ps-4 pt-2">
            <Text role="header" class="line-clamp-1 flex-1 text-lg font-semibold text-foreground">
              {props.title}
            </Text>
            <IconButton icon="x" label="Close" onPress={() => props.onOpenChange(false)} />
          </View>
        }
      >
        <View class="shrink-0 flex-row items-center gap-2 pe-2 ps-4" testID="prompt-header">
          <Text role="header" class={`${term} flex-1 font-semibold text-term-blue`}>{props.title}</Text>
          <TermChip label="minimize" dim onPress={() => props.onOpenChange(false)} testID="prompt-minimize" />
        </View>
      </If>
      {props.children}
    </BaseSheet>
  )
}
