import { compile } from 'tailwindcss'
import tailwindTheme from 'tailwindcss/theme.css'
import uiTheme from '@workerdeck/ui/theme.css'

function block(css: string, start: string): string {
  const from = css.indexOf(start)
  let depth = 0
  for (let at = css.indexOf('{', from); from >= 0 && at < css.length; at++) {
    depth += css[at] === '{' ? 1 : css[at] === '}' ? -1 : 0
    if (depth === 0) {
      return css.slice(from, at + 1)
    }
  }
  throw new Error(`The ui theme has no "${start}"`)
}

function input(): string {
  const variant = /@custom-variant dark [^\n]+/.exec(uiTheme)?.[0] ?? ''
  return `${tailwindTheme}\n${variant}\n${block(uiTheme, '\n@theme inline {')}\n@layer utilities { @tailwind utilities; }`
}

// The utilities a panel's own sources name, beside the ui's prebuilt sheet. Tailwind drops every candidate that is no class.
export async function panelStyles(sources: readonly string[]): Promise<string> {
  const candidates = new Set(sources.flatMap((source) => source.split(/[\s"'`<>;]+/)).filter((word) => /^[-!@a-z*[]/.test(word)))
  return (await compile(input())).build([...candidates])
}
