import { colorScheme, computed, effect, Image, signal, Text, View } from 'nsh'
import { Faces, ProjectIcons, type SessionGroup } from 'wd-core'
import { Icon } from './Icon'
import { lucide, projectGlyphs, type IconName } from './lucide'

// A project heading's mark, as the web's `ProjectIcon`: its picture alone, else its lucide glyph (an unknown one draws
// the folder) or the first letter of its name on a tile.
export function ProjectTile(props: { group: SessionGroup }) {
  const tile = computed(() => Faces.projectTile(props.group.cwd ?? props.group.key, colorScheme() === 'dark'))
  const src = signal<string | null>(null)
  const wanted = computed(() => {
    const { hostId, iconSession, iconHash } = props.group
    return hostId && iconSession && iconHash ? [hostId, iconSession, iconHash].join('\u0000') : ''
  })
  effect(() => {
    const id = wanted()
    src.set(null)
    if (!id) {
      return
    }
    const [hostId, session, hash] = id.split('\u0000') as [string, string, string]
    let live = true
    void ProjectIcons.src(hostId, session, hash).then((uri) => live && src.set(uri))
    return () => {
      live = false
    }
  })
  const glyph = (): IconName | undefined => {
    const name = props.group.glyph
    if (!name) {
      return undefined
    }
    return projectGlyphs.has(name) && name in lucide ? (name as IconName) : 'folder'
  }
  return (
    <If
      when={src()}
      else={
        <View testID="project-tile" class="size-6 items-center justify-center rounded-md" style={{ backgroundColor: tile().background }}>
          <If
            when={glyph()}
            else={
              <Text class="text-[13px] font-bold" style={{ color: tile().foreground }}>
                {props.group.label.slice(0, 1).toUpperCase()}
              </Text>
            }
          >
            {(name) => (
              <View testID={`project-glyph-${name()}`}>
                <Icon name={name()} size="sm" color={tile().foreground} />
              </View>
            )}
          </If>
        </View>
      }
    >
      {(uri) => <Image src={uri()} testID="project-picture" class="size-6" style={{ objectFit: 'contain' }} onError={() => src.set(null)} accessibilityElementsHidden />}
    </If>
  )
}
