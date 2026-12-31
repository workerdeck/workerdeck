import { readFileSync } from 'node:fs'
import { workspaceTestConfig } from '../../vitest.shared.ts'

// What esbuild's text loader does for the extension bundle (`src/panel-styles.ts`).
const cssText = {
  name: 'css-text',
  enforce: 'pre' as const,
  resolveId: (id: string) => {
    if (id === 'tailwindcss/theme.css') {
      return `\0text:${import.meta.dirname}/node_modules/tailwindcss/theme.css.text`
    }
    return id === '@workerdeck/ui/theme.css' ? `\0text:${import.meta.dirname}/../../packages/ui/src/styles/theme.css.text` : undefined
  },
  load: (id: string) =>
    id.startsWith('\0text:')
      ? `export default ${JSON.stringify(readFileSync(id.slice('\0text:'.length, -'.text'.length), 'utf8'))}`
      : undefined,
}

export default workspaceTestConfig({
  plugins: [cssText],
  resolve: { alias: [{ find: '@workerdeck/ui/format', replacement: `${import.meta.dirname}/../../packages/ui/src/format.ts` }] },
})
