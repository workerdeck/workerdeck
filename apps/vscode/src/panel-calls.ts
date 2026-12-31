import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import * as vscode from 'vscode'
import { errorMessage } from '@workerdeck/protocol'
import type { HostToPanelPage, PanelPageToHost, SurfaceTarget } from './bridge-protocol.ts'
import type { PanelDelegate } from './panel-view.ts'

type Workbench = {
  refresh: () => Promise<unknown>
  openSession: (hostId: string, sessionId: string, target?: SurfaceTarget) => Promise<unknown>
  // False when no agent is open to write to.
  compose: (text: string) => boolean
}

function fileUri(path: string): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.find(({ uri }) => uri.scheme === 'file')?.uri.fsPath ?? homedir()
  const full = path.replace(/^~(?=\/|$)/, homedir())
  return vscode.Uri.file(isAbsolute(full) ? full : resolve(folder, full))
}

export function panelCalls(workbench: Workbench): PanelDelegate['calls'] {
  return {
    refresh: async () => {
      await workbench.refresh()
    },
    openSession: async (target: { hostId: string; sessionId: string }, options: { beside?: boolean; editor?: boolean }) => {
      await workbench.openSession(target.hostId, target.sessionId, options.beside ? 'editor-beside' : options.editor ? 'editor' : undefined)
    },
    compose: (text: string) => {
      if (!workbench.compose(text)) {
        throw new Error('Open an agent first, then send to it from the panel.')
      }
    },
    openFile: async (path: string, line?: number) => {
      const at = line === undefined ? undefined : new vscode.Position(Math.max(0, line - 1), 0)
      await vscode.commands.executeCommand('vscode.open', fileUri(path), at && { selection: new vscode.Range(at, at) })
    },
    openUrl: async (url: string) => {
      await vscode.env.openExternal(vscode.Uri.parse(url, true))
    },
    notify: (message: string, buttons: string[]) => vscode.window.showInformationMessage(message, ...buttons),
    confirm: async (message: string, button: string) =>
      (await vscode.window.showWarningMessage(message, { modal: true }, button)) === button,
    runCommand: (command: string, args: unknown[]) => vscode.commands.executeCommand(command, ...args),
  }
}

export async function answerCall(
  calls: PanelDelegate['calls'],
  { id, name, args }: Extract<PanelPageToHost, { kind: 'wd-page-call' }>,
): Promise<HostToPanelPage> {
  try {
    const run = Object.hasOwn(calls, name) ? calls[name] : undefined
    if (!run) {
      throw new Error(`There is no "${name}".`)
    }
    const json = JSON.stringify(await run(...(args as never[])))
    return { kind: 'wd-page-done', id, value: json === undefined ? undefined : (JSON.parse(json) as unknown) }
  } catch (error) {
    return { kind: 'wd-page-done', id, error: errorMessage(error) }
  }
}
