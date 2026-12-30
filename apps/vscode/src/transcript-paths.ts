import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import * as vscode from 'vscode'
import { locatePath, type LocatedPath, type NearbyText, type PathLookup } from '@workerdeck/protocol'
import { clientFor } from './gateway.ts'
import type { HostStore } from './hosts.ts'
import { isLocalHost } from './machine.ts'
import type { SessionRef } from './session-surface.ts'

const SEARCH_LIMIT = 200
const SEARCH_MS = 4_000
const WEB_PAGE = /\.html?$/i
const REFUSALS = new Set(['NoPermissions', 'Unavailable'])
const GLOB_SYNTAX = /[*?{}[\]!,]/g

type ClickedPath = { path: string; line?: number; near?: NearbyText }

type FolderAccess = { projectFolder: string | undefined; showFolder: (path: string) => Promise<void> }

// A gateway on this very machine - loopback, or reached by a LAN/tailnet name that resolves back here -
// owns the same files this window does, so its paths open as plain `file:` URIs: one editor per file,
// shared with the explorer, and every native affordance (Reveal in Finder, the git gutter) intact. Only
// a genuinely remote gateway goes through the `workerdeck:` provider.
export async function openTranscriptPath(
  store: HostStore,
  session: SessionRef,
  clicked: ClickedPath,
  { projectFolder, showFolder }: FolderAccess,
): Promise<void> {
  const local = await isLocalHost(store, session.host)
  const uriOf = (path: string) =>
    local ? vscode.Uri.file(path) : vscode.Uri.from({ scheme: 'workerdeck', authority: session.host.id.toLowerCase(), path })
  let refusal: string | undefined
  const lookup: PathLookup = {
    kind: async (path) => {
      try {
        const { type } = await vscode.workspace.fs.stat(uriOf(path))
        // The gateway's listing names a link, not what it points at.
        const isDir = type === vscode.FileType.SymbolicLink ? await listable(uriOf(path)) : (type & vscode.FileType.Directory) !== 0
        return isDir ? 'dir' : 'file'
      } catch (error) {
        if (error instanceof vscode.FileSystemError && REFUSALS.has(error.code)) {
          refusal ??= error.message
        }
        return undefined
      }
    },
    dirs: async (path) => {
      try {
        const entries = await vscode.workspace.fs.readDirectory(uriOf(path))
        return entries.filter(([, type]) => type !== vscode.FileType.File).map(([name]) => name)
      } catch {
        return []
      }
    },
    find: local ? findLocal : (base, suffix) => findRemote(store, session, base, suffix),
  }

  const found = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Opening ${clicked.path}` }, () =>
    locatePath(
      { path: clicked.path, near: clicked.near, bases: [session.cwd, projectFolder], ...(local ? { home: homedir() } : {}) },
      lookup,
    ),
  )
  if (found.length === 0) {
    const reason = refusal ? `could not open ${clicked.path}: ${refusal}` : `no file or folder found for ${clicked.path}`
    void vscode.window.showWarningMessage(`WorkerDeck: ${reason}`)
    return
  }
  const target = found.length === 1 ? found[0] : await pickPath(found, projectFolder ?? session.cwd)
  if (!target) {
    return
  }

  const uri = uriOf(target.path)
  const native = local && vscode.env.remoteName === undefined
  try {
    if (target.kind === 'dir') {
      await (native ? openNativeFolder(uri) : showFolder(target.path))
    } else if (clicked.line) {
      const doc = await vscode.workspace.openTextDocument(uri)
      const selection = new vscode.Range(clicked.line - 1, 0, clicked.line - 1, 0)
      await vscode.window.showTextDocument(doc, { preview: true, selection })
    } else if (!native || !WEB_PAGE.test(target.path) || !(await openWebPage(uri))) {
      await vscode.commands.executeCommand('vscode.open', uri, { preview: true })
    }
  } catch {
    void vscode.window.showWarningMessage(`WorkerDeck: could not open ${target.path}`)
  }
}

// Opening a macOS bundle (`Foo.app`) would launch it, so a folder with an extension is only revealed.
async function openNativeFolder(uri: vscode.Uri): Promise<void> {
  const real = await realpath(uri.fsPath)
  if (basename(real).includes('.')) {
    await vscode.commands.executeCommand('revealFileInOS', uri)
  } else {
    await vscode.env.openExternal(vscode.Uri.file(real))
  }
}

async function openWebPage(uri: vscode.Uri): Promise<boolean> {
  const real = await realpath(uri.fsPath)
  return WEB_PAGE.test(real) && (await vscode.env.openExternal(vscode.Uri.file(real)))
}

async function listable(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.readDirectory(uri)
    return true
  } catch {
    return false
  }
}

async function pickPath(found: readonly LocatedPath[], root: string | undefined): Promise<LocatedPath | undefined> {
  const items = found.map((target) => ({
    label: root && target.path.startsWith(`${root}/`) ? target.path.slice(root.length + 1) : target.path,
    iconPath: new vscode.ThemeIcon(target.kind === 'dir' ? 'folder' : 'file'),
    target,
  }))
  return (await vscode.window.showQuickPick(items, { placeHolder: 'Several paths match, which one?' }))?.target
}

async function findLocal(base: string, suffix: string): Promise<string[]> {
  const cancel = new vscode.CancellationTokenSource()
  const timer = setTimeout(() => cancel.cancel(), SEARCH_MS)
  try {
    const pattern = new vscode.RelativePattern(vscode.Uri.file(base), `**/${suffix.replace(GLOB_SYNTAX, '?')}`)
    const files = await vscode.workspace.findFiles(pattern, '**/{node_modules,.git}/**', SEARCH_LIMIT, cancel.token)
    return files.map((uri) => uri.path)
  } catch {
    return []
  } finally {
    clearTimeout(timer)
    cancel.dispose()
  }
}

async function findRemote(store: HostStore, session: SessionRef, base: string, suffix: string): Promise<string[]> {
  try {
    const client = await clientFor(store, session.host)
    return client ? (await client.findHostFiles(base, suffix, SEARCH_LIMIT)).matches.map(({ path }) => path) : []
  } catch {
    return []
  }
}
