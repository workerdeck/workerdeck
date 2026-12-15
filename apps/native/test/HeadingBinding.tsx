import { mount, Text, View } from 'nsh'
import { HeadingBinding, itemId, type Held } from '../src/pages/HeadingBinding'

const a: Held = { hostId: 'h', root: '/work/a', archived: false }
const b: Held = { hostId: 'h', root: '/work/b', archived: true }
function name(held: Held | null) {
  return held ? `${held.root} ${held.archived ? 'restore' : 'archive'}` : 'nothing'
}

// As iOS runs a menu: its item is taken from the heading as drawn, then it says it opened.
function show(m: HeadingBinding, drawn: Held) {
  const item = itemId(drawn)
  m.open(drawn)
  return item
}

// The binding's clock: `elapse` runs whatever waited `LATE_MS`.
function clock() {
  let waiting: (() => void)[] = []
  return {
    schedule: (run: () => void) => void waiting.push(run),
    elapse: () => {
      const due = waiting
      waiting = []
      due.forEach((run) => run())
    },
  }
}

function runs(): [string, string][] {
  let time = clock()
  const fresh = () => ((time = clock()), new HeadingBinding(time.schedule))
  const out: [string, string][] = []
  const say = (what: string, ...held: (Held | null)[]) => out.push([what, held.map(name).join(', then ')])
  let m = fresh()
  let item = show(m, a)
  say('chosen', m.take(item), m.take(item))
  m = fresh()
  item = show(m, a)
  m.close()
  say('late', m.take(item))
  m = fresh()
  item = show(m, a)
  m.close()
  time.elapse()
  say('dismissed, expired', m.take(item))
  m = fresh()
  const itemA = show(m, a)
  m.close()
  const itemB = show(m, b)
  say('recycled to B within the late wait, B chosen', m.take(itemB))
  m = fresh()
  const lateA = show(m, a)
  m.close()
  const openB = show(m, b)
  say("A's late choice after B opened, then B's", m.take(lateA), m.take(openB))
  m = fresh()
  show(m, a)
  m.close()
  say('recycled to B, its open missed', m.take(itemId(b)))
  m = fresh()
  say('never opened', m.take(itemId(a)))
  m = fresh()
  show(m, a)
  say('an item nothing bound', m.take(itemId(b)), m.take(itemA))
  m = fresh()
  show(m, a)
  say('drawn item', m.take(m.openItem() ?? ''))
  m = fresh()
  const unclosed = show(m, a)
  show(m, b)
  time.elapse()
  say('its dismissal never told, then another opened and the wait ran out', m.take(unclosed))
  return out
}

mount(() => (
  <View>
    {runs().map(([what, result]) => (
      <Text>{`${what}: ${result}`}</Text>
    ))}
  </View>
))
