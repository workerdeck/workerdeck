import { signal, View } from 'nsh'
import type { Pickers, Prompt } from 'wd-core'
import { Button } from '../ui'
import { ParkedQuestions, PromptCard } from './Prompt'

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

export const PICKERS: Pickers = {
  title: 'Select model and effort',
  models: [
    { value: null, title: 'Opus 5.5', summary: 'Most capable for complex work', selected: true, isDefault: true },
    { value: 'claude-sonnet-5-5', title: 'Sonnet 5.5', summary: 'Fast for everyday tasks', selected: false, isDefault: false },
  ],
  moreModels: [{ value: 'claude-haiku-5-5', title: 'Haiku 5.5', summary: 'Fastest for quick answers', selected: false, isDefault: false }],
  efforts: [
    { value: null, title: 'Default', summary: 'Whatever this model uses by default', selected: false, isDefault: false },
    { value: 'high', title: 'High', selected: true, isDefault: false },
  ],
  modes: [
    { mode: 'default', title: 'Manual', summary: 'Always ask before making changes', selected: false, isDefault: true, disabled: false },
    { mode: 'auto', title: 'Auto', summary: 'The agent handles permission decisions', selected: true, isDefault: false, disabled: false },
    {
      mode: 'bypassPermissions',
      title: 'Bypass permissions',
      summary: 'Only available to a session started in this mode',
      selected: false,
      isDefault: false,
      disabled: true,
    },
  ],
  modelLabel: 'Opus 5.5 · high',
  modeLabel: 'Auto',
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
  permission: {
    ...BASE,
    requestId: 'permission',
    heading: 'Edit file',
    subject: 'apps/native/src/pages/Prompt.tsx',
    card: { label: 'Edit', subject: 'apps/native/src/pages/Prompt.tsx', description: 'Draw the approval card' },
    askedAt: Date.now() - 12_000,
    question: 'Do you want to make this edit?',
    choices: DECIDE,
  },
  agentCreate: {
    ...BASE,
    requestId: 'agentCreate',
    kind: 'agentCreate',
    heading: 'Create agent Opus-Builder',
    question: 'Create this agent?',
    choices: DECIDE.slice(0, 2),
    agentCreate: {
      name: 'Opus-Builder',
      runtime: 'Claude · Opus 5.5 · high',
      cwd: '~/projects/ai/workerdeck-native',
      permissions: 'Bypass permissions',
      unsupervised: true,
      temporary: true,
      lines: ['Port the session screen.', '', ...Array.from({ length: 14 }, (_, i) => `Step ${i + 1}.`)],
      previewLines: 12,
    },
  },
  agentUpdate: {
    ...BASE,
    requestId: 'agentUpdate',
    kind: 'agentUpdate',
    heading: 'Change Opus-Builder',
    question: 'Apply these changes?',
    choices: DECIDE.slice(0, 2),
    agentUpdate: {
      changes: [
        { label: 'model', before: 'Sonnet 5.5', after: 'Opus 5.5', unsupervised: false },
        { label: 'permissions', before: 'Manual', after: 'Bypass permissions', unsupervised: true },
      ],
      also: ['renames it'],
    },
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
      <ParkedQuestions
        handle={0}
        packs={[
          { id: 'q1', updatedAt: 1234, context: 'Plan the release', items: SAMPLES.question!.questions },
          { id: 'q2', updatedAt: 1235, context: 'Plan the follow-up', items: SAMPLES.question!.questions },
        ]}
      />
      <View class="overflow-hidden rounded-(--radius-lg) border border-border">
        <Each of={[SAMPLES[kind()]!]} key={(p) => p.requestId}>
          {(prompt) => <PromptCard handle={0} prompt={prompt()} />}
        </Each>
      </View>
    </View>
  )
}
