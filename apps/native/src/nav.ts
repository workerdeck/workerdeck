import { createNavStack } from 'nsh/base'

export type Route = { name: 'sessions' } | { name: 'gateways' } | { name: 'gateway'; id: string | null } | { name: 'scan'; id: string | null } | { name: 'gallery' } | { name: 'new-project' }
  | { name: 'new-agent'; hostId: string; cwd: string; project: string }
  | { name: 'session'; hostId: string; sessionId: string; title: string }

export const nav = createNavStack<Route>([{ name: 'sessions' }])
