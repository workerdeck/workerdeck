import { Text, View, type JSX } from 'nsh'
import { Sheet as BaseSheet, type SheetDetent } from 'nsh/base'
import { IconButton } from './Button'
import { backdrop, sheet } from './surface'

export function Sheet(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: JSX.Element
  footer?: JSX.Element
  detents?: SheetDetent[]
}) {
  return (
    <BaseSheet
      open={props.open}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      side="bottom"
      detents={props.detents ?? ['medium', 'large']}
      grabber
      grabberClass="mt-2 h-1 w-9 self-center rounded-full bg-border-strong"
      accessibilityLabel={props.title}
      popupClass={sheet}
      backdropClass={backdrop}
      footer={props.footer}
      footerClass="flex-row justify-end gap-2 border-t border-border px-4 py-3"
    >
      <View class="flex-row items-center gap-2 pe-2 ps-4 pt-2">
        <Text role="header" class="line-clamp-1 flex-1 text-lg font-semibold text-foreground">
          {props.title}
        </Text>
        <IconButton icon="x" label="Close" onPress={() => props.onOpenChange(false)} />
      </View>
      {props.children}
    </BaseSheet>
  )
}
