import { open, test } from 'nsh/test'

test('a measurement that answers after its cell took another card, or after the list moved, is no reading', async () => {
  const app = await open('./test/CardFrames.tsx')
  await app.press('Read')
  await app.press('Answer')
  await app.waitFor('B at 400, 52 high')
  await app.press('Read')
  await app.press('Recycle')
  await app.press('Answer')
  await app.waitFor('no reading')
  await app.press('Read')
  await app.press('Answer')
  await app.waitFor('C at 400, 52 high')
  await app.press('Read')
  await app.press('Scroll')
  await app.press('Answer')
  await app.waitFor('no reading')
})
