import { expect, open, test, type StubResponse } from 'nsh/test'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2" fill="red"/></svg>'

function agent(id: string, name: string, cwd: string, icon?: object) {
  return {
    id,
    status: 'idle',
    cwd,
    createdAt: 1000,
    lastSeq: 1,
    pendingPermissionCount: 0,
    agent: { id: name, name },
    project: { name: name.replace('-Lead', ''), root: cwd, ...(icon ? { icon } : {}) },
  }
}

async function list(sessions: object[], extra: Record<string, StubResponse> = {}) {
  let iconAsks = 0
  const app = await open('./App.tsx', {
    network: {
      'GET http://localhost:9999/v1/sessions': { body: { sessions } },
      'GET http://localhost:9999/v1/meta': { body: {} },
      'GET http://localhost:9999/v1/sessions/s1/project/icon': () => {
        iconAsks += 1
        return { headers: { 'content-type': 'image/svg+xml' }, body: SVG }
      },
      ...extra,
    },
  })
  await app.press('role:button[Add gateway]')
  await app.type('label:Address', 'http://localhost:9999')
  await app.press('role:button[Save]')
  return { app, iconAsks: () => iconAsks }
}

test('a project heading draws its picture alone, with no tile behind it, read once through one of its sessions', async () => {
  const { app, iconAsks } = await list([agent('s1', 'Pic-Lead', '/work/pic', { type: 'image', mediaType: 'image/svg+xml', hash: 'h1' })])
  await app.waitFor('Pic-Lead')
  await app.waitFor('id:project-picture')
  expect(iconAsks()).toBe(1)
  expect(app.shows('id:project-tile')).toBe(false)
  expect(app.shows('id:project-glyph-folder')).toBe(false)
})

test('a glyph project draws its lucide icon, an unknown name the folder, and a plain project its letter', async () => {
  const { app } = await list([
    agent('s2', 'Rocket-Lead', '/work/rocket', { type: 'glyph', name: 'rocket' }),
    agent('s3', 'Odd-Lead', '/work/odd', { type: 'glyph', name: 'no-such-glyph' }),
    agent('s4', 'Plain-Lead', '/work/plain'),
  ])
  await app.waitFor('Plain-Lead')
  expect(app.shows('id:project-glyph-rocket')).toBe(true)
  expect(app.shows('id:project-glyph-folder')).toBe(true)
  expect(app.shows('rocket')).toBe(false)
  expect(app.shows('P')).toBe(true)
  expect(app.shows('id:project-picture')).toBe(false)
  expect(app.count('id:project-tile')).toBe(3)
})

test('a picture the gateway does not have leaves the letter', async () => {
  const { app } = await list([agent('s5', 'Gone-Lead', '/work/gone', { type: 'image', mediaType: 'image/png', hash: 'h2' })], {
    'GET http://localhost:9999/v1/sessions/s5/project/icon': { status: 404, body: { error: 'no icon' } },
  })
  await app.waitFor('Gone-Lead')
  await app.waitFor('G')
  expect(app.shows('id:project-picture')).toBe(false)
})
