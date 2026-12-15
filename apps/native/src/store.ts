import { signal } from 'nsh'
import { Gateways, Session, Sessions, type Accessor, type Gateway, type SessionsView, type SessionView } from 'wd-core'

// The Rust-owned signals, fetched once. The dev bundle has no top-level await, so each is null until it resolves.
function lazy<T>(load: () => Promise<Accessor<T>>) {
  const held = signal<{ read: Accessor<T> } | null>(null)
  void load().then((read) => held.set({ read }))
  return () => held()?.read() ?? null
}

const view = lazy(() => Sessions.view())
const EMPTY: SessionsView = {
  loaded: false,
  groups: [],
  archived: [],
  archivedSection: { projects: 0, attention: 0, foldSummary: null, waiting: [] },
  probes: [],
  filter: { search: '', states: [], gateways: [], projects: [], sortBy: 'recent', engaged: false },
}

export function sessions() {
  return view() ?? EMPTY
}
// Null until the saved gateways are read.
export const gateways: () => Gateway[] | null = lazy(() => Gateways.list())

const open = lazy(() => Session.views())

// The open session's chrome, null until its worker reports.
export function sessionView(handle: number | null): SessionView | null {
  return open()?.find((v) => v.handle === handle) ?? null
}
