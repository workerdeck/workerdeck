import { urlPath } from './panel-build.ts'
import type { WidgetTheme } from './bridge-protocol.ts'
import { PANEL_MODULES } from './panel-modules.ts'

export type PanelPage = {
  cspSource: string
  // Webview addresses of the panel folder, its build, and the modules every panel can import.
  dir: string
  out: string
  runtime: string
  modules: Record<string, string>
  imports: Record<string, string>
  version: number
  state: unknown
  widget?: WidgetPage
}

export type WidgetPage = { props: unknown; session: { hostId: string; sessionId: string }; theme: WidgetTheme }

// A widget is a frame in the session page, so it gets from there what VS Code gives a webview: the API, the theme, links and shortcuts.
function widgetFrame({ props, session, theme }: WidgetPage): string {
  return `
{
  const send = (widget) => parent.postMessage({ widget }, '*')
  const root = document.documentElement
  const dress = ({ style, bodyClass, theme }) => {
    root.style.cssText = style
    root.dataset.theme = theme
    if (document.body) document.body.className = bodyClass
  }
  let theme = JSON.parse(${inline(JSON.stringify(theme))})
  dress(theme)
  window.acquireVsCodeApi = () => ({ postMessage: send, getState() {}, setState() {} })
  window.workerdeckWidget = JSON.parse(${inline(JSON.stringify({ props: props ?? {}, session }))})
  let scrolls = false
  let active = false
  let told = ''
  const scroller = () => document.scrollingElement ?? root
  const tellScroll = () => {
    const { scrollTop, clientHeight, scrollHeight } = scroller()
    const more = scrolls && scrollTop + clientHeight < scrollHeight - 4
    if (told !== active + ' ' + more) { told = active + ' ' + more; send({ kind: 'wd-frame-scroll', active, more }) }
  }
  // Hidden and not contained, so the wheel goes on to the chat until the person has clicked in here.
  const fit = () => {
    root.style.overflowY = scrolls && active ? 'auto' : 'hidden'
    root.style.scrollbarGutter = scrolls ? 'stable' : ''
    tellScroll()
  }
  const enter = () => { if (!active) { active = true; fit() } }
  let height = -1
  const measure = () => {
    const now = Math.ceil(root.getBoundingClientRect().height)
    if (now !== height) { height = now; send({ kind: 'wd-frame-height', height }) }
    tellScroll()
  }
  window.addEventListener('message', ({ data }) => {
    if (data.kind === 'wd-frame-theme') { dress(theme = data.theme); fit() }
    if (data.kind === 'wd-frame-fit') { scrolls = data.scroll; fit() }
  })
  window.addEventListener('focus', () => send({ kind: 'wd-frame-focus' }))
  window.addEventListener('blur', () => { active = false; fit() })
  window.addEventListener('pointerdown', enter, true)
  window.addEventListener('keydown', enter, true)
  window.addEventListener('scroll', tellScroll, { passive: true })
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey || event.altKey || /^F\\d+$/.test(event.key))) return
    const { key, code, keyCode, location, repeat, metaKey, ctrlKey, altKey, shiftKey } = event
    send({ kind: 'wd-frame-key', init: { key, code, keyCode, location, repeat, metaKey, ctrlKey, altKey, shiftKey } })
  })
  window.addEventListener('click', (event) => {
    const link = event.target instanceof Element && event.target.closest('a[href]')
    if (event.defaultPrevented || !link || !/^(https?|mailto):/.test(link.href)) return
    event.preventDefault()
    send({ kind: 'wd-page-call', id: 0, name: 'openUrl', args: [link.href] })
  })
  window.addEventListener('DOMContentLoaded', () => {
    dress(theme)
    fit()
    new ResizeObserver(measure).observe(root)
    // A frame outside the view is not laid out on its own, and an observer there stays silent.
    for (const wait of [0, 50, 250, 1000, 3000]) setTimeout(measure, wait)
  })
}
`
}

// `acquireVsCodeApi` answers once per page, and both this script and `@workerdeck/panel` need it.
function bridge(state: string, version: number): string {
  return `
{
  const vscode = acquireVsCodeApi()
  window.acquireVsCodeApi = () => vscode
  const listeners = { state: new Set(), action: new Set() }
  const listen = (kind, run) => { listeners[kind].add(run); return () => listeners[kind].delete(run) }
  let state = JSON.parse(${state})
  let edit = 0
  window.workerdeck = {
    ...window.workerdeckWidget,
    get state() { return state },
    setState(next) { state = next; vscode.postMessage({ kind: 'wd-page-state', state: next, edit: ++edit }); listeners.state.forEach((run) => run(state)) },
    onState(run) { run(state); return listen('state', run) },
    onAction(run) { return listen('action', run) },
  }
  const fail = (error, where) => {
    const message = String(error?.stack ?? error) + (where ?? '')
    vscode.postMessage({ kind: 'wd-page-error', message, version: ${version} })
    const root = document.getElementById('root')
    if (root && !root.childElementCount) {
      root.append(Object.assign(document.createElement('pre'), { className: 'wd-page-error', textContent: message }))
    }
  }
  window.addEventListener('error', (event) => {
    if (event.target instanceof HTMLElement) fail('Could not load ' + (event.target.src ?? event.target.href))
    else fail(event.error ?? event.message, event.error ? '' : ' (' + event.filename + ':' + event.lineno + ')')
  }, true)
  window.addEventListener('unhandledrejection', (event) => fail(event.reason))
  window.addEventListener('securitypolicyviolation', (event) => fail('Blocked by the page policy: ' + event.blockedURI))
  window.addEventListener('message', ({ data }) => {
    if (data.kind === 'wd-page-state' && (data.edit === undefined || data.edit === edit)) { state = data.state; listeners.state.forEach((run) => run(state)) }
    if (data.kind === 'wd-page-action') listeners.action.forEach((run) => run(data.id))
  })
  window.addEventListener('DOMContentLoaded', () => vscode.postMessage({ kind: 'wd-page-ready' }))
}
`
}

