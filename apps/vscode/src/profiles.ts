import { apiUrl } from '@workerdeck/client'
import * as vscode from 'vscode'
import type { GatewayHost } from './hosts.ts'
import { BACK, CANCEL, showPick } from './quick-input.ts'

export async function openProfilesInDashboard(hosts: readonly GatewayHost[], hostId?: string): Promise<void> {
  const host = hostId ? hosts.find((h) => h.id === hostId) : await pickHost(hosts)
  if (!host) {
    return
  }
  const api = apiUrl(host)
  if (!api) {
    void vscode.window.showErrorMessage(`WorkerDeck: ${host.name} has no usable address.`)
    return
  }
  await vscode.env.openExternal(vscode.Uri.parse(`${api.slice(0, -'/v1'.length)}/profiles`))
}

async function pickHost(hosts: readonly GatewayHost[]): Promise<GatewayHost | undefined> {
  if (hosts.length === 0) {
    void vscode.window.showInformationMessage('WorkerDeck: add a gateway first.')
    return undefined
  }
  if (hosts.length === 1) {
    return hosts[0]
  }
  const picked = await showPick(
    hosts.map((host) => ({ label: host.name, description: host.baseUrl, host })),
    { title: 'Profiles', placeHolder: 'Which gateway’s dashboard' },
  )
  return picked === CANCEL || picked === BACK ? undefined : picked.host
}
