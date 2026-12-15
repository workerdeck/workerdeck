import { mount, Text, View } from 'nsh'
import { HeadingBinding, token, type Held } from '../src/pages/HeadingBinding'

const a: Held = { hostId: 'h', root: '/work/a', archived: false }
const b: Held = { hostId: 'h', root: '/work/b', archived: true }
const name = (held: Held | null) => (held ? `${held.root} ${held.archived ? 'restore' : 'archive'}` : 'nothing')

function runs(): [string, Held | null][] {
  const out: [string, Held | null][] = []
  let m = new HeadingBinding()
  m.open(a)
  out.push(['chosen', m.take(token(a))])
  out.push(['chosen twice', m.take(token(a))])
  m = new HeadingBinding()
  m.open(a)
  m.close()
  out.push(['late', m.take(token(a))])
  m = new HeadingBinding()
  m.expire(m.open(a))
  out.push(['open, expired', m.take(token(a))])
  m = new HeadingBinding()
  m.expire(m.close() ?? -1)
  m.open(a)
  const first = m.close() ?? -1
  m.expire(first)
  out.push(['dismissed, expired', m.take(token(a))])
  m = new HeadingBinding()
  m.open(a)
  m.close()
  out.push(['recycled, no open', m.take(token(b))])
  m = new HeadingBinding()
  out.push(['never opened', m.take(token(a))])
  m = new HeadingBinding()
  m.open(a)
  out.push(['showed another', m.take(token(b))])
  m = new HeadingBinding()
  const old = m.open(a)
  m.close()
  m.open(b)
  m.expire(old)
  out.push(['reopened on another', m.take(token(b))])
  return out
}

mount(() => (
  <View>
    {runs().map(([what, held]) => (
      <Text>{`${what}: ${name(held)}`}</Text>
    ))}
  </View>
))
