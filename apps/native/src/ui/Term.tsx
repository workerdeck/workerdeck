import { platform, Text, View, type JSX } from 'nsh'
import { Button as BaseButton, Input } from 'nsh/base'
import { focusRing, wash } from './motion'

// The transcript's terminal vocabulary for TSX drawn next to it (a docked prompt): the renderer's monospace size and
// line, its tones, numbered rows for taps where the terminal takes keys.

export type TermTone = 'fg' | 'dim' | 'faint' | 'bright' | 'blue' | 'green' | 'red' | 'yellow' | 'magenta'

const INK: Record<TermTone, string> = {
  fg: 'text-term-fg',
  dim: 'text-term-dim',
  faint: 'text-term-faint',
  bright: 'text-term-bright',
  blue: 'text-term-blue',
  green: 'text-term-green',
  red: 'text-term-red',
  yellow: 'text-term-yellow',
  magenta: 'text-term-magenta',
}

// Five cells: the gutter a numbered row's `❯ 1.` sits in.
const GUTTER = 'w-[36px]'

export const term = 'font-mono text-[12px] leading-[17px]'

export function TermText(props: { tone?: TermTone; bold?: boolean; class?: string; children: JSX.Element }) {
  return <Text class={`${term} ${INK[props.tone ?? 'fg']} ${props.bold ? 'font-semibold' : ''} ${props.class ?? ''}`}>{props.children}</Text>
}

export function TermBlank() {
  return <View class="h-[8px]" />
}

export function TermRule() {
  return <View class="my-[8px] border-t border-dashed border-term-faint" />
}

// A numbered choice: `❯` marks the picked one, `marker` a checkbox (`[✓] `), `tone` the label's.
export function TermRow(props: {
  index: number
  label: string
  chosen?: boolean
  marker?: string
  markerTone?: TermTone
  tone?: TermTone
  description?: string | null
  disabled?: boolean
  onPress: () => void
  testID?: string
}) {
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      selected={props.chosen}
      accessibilityLabel={props.description ? `${props.label}, ${props.description}` : props.label}
      testID={props.testID}
      class={`min-h-11 justify-center rounded-(--radius-sm) py-1.5 hover:bg-term-row-hover active:bg-term-row-hover disabled:opacity-40 ${wash} ${focusRing}`}
    >
      <View class="flex-row">
        <Text class={`${term} ${GUTTER} ${props.chosen ? 'text-term-fg' : 'text-term-faint'}`}>
          {`${props.chosen ? '❯' : ' '} ${props.index + 1}.`}
        </Text>
        <Text class={`${term} flex-1`}>
          <If when={props.marker}>
            <Text class={`${term} ${INK[props.markerTone ?? 'faint']}`}>{props.marker}</Text>
          </If>
          <Text class={`${term} ${INK[props.tone ?? (props.chosen ? 'green' : 'fg')]} ${props.chosen ? 'font-semibold' : ''}`}>
            {props.label}
          </Text>
        </Text>
      </View>
      <If when={props.description}>
        <Text class={`${term} ps-[36px] text-term-dim`}>{props.description}</Text>
      </If>
    </BaseButton>
  )
}

// A row the reader types into, under the choice it belongs to: `›` in the gutter, the field after it.
export function TermInput(props: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  masked?: boolean
  multiline?: boolean
  bold?: boolean
  onSubmit?: () => void
  testID?: string
}) {
  return (
    <View class="min-h-11 flex-row items-center">
      <Text class={`${term} ${GUTTER} text-term-dim`}>{'   ›'}</Text>
      <Input
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={() => props.onSubmit?.()}
        placeholder={props.placeholder}
        accessibilityLabel={props.placeholder}
        masked={props.masked}
        multiline={props.multiline}
        autoCapitalize="none"
        returnKeyType={props.multiline ? undefined : 'done'}
        testID={props.testID}
        class={`${term} flex-1 rounded-(--radius-sm) bg-term-band-bg px-1.5 py-1.5 text-term-fg placeholder:text-term-faint ${props.bold ? 'font-semibold' : ''} ${focusRing}`}
      />
    </View>
  )
}

export function TermChip(props: {
  label: string
  current?: boolean
  question?: boolean
  primary?: boolean
  dim?: boolean
  disabled?: boolean
  onPress: () => void
  testID?: string
}) {
  const compact = platform.os === 'ios'
  const inverse = () => props.current || props.primary || props.question
  const fill = () => (props.question ? 'bg-term-yellow' : inverse() ? 'bg-term-blue' : '')
  return (
    <BaseButton
      onPress={props.onPress}
      disabled={props.disabled}
      selected={props.current}
      accessibilityLabel={props.label}
      testID={props.testID}
      class={`min-h-11 min-w-11 items-center justify-center disabled:opacity-40 ${compact ? '' : fill()} ${wash} ${focusRing}`}
    >
      <View class={`min-w-11 items-center px-[7px] ${compact ? `py-[2px] ${fill()}` : ''}`}>
        <Text class={`${term} ${inverse() ? 'text-background' : props.dim ? 'text-term-dim' : 'text-term-fg'}`}>{props.label}</Text>
      </View>
    </BaseButton>
  )
}
