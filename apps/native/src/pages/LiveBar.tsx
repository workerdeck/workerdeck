import { colorScheme, effect, signal, Text, View } from 'nsh'
import { Faces, type LiveStatus } from 'wd-core'
import { Face, term } from '../ui'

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
// long; yellow while it waits for a person. Gone when the agent is idle.
export function LiveBar(props: { live: LiveStatus | null | undefined }) {
  const status = () => (props.live && props.live.state !== 'idle' ? props.live : null)
  const now = ticker(() => status()?.since != null)
  return (
    <If when={status()}>
      {(live) => (
        <View class="min-h-[25px] flex-row items-center px-2 pt-0.5" accessibilityLiveRegion="polite" testID="live-bar">
          <If when={live().face}>
            {(face) => (
              <View class="me-2 size-[14px]">
                <Face face={face()} size={14} />
              </View>
            )}
          </If>
          <Text class={`${term} line-clamp-1 flex-1`}>
            <If when={live().name}>
              {(name) => (
                <>
                  <Text class={`${term} font-semibold`} style={{ color: Faces.nameColor(live().hue, colorScheme() === 'dark') }}>
                    {name()}
                  </Text>
                  <Text class={`${term} text-term-faint`}>{' · '}</Text>
                </>
              )}
            </If>
            <Text
              class={`${term} ${live().state === 'attention' ? 'text-term-yellow' : 'text-term-dim animate-pulse motion-reduce:animate-none'}`}
            >
              {live().state === 'working' ? `${live().text}…` : live().text}
            </Text>
          </Text>
          <If when={live().since}>
            {(since) => <Text class={`${term} ms-2 text-term-faint`}>{`(${elapsed(now() - since())})`}</Text>}
          </If>
        </View>
      )}
    </If>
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
