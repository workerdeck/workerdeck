import { useState, type ReactNode } from 'react'
import { Dialog, DialogBody, DialogContent, DialogHeader, Input, OptionSelect } from '@workerdeck/ui'
import { GatewaysSection } from './GatewaysSection.tsx'
import { ThemeToggle } from './shell/ThemeToggle.tsx'
import {
  getActionStyle,
  getFontSize,
  getCatchUp,
  getPersonName,
  getThinking,
  setActionStyle,
  setFontSize,
  setCatchUp,
  setThinking,
  type ActionStyle,
  type CatchUp,
  type ThinkingPref,
} from '@/lib/settings.ts'
import { setPersonName } from '@/lib/hosts.ts'

// Reads its stored value on open rather than tracking it live: the panel stamps these at mount, and reshaping every
// row under a reader is not worth the jump.
function PrefSelect<T extends string>({
  label,
  options,
  read,
  write,
}: {
  label: string
  options: { value: T; label: string }[]
  read: () => T
  write: (value: T) => void
}) {
  const [value, setValue] = useState<T>(read)
  const change = (next: T) => {
    setValue(next)
    write(next)
  }
  return <OptionSelect label={label} value={value} options={options} onChange={change} className="min-w-40" />
}

function PersonField() {
  const [name, setName] = useState(getPersonName)
  return (
    <Input
      aria-label="Your name"
      placeholder="Unnamed"
      value={name}
      maxLength={64}
      onChange={(event) => {
        setName(event.target.value)
        setPersonName(event.target.value)
      }}
      className="w-40"
    />
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-label font-medium tracking-wide text-fg-3 uppercase">{title}</h3>
      {children}
    </section>
  )
}

export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="w-[min(30rem,calc(100vw-2rem))]">
        <DialogHeader
          title="Settings"
          description="Preferences held by this browser, and the gateways this one is paired with. What a run defaults to lives on its profile; server policy lives where the gateway runs."
        />
        <DialogBody>
          <div className="flex flex-col gap-6">
            <Section title="Appearance">
              <div className="flex items-center justify-between">
                <span className="text-body-sm text-fg-2">Theme</span>
                <ThemeToggle />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-body-sm text-fg-2">Font size</span>
                <PrefSelect<string>
                  label="Font size"
                  options={[
                    { value: '', label: 'Default' },
                    { value: '11', label: '11 px' },
                    { value: '12', label: '12 px' },
                    { value: '13', label: '13 px' },
                    { value: '14', label: '14 px' },
                    { value: '15', label: '15 px' },
                    { value: '16', label: '16 px' },
                  ]}
                  read={() => String(getFontSize() ?? '')}
                  write={(v) => setFontSize(v ? Number(v) : undefined)}
                />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-body-sm text-fg-2">Row actions</span>
                <PrefSelect<ActionStyle>
                  label="Row actions"
                  options={[
                    { value: 'icons', label: 'Icons' },
                    { value: 'labeled', label: 'Icons and labels' },
                  ]}
                  read={getActionStyle}
                  write={setActionStyle}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-body-sm text-fg-2">
                  Thinking
                  <span className="block text-label text-fg-4">
                    The model's reasoning, folded to one line. Lines it meant for you always show.
                  </span>
                </span>
                <PrefSelect<ThinkingPref>
                  label="Thinking"
                  options={[
                    { value: 'show', label: 'Show' },
                    { value: 'hide', label: 'Hide' },
                  ]}
                  read={getThinking}
                  write={setThinking}
                />
              </div>
            </Section>
            <Section title="You">
              <div className="flex items-center justify-between gap-4">
                <span className="text-body-sm text-fg-2">
                  Your name
                  <span className="block text-label text-fg-4">
                    Shown on your messages and approvals when others share an agent with you. A tailnet login wins.
                  </span>
                </span>
                <PersonField />
              </div>
            </Section>
            <Section title="Sessions">
              <div className="flex items-center justify-between gap-4">
                <span className="text-body-sm text-fg-2">
                  Catch-up mode
                  <span className="block text-label text-fg-4">
                    Mark what arrived since you last read a session, with a bar that counts the new rows and jumps to them.
                  </span>
                </span>
                <PrefSelect<CatchUp>
                  label="Catch-up mode"
                  options={[
                    { value: 'on', label: 'On' },
                    { value: 'off', label: 'Off' },
                  ]}
                  read={getCatchUp}
                  write={setCatchUp}
                />
              </div>
            </Section>
            <Section title="Gateways">
              <GatewaysSection />
            </Section>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
