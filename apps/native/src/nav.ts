import { createNavStack } from 'nsh/base'

export type Route = { name: 'gallery' }

export const nav = createNavStack<Route>([{ name: 'gallery' }])
