import { sessionState } from '@workerdeck/protocol'
import type { HostProject, SessionRow } from '@workerdeck/protocol'
import type { SidebarState } from './bridge-protocol.ts'

export function buildRows(state: SidebarState | undefined): SessionRow[] {
  if (!state) {
    return []
  }
  const rows: SessionRow[] = []
  for (const host of state.hosts) {
    for (const info of state.sessions[host.id] ?? []) {
      rows.push({
        hostId: host.id,
        hostName: host.name,
        local: host.local,
        adapter: info.engine ?? 'claude',
        state: sessionState(info),
        info,
        unseen: state.unseen?.[`${host.id}:${info.id}`] ?? 0,
      })
    }
  }
  return rows
}

export function buildProjects(state: SidebarState | undefined): HostProject[] {
  if (!state) {
    return []
  }
  return state.hosts.flatMap((host) =>
    (state.projects?.[host.id] ?? []).map((entry) => ({ hostId: host.id, hostName: host.name, local: host.local, entry })),
  )
}
