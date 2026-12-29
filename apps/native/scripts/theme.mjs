// Writes theme.json (nsh.json "theme") from the web's tokens, so the app and the dashboard share one palette.
// Run from apps/native: node scripts/theme.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs'

const styles = new URL('../../../packages/ui/src/styles/', import.meta.url)
function strip(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}
function vars(body) {
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim().replace(/\s+/g, ' ')]))
}

function blocks(css) {
  const out = []
  for (const [, selector, body] of strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({ selector: selector.trim().replace(/\s+/g, ' '), vars: vars(body) })
  }
  return out
}

const theme = blocks(readFileSync(new URL('theme.css', styles), 'utf8'))
const terminal = blocks(readFileSync(new URL('terminal.css', styles), 'utf8'))
function pick(list, test) {
  return Object.assign({}, ...list.filter((b) => test(b.selector)).map((b) => b.vars))
}

const root = pick(theme, (s) => s === ':root')
const radii = pick(theme, (s) => s.startsWith('@theme') || s === '@theme inline')
const palettes = {
  light: { ...pick(theme, (s) => s.includes("[data-theme='light']")), ...pick(terminal, (s) => s === '[data-terminal]') },
  dark: { ...pick(theme, (s) => s.endsWith("[data-theme='dark']") && !s.includes(',')), ...pick(terminal, (s) => s === '[data-terminal]') },
}
Object.assign(palettes.light, pick(terminal, (s) => s.startsWith("[data-theme='light'] [data-terminal]")))

function resolve(value, scope) {
  return value.replace(/var\(--([\w-]+)\)/g, (_, name) => resolve(scope[name] ?? root[name] ?? '', scope))
}

const COLORS = {
  background: 'bg',
  foreground: 'fg-1',
  card: 'bg-surface',
  'card-foreground': 'fg-1',
  popover: 'bg-surface',
  'popover-foreground': 'fg-1',
  primary: 'accent',
  'primary-foreground': 'accent-fg',
  'primary-hover': 'accent-hover',
  'primary-dim': 'accent-dim',
  'primary-tint': 'accent-bg',
  'ring-soft': 'accent-ring',
  secondary: 'bg-surface',
  'secondary-foreground': 'fg-1',
  muted: 'sidebar',
  'muted-foreground': 'fg-3',
  accent: 'bg-surface-hover',
  'accent-foreground': 'fg-1',
  destructive: 'danger',
  'destructive-foreground': 'accent-fg',
  border: 'border',
  input: 'border-strong',
  ring: 'accent',
  sidebar: 'sidebar',
  'sidebar-foreground': 'fg-1',
  'surface-hover': 'bg-surface-hover',
  code: 'bg-code',
  elevated: 'bg-elevated',
  shine: 'shine',
  'shell-accent': 'wd-shell-accent',
}
const KEEP = /^(fg-|context-|row-|badge|border-|vendor-|success|warning|danger|info|term-)/
const NUMBERS = { 'term-font-size': 'term-font-size', 'term-line': 'term-line' }

function palette(scope) {
  const out = {}
  for (const [token, source] of Object.entries(COLORS)) {
    out[token] = resolve(`var(--${source})`, scope)
  }
  for (const [name, value] of Object.entries(scope)) {
    if (KEEP.test(name) && !(name in NUMBERS) && name !== 'term-cell') {
      out[name] = resolve(value, scope)
    }
  }
  out['context-detail'] = scope === palettes.dark ? '#c2c2c2' : out['fg-2']
  out['context-danger'] = '#' + [1, 3, 5].map((i) => {
    const channel = (color) => Number.parseInt(color.slice(i, i + 2), 16)
    return Math.round((channel(out.danger) + channel(out['fg-1'])) / 2).toString(16).padStart(2, '0')
  }).join('')
  return out
}

const result = {
  cssVars: {
    theme: {
      radius: radii['radius-md'] ?? '6px',
      'radius-sm': radii['radius-sm'] ?? '4px',
      'radius-lg': radii['radius-lg'] ?? '8px',
      'motion-fast': root['motion-fast'].replace('ms', ''),
      'motion-base': root['motion-base'].replace('ms', ''),
      'motion-slow': root['motion-slow'].replace('ms', ''),
      ...Object.fromEntries(Object.keys(NUMBERS).map((k) => [k, palettes.dark[k]])),
    },
    light: palette(palettes.light),
    dark: palette(palettes.dark),
  },
}

const text = JSON.stringify(result, null, 2) + '\n'
const target = new URL('../theme.json', import.meta.url)
if (process.argv.includes('--check')) {
  const current = readFileSync(target, 'utf8')
  if (current !== text) {
    console.error('theme.json is stale: run node scripts/theme.mjs')
    process.exit(1)
  }
} else {
  writeFileSync(target, text)
}
