import { expect, open, test } from 'nsh/test'

test('the app links the Rust core', async () => {
  const app = await open('./App.tsx')
  await app.waitFor('WorkerDeck, protocol 2')
})

test('a menu item reaches its handler, a submenu opens in place', async () => {
  const app = await open('./App.tsx')
  await app.press('role:button[Agent actions]')
  await app.press('Rename…')
  await app.waitFor('Rename')
  await app.press('role:button[Agent actions]')
  await app.press('Move to')
  await app.press('silkweave')
  await app.waitFor('Move to silkweave')
})

test('a destructive alert answers by its action', async () => {
  const app = await open('./App.tsx')
  app.onDialog(() => 'Remove')
  await app.press('role:button[Alert]')
  await app.waitFor('Removed')
  app.onDialog(() => 'Cancel')
  await app.press('role:button[Alert]')
  await app.waitFor('Kept')
})

test('the sheet and the dialog open and close', async () => {
  const app = await open('./App.tsx')
  await app.press('role:button[Sheet]')
  await app.waitFor('Conversations')
  await app.press('role:button[Close]')
  await app.waitUntil(() => !app.shows('Conversations'))
  await app.press('role:button[Dialog]')
  await app.waitFor('New project')
  await app.press('id:dialog-cancel')
  await app.waitUntil(() => !app.shows('New project'))
})

test('a field shows its error after a submit, and the select changes its value', async () => {
  const app = await open('./App.tsx')
  expect(app.shows('Enter a name.')).toBe(false)
  await app.type('label:Name', 'x')
  await app.clear('label:Name')
  await app.keyboard.press('Enter')
  await app.waitFor('Enter a name.')
  await app.press('label:Engine')
  await app.press('Codex')
  await app.waitFor('Codex')
})

test('a loading button and a disabled one take no presses', async () => {
  const app = await open('./App.tsx')
  expect(app.enabled('role:button[Sending]')).toBe(false)
  expect(app.enabled('role:button[Disabled]')).toBe(false)
  expect(app.enabled('role:button[Create]')).toBe(true)
})
