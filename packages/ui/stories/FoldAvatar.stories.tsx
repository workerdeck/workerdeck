import { useState } from 'react'
import { FoldAvatar } from '../src/components/agent/FoldAvatar.tsx'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { FACE_ANIMALS, type FaceSwatch } from '@workerdeck/protocol'
import { AgentAvatar } from '../src/components/agent/AgentAvatar.tsx'
import { makeRow } from './session-fixtures.ts'

const meta: Meta = { title: 'Agent/FoldAvatar' }
export default meta
type Story = StoryObj<typeof meta>
const colors: FaceSwatch[] = [
  'mint',
  'violet',
  'green',
  'coral',
  'blue',
  'amber',
  'teal',
  'copper',
  'rose',
  'indigo',
  'olive',
  'mint',
  'steel',
]
const names = ['Astra', 'Orbit', 'Clover', 'Ember', 'Pixel', 'Relay', 'Fern', 'Scout', 'Quill', 'Atlas', 'Nova', 'Echo', 'Slate']
const work = ['thinking', 'reading', 'writing', 'command'] as const

function List() {
  return (
    <div>
      {FACE_ANIMALS.map((animal, i) => {
        const id = names[i]!
        const swatch = colors[i]!
        const state = work[i % 4]!
        return (
          <div key={animal} className="flex h-10 items-center gap-3 text-fg-1">
            <AgentAvatar
              size={28}
              state="working"
              row={makeRow({
                id,
                status: 'running',
                activity: { kind: state, text: state, since: 0 },
                agent: { id, name: id, face: { v: 2, animal, color: swatch } },
              })}
            />
            <strong className="w-20">{id}</strong>
            {state}
          </div>
        )
      })}
    </div>
  )
}
const states = ['idle', ...work, 'attention', 'asleep', 'starting', 'failed', 'closed'] as const
export const Working: Story = { render: () => <List /> }
export const Matrix: Story = {
  render: () => (
    <>
      {[20, 28, 32, 128].map((size) => (
        <section key={size}>
          <h2>{size} px</h2>
          <table>
            <thead>
              <tr>
                <th />
                {states.map((s) => (
                  <th className="px-2" key={s}>
                    {s}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FACE_ANIMALS.map((animal, i) => (
                <tr key={animal}>
                  <th>{animal}</th>
                  {states.map((state) => (
                    <td className="p-2 text-center" key={state}>
                      <FoldAvatar animal={animal} swatch={colors[i]!} phase={animal} state={state} size={size} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  ),
}

function Transitions() {
  const [mode, setMode] = useState<(typeof states)[number]>('reading')
  return (
    <div className="flex flex-col gap-6">
      <div className="flex gap-3">
        {states.map((state) => (
          <button key={state} aria-pressed={mode === state} onClick={() => setMode(state)}>
            {state}
          </button>
        ))}
      </div>
      {[28, 128].map((size) => (
        <FoldAvatar key={size} size={size} animal="fox" swatch="mint" state={mode} />
      ))}
    </div>
  )
}
export const Morph: Story = { render: () => <Transitions /> }
