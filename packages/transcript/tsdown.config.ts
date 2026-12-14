import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['./src/index.ts', './src/ai-sdk.ts', './src/claude-code.ts'],
  outDir: 'build',
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  deps: { neverBundle: [/^[^./]/] },
})
