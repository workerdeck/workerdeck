import { platform, Scroll, signal, Text, View } from 'nsh'
import {
  Answers,
  Session as Core,
  type AgentCreate,
  type AgentUpdate,
  type ParkedQuestion,
  type Prompt,
  type PromptCard as Card,
  type Question,
  type Selection,
} from 'wd-core'
import { Button, Sheet, term, TermBlank, TermChip, TermInput, TermRow, TermRule, TermText } from '../ui'
import { ticker } from './LiveBar'

const EMPTY: Selection = { labels: [], other: '', otherActive: false }

function askedAgo(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) {
    return `${seconds}s`
  }
  return seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`
}

function Waiting(props: { prompt: Prompt }) {
  return (
    <If when={props.prompt.waiting > 1}>
      <TermText tone="faint">{`+${props.prompt.waiting - 1} waiting`}</TermText>
    </If>
  )
}

// A plain permission reads as master's approval card: "Approval needed · asked Ns ago" over `Name(subject)`, then what
// the call says it does.
function CardTitle(props: { prompt: Prompt; card: Card }) {
  const now = ticker(() => props.prompt.askedAt != null)
  return (
    <View>
      <View class="flex-row items-baseline gap-2">
        <Text class={`${term} flex-1`}>
          <Text class={`${term} font-semibold text-term-yellow`}>Approval needed</Text>
          <If when={props.prompt.askedAt}>
            {(at) => <Text class={`${term} text-term-dim`}>{` · asked ${askedAgo(now() - at())} ago`}</Text>}
          </If>
        </Text>
        <Waiting prompt={props.prompt} />
      </View>
      <Text class={term}>
        <Text class={`${term} text-term-dim`}>{`${props.card.label}(`}</Text>
        <Text class={`${term} font-semibold text-term-fg`}>{props.card.subject}</Text>
        <Text class={`${term} text-term-dim`}>)</Text>
      </Text>
      <If when={props.card.description}>{(text) => <TermText tone="dim">{text()}</TermText>}</If>
    </View>
  )
}

function Header(props: { prompt: Prompt }) {
  return (
    <If when={!props.prompt.card} else={<CardTitle prompt={props.prompt} card={props.prompt.card!} />}>
      <View>
        <View class="flex-row items-baseline gap-2">
          <TermText tone="blue" bold class="flex-1">
            {props.prompt.heading}
          </TermText>
          <Waiting prompt={props.prompt} />
        </View>
        <If when={props.prompt.subject}>{(subject) => <TermText tone="dim">{subject()}</TermText>}</If>
      </View>
    </If>
  )
}

function Labeled(props: { label: string; tone?: 'yellow'; children: string }) {
  return (
    <Text class={term}>
      <Text class={`${term} text-term-faint`}>{`${props.label} `}</Text>
      <Text class={`${term} ${props.tone === 'yellow' ? 'text-term-yellow' : 'text-term-fg'}`}>{props.children}</Text>
    </Text>
  )
}

// A lead's proposed member, as master's `TerminalAgentCreatePrompt`: where it runs, how freely, and its first prompt.
function AgentCreateBody(props: { agent: AgentCreate }) {
  const expanded = signal(false)
  const long = () => props.agent.lines.length > props.agent.previewLines
  const shown = () => (long() && !expanded() ? props.agent.lines.slice(0, props.agent.previewLines) : props.agent.lines)
  return (
    <View>
      <Labeled label="runs on">{props.agent.runtime}</Labeled>
      <If when={props.agent.permissions}>
        {(mode) => (
          <Labeled label="permissions" tone={props.agent.unsupervised ? 'yellow' : undefined}>
            {props.agent.unsupervised ? `⚠ ${mode()}: never asks you before it acts` : mode()}
          </Labeled>
        )}
      </If>
      <Labeled label="in">{props.agent.cwd}</Labeled>
      <If when={props.agent.temporary}>
        <TermText tone="magenta">temporary: reports back with agent_done, then retires</TermText>
      </If>
      <TermBlank />
      <TermText tone="faint">first prompt</TermText>
      <TermText bold class="ps-[14px]">
        {shown().join('\n')}
      </TermText>
      <If when={long()}>
        <TermRow
          index={-1}
          label={expanded() ? 'show less' : `… +${props.agent.lines.length - props.agent.previewLines} lines, show all`}
          tone="faint"
          onPress={() => expanded.set(!expanded())}
          testID="prompt-expand"
        />
      </If>
      <TermRule />
    </View>
  )
}

// A lead's settings change, as master's `TerminalAgentUpdatePrompt`: each setting before and after.
function AgentUpdateBody(props: { update: AgentUpdate }) {
  return (
    <View>
      <Each of={props.update.changes} key={(change) => change.label}>
        {(change) => (
          <Text class={term}>
            <Text class={`${term} text-term-faint`}>{`${change().label} `}</Text>
            <Text class={`${term} text-term-dim`}>{change().before}</Text>
            <Text class={`${term} text-term-faint`}>{' → '}</Text>
            <Text class={`${term} ${change().unsupervised ? 'text-term-yellow' : 'text-term-fg'}`}>
              {change().unsupervised ? `⚠ ${change().after}: never asks you before it acts` : change().after}
            </Text>
          </Text>
        )}
      </Each>
      <If when={props.update.also.length > 0}>
        <TermText tone="faint">{`also ${props.update.also.join(', ')}`}</TermText>
      </If>
      <TermRule />
    </View>
  )
}

// An approval, as the web's `TerminalPermissionPrompt`: what the agent wants, then numbered choices; Deny opens a
// reason row under it, a proposal's command is editable before it runs.
function Decision(props: { handle: number; prompt: Prompt }) {
  const denying = signal(false)
  const reason = signal('')
  const command = signal(props.prompt.proposal?.command ?? '')
  const secret = signal('')
  const id = () => props.prompt.requestId
  const deny = (interrupt: boolean) => {
    const message = reason().trim()
    Core.deny(props.handle, id(), message || null, interrupt)
  }
  const choose = (key: string) => {
    if (key === 'allow') {
      if (props.prompt.proposal) {
        Core.runProposal(props.handle, id(), command(), secret())
      } else {
        Core.approve(props.handle, id())
      }
    } else if (key === 'deny') {
      denying.set(!denying())
    } else {
      deny(true)
    }
  }
  return (
    <View>
      <If when={props.prompt.proposal}>
        {(proposal) => (
          <View>
            <TermInput value={command()} onChange={command.set} placeholder="Command" multiline bold testID="prompt-command" />
            <If when={command() !== proposal().command}>
              <TermRow
                index={-1}
                label="Edited by you, tap to reset to the agent's command"
                tone="yellow"
                onPress={() => command.set(proposal().command)}
              />
            </If>
            <If when={proposal().secret}>
              <TermInput value={secret()} onChange={secret.set} placeholder="Secret for stdin (hidden)" masked testID="prompt-secret" />
              <TermText tone="faint">Piped to the command's stdin; never shown to the agent or kept in the transcript.</TermText>
            </If>
            <If when={proposal().noInput}>
              <TermText tone="faint">Takes no input: stdin is empty, so a prompt fails instead of waiting.</TermText>
            </If>
            <TermRule />
          </View>
        )}
      </If>
      <If when={!props.prompt.proposal && props.prompt.shellLines.length > 0}>
        <TermText bold>{props.prompt.shellLines.join('\n')}</TermText>
        <TermRule />
      </If>
      <If when={props.prompt.planLines.length > 0}>
        <TermText>{props.prompt.planLines.join('\n')}</TermText>
        <TermRule />
      </If>
      <If when={!props.prompt.card && props.prompt.description}>
        {(text) => (
          <>
            <TermText tone="dim">{text()}</TermText>
            <TermBlank />
          </>
        )}
      </If>
      <If when={props.prompt.agentCreate}>{(agent) => <AgentCreateBody agent={agent()} />}</If>
      <If when={props.prompt.agentUpdate}>{(update) => <AgentUpdateBody update={update()} />}</If>
      <If when={props.prompt.decisionReason}>{(text) => <TermText tone="faint">{text()}</TermText>}</If>
      <If when={props.prompt.question}>{(text) => <TermText>{text()}</TermText>}</If>
      <Each of={props.prompt.choices} key="index">
        {(choice, index) => (
          <>
            <TermRow
              index={index()}
              label={choice().label}
              tone={choice().danger ? 'red' : 'fg'}
              chosen={choice().key === 'deny' && denying()}
              disabled={choice().key === 'allow' && !!props.prompt.proposal && !command().trim()}
              onPress={() => choose(choice().key)}
              testID={`prompt-${choice().key}`}
            />
            <If when={choice().key === 'deny' && denying()}>
              <TermInput
                value={reason()}
                onChange={reason.set}
                placeholder={props.prompt.denyPlaceholder}
                onSubmit={() => deny(false)}
                testID="prompt-reason"
              />
            </If>
          </>
        )}
      </Each>
    </View>
  )
}

interface QuestionsProps {
  handle: number
  prompt?: Prompt
  packs?: ParkedQuestion[]
  select?: (id: string) => void
  answer?: typeof Core.answerQuestion
  draft?: ReturnType<typeof questionDraft>
  pack?: ParkedQuestion
  questions: Question[]
  open: boolean
  onOpenChange: (open: boolean) => void
}

function questionDraft(questions: Question[], error = signal('')) {
  return {
    answers: signal<Selection[]>(questions.map(() => EMPTY)),
    skipped: signal<boolean[]>(questions.map(() => false)),
    step: signal(0),
    saving: signal(false),
    error,
  }
}

function Questions(props: QuestionsProps) {
  const { answers, skipped, step, saving, error } = props.draft ?? questionDraft(props.questions)
  const count = () => props.questions.length
  const text = (index: number) => Answers.text(answers()[index] ?? EMPTY)
  const answered = (index: number) => skipped()[index] || text(index) !== ''
  const complete = () => props.questions.every((_, i) => answered(i))
  const update = (next: Selection, skip = false) => {
    answers.set(answers().map((s, i) => (i === step() ? next : s)))
    skipped.set(skipped().map((s, i) => (i === step() ? skip : s)))
  }
  const advance = () => step.set(Math.min(count(), step() + 1))
  const submit = async () => {
    if (saving()) {
      return
    }
    saving.set(true)
    error.set('')
    try {
      if (props.pack) {
        const answer = props.answer ?? Core.answerQuestion
        await answer(
          props.handle,
          props.pack.id,
          props.pack.updatedAt,
          answers().map((s, i) => ({ choices: s.labels, text: s.other, skipped: !!skipped()[i] })),
        )
      } else if (props.prompt) {
        Core.answer(props.handle, props.prompt.requestId, answers())
        props.onOpenChange(false)
      }
    } catch (reason) {
      error.set(reason instanceof Error ? reason.message : String(reason))
    } finally {
      saving.set(false)
    }
  }
  const dismiss = () => {
    if (props.prompt) {
      Core.dismissQuestion(props.handle, props.prompt.requestId)
    }
  }
  const label = (question: Question, index: number) =>
    `${skipped()[index] ? '↷' : answered(index) ? '▣' : '▢'} ${question.header || `Question ${index + 1}`}`
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.prompt?.heading ?? `Parked ${props.pack?.id}, ${step() < count() ? `${step() + 1} of ${count()}` : 'review'}`}
      terminal
      footer={
        <View class="flex-row items-center gap-1">
          <If when={props.prompt}>
            <TermChip label="Chat about this" dim disabled={saving()} onPress={dismiss} testID="prompt-chat" />
          </If>
          <If when={!!props.pack && step() < count()}>
            <TermChip
              dim
              label="Skip"
              onPress={() => {
                update(EMPTY, true)
                advance()
              }}
              testID="prompt-skip"
            />
          </If>
          <View class="flex-1" />
          <TermChip label="Back" disabled={step() === 0 || saving()} onPress={() => step.set(step() - 1)} testID="prompt-back" />
          <If
            when={step() < count()}
            else={
              <TermChip
                primary
                label={saving() ? 'Sending…' : complete() || props.pack ? 'Submit' : 'Submit anyway'}
                disabled={saving() || (!!props.pack && !complete())}
                onPress={() => void submit()}
                testID="prompt-submit"
              />
            }
          >
            <TermChip primary label="Next" disabled={!!props.pack && !answered(step())} onPress={advance} testID="prompt-next" />
          </If>
        </View>
      }
    >
      <If when={error()}>
        <TermText tone="red" class="px-4">
          {error()}
        </TermText>
      </If>
      <Scroll class="min-h-0 shrink" keyboardShouldPersistTaps="handled" testID="prompt">
        <View class="px-4 py-2">
          <If when={(props.packs?.length ?? 0) > 1}>
            <Scroll horizontal>
              <View class="flex-row">
                <Each of={props.packs ?? []} key={(p) => p.id}>
                  {(p) => <TermChip label={p().id} current={p().id === props.pack?.id} onPress={() => props.select?.(p().id)} />}
                </Each>
              </View>
            </Scroll>
          </If>
          <If when={props.pack?.context}>{(context) => <TermText tone="dim">{context()}</TermText>}</If>
          <Scroll horizontal>
            <View class="flex-row items-center">
              <TermText tone="faint">{'← '}</TermText>
              <Each of={props.questions} key="index">
                {(question, index) => (
                  <TermChip label={label(question(), index())} current={step() === index()} onPress={() => step.set(index())} />
                )}
              </Each>
              <TermChip label="✓ Review" current={step() === count()} onPress={() => step.set(count())} testID="prompt-review" />
              <TermText tone="faint">{' →'}</TermText>
            </View>
          </Scroll>
          <TermBlank />
          <If
            when={props.questions[step()]}
            else={
              <View>
                <TermText tone="bright" bold>
                  Review your answers
                </TermText>
                <TermBlank />
                <Each of={props.questions} key="index">
                  {(question, index) => (
                    <View>
                      <View class="flex-row">
                        <TermText tone="dim" class="w-[14px]">
                          ●
                        </TermText>
                        <TermText class="flex-1">{question().question}</TermText>
                      </View>
                      <View class="flex-row ps-[14px]">
                        <TermText tone="green" class="w-[14px]">
                          →
                        </TermText>
                        <TermText tone={answered(index()) ? 'green' : 'faint'} class="flex-1">
                          {skipped()[index()] ? 'Skipped' : text(index()) || 'not answered'}
                        </TermText>
                      </View>
                    </View>
                  )}
                </Each>
                <TermBlank />
                <TermText>
                  {complete() ? 'Ready to submit your answers?' : 'Some questions are unanswered.'}
                </TermText>
              </View>
            }
          >
            {(question) => {
              const selection = () => answers()[step()] ?? EMPTY
              const multiple = () => question().multiSelect
              const options = () => question().options.length
              return (
                <View>
                  <TermText tone="bright" bold>
                    {question().question}
                  </TermText>
                  <TermBlank />
                  <Each of={question().options} key="index">
                    {(option, row) => {
                      const picked = () => selection().labels.includes(option().label)
                      return (
                        <View>
                          <TermRow
                            index={row()}
                            label={option().label}
                            description={option().description}
                            chosen={!multiple() && picked()}
                            marker={multiple() ? (picked() ? '[✓] ' : '[ ] ') : undefined}
                            markerTone={picked() ? 'green' : 'faint'}
                            onPress={() => {
                              const current = selection()
                              const name = option().label
                              if (props.pack) {
                                const labels = picked()
                                  ? current.labels.filter((l) => l !== name)
                                  : multiple()
                                    ? [...current.labels, name]
                                    : [name]
                                update({ ...current, labels })
                                return
                              }
                              update(Answers.toggle(current, name, multiple()))
                              if (!multiple()) {
                                advance()
                              }
                            }}
                          />
                          <If when={picked() && option().preview}>
                            {(preview) => (
                              <View class="my-0.5 ms-[36px] rounded-(--radius-sm) border border-term-faint px-1.5 py-1.5">
                                <TermText tone="dim">{preview()}</TermText>
                              </View>
                            )}
                          </If>
                        </View>
                      )
                    }}
                  </Each>
                  <If
                    when={!props.pack}
                    else={
                      <TermInput
                        value={selection().other}
                        onChange={(other) => update({ ...selection(), other, otherActive: true })}
                        placeholder="Type an answer or add a note"
                        testID="prompt-note"
                      />
                    }
                  >
                    <TermRow
                      index={options()}
                      label="Other…"
                      testID="prompt-other"
                      marker={selection().otherActive ? '[✓] ' : '[ ] '}
                      markerTone={selection().otherActive ? 'green' : 'faint'}
                      onPress={() => update(Answers.toggleOther(selection(), multiple()))}
                    />
                    <If when={selection().otherActive}>
                      <TermInput
                        value={selection().other}
                        onChange={(other) => update({ ...selection(), other })}
                        placeholder="Type your own answer"
                        testID="prompt-text"
                        onSubmit={advance}
                      />
                    </If>
                  </If>
                </View>
              )
            }}
          </If>
        </View>
      </Scroll>
    </Sheet>
  )
}

function QuestionButton(props: { count: number; onPress: () => void; testID: string }) {
  return (
    <TermChip
      question
      label={`? ${props.count} ${props.count === 1 ? 'question' : 'questions'}`}
      onPress={props.onPress}
      testID={props.testID}
    />
  )
}

export function ParkedQuestions(props: {
  handle: number
  packs: ParkedQuestion[]
  blocked?: boolean
  answer?: typeof Core.answerQuestion
}) {
  const open = signal(false)
  const selected = signal('')
  const current = () => props.packs.find((pack) => pack.id === selected()) ?? props.packs[0]
  return (
    <View class={platform.os === 'ios' ? '' : 'flex-row flex-wrap gap-2 px-3'}>
      <If when={!props.blocked}>
        <If
          when={platform.os === 'ios'}
          else={
            <Button
              class="rounded-full bg-term-yellow/20"
              label={`? ${props.packs.length}`}
              size="sm"
              onPress={() => open.set(true)}
              testID="parked-open"
            />
          }
        >
          <QuestionButton count={props.packs.length} onPress={() => open.set(true)} testID="parked-open" />
        </If>
      </If>
      <Each of={props.packs} key={(pack) => pack.id}>
        {(pack) => {
          const failure = signal('')
          return (
            <Each of={[pack()]} key={(version) => version.updatedAt}>
              {(version) => {
                const draft = questionDraft(version().items, failure)
                return (
                  <If when={!props.blocked && current()?.id === version().id}>
                    <Questions
                      handle={props.handle}
                      pack={version()}
                      questions={version().items}
                      open={open()}
                      onOpenChange={open.set}
                      packs={props.packs}
                      draft={draft}
                      answer={props.answer}
                      select={selected.set}
                    />
                  </If>
                )
              }}
            </Each>
          )
        }}
      </Each>
    </View>
  )
}

export function PromptCard(props: { handle: number; prompt: Prompt; questionCount?: number }) {
  const open = signal(true)
  return (
    <If
      when={props.prompt.kind === 'question'}
      else={
        <Scroll class="max-h-[60%] shrink-0 bg-background" keyboardShouldPersistTaps="handled" testID="prompt">
          <View class="border-y border-term-yellow bg-term-yellow/10 px-3 py-2">
            <Header prompt={props.prompt} />
            <TermBlank />
            <Decision handle={props.handle} prompt={props.prompt} />
          </View>
        </Scroll>
      }
    >
      <View class={platform.os === 'ios' ? '' : 'px-3'}>
        <If when={platform.os === 'ios'} else={<Button label={props.prompt.heading} onPress={() => open.set(true)} testID="prompt-open" />}>
          <QuestionButton count={props.questionCount || 1} onPress={() => open.set(true)} testID="prompt-open" />
        </If>
        <Questions handle={props.handle} prompt={props.prompt} questions={props.prompt.questions} open={open()} onOpenChange={open.set} />
      </View>
    </If>
  )
}
