import { expect, open, test, type TouchAction } from 'nsh/test'

function finger(id: number, ...actions: TouchAction[]) {
  return { id, actions }
}

test('the grip is the responder from the touch down and keeps it from a view around that claims the moves', async () => {
  const app = await open('./test/Grip.tsx')
  await app.touch([finger(1, { type: 'down', target: 'id:grip' })])
  expect(app.shows('not grabbed')).toBe(true)
  await app.waitFor('grabbed')
  expect(app.shows('not asked')).toBe(true)
  await app.touch([finger(1, { type: 'move', position: { x: 60, y: 40 } }, { type: 'move', position: { x: 120, y: 80 } })])
  await app.waitFor('around was refused')
  expect(app.shows('around took the touch')).toBe(false)
  expect(app.shows(`finger at ${Math.round(app.layout('id:grip')!.y + 80)}`)).toBe(true)
  await app.touch([finger(1, { type: 'up' })])
  await app.waitFor('dropped')
})

test('a second finger outside the list ends nothing and strands nothing, whichever finger lifts first', async () => {
  const first = await open('./test/Grip.tsx')
  await first.touch([finger(1, { type: 'down', target: 'id:grip' })])
  await first.waitFor('grabbed')
  await first.touch([finger(2, { type: 'down', target: 'id:outside' })])
  expect(first.shows('holding')).toBe(true)
  await first.touch([finger(1, { type: 'up' })])
  await first.waitFor('dropped')
  await first.touch([finger(2, { type: 'up' })])
  await first.touch([finger(3, { type: 'down', target: 'id:row' }, { type: 'up' })])
  expect(first.shows('dropped')).toBe(true)

  const last = await open('./test/Grip.tsx')
  await last.touch([finger(1, { type: 'down', target: 'id:grip' })])
  await last.waitFor('grabbed')
  await last.touch([finger(2, { type: 'down', target: 'id:outside' })])
  await last.touch([finger(2, { type: 'up' })])
  expect(last.shows('holding')).toBe(true)
  await last.touch([finger(1, { type: 'move', position: { x: 10, y: 50 } })])
  await last.waitFor(`finger at ${Math.round(last.layout('id:grip')!.y + 50)}`)
  await last.touch([finger(1, { type: 'up' })])
  await last.waitFor('dropped')
})

test('a second finger inside the list never steers the drag nor ends it', async () => {
  const app = await open('./test/Grip.tsx')
  const held = `finger at ${Math.round(app.layout('id:grip')!.y + 40)}`
  await app.touch([finger(1, { type: 'down', target: 'id:grip' })])
  await app.waitFor('grabbed')
  await app.touch([finger(1, { type: 'move', position: { x: 10, y: 40 } })])
  await app.waitFor(held)
  await app.touch([finger(2, { type: 'down', target: 'id:row' }, { type: 'move', position: { x: 10, y: 300 } }, { type: 'move', position: { x: 10, y: 500 } })])
  expect(app.shows(held)).toBe(true)
  await app.touch([finger(2, { type: 'up' })])
  expect(app.shows('holding')).toBe(true)
  await app.touch([finger(1, { type: 'up' })])
  await app.waitFor('dropped')
})

test('a grip grabbed while an earlier drag never heard its finger lift cancels that drag first', async () => {
  const app = await open('./test/Grip.tsx')
  await app.touch([finger(1, { type: 'down', target: 'id:grip' })])
  await app.waitFor('grabbed')
  await app.touch([finger(1, { type: 'cancel' })])
  await app.waitFor('cancelled')
  await app.touch([finger(2, { type: 'down', target: 'id:grip' }, { type: 'pause', duration: 300 }, { type: 'up' })])
  await app.waitFor('cancelled, dropped')
})

test('a row lifts after a 250 ms rest on its grip: a tap lifts nothing, and a finger that leaves first lifts nothing however long it then stays', async () => {
  const tap = await open('./test/Grip.tsx')
  await tap.touch([finger(1, { type: 'down', target: 'id:grip' }, { type: 'pause', duration: 100 }, { type: 'up' })])
  await tap.wait(400)
  expect([tap.shows('not grabbed'), tap.shows('holding'), tap.shows('no moves')]).toEqual([true, true, true])

  const swipe = await open('./test/Grip.tsx')
  await swipe.touch([finger(1, { type: 'down', target: 'id:grip' }, { type: 'pause', duration: 100 }, { type: 'move', position: { x: 10, y: 60 } })])
  await swipe.wait(400)
  await swipe.touch([finger(1, { type: 'move', position: { x: 10, y: 120 } })])
  expect([swipe.shows('not grabbed'), swipe.shows('no moves'), swipe.shows('around took the touch')]).toEqual([true, true, false])
  await swipe.touch([finger(1, { type: 'up' })])
  expect(swipe.shows('holding')).toBe(true)
  await swipe.touch([finger(2, { type: 'down', target: 'id:grip' })])
  await swipe.waitFor('grabbed')
  await swipe.touch([finger(2, { type: 'up' })])
  await swipe.waitFor('dropped')

  const rested = await open('./test/Grip.tsx')
  const grip = rested.layout('id:grip')!
  await rested.touch([finger(1, { type: 'down', target: 'id:grip' }, { type: 'move', position: { x: 10, y: grip.height / 2 + 6 } })])
  await rested.waitFor(`taken at ${Math.round(grip.y + grip.height / 2 + 6)}`)
  await rested.touch([finger(1, { type: 'up' })])
  await rested.waitFor('dropped')
})

test('a rest on a grip lifts only the row the finger came down on: a row swapped under it, removed or left without a grip lifts nothing', async () => {
  for (const change of ['swap', 'remove', 'bar']) {
    const app = await open('./test/GripList.tsx')
    await app.waitFor('row A')
    await app.touch([finger(1, { type: 'down', target: 'id:grip-A' }, { type: 'pause', duration: 80 })])
    await app.touch([finger(2, { type: 'down', target: `id:${change}` }, { type: 'up' })])
    await app.wait(400)
    expect([change, app.shows('not grabbed')]).toEqual([change, true])
    await app.touch([finger(1, { type: 'up' })])
  }
  const kept = await open('./test/GripList.tsx')
  await kept.touch([finger(1, { type: 'down', target: 'id:grip-A' })])
  await kept.waitFor('grabbed A')
  await kept.touch([finger(2, { type: 'down', target: 'id:swap' }, { type: 'up' })])
  await kept.touch([finger(1, { type: 'up' })])
})
