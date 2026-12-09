import { Scroll, signal, View } from 'nsh'
import { Answers, Session as Core, type Prompt, type Question, type Selection } from 'wd-core'
import { TermBlank, TermChip, TermInput, TermRow, TermRule, TermText } from '../ui'

const EMPTY: Selection = { labels: [], other: '', otherActive: false }

function Header(props: { prompt: Prompt }) {
  return (
    <View>
      <View class="flex-row items-baseline gap-2">
        <TermText tone="blue" bold class="flex-1">
          {props.prompt.heading}
        </TermText>
        <If when={props.prompt.waiting > 1}>
          <TermText tone="faint">{`+${props.prompt.waiting - 1} waiting`}</TermText>
        </If>
      </View>
      <If when={props.prompt.subject}>{(subject) => <TermText tone="dim">{subject()}</TermText>}</If>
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
      <If when={props.prompt.description}>
        {(text) => (
          <>
            <TermText tone="dim">{text()}</TermText>
            <TermBlank />
          </>
        )}
      </If>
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

// A question prompt, as the web's `TerminalQuestionPrompt`: a tab per question and a Submit tab, numbered options
// (`[✓]` for a multi-select), Other with a typed answer, then a review of every answer before they go.
function Questions(props: { handle: number; prompt: Prompt }) {
  const answers = signal<Selection[]>(props.prompt.questions.map(() => EMPTY))
  const step = signal(0)
  const count = () => props.prompt.questions.length
  const id = () => props.prompt.requestId
  const text = (index: number) => Answers.text(answers()[index] ?? EMPTY)
  const answered = (index: number) => text(index) !== ''
  const update = (next: Selection) => answers.set(answers().map((s, i) => (i === step() ? next : s)))
  const advance = () => step.set(Math.min(count(), step() + 1))
  const submit = () => Core.answer(props.handle, id(), answers())
  const dismiss = () => Core.dismissQuestion(props.handle, id())
  const label = (question: Question, index: number) =>
    `${answered(index) ? '▣' : '▢'} ${question.header || `Question ${index + 1}`}`
  return (
    <View>
      <Scroll horizontal>
        <View class="flex-row items-center">
          <TermText tone="faint">{'← '}</TermText>
          <Each of={props.prompt.questions} key="index">
            {(question, index) => (
              <TermChip label={label(question(), index())} current={step() === index()} onPress={() => step.set(index())} />
            )}
          </Each>
          <TermChip label="✓ Submit" current={step() === count()} onPress={() => step.set(count())} testID="prompt-review" />
          <TermText tone="faint">{' →'}</TermText>
        </View>
      </Scroll>
      <TermBlank />
      <If
        when={props.prompt.questions[step()]}
        else={
          <View>
            <TermText tone="bright" bold>
              Review your answers
            </TermText>
            <TermBlank />
            <Each of={props.prompt.questions} key="index">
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
                      {text(index()) || 'not answered'}
                    </TermText>
                  </View>
                </View>
              )}
            </Each>
            <TermBlank />
            <TermText>{props.prompt.questions.every((_, i) => answered(i)) ? 'Ready to submit your answers?' : 'Some questions are unanswered.'}</TermText>
            <TermRow
              index={0}
              label={props.prompt.questions.every((_, i) => answered(i)) ? 'Submit answers' : 'Submit anyway'}
              onPress={submit}
              testID="prompt-submit"
            />
            <TermRow index={1} label="Cancel" tone="red" onPress={dismiss} />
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
                          update(Answers.toggle(selection(), option().label, multiple()))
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
              <TermRow
                index={options()}
                label="Other…"
                marker={selection().otherActive ? '[✓] ' : '[ ] '}
                markerTone={selection().otherActive ? 'green' : 'faint'}
                onPress={() => update(Answers.toggleOther(selection(), multiple()))}
              />
              <If when={selection().otherActive}>
                <TermInput
                  value={selection().other}
                  onChange={(other) => update({ ...selection(), other })}
                  placeholder="Type your own answer"
                  onSubmit={advance}
                />
              </If>
              <If when={multiple()}>
                <TermRow index={options() + 1} label="Next" onPress={advance} testID="prompt-next" />
              </If>
              <TermRow index={options() + (multiple() ? 2 : 1)} label="Chat about this" onPress={dismiss} />
            </View>
          )
        }}
      </If>
    </View>
  )
}

// The approval or question the agent waits on, docked between the transcript and the composer in the transcript's
// own terminal style.
export function PromptCard(props: { handle: number; prompt: Prompt }) {
  return (
    <Scroll
      class="max-h-[60%] shrink-0 border-t border-border bg-background"
      contentClass="px-3 py-2"
      keyboardShouldPersistTaps="handled"
      testID="prompt"
    >
      <Header prompt={props.prompt} />
      <TermBlank />
      <If when={props.prompt.kind === 'question'} else={<Decision handle={props.handle} prompt={props.prompt} />}>
        <Questions handle={props.handle} prompt={props.prompt} />
      </If>
    </Scroll>
  )
}
