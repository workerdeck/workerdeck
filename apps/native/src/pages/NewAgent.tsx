import { cleanup, Scroll, signal, Text, View } from 'nsh'
import { Sessions, type AgentForm, type PickerRow } from 'wd-core'
import { nav } from '../nav'
import { Banner, Button, Field, Page, Select, Spinner, type SelectOption } from '../ui'

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// A picker row's `null` (the default) as a select value and back.
const DEFAULT = ''
function options(rows: PickerRow[]): SelectOption[] {
  return rows.map((row) => ({ value: row.value ?? DEFAULT, title: row.title }))
}
function chosen(rows: PickerRow[]): string | null {
  const row = rows.find((r) => r.selected)
  return row ? (row.value ?? DEFAULT) : null
}

// New agent in a project, from its heading: a name, then the profile, model, effort and mode the core's create form
// allows for it, and an optional first message.
export function NewAgent(props: { hostId: string; cwd: string; project: string }) {
  const form = signal<AgentForm | null>(null)
  const failure = signal<string | null>(null)
  const busy = signal(false)
  void Sessions.agentForm(props.hostId, props.cwd).then(form.set, (error: unknown) => failure.set(message(error)))
  cleanup(() => {
    const open = form()
    if (open && !busy()) {
      Sessions.agentFormClose(open.id)
    }
  })
  const set = (field: string, value: string | null) => {
    const open = form()
    if (!open) {
      return
    }
    try {
      form.set(Sessions.agentFormSet(open.id, field, value))
      failure.set(null)
    } catch (error) {
      failure.set(message(error))
    }
  }
  const create = async () => {
    const open = form()
    if (!open) {
      return
    }
    busy.set(true)
    try {
      await Sessions.createAgent(open.id)
      nav.pop()
    } catch (error) {
      failure.set(`Could not create the agent: ${message(error)}`)
      busy.set(false)
    }
  }
  return (
    <Page title="New agent" onBack={() => nav.pop()}>
      <If
        when={form()}
        else={
          <View class="flex-1 items-center justify-center bg-background">
            <If when={failure()} else={<Spinner size="lg" />}>
              {(text) => <Banner tone="danger" title="Could not open the form" description={text()} />}
            </If>
          </View>
        }
      >
        {(f) => (
          <Scroll
            class="flex-1 bg-background"
            contentClass="gap-6 p-4 pb-[env(safe-area-inset-bottom)]"
            keyboardShouldPersistTaps="handled"
          >
            <Text class="text-sm text-muted-foreground">In {props.project}</Text>
            <If when={failure()}>{(text) => <Banner tone="danger" title="That didn't work" description={text()} />}</If>
            <View class="gap-4">
              <Field
                label="Name"
                value={f().name}
                onChange={(value) => set('name', value)}
                placeholder="Reviewer"
                returnKeyType="next"
                testID="agent-name"
              />
              <If when={f().showsProfilePicker}>
                <Select
                  label="Profile"
                  value={f().profile ?? null}
                  options={f().profiles.map((p) => ({ value: p.name, title: `${p.name} (${p.engine})`, disabled: p.unavailable }))}
                  onChange={(value) => set('profile', value)}
                  testID="agent-profile"
                />
              </If>
              <If when={f().pickers.models.length + f().pickers.moreModels.length > 0}>
                <Select
                  label="Model"
                  value={chosen([...f().pickers.models, ...f().pickers.moreModels])}
                  options={options([...f().pickers.models, ...f().pickers.moreModels])}
                  onChange={(value) => set('model', value || null)}
                  testID="agent-model"
                />
              </If>
              <If when={f().pickers.efforts.length > 0}>
                <Select
                  label="Effort"
                  value={chosen(f().pickers.efforts)}
                  options={options(f().pickers.efforts)}
                  onChange={(value) => set('effort', value || null)}
                  testID="agent-effort"
                />
              </If>
              <Select
                label="Mode"
                value={f().pickers.modes.find((m) => m.selected)?.mode ?? null}
                options={f().pickers.modes.map((m) => ({ value: m.mode, title: m.title, disabled: m.disabled }))}
                onChange={(value) => set('mode', value)}
                testID="agent-mode"
              />
              <Field
                label="First message"
                value={f().prompt}
                onChange={(value) => set('prompt', value)}
                help="Optional. The agent starts on it right away."
                multiline
                testID="agent-prompt"
              />
            </View>
            <Button
              label="Create agent"
              variant="primary"
              size="lg"
              loading={busy()}
              disabled={!f().canSubmit}
              onPress={() => void create()}
              testID="agent-create"
            />
          </Scroll>
        )}
      </If>
    </Page>
  )
}
