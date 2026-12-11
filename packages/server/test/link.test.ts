import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { connectLink, decodeFrame, encodeFrame, LINK_CLOSE, LinkUnavailableError, type Link, type LinkFrame } from '../src/lib/link.ts'
import { until } from './helpers.ts'

type Far = { wss: WebSocketServer; url: string; sockets: WebSocket[]; hellos: LinkFrame[]; frames: LinkFrame[] }

const opened: Array<{ close(): void }> = []

function far(onHello: (socket: WebSocket, hello: LinkFrame) => void = (socket) => socket.send(encodeFrame({ t: 'welcome' }))): Promise<Far> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const end: Far = { wss, url: '', sockets: [], hellos: [], frames: [] }
  wss.on('connection', (socket) => {
    end.sockets.push(socket)
    socket.on('message', (raw) => {
      const frame = decodeFrame(raw)!
      if (frame.t === 'hello') {
        end.hellos.push(frame)
        onHello(socket, frame)
        return
      }
      end.frames.push(frame)
      if (frame.t === 'echo') {
        socket.send(encodeFrame({ t: 'res', id: frame.id as string, ok: true, result: { said: frame.text } }))
      }
    })
  })
  opened.push({ close: () => wss.close() })
  return new Promise((resolve) =>
    wss.on('listening', () => {
      end.url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`
      resolve(end)
    }),
  )
}

function dial(url: string, handlers: Partial<Parameters<typeof connectLink>[1]> = {}, extra: Partial<Parameters<typeof connectLink>[0]> = {}): Link {
  const link = connectLink({ url, backoffMinMs: 20, backoffMaxMs: 40, requestTimeoutMs: 500, ...extra }, { hello: () => ({ gateway: 'mac' }), ...handlers })
  opened.push(link)
  return link
}

afterEach(() => {
  for (const item of opened.splice(0)) {
    item.close()
  }
})

describe('connectLink', () => {
  it('says hello, goes online on welcome, and correlates requests with their answers', async () => {
    const end = await far()
    const link = dial(end.url)
    await until(() => link.state() === 'online', 'the welcome')
    expect(end.hellos[0]).toEqual({ t: 'hello', gateway: 'mac' })
    expect(link.generation()).toBe(1)
    expect(await Promise.all([link.request('echo', { text: 'a' }), link.request('echo', { text: 'b' })])).toEqual([{ said: 'a' }, { said: 'b' }])
  })

  it('answers an inbound request through its handler, and an unknown one with an error', async () => {
    const end = await far()
    const link = dial(end.url, { request: async (frame) => (frame.t === 'ask' ? { yes: true } : Promise.reject(new Error('no'))) })
    await until(() => link.state() === 'online', 'the welcome')
    end.sockets[0]!.send(encodeFrame({ t: 'ask', id: 'r1' }))
    end.sockets[0]!.send(encodeFrame({ t: 'other', id: 'r2' }))
    await until(() => end.frames.length === 2, 'both answers')
    expect(end.frames).toEqual([
      { t: 'res', id: 'r1', ok: true, result: { yes: true } },
      { t: 'res', id: 'r2', ok: false, error: 'no' },
    ])
  })

  it('refuses requests while offline, fails pending ones on a drop, and reconnects as a new generation', async () => {
    const end = await far()
    let offline = 0
    const link = dial(end.url, { offline: () => offline++ })
    await expect(link.request('echo')).rejects.toBeInstanceOf(LinkUnavailableError)
    await until(() => link.state() === 'online', 'the welcome')
    end.frames.length = 0
    const silent = link.request('hang')
    await until(() => end.frames.length === 1, 'the request')
    end.sockets[0]!.terminate()
    await expect(silent).rejects.toBeInstanceOf(LinkUnavailableError)
    await until(() => link.state() === 'online' && link.generation() === 2, 'the reconnect')
    expect(offline).toBe(1)
  })

  it('times out a request the far end never answers', async () => {
    const end = await far()
    const link = dial(end.url, {}, { requestTimeoutMs: 50 })
    await until(() => link.state() === 'online', 'the welcome')
    await expect(link.request('hang')).rejects.toThrow('did not answer in time')
  })

  it('logs a terminal close once and keeps retrying', async () => {
    const end = await far((socket) => socket.close(LINK_CLOSE.unauthorized, 'bad key'))
    const logged: string[] = []
    const link = dial(end.url, {}, { label: 'win', log: (line) => logged.push(line) })
    await until(() => end.hellos.length >= 2, 'a retry')
    expect(link.state()).not.toBe('online')
    expect(logged).toEqual(['link: win refused this key (bad key); retrying every 0s'])
  })

  it('stops for good on close', async () => {
    const end = await far()
    const link = dial(end.url)
    await until(() => link.state() === 'online', 'the welcome')
    link.close()
    expect(link.state()).toBe('stopped')
    await expect(link.request('echo')).rejects.toBeInstanceOf(LinkUnavailableError)
  })

  it('drops an answer whose connection was replaced while the handler ran', async () => {
    const end = await far()
    let release: (value: unknown) => void = () => {}
    const link = dial(end.url, { request: () => new Promise((resolve) => (release = resolve)) })
    await until(() => link.state() === 'online', 'the welcome')
    end.sockets[0]!.send(encodeFrame({ t: 'join', id: 'r1' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    end.sockets[0]!.terminate()
    await until(() => link.state() === 'online' && link.generation() === 2, 'the reconnect')
    release({ late: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(end.frames.filter((frame) => frame.t === 'res')).toEqual([])
  })
})
