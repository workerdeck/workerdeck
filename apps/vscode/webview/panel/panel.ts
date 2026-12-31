import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { WorkerDeckClient } from '@workerdeck/client'
import type { AgentResponse, CreateAgentRequest, HostProject, SessionRow } from '@workerdeck/protocol'
import type { SidebarState, WireHost } from '../../src/bridge-protocol.ts'
import { buildProjects, buildRows } from '../../src/view-config.ts'
import { Bridge } from '../bridge.ts'
import { syncVsCodeTheme } from '../theme.ts'
import './panel.css'

type PageState = {
  readonly state: unknown
  setState(next: unknown): void
  onState(run: (state: unknown) => void): () => void
  onAction(run: (id: string) => void): () => void
}

declare global {
  interface Window {
    workerdeck: PageState & Record<string, unknown>
  }
}

export type WorkerDeck = {
  ready: boolean
  gateways: WireHost[]
  sessions: SessionRow[]
  projects: HostProject[]
  selected?: { hostId: string; sessionId: string }
}

export type SessionTarget = { hostId: string; sessionId: string } | SessionRow

const SEND_TIMEOUT_MS = 30_000

syncVsCodeTheme()
const bridge = new Bridge(['wd-sidebar-state'])
const page = window.workerdeck
const clients = new Map<string, WorkerDeckClient>()
const calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
const watchers = new Set<() => void>()
let nextCall = 1
let current: WorkerDeck = { ready: false, gateways: [], sessions: [], projects: [] }

bridge.onHostMessage((msg) => {
  if (msg.kind === 'wd-sidebar-state') {
    current = snapshot(msg.state)
    noteConversations()
    watchers.forEach((run) => run())
  } else if (msg.kind === 'wd-page-done') {
    const call = calls.get(msg.id)
    calls.delete(msg.id)
    if (msg.error === undefined) {
      call?.resolve(msg.value)
    } else {
      call?.reject(new Error(msg.error))
    }
  }
})

function snapshot(state: SidebarState): WorkerDeck {
  return {
    ready: true,
    gateways: state.hosts,
    sessions: buildRows(state),
    projects: buildProjects(state),
    selected: state.selected && { hostId: state.selected.hostId, sessionId: state.selected.sessionId },
  }
}

// A client that never attached knows a session's conversation only from the list, and a call that changes one must name it.
function noteConversations(): void {
  for (const { hostId, info } of current.sessions) {
    const baseUrl = current.gateways.find((gateway) => gateway.id === hostId)?.baseUrl
    if (baseUrl && info.conversation !== undefined) {
      clients.get(baseUrl)?.noteConversation(info.id, info.conversation)
    }
  }
}

function call<T = void>(name: string, ...args: unknown[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextCall++
    calls.set(id, { resolve: resolve as (value: unknown) => void, reject })
    bridge.post({ kind: 'wd-page-call', id, name, args })
  })
}

function targetOf(target: SessionTarget): { hostId: string; sessionId: string } {
  return 'info' in target ? { hostId: target.hostId, sessionId: target.info.id } : target
}

export function getWorkerDeck(): WorkerDeck {
  return current
}

export function onWorkerDeck(run: (deck: WorkerDeck) => void): () => void {
  const watch = () => run(current)
  watchers.add(watch)
  if (current.ready) {
    watch()
  }
  return () => watchers.delete(watch)
}

export function useWorkerDeck(): WorkerDeck {
  return useSyncExternalStore((run) => {
    watchers.add(run)
    return () => watchers.delete(run)
  }, getWorkerDeck)
}

function whenReady(): Promise<WorkerDeck> {
  return current.ready
    ? Promise.resolve(current)
    : new Promise((resolve) => {
        const stop = onWorkerDeck((deck) => {
          queueMicrotask(() => stop())
          resolve(deck)
        })
      })
}

