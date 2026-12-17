import '@/lib/strip-pair.ts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createIndexedDbTranscriptStore, enableAttachTimingLog, setTranscriptStore } from '@workerdeck/react'
import './styles/globals.css'
import '@xterm/xterm/css/xterm.css'
import { applyTheme } from '@/lib/theme.ts'
import { App } from '@/App.tsx'

declare const WD_BUILD: string

applyTheme()
setTranscriptStore(createIndexedDbTranscriptStore(), WD_BUILD)
if (new URLSearchParams(location.search).has('attachTiming') || localStorage.getItem('workerdeck:attach-timing') === '1') {
  enableAttachTimingLog()
}

const root = document.getElementById('root')
if (!root) {
  throw new Error('Root element #root not found')
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