const BASE_CSS = `
body { margin: 0; padding: 8px; color: var(--vscode-foreground); font: var(--vscode-font-size) var(--vscode-font-family); }
button { font: inherit; border: 0; border-radius: 2px; padding: 4px 10px; cursor: pointer;
  color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
input, textarea, select { font: inherit; padding: 3px 6px; color: var(--vscode-input-foreground);
  background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
`

const ERROR_CSS = `.wd-page-error { margin: 0; padding: 8px; white-space: pre-wrap; color: var(--vscode-errorForeground);
  font: var(--vscode-editor-font-size) var(--vscode-editor-font-family); }`

// The row takes the height of the page, so the page must have one of its own.
const WIDGET_CSS = ` html, body { height: auto; min-height: 0; background: transparent; } body { padding: 0; }`

const LOCAL = 'http://localhost:* http://127.0.0.1:*'

// Open on purpose (Tobias, 2026-12-31): what a panel does is up to the person who added it, and they were asked once.
function policy(cspSource: string): string {
  return [
    "default-src 'none'",
    `script-src ${cspSource} 'unsafe-inline' 'unsafe-eval' https: blob: ${LOCAL}`,
    `style-src ${cspSource} 'unsafe-inline' https: ${LOCAL}`,
    `img-src ${cspSource} data: blob: https: ${LOCAL}`,
    `media-src ${cspSource} data: blob: https: ${LOCAL}`,
    `font-src ${cspSource} data: https: ${LOCAL}`,
    `connect-src ${cspSource} data: blob: https: wss: ${LOCAL} ws://localhost:* ws://127.0.0.1:*`,
    `frame-src https: blob: data: ${LOCAL}`,
    'worker-src blob:',
    `base-uri ${cspSource}`,
  ].join('; ')
}

function srcPath(file: string): string {
  return urlPath(file).replaceAll('&', '&amp;')
}

// Inside a script tag, where only `<` could end it.
function inline(value: unknown): string {
  return JSON.stringify(value ?? null).replaceAll('<', '\\u003c')
}

function head(page: PanelPage, css: string): string {
  const bust = (url: string) => `${url}?v=${page.version}`
  const imports = {
    ...Object.fromEntries(Object.entries(PANEL_MODULES).map(([name, file]) => [name, `${page.runtime}/${file}.js`])),
    ...Object.fromEntries(Object.entries(page.imports).map(([name, url]) => [name, bust(url)])),
  }
  return `<!DOCTYPE html>
<html lang="en">
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${policy(page.cspSource)}">
<base href="${page.dir}/">
${css}
<style>${ERROR_CSS}${page.widget ? WIDGET_CSS : ''}</style>
<script type="importmap">${inline({ imports })}</script>${page.widget ? `\n<script>${widgetFrame(page.widget)}</script>` : ''}
<script>${bridge(inline(JSON.stringify(page.state ?? null)), page.version)}</script>`
}

// An HTML entry is the author's own page: plain VS Code looks, and script tags may name a TypeScript file.
export function htmlPage(source: string, page: PanelPage): string {
  const body = source
    .replace(/<!doctype[^>]*>/i, '')
    .replace(/(<script\b[^>]*\bsrc=)(["'])(?:\.\/)?([^"']+\.(?:tsx?|jsx))\2/gi, (tag, start: string, quote: string, file: string) => {
      const module = page.modules[file]
      return module ? `${start}${quote}${page.out}/${srcPath(module)}?v=${page.version}${quote}` : tag
    })
  return `${head(page, `<style>${BASE_CSS}</style>`)}\n${body}`
}

// A script entry draws into #root with the ui's stylesheet and the Tailwind classes its sources use.
export function scriptPage(entry: string, page: PanelPage): string {
  const css = [`${page.runtime}/panel.css`, `${page.out}/panel.css?v=${page.version}`]
  const links = css.map((href) => `<link rel="stylesheet" href="${href}">`).join('\n')
  return `${head(page, links)}\n<body>\n<div id="root"></div>
<script type="module" src="${page.out}/${srcPath(page.modules[entry] ?? entry)}?v=${page.version}"></script>`
}

export function errorPage(errors: readonly string[], page: PanelPage): string {
  const text = errors.join('\n\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  return `${head(page, '')}\n<pre class="wd-page-error">${text}</pre>`
}
