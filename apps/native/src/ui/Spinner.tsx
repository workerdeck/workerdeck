import { Icon, type IconSize, type Tone } from './Icon'

export function Spinner(props: { size?: IconSize; tone?: Tone; label?: string }) {
  return (
    <Icon name="loader-circle" size={props.size} tone={props.tone ?? 'muted-foreground'} class="animate-spin motion-reduce:animate-none" />
  )
}
