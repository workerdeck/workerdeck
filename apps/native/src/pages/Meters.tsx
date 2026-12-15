import { Scroll, Text, View } from 'nsh'
import type { Bar, Fact, Usage } from 'wd-core'
import { Badge, Empty, SectionHeader, Sheet } from '../ui'

export type Panel = 'context' | 'usage' | 'info' | 'goal' | 'mcp'

const FILL: Record<string, string> = { warning: 'bg-warning', error: 'bg-danger' }

// One meter: its label and reading, the bar with an optional pace marker standing over it, a note under it.
function Meter(props: { bar: Bar }) {
  return (
    <View class={`gap-1.5 px-4 py-2 ${props.bar.stale ? 'opacity-50' : ''}`}>
      <View class="flex-row items-baseline gap-2">
        <Text class="line-clamp-1 flex-1 text-base text-foreground">{props.bar.label}</Text>
        <Text class="text-sm font-medium text-fg-2">{props.bar.value}</Text>
      </View>
      <If when={typeof props.bar.fill === 'number'}>
        <View class="h-4 justify-center">
          <View class="h-2 overflow-hidden rounded-full bg-muted">
            <View
              class={`h-full rounded-full ${FILL[props.bar.severity] ?? 'bg-primary'}`}
              style={{ width: `${Math.round(Math.min(Math.max(props.bar.fill ?? 0, 0), 1) * 100)}%` }}
            />
          </View>
          <If when={typeof props.bar.pace === 'number'}>
            <View
              class="absolute h-4 w-0.5 rounded-full bg-foreground"
              style={{ left: `${Math.round(Math.min(Math.max(props.bar.pace ?? 0, 0), 1) * 100)}%` }}
            />
          </If>
        </View>
      </If>
      <If when={props.bar.note}>{(note) => <Text class="text-sm text-fg-3">{note()}</Text>}</If>
    </View>
  )
}

function Row(props: { fact: Fact; strong?: boolean }) {
  return (
    <View class="min-h-9 flex-row items-center gap-3 px-4 py-1">
      <Text class={`text-fg-2 ${props.strong ? 'text-base' : 'text-sm'}`}>{props.fact.label}</Text>
      <Text class={`flex-1 text-right ${props.strong ? 'text-base font-medium text-foreground' : 'text-sm text-fg-3'}`}>
        {props.fact.value}
      </Text>
    </View>
  )
}

function Note(props: { text: string; tone?: 'warning' }) {
  return <Text class={`px-4 py-1 text-sm ${props.tone === 'warning' ? 'text-warning' : 'text-fg-3'}`}>{props.text}</Text>
}

// What fills the model's context window right now, category by category.
export function ContextSheet(props: { open: boolean; onClose: () => void; usage: Usage }) {
  return (
    <Sheet open={props.open} onOpenChange={(open) => !open && props.onClose()} title="Context">
      <If
        when={props.usage.context}
        else={<Empty icon="circle" title="No reading yet" description="The context window is measured after a turn completes." />}
      >
        {(context) => (
          <Scroll class="flex-1">
            <View class="pb-6">
              <Meter bar={context()} />
              <If when={props.usage.contextModel}>{(model) => <Note text={model()} />}</If>
              <If when={props.usage.categories.length > 0}>
                <SectionHeader title="Breakdown" />
                <Each of={props.usage.categories} key={(bar) => bar.key}>
                  {(bar) => <Meter bar={bar()} />}
                </Each>
              </If>
            </View>
          </Scroll>
        )}
      </If>
    </Sheet>
  )
}

// The plan's windows spelled out, then what the session cost and the evidence for it.
export function UsageSheet(props: { open: boolean; onClose: () => void; usage: Usage }) {
  return (
    <Sheet open={props.open} onOpenChange={(open) => !open && props.onClose()} title="Usage">
      <Scroll class="flex-1">
        <View class="pb-6">
          <View class="flex-row items-center gap-2 px-4 py-2">
            <Text class="flex-1 text-base font-semibold text-foreground">{props.usage.engineName}</Text>
            <If when={props.usage.plan}>{(plan) => <Badge label={plan()} />}</If>
          </View>
          <If when={props.usage.windows.length > 0} else={<Note text={props.usage.windowsEmptyText} />}>
            <Each of={props.usage.windows} key={(bar) => bar.key}>
              {(bar) => <Meter bar={bar()} />}
            </Each>
          </If>
          <If when={props.usage.planNote}>{(note) => <Note text={note()} />}</If>
          <SectionHeader title="This session" />
          <Each of={props.usage.cost} key={(fact) => fact.label}>
            {(fact, index) => <Row fact={fact()} strong={index() === 0} />}
          </Each>
          <Each of={props.usage.notes} key={(note) => note}>
            {(note) => <Note text={note()} tone="warning" />}
          </Each>
          <View class="pt-3">
            <Note text={props.usage.pricingNote} />
          </View>
        </View>
      </Scroll>
    </Sheet>
  )
}

export function InfoSheet(props: { open: boolean; onClose: () => void; title: string; facts: Fact[] }) {
  return (
    <Sheet open={props.open} onOpenChange={(open) => !open && props.onClose()} title={props.title}>
      <Scroll class="flex-1">
        <View class="pb-6">
          <Each of={props.facts} key={(fact) => fact.label}>
            {(fact) => <Row fact={fact()} />}
          </Each>
        </View>
      </Scroll>
    </Sheet>
  )
}
