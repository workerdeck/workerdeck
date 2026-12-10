import { Scroll, signal, View, type HeaderItem } from 'nsh'
import { Session as Core, type PickerRow, type Pickers } from 'wd-core'
import { Icon, IconButton, ListRow, SectionHeader, Sheet } from '../ui'

type MenuItems = NonNullable<HeaderItem['menu']>

function title(row: { title: string; isDefault: boolean }) {
  return row.isDefault ? `${row.title} (default)` : row.title
}

// The model, effort and mode of a session as a native menu: the header's options item on iOS.
export function pickerMenu(handle: number, pickers: Pickers): MenuItems {
  const rows = (list: PickerRow[], pick: (value: string | null) => void): MenuItems =>
    list.map((row) => ({ label: title(row), checked: row.selected, onSelect: () => pick(row.value ?? null) }))
  const model = (value: string | null) => void Core.setModel(handle, value)
  const menu: MenuItems = [{ label: pickers.title, inline: true, submenu: rows(pickers.models, model) }]
  if (pickers.moreModels.length > 0) {
    menu.push({ label: 'More models', submenu: rows(pickers.moreModels, model) })
  }
  if (pickers.efforts.length > 0) {
    menu.push({ label: 'Effort', inline: true, submenu: rows(pickers.efforts, (value) => void Core.setEffort(handle, value)) })
  }
  if (pickers.modes.length > 0) {
    const modes = pickers.modes.map((row) => ({
      label: title(row),
      checked: row.selected,
      disabled: row.disabled,
      onSelect: () => void Core.setMode(handle, row.mode),
    }))
    menu.push({ label: 'Mode', inline: true, submenu: modes })
  }
  return menu
}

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
          title={title(row())}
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

// The same pickers where the header has no native menu: an options button, a sheet to change them.
export function PickerButton(props: { handle: number; pickers: Pickers; disabled?: boolean }) {
  const open = signal(false)
  const pick = (run: () => void) => {
    run()
    open.set(false)
  }
  const model = (value: string | null) => pick(() => void Core.setModel(props.handle, value))
  return (
    <>
      <IconButton
        icon="sliders-horizontal"
        label="Model and mode"
        onPress={() => open.set(true)}
        disabled={props.disabled}
        selected={open()}
        testID="pickers"
      />
      <Sheet open={open()} onOpenChange={open.set} title={props.pickers.title}>
        <Scroll class="flex-1">
          <View class="pb-6">
            <Rows rows={props.pickers.models} testID="model" onPick={model} />
            <If when={props.pickers.moreModels.length > 0}>
              <SectionHeader title="More models" />
              <Rows rows={props.pickers.moreModels} testID="model" onPick={model} />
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
                    title={title(row())}
                    subtitle={row().summary}
                    selected={row().selected}
                    disabled={row().disabled}
                    trailing={<Check on={row().selected} />}
                    onPress={() => pick(() => void Core.setMode(props.handle, row().mode))}
                    testID={`mode-${row().mode}`}
                  />
                )}
              </Each>
            </If>
          </View>
        </Scroll>
      </Sheet>
    </>
  )
}
