import { colorScheme, effect, signal, Text, View } from 'nsh'
import { Faces, type LiveStatus, type Presence } from 'wd-core'
import { Face, PersonFace, term } from '../ui'

// A clock that ticks once a second while `on` holds, for the live bar's elapsed time and the card's "asked Ns ago".
export function ticker(on: () => boolean) {
  const now = signal(Date.now())
  effect(() => {
    if (!on()) {
      return
    }
    now.set(Date.now())
    const timer = setInterval(() => now.set(Date.now()), 1000)
    return () => clearInterval(timer)
  })
  return now
}

export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

// Above the composer, as master's `LiveBar`: the agent's mini face, its name in its hue, what it does now and for how
// long; yellow while it waits for a person. On the right, while anyone else is here, who types and who is here. Gone
// when the agent is idle and nobody else is here. Opaque: the transcript scrolls behind the dock, and its text under
// this line would make both unreadable.
export function LiveBar(props: { inline?: boolean; live: LiveStatus | null | undefined; presence?: Presence | null; hostId?: string }) {
  const status = () => (props.live && props.live.state !== 'idle' ? props.live : null)
  const now = ticker(() => status()?.since != null)
  return (
    <If when={status() || props.presence}>
      <View class={`min-h-[25px] flex-row items-center bg-background px-2 ${props.inline ? 'flex-1' : 'pt-0.5'}`} testID="live-bar">
        <View class="flex-1 flex-row items-center" accessibilityLiveRegion="polite">
          <If when={status()}>
            {(live) => (
              <>
                <If when={live().face}>
                  {(face) => (
                    <View class="me-2 size-[14px]">
                      <Face face={face()} size={14} />
                    </View>
                  )}
                </If>
                <Text class={`${term} line-clamp-1 flex-1`}>
                  <Text class={`${term} font-semibold`} style={{ color: Faces.nameColor(live().hue, colorScheme() === 'dark') }}>
                    {live().name ?? 'Agent'}
                  </Text>
                  <Text class={`${term} text-term-faint`}>{' · '}</Text>
                  <Text
                    class={`${term} ${live().state === 'attention' ? 'text-term-yellow' : 'text-term-dim animate-pulse motion-reduce:animate-none'}`}
                  >
                    {live().state === 'working' ? `${live().text}…` : live().text}
                  </Text>
                </Text>
                <If when={live().since}>
                  {(since) => <Text class={`${term} ms-2 text-term-faint`}>{`(${elapsed(now() - since())})`}</Text>}
                </If>
              </>
            )}
          </If>
        </View>
        <If when={props.presence}>{(presence) => <LivePresence presence={presence()} hostId={props.hostId} />}</If>
      </View>
    </If>
  )
}

const CELL = 7.2

// As master's `LivePresence`: a bar per person who types (as long as their draft, never its text), then the faces of
// who is here and how many.
function LivePresence(props: { presence: Presence; hostId?: string }) {
  const dark = () => colorScheme() === 'dark'
  const typing = (key: string) => props.presence.typingKeys.includes(key)
  return (
    <View class="ms-2 shrink flex-row items-center gap-2" testID="live-presence">
      <Each of={props.presence.typists} key={(typist) => typist.person.key}>
        {(typist) => (
          <View class="shrink flex-row items-center gap-1.5" accessibilityLiveRegion="polite" accessibilityLabel={`${typist().person.name} is typing`}>
            <Text class={`${term} line-clamp-1 shrink`} style={{ color: Faces.nameColor(typist().person.hue, dark()) }}>
              {typist().person.name}
            </Text>
            <View
              class="h-[7px] rounded-full animate-pulse motion-reduce:animate-none"
              style={{ width: typist().barCh * CELL, backgroundColor: Faces.washColor(typist().person.hue, dark()) }}
            />
          </View>
        )}
      </Each>
      <View class="flex-row items-center gap-1" accessible accessibilityLabel={props.presence.label}>
        <Each of={props.presence.faces} key={(person) => person.key}>
          {(person) => <PersonFace person={person()} size={14} ring={typing(person().key)} hostId={props.hostId} />}
        </Each>
        <If when={props.presence.more > 0}>
          <Text class={`${term} text-term-faint`}>{`+${props.presence.more}`}</Text>
        </If>
        <Text class={`${term} ms-1 text-term-faint`}>{`${props.presence.count} here`}</Text>
      </View>
    </View>
  )
}

const LOGO = ['█ █ █ █▀▀▄', '█ █ █ █  █', '▀▄▀▄▀ █▄▄▀']

// An empty conversation, as master's `SessionEmptyState`: the block logo, the folder, and after the agent cleared its
// context the reset line.
export function SessionEmpty(props: { cwd?: string | null; notice?: string | null }) {
  return (
    <View class="gap-3 px-4 py-4" testID="session-empty">
      <View class="flex-row items-center gap-4">
        <Text class={`${term} leading-[12px] text-primary`} accessibilityElementsHidden>
          {LOGO.join('\n')}
        </Text>
        <View class="flex-1">
          <Text class={`${term} font-semibold text-term-fg`}>WorkerDeck</Text>
          <If when={props.cwd}>{(cwd) => <Text class={`${term} line-clamp-1 text-term-faint`}>{cwd()}</Text>}</If>
        </View>
      </View>
      <If when={props.notice}>
        {(notice) => (
          <View class="flex-row gap-2">
            <Text class={`${term} text-term-faint`}>↺</Text>
            <Text class={`${term} flex-1 text-term-dim`}>{notice()}</Text>
          </View>
        )}
      </If>
      <View class="flex-row gap-2">
        <Text class={`${term} text-term-faint`}>›</Text>
        <Text class={`${term} text-term-dim`}>tell the agent what to do</Text>
      </View>
    </View>
  )
}
