import * as vscode from 'vscode'
import { FilesViewProvider } from './files-view.ts'
import { SessionPanelView } from './panel.ts'
import { SidebarProvider } from './sidebar.ts'

const RIGHT_CONTAINER = 'workbench.view.extension.workerdeck'
const HIDDEN_VIEWS = ['workbench.explorer.openEditorsView', 'outline', 'timeline', 'workerdeck.archivedProjects']

export async function applyRecommendedLayout(): Promise<void> {
  for (const view of HIDDEN_VIEWS) {
    await run(`${view}.removeView`)
  }
  await run('vscode.moveViews', { viewIds: [FilesViewProvider.viewId], destinationId: RIGHT_CONTAINER })
  await run('workbench.action.alignPanelCenter')
  await run(`${FilesViewProvider.viewId}.focus`)
  await run(`${SessionPanelView.viewId}.focus`)
  await run(`${SidebarProvider.viewId}.focus`)
}

async function run(command: string, ...args: unknown[]): Promise<void> {
  try {
    await vscode.commands.executeCommand(command, ...args)
  } catch {
    // A view another extension owns may be missing in this window: the rest of the layout still applies.
  }
}
