import { mount, Text, View } from 'nsh'
import { HeadingBinding, itemId, type Held } from '../src/pages/HeadingBinding'

const a: Held = { hostId: 'h', root: '/work/a', archived: false }
const b: Held = { hostId: 'h', root: '/work/b', archived: true }
const name = (held: Held | null) => (held ? `${held.root} ${held.archived ? 'restore' : 'archive'}` : 'nothing')

// As iOS runs a menu: its item is taken from the heading as drawn, then it says it opened.
function show(m: HeadingBinding, drawn: Held) {
  const item = itemId(drawn)
  m.open(drawn)
  return item
}

function runs(): [string, string][] {
  const out: [string, string][] = []
  const say = (what: string, ...held: (Held | null)[]) => out.push([what, held.map(name).join(', then ')])
  let m = new HeadingBinding()
  let item = show(m, a)
  say('chosen', m.take(item), m.take(item))
  m = new HeadingBinding()
  item = show(m, a)
  m.close()
  say('late', m.take(item))
  m = new HeadingBinding()
  item = show(m, a)
  m.expire(m.close() ?? -1)
  say('dismissed, expired', m.take(item))
  m = new HeadingBinding()
  const itemA = show(m, a)
  m.close()
  const itemB = show(m, b)
  say('recycled to B within the late wait, B chosen', m.take(itemB))
  m = new HeadingBinding()
  const lateA = show(m, a)
  m.close()
  const openB = show(m, b)
  say("A's late choice after B opened, then B's", m.take(lateA), m.take(openB))
  m = new HeadingBinding()
  show(m, a)
  m.close()
  say('recycled to B, its open missed', m.take(itemId(b)))
  m = new HeadingBinding()
  say('never opened', m.take(itemId(a)))
  m = new HeadingBinding()
  show(m, a)
  say('an item nothing bound', m.take(itemId(b)), m.take(itemA))
  m = new HeadingBinding()
  show(m, a)
  say('drawn item', m.take(m.openItem() ?? ''))
  return out
}

mount(() => (
  <View>
    {runs().map(([what, result]) => (
      <Text>{`${what}: ${result}`}</Text>
    ))}
  </View>
))
