import { createNavStack } from 'nsh/base'

export type Route = { name: 'sessions' } | { name: 'gateways' } | { name: 'gateway'; id: string | null } | { name: 'gallery' }

export const nav = createNavStack<Route>([{ name: 'sessions' }])
