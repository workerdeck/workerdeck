import { fileURLToPath } from 'node:url'
import { defineConfig, defaultClientConditions, type Plugin } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'
import { PANEL_MODULES } from './src/panel-modules.ts'

const PREFIX = 'virtual:panel/'
const OWN: Record<string, string> = Object.fromEntries(
  ['panel', 'widget'].map((name) => [`@workerdeck/${name}`, fileURLToPath(new URL(`./webview/panel/${name}.ts`, import.meta.url))]),
)
// CommonJS packages: `export *` from one carries no names, so they are listed.
const COMMON_JS = new Set(['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'])

// One entry per module a panel page may import by name, all in one build so that they share a single React.
function panelModules(): Plugin {
  return {
    name: 'workerdeck-panel-modules',
    resolveId: (id) => (id.startsWith(PREFIX) ? `\0${id}` : undefined),
    async load(id) {
      if (!id.startsWith(`\0${PREFIX}`)) {
        return undefined
      }
      const name = id.slice(PREFIX.length + 1)
      if (!COMMON_JS.has(name)) {
        return `export * from ${JSON.stringify(name)}`
      }
      const names = Object.keys((await import(name)) as object).filter((key) => /^[A-Za-z_$][\w$]*$/.test(key) && key !== 'default')
      return [
        `import module from ${JSON.stringify(name)}`,
        'export default module',
        ...names.map((key) => `export const ${key} = module.${key}`),
      ].join('\n')
    },
  }
}

export default defineConfig({
  plugins: [panelModules(), react(), tailwindcss()],
  resolve: { conditions: ['@workerdeck/source', ...defaultClientConditions] },
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist/panel',
    emptyOutDir: true,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      preserveEntrySignatures: 'strict',
      input: Object.fromEntries(Object.entries(PANEL_MODULES).map(([name, file]) => [file, OWN[name] ?? `${PREFIX}${name}`])),
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: (info) => (info.names.some((name) => name.endsWith('.css')) ? 'panel.css' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
})
