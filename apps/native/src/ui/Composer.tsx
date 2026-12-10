import { keyboardFrame, safeArea, View } from 'nsh'
import { Button as BaseButton, Input } from 'nsh/base'
import { Glass } from './Glass'
import { Icon } from './Icon'
import { base, pressIcon } from './motion'

const glyph = `absolute transition ${base} ease-in-out motion-reduce:transition-none`
const shown = 'opacity-100 scale-100'
const hidden = 'opacity-0 scale-50'

// The prompt box floating over the bottom of a transcript: a glass capsule holding attach, the field and Send, which
// turns into Stop while a turn runs and the field is empty. With the keyboard down it sits in the home indicator's
// band, as Messages does; the keyboard's height already spans that band. Whoever docks it adds the keyboard inset.
// One line of field is exactly a button's 36 pt, so a single line sits centred beside them.
export function Composer(props: {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  onStop?: () => void
  onAttach?: () => void
  busy?: boolean
  placeholder: string
  disabled?: boolean
  testID?: string
}) {
  const empty = () => props.value.trim().length === 0
  const stops = () => Boolean(props.busy && props.onStop && empty())
  return (
    <View class="px-3 pt-2" style={{ paddingBottom: keyboardFrame().height > 0 ? 8 : Math.max(safeArea().bottom - 14, 8) }}>
      <Glass class="flex-row items-end gap-1 rounded-[22px] p-1">
        <BaseButton
          onPress={props.onAttach}
          disabled={!props.onAttach}
          accessibilityLabel="Attach"
          hitSlop={4}
          testID={props.testID ? `${props.testID}-attach` : undefined}
          class={`size-9 items-center justify-center rounded-full active:bg-row-hover disabled:opacity-50 ${pressIcon}`}
        >
          <Icon name="plus" size="lg" tone="fg-2" />
        </BaseButton>
        <Input
          value={props.value}
          onChange={({ value }) => props.onChange(value)}
          placeholder={props.placeholder}
          accessibilityLabel={props.placeholder}
          multiline
          testID={props.testID}
          class="max-h-40 min-h-9 flex-1 bg-transparent px-1 py-2 text-[17px] leading-5 text-foreground placeholder:text-fg-4"
        />
        <BaseButton
          onPress={() => (stops() ? props.onStop?.() : props.onSend())}
          disabled={!stops() && (props.disabled || empty())}
          accessibilityLabel={stops() ? 'Stop' : 'Send'}
          hitSlop={4}
          testID={props.testID ? `${props.testID}-send` : undefined}
          class={`size-9 items-center justify-center rounded-full bg-primary disabled:opacity-40 ${pressIcon}`}
        >
          <View class={`${glyph} ${stops() ? hidden : shown}`}>
            <Icon name="arrow-up" size="md" tone="primary-foreground" />
          </View>
          <View class={`${glyph} ${stops() ? shown : hidden}`}>
            <Icon name="square" size="sm" tone="primary-foreground" />
          </View>
        </BaseButton>
      </Glass>
    </View>
  )
}
