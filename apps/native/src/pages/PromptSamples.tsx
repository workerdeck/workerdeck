import { signal, View } from 'nsh'
import type { Prompt } from 'wd-core'
import { Button } from '../ui'
import { PromptCard } from './Prompt'

const BASE: Prompt = {
  requestId: '',
  kind: 'permission',
  waiting: 1,
  heading: '',
  shellLines: [],
  planLines: [],
  question: '',
  choices: [],
  denyPlaceholder: 'Tell the agent what to do instead',
  questions: [],
}

const DECIDE = [
  { key: 'allow', label: 'Yes', danger: false },
  { key: 'deny', label: 'No, and tell the agent why', danger: false },
  { key: 'stop', label: 'Stop the turn', danger: true },
]

const SAMPLES: Record<string, Prompt> = {
  shell: {
    ...BASE,
    requestId: 'shell',
    kind: 'shell',
    waiting: 2,
    heading: 'Bash command',
    shellLines: ['pnpm --filter @workerdeck/web run build'],
    description: 'Rebuild the dashboard',
    question: 'Do you want to proceed?',
    choices: DECIDE,
  },
  proposal: {
    ...BASE,
    requestId: 'proposal',
    kind: 'proposal',
    heading: 'Run in a shell',
    subject: 'WD-Lead proposes a command',
    question: 'Run it?',
    choices: DECIDE,
    proposal: { command: 'npm login', secret: true, noInput: false },
  },
  plan: {
    ...BASE,
    requestId: 'plan',
    kind: 'plan',
    heading: 'Ready to code?',
    planLines: ['# Plan', '', '1. Add the prompt to the session view', '2. Draw it over the composer', '3. Test on a device'],
    question: 'Would you like to proceed?',
    choices: DECIDE,
  },
  question: {
    ...BASE,
    requestId: 'question',
    kind: 'question',
    heading: 'Questions from WD-Lead',
    questions: [
      {
        question: 'Which order for the next steps?',
        header: 'Order',
        multiSelect: false,
        options: [
          { label: 'Prompts first', description: 'Approvals block a session' },
          { label: 'Images first', description: 'Placeholders today' },
        ],
      },
      {
        question: 'Where should it be checked?',
        header: 'Devices',
        multiSelect: true,
        options: [{ label: 'iPhone' }, { label: 'Android emulator' }, { label: 'Simulator' }],
      },
    ],
  },
}

// The prompt card over sample prompts, for review in the gallery. Its actions go to no session.
export function PromptSamples() {
  const kind = signal('shell')
  return (
    <View class="gap-3">
      <View class="flex-row flex-wrap gap-2">
        <Each of={Object.keys(SAMPLES)}>
          {(key) => (
            <Button
              label={key()}
              size="sm"
              variant={kind() === key() ? 'primary' : 'outline'}
              onPress={() => kind.set(key())}
              testID={`sample-${key()}`}
            />
          )}
        </Each>
      </View>
      <View class="overflow-hidden rounded-(--radius-lg) border border-border">
        <Each of={[SAMPLES[kind()]!]} key={(p) => p.requestId}>
          {(prompt) => <PromptCard handle={0} prompt={prompt()} />}
        </Each>
      </View>
    </View>
  )
}
