import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { enableAttachTimingLog, setTranscriptStore } from '@workerdeck/react'
import './styles.css'
import '@xterm/xterm/css/xterm.css'
import { Bridge, PANEL_REPLAY_KINDS } from './bridge.ts'
import { syncVsCodeTheme } from './theme.ts'
import { App } from './App.tsx'

declare const WD_BUILD: string

syncVsCodeTheme()
const bridge = new Bridge(PANEL_REPLAY_KINDS)
setTranscriptStore(bridge.transcriptStore, WD_BUILD)

const root = document.getElementById('root')
if (!root) {
  throw new Error('Root element #root not found')
}

const terminalMetrics = {
  fontSize: Number(root.dataset.fontSize) || undefined,
  lineHeight: Number(root.dataset.lineHeight) || undefined,
}
const affordances = root.dataset.affordances === 'off' ? false : { labels: root.dataset.actionLabels === 'on' }
const catchUp = root.dataset.catchUp !== 'off'
const hideThinking = root.dataset.thinking === 'hide'
const experience = root.dataset.experience !== 'off'
const panelFontSize = Number(root.dataset.panelFontSize) || undefined
if (root.dataset.attachTiming === 'on') {
  enableAttachTimingLog()
}

createRoot(root).render(
  <StrictMode>
    <App
      bridge={bridge}
      catchUp={catchUp}
      hideThinking={hideThinking}
      terminalMetrics={terminalMetrics}
      affordances={affordances}
      experience={experience}
      fontSize={panelFontSize}
    />
  </StrictMode>,
)
