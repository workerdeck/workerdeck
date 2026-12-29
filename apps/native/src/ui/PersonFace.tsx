import { colorScheme, computed, effect, Image, signal, Text, View } from 'nsh'
import { Faces, Pictures, type Person } from 'wd-core'

// A person's face, as master's `PersonFace`: their picture on a tile in their hue, the initial until it loads or
// when they have none.
export function PersonFace(props: { person: Person; size: number; ring?: boolean; hostId?: string }) {
  const dark = () => colorScheme() === 'dark'
  const src = signal<string | null>(null)
  // A fresh snapshot brings a new person object every poll: only another host, person or revision loads again.
  const wanted = computed(() => {
    const { key, picture } = props.person
    return props.hostId && picture ? [props.hostId, key, picture].join('\u0000') : ''
  })
  effect(() => {
    const id = wanted()
    src.set(null)
    if (!id) {
      return
    }
    const [hostId, key, picture] = id.split('\u0000') as [string, string, string]
    let live = true
    void Pictures.src(hostId, key, picture).then((uri) => live && src.set(uri))
    return () => {
      live = false
    }
  })
  const ink = () => Faces.nameColor(props.person.hue, dark())
  return (
    <View
      class="items-center justify-end"
      style={{
        width: props.size,
        height: props.size,
        borderRadius: Math.round(props.size * 0.23),
        backgroundColor: Faces.washColor(props.person.hue, dark()),
        borderWidth: props.ring ? 1.5 : 1,
        borderColor: ink(),
        paddingBottom: Math.round(props.size * 0.09),
      }}
      accessibilityLabel={props.person.name}
    >
      <If
        when={src()}
        else={
          <Text class="font-semibold" style={{ color: ink(), fontSize: Math.round(props.size * 0.6), lineHeight: Math.round(props.size * 0.7) }}>
            {props.person.initial}
          </Text>
        }
      >
        {(uri) => (
          <Image
            src={uri()}
            class="absolute inset-0"
            style={{ borderRadius: Math.round(props.size * 0.23) }}
            onError={() => src.set(null)}
            accessibilityElementsHidden
          />
        )}
      </If>
    </View>
  )
}

// Other people on an agent's card, as master's `ViewerFaces`: a few faces and how many more.
export function ViewerFaces(props: { viewers: Person[]; more: number; strong?: boolean; size?: number; hostId?: string }) {
  const names = () => props.viewers.map((person) => person.name).join(', ')
  return (
    <If when={props.viewers.length > 0}>
      <View
        class="flex-row items-center gap-0.5"
        accessible
        accessibilityLabel={props.more > 0 ? `${names()} and ${props.more} more here` : `${names()} here`}
        testID="viewers"
      >
        <Each of={props.viewers} key={(person) => person.key}>
          {(person) => <PersonFace person={person()} size={props.size ?? 14} hostId={props.hostId} />}
        </Each>
        <If when={props.more > 0}>
          <Text class={`text-xs ${props.strong ? 'text-foreground' : 'text-muted-foreground'}`}>{`+${props.more}`}</Text>
        </If>
      </View>
    </If>
  )
}