// Without an id: the gateway of the selected agent, else this machine's, else the first one connected.
export function clientFor(hostId?: string): WorkerDeckClient {
  const { gateways, selected } = current
  const connected = gateways.filter((gateway) => gateway.probe === 'connected')
  const gateway =
    hostId === undefined
      ? (connected.find((entry) => entry.id === selected?.hostId) ?? connected.find((entry) => entry.local) ?? connected[0])
      : gateways.find((entry) => entry.id === hostId)
  if (!gateway) {
    throw new Error(hostId === undefined ? 'No gateway is connected.' : `There is no gateway "${hostId}".`)
  }
  const held =
    clients.get(gateway.baseUrl) ??
    new WorkerDeckClient({ baseUrl: gateway.baseUrl, fetchImpl: bridge.fetch, WebSocketImpl: bridge.WebSocketImpl })
  if (!clients.has(gateway.baseUrl)) {
    clients.set(gateway.baseUrl, held)
    noteConversations()
  }
  return held
}

export async function sendMessage(target: SessionTarget, text: string): Promise<void> {
  await whenReady()
  const { hostId, sessionId } = targetOf(target)
  const client = clientFor(hostId)
  const { lastSeq } = await client.getSession(sessionId)
  const handle = client.attach(sessionId, { afterSeq: lastSeq, reconnect: false })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The gateway did not confirm the message.')), SEND_TIMEOUT_MS)
      handle.on('promptDelivered', () => resolve())
      handle.on('undeliveredPrompt', () => reject(new Error('The gateway refused the message.')))
      handle.on('connectionChange', (open) => open || reject(new Error('The connection ended before the message was confirmed.')))
      handle.on('protocolError', (message) => reject(new Error(message)))
      handle.send(text)
    })
  } finally {
    clearTimeout(timer)
    handle.detach()
  }
}

// Works in the open workspace folder unless `config.cwd` says otherwise.
export async function createAgent(request: CreateAgentRequest, hostId?: string): Promise<AgentResponse & { hostId: string }> {
  const { gateways } = await whenReady()
  const client = clientFor(hostId)
  const gateway = gateways.find((entry) => clients.get(entry.baseUrl) === client)
  const cwd = request.config?.cwd ?? gateway?.cwdSuggestion
  const created = await client.createAgent({ ...request, config: { ...request.config, cwd } })
  void call('refresh')
  return { ...created, hostId: gateway?.id ?? hostId ?? '' }
}

export function openSession(target: SessionTarget, options: { beside?: boolean; editor?: boolean } = {}): Promise<void> {
  return call('openSession', targetOf(target), options)
}

export function compose(text: string): Promise<void> {
  return call('compose', text)
}

export function openFile(path: string, line?: number): Promise<void> {
  return call('openFile', path, line)
}

export function openUrl(url: string): Promise<void> {
  return call('openUrl', url)
}

export function notify(message: string, ...buttons: string[]): Promise<string | undefined> {
  return call('notify', message, buttons)
}

export function confirm(message: string, button = 'OK'): Promise<boolean> {
  return call('confirm', message, button)
}

export function runCommand<T = unknown>(command: string, ...args: unknown[]): Promise<T> {
  return call('runCommand', command, args)
}

export function setBadge(count: number | undefined): Promise<void> {
  return call('setBadge', count)
}

export function getPanelState<T>(): T | undefined {
  return page.state as T | undefined
}

export function setPanelState(next: unknown): void {
  page.setState(next)
}

// The panel's `state.json`: saved on every change, and updated live when an agent or another window writes the file.
export function usePanelState<T>(initial: T): [T, (next: T | ((before: T) => T)) => void] {
  const [fallback] = useState(initial)
  const state = useSyncExternalStore(page.onState, () => page.state)
  const [save] = useState(() => (next: T | ((before: T) => T)) => {
    page.setState(typeof next === 'function' ? (next as (before: T) => T)((page.state as T | null) ?? fallback) : next)
  })
  return [(state as T | null) ?? fallback, save]
}

// Header buttons and "more" rows declared in panel.json.
export function usePanelAction(run: (id: string) => void): void {
  const latest = useRef(run)
  latest.current = run
  useEffect(() => page.onAction((id) => latest.current(id)), [])
}
