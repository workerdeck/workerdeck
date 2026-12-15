import { expect, open, test } from 'nsh/test'

test('a heading menu acts on the binding its item shows, once, a late choice too, and on nothing no binding matches', async () => {
  const app = await open('./test/HeadingBinding.tsx')
  expect(app.texts()).toEqual([
    'chosen: /work/a archive, then nothing',
    'late: /work/a archive',
    'dismissed, expired: nothing',
    'recycled to B within the late wait, B chosen: /work/b restore',
    "A's late choice after B opened, then B's: /work/a archive, then /work/b restore",
    'recycled to B, its open missed: nothing',
    'never opened: nothing',
    'an item nothing bound: nothing, then /work/a archive',
    'drawn item: /work/a archive',
    'its dismissal never told, then another opened and the wait ran out: nothing',
  ])
})
