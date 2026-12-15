import { expect, open, test } from 'nsh/test'

test('a heading menu acts on what it opened on and showed, once, a late choice too, and on nothing when that is unclear', async () => {
  const app = await open('./test/HeadingBinding.tsx')
  expect(app.texts()).toEqual([
    'chosen: /work/a archive',
    'chosen twice: nothing',
    'late: /work/a archive',
    'open, expired: /work/a archive',
    'dismissed, expired: nothing',
    'recycled, no open: nothing',
    'never opened: nothing',
    'showed another: nothing',
    'reopened on another: /work/b restore',
  ])
})
