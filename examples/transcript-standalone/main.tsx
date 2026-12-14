import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CheckCircle2, FileJson, FolderOpen, LockKeyhole, Moon, RotateCcw, SquareTerminal, Sun } from 'lucide-react'
import type { CustomItem, PromptAnswer, Transcript } from '@workerdeck/transcript'
import { fromClaudeCode } from '@workerdeck/transcript/claude-code'
import { TranscriptView } from '@workerdeck/ui'
import { sample } from './sample.ts'

type Session = { name: string; transcript: Transcript }
const renderCustom = {
  'data-checks': ({ data }: CustomItem) => {
    const { passed, total } = data as { passed: number; total: number }
    return (
      <div className="checks">
        <CheckCircle2 size={16} />
        Cart tests{' '}
        <strong>
          {passed}/{total} passed
        </strong>
      </div>
    )
  },
}

function read(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(reader.error))
    reader.readAsText(file)
  })
}

function Sample() {
  const [answer, setAnswer] = useState<Extract<PromptAnswer, { kind: 'option' }>>()
  const [length, setLength] = useState(1)
  const transcript = useMemo(() => sample(answer, length), [answer, length])
  const last = transcript.items.at(-1)
  const streaming = last?.kind === 'message' && last.streaming
  useEffect(() => {
    if (!streaming) {
      return
    }
    const timer = window.setInterval(() => setLength((n) => n + 2), 30)
    return () => window.clearInterval(timer)
  }, [streaming])

  return (
    <TranscriptView
      className="flex-1"
      transcript={transcript}
      renderCustom={renderCustom}
      onPrompt={(id, value) => {
        if (id === 'run-suite' && value.kind === 'option') {
          setAnswer(value)
        }
      }}
    />
  )
}

function App() {
  const [dark, setDark] = useState(false)
  const [session, setSession] = useState<Session>()
  const [version, setVersion] = useState(0)
  const [status, setStatus] = useState('')
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)

  async function open(files: FileList) {
    const current = ++request.current
    const selected = Array.from(files)
    if (!selected.length || selected.some((file) => !file.name.toLowerCase().endsWith('.jsonl'))) {
      setStatus('Select Claude Code .jsonl files.')
      return
    }
    setStatus('Reading session…')
    try {
      const texts = await Promise.all(selected.map(read))
      if (current !== request.current) {
        return
      }
      const transcript = fromClaudeCode(texts)
      if (!transcript.items.length) {
        setStatus('No Claude Code messages found.')
        return
      }
      const name = selected.find((file) => !file.name.startsWith('agent-'))?.name ?? selected[0].name
      setSession({ name: selected.length > 1 ? `${name} + ${selected.length - 1} more` : name, transcript })
      setVersion(current)
      setStatus('')
    } catch {
      if (current === request.current) {
        setStatus('Could not read these files.')
      }
    }
  }

  return (
    <main
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false)
        }
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        void open(event.dataTransfer.files)
      }}
    >
      <header>
        <SquareTerminal size={32} className="mark" />
        <div className="title">
          <h1>Transcript viewer</h1>
          <p>WorkerDeck · Standalone demo</p>
        </div>
        <input
          hidden
          multiple
          accept=".jsonl"
          type="file"
          ref={input}
          onChange={(event) => {
            if (event.target.files?.length) {
              void open(event.target.files)
              event.target.value = ''
            }
          }}
        />
        <button className="action primary" onClick={() => input.current?.click()}>
          <FolderOpen size={17} />
          Open session
        </button>
        <button
          className="action"
          aria-label={dark ? 'Use light theme' : 'Use dark theme'}
          onClick={() => {
            document.documentElement.dataset.theme = dark ? 'light' : 'dark'
            setDark(!dark)
          }}
        >
          {dark ? <Sun size={17} /> : <Moon size={17} />}
        </button>
      </header>
      <section>
        <div className="toolbar">
          <FileJson size={16} />
          <span>{session?.name ?? 'AI SDK sample'}</span>
          <button
            className="action"
            onClick={() => {
              setSession(undefined)
              setStatus('')
              setVersion(++request.current)
            }}
          >
            <RotateCcw size={14} />
            {session ? 'Show sample' : 'Restart sample'}
          </button>
        </div>
        {session ? <TranscriptView className="flex-1" key={version} transcript={session.transcript} /> : <Sample key={version} />}
      </section>
      <footer>
        <span role="status">{status || 'Drop Claude Code .jsonl files here, including any subagent files.'}</span>
        <span>
          <LockKeyhole size={13} />
          Files stay in your browser
        </span>
      </footer>
      {dragging && <div className="drop">Drop session files here</div>}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
