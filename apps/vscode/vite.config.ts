import { fileURLToPath } from 'node:url'
import { defineConfig, defaultClientConditions } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'
import pkg from './package.json' with { type: 'json' }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Names the build that wrote a persisted transcript: any other build drops it unread.
  define: { WD_BUILD: JSON.stringify(`${pkg.version}+${Date.now()}`) },
  resolve: {
    conditions: ['@workerdeck/source', ...defaultClientConditions],
  },
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist/webview',
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./webview/main.tsx', import.meta.url)),
        sidebar: fileURLToPath(new URL('./webview/sidebar/main.tsx', import.meta.url)),
        gateways: fileURLToPath(new URL('./webview/gateways/main.tsx', import.meta.url)),
        profiles: fileURLToPath(new URL('./webview/profiles/main.tsx', import.meta.url)),
        sections: fileURLToPath(new URL('./webview/sections/main.tsx', import.meta.url)),
        files: fileURLToPath(new URL('./webview/files/main.tsx', import.meta.url)),
        search: fileURLToPath(new URL('./webview/search/main.tsx', import.meta.url)),
      },
      output: {
        // Fixed names so the providers can reference `main.js`/`main.css` without reading a manifest.
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: (info) => (info.names.some((n) => n.endsWith('.css')) ? 'main.css' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
})
