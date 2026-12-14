import { defineConfig, defaultClientConditions } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { conditions: ['@workerdeck/source', ...defaultClientConditions] },
  build: { target: 'es2022' },
})
