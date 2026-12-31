const BRIDGE = `
const vscode = acquireVsCodeApi()
const listeners = { state: [], action: [] }
let state
window.workerdeck = {
  get state() { return state },
  setState(next) { state = next; vscode.postMessage({ kind: 'state', state: next }) },
  onState(run) { listeners.state.push(run); if (state !== undefined) run(state) },
  onAction(run) { listeners.action.push(run) },
  compose(text) { vscode.postMessage({ kind: 'compose', text }) },
}
window.addEventListener('message', ({ data }) => {
  if (data.kind === 'state') { state = data.state; listeners.state.forEach((run) => run(state)) }
  if (data.kind === 'action') listeners.action.forEach((run) => run(data.id))
})
window.addEventListener('DOMContentLoaded', () => vscode.postMessage({ kind: 'ready' }))
`

const BASE_CSS = `
body { margin: 0; padding: 8px; color: var(--vscode-foreground); font: var(--vscode-font-size) var(--vscode-font-family); }
button { font: inherit; border: 0; border-radius: 2px; padding: 4px 10px; cursor: pointer;
  color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
input, textarea, select { font: inherit; padding: 3px 6px; color: var(--vscode-input-foreground);
  background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
`

// Panel code gets this page and nothing else: no network, no gateway bridge, files from its own folder only.
export function panelHtml(source: string, options: { cspSource: string; base: string }): string {
  const { cspSource, base } = options
  const csp = [
    "default-src 'none'",
    `script-src ${cspSource} 'unsafe-inline'`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
    `base-uri ${cspSource}`,
    "form-action 'none'",
  ].join('; ')
  return `<!DOCTYPE html>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<base href="${base}/">
<style>${BASE_CSS}</style>
<script>${BRIDGE}</script>
${source.replace(/<!doctype[^>]*>/i, '')}`
}
