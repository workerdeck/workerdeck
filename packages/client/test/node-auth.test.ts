import type { QueryFn } from '@workerdeck/core'
import { createWorkerServer } from '@workerdeck/server'
import { expect, it } from 'vitest'
import { hostAuth, WorkerDeckClient } from '../src/index.ts'

function idleQuery(): ReturnType<QueryFn> {
  return {
    [Symbol.asyncIterator]() {
      return this
    },
    next: () => new Promise<never>(() => {}),
    close: () => {},
  } as unknown as ReturnType<QueryFn>
}

it('authenticates a Node session socket with hostAuth and keeps REST-only credentials out of the upgrade URL', async ({
  onTestFinished,
}) => {
  const key = 'test&key=one'
  const upgrades: string[] = []
  const server = createWorkerServer({
    authenticate(req) {
      if (req.headers.upgrade?.toLowerCase() === 'websocket') {
        const url = new URL(req.url ?? '/', 'http://localhost')
        upgrades.push(url.search)
        return url.searchParams.get('key') === key ? {} : null
      }
      return req.headers.authorization === `Bearer ${key}` ? {} : null
    },
    buildRunnerConfig: (req) => ({ ...req, queryFn: idleQuery }),
  })
  const { port } = await server.listen(0, '127.0.0.1')
  onTestFinished(() => server.close())
  const baseUrl = `http://127.0.0.1:${port}/v1`
  const auth = hostAuth({ baseUrl, key })
  const client = new WorkerDeckClient({ baseUrl, ...auth })
  const { id } = await client.createSession({ cwd: process.cwd() })
  const handle = client.attach(id)
  onTestFinished(() => handle.detach())
  const attachedId = await new Promise<string>((resolve) => handle.on('attached', (frame) => resolve(frame.session.id)))
  expect(attachedId).toBe(id)

  const restOnly = new WorkerDeckClient({ baseUrl, headers: auth.headers })
  expect((await restOnly.getSession(id)).id).toBe(id)
  const refused = restOnly.attach(id)
  onTestFinished(() => refused.detach())
  await new Promise<void>((resolve) => {
    refused.on('connectionChange', () => resolve())
    refused.on('reconnectAttempt', () => resolve())
  })
  expect(refused.everConnected).toBe(false)
  expect(upgrades.at(-1)).toBe('?afterSeq=0')
})
