import { colorScheme, Text, View } from 'nsh'
import { Faces, type Person } from 'wd-core'

// A person's face, as master's `PersonFace`: the initial on a tile in their hue. Pictures come with S10.
export function PersonFace(props: { person: Person; size: number; ring?: boolean }) {
  const dark = () => colorScheme() === 'dark'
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
      <Text class="font-semibold" style={{ color: ink(), fontSize: Math.round(props.size * 0.6), lineHeight: Math.round(props.size * 0.7) }}>
        {props.person.initial}
      </Text>
    </View>
  )
}

// Other people on an agent's card, as master's `ViewerFaces`: a few faces and how many more.
export function ViewerFaces(props: { viewers: Person[]; more: number; size?: number }) {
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
          {(person) => <PersonFace person={person()} size={props.size ?? 14} />}
        </Each>
        <If when={props.more > 0}>
          <Text class="text-xs text-muted-foreground">{`+${props.more}`}</Text>
        </If>
      </View>
    </If>
  )
}
