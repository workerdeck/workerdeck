import { expect, open, test } from 'nsh/test'

const burst = 'id:approval-confetti'

test('a live approval bursts once, expires and never returns with a view refresh', async () => {
  const app = await open('./test/Confetti.tsx', { clock: {} })
  expect(app.shows(burst)).toBe(false)
  await app.press('Late')
  expect(app.shows(burst)).toBe(false)
  await app.clock!.pause()
  await app.press('Allow')
  expect(app.count(burst)).toBe(1)
  expect(app.layout(burst)?.clipped).toBe(false)
  expect(app.layout(burst)?.width).toBe(390)
  await app.press('Refresh')
  expect(app.count(burst)).toBe(1)
  await app.clock!.runFor(1500)
  expect(app.shows(burst)).toBe(false)
  await app.press('Refresh')
  expect(app.shows(burst)).toBe(false)
  await app.press('Allow')
  expect(app.shows(burst)).toBe(true)
  await app.setLifecycle('background')
  await app.setLifecycle('active')
  expect(app.shows(burst)).toBe(false)
})

test('reduced motion suppresses approval confetti', async () => {
  const app = await open('./test/Confetti.tsx', { clock: {}, reducedMotion: true })
  await app.clock!.pause()
  await app.press('Allow')
  expect(app.shows(burst)).toBe(false)
})
