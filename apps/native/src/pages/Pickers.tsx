import { Scroll, signal, Text, View } from 'nsh'
import { Button as BaseButton } from 'nsh/base'
import { Session as Core, type ModeRow, type PickerRow, type Pickers } from 'wd-core'
import { Icon, ListRow, SectionHeader, Sheet } from '../ui'
import { focusRing, wash } from '../ui/motion'

function Check(props: { on: boolean }) {
  return (
    <If when={props.on}>
      <Icon name="check" size="sm" tone="primary" />
    </If>
  )
}

function Rows(props: { rows: PickerRow[]; testID: string; onPick: (value: string | null) => void }) {
  return (
    <Each of={props.rows} key={(row) => `${row.value}`}>
      {(row) => (
        <ListRow
          title={row().isDefault ? `${row().title} (default)` : row().title}
          subtitle={row().summary ?? undefined}
          selected={row().selected}
          trailing={<Check on={row().selected} />}
          onPress={() => props.onPick(row().value ?? null)}
          testID={`${props.testID}-${row().value ?? 'default'}`}
        />
      )}
    </Each>
  )
}

// The model, effort and mode of a session: a line over the composer, a sheet to change them.
export function PickerBar(props: { handle: number; pickers: Pickers; disabled?: boolean }) {
  const open = signal(false)
  const label = () => [props.pickers.modelLabel, props.pickers.modeLabel].filter(Boolean).join(' · ')
  const pick = (run: () => void) => {
    run()
    open.set(false)
  }
  const mode = (row: ModeRow) => pick(() => void Core.setMode(props.handle, row.mode))
  return (
    <If when={label()}>
      <BaseButton
        onPress={() => open.set(true)}
        disabled={props.disabled}
        accessibilityLabel={`Model and mode: ${label()}`}
        testID="pickers"
        class={`min-h-8 flex-row items-center gap-1 self-start rounded-(--radius-sm) px-1 disabled:opacity-50 active:bg-row-hover ${wash} ${focusRing}`}
      >
        <Text class="line-clamp-1 text-sm text-fg-3">{label()}</Text>
        <Icon name="chevron-down" size="sm" tone="fg-4" />
      </BaseButton>
      <Sheet open={open()} onOpenChange={open.set} title={props.pickers.title}>
        <Scroll class="flex-1">
          <View class="pb-6">
            <Rows rows={props.pickers.models} testID="model" onPick={(value) => pick(() => void Core.setModel(props.handle, value))} />
            <If when={props.pickers.moreModels.length > 0}>
              <SectionHeader title="More models" />
              <Rows rows={props.pickers.moreModels} testID="model" onPick={(value) => pick(() => void Core.setModel(props.handle, value))} />
            </If>
            <If when={props.pickers.efforts.length > 0}>
              <SectionHeader title="Effort" />
              <Rows rows={props.pickers.efforts} testID="effort" onPick={(value) => pick(() => void Core.setEffort(props.handle, value))} />
            </If>
            <If when={props.pickers.modes.length > 0}>
              <SectionHeader title="Mode" />
              <Each of={props.pickers.modes} key={(row) => row.mode}>
                {(row) => (
                  <ListRow
                    title={row().isDefault ? `${row().title} (default)` : row().title}
                    subtitle={row().summary}
                    selected={row().selected}
                    disabled={row().disabled}
                    trailing={<Check on={row().selected} />}
                    onPress={() => mode(row())}
                    testID={`mode-${row().mode}`}
                  />
                )}
              </Each>
            </If>
          </View>
        </Scroll>
      </Sheet>
    </If>
  )
}
