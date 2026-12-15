import { expect, open, test } from 'nsh/test'

test('the grip is the responder from the touch down and keeps it from a view around that claims the moves', async () => {
  const app = await open('./test/Grip.tsx')
  await app.touch([{ id: 1, actions: [{ type: 'down', target: 'id:grip' }] }])
  await app.waitFor('grabbed')
  expect(app.shows('not asked')).toBe(true)
  await app.touch([{ id: 1, actions: [{ type: 'move', position: { x: 60, y: 40 } }, { type: 'move', position: { x: 120, y: 80 } }] }])
  await app.waitFor('around was refused')
  expect(app.shows('around took the touch')).toBe(false)
  expect(app.shows('around heard the moves')).toBe(true)
  await app.touch([{ id: 1, actions: [{ type: 'up' }] }])
})
