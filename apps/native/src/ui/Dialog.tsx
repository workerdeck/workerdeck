import { platform, Text, View, type JSX } from 'nsh'
import { AlertDialog, Dialog as BaseDialog } from 'nsh/base'

export function Dialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  children?: JSX.Element
  footer: JSX.Element
}) {
  return (
    <BaseDialog
      open={props.open}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      animation="fade"
      backdropClass={platform.desktop ? 'bg-transparent' : 'bg-black/40'}
      class="m-auto w-[420px] max-w-[92%] gap-4 rounded-(--radius-lg) border border-border bg-popover p-5 shadow-lg"
    >
      <View class="gap-1.5">
        <Text role="header" class="text-lg font-semibold text-popover-foreground">
          {props.title}
        </Text>
        <If when={props.description}>
          <Text class="text-sm text-muted-foreground">{props.description}</Text>
        </If>
      </View>
      {props.children}
      <View class="flex-row justify-end gap-2">{props.footer}</View>
    </BaseDialog>
  )
}

// The platform's alert for a consequential action: resolves true when the user chose `action`.
export async function confirm(options: { title: string; description?: string; action: string; destructive?: boolean }) {
  const { action } = await AlertDialog.show({
    title: options.title,
    description: options.description,
    actions: [
      { id: 'cancel', label: 'Cancel', role: 'cancel' },
      { id: 'confirm', label: options.action, role: options.destructive ? 'destructive' : 'default' },
    ],
  })
  return action === 'confirm'
}
