import { signal, Text, View } from 'nsh'
import { Session as Core, type Goal, type GoalCaps } from 'wd-core'
import { Button, Field, Sheet } from '../ui'

// The Set goal sheet: the goal's text and, when the engine takes one, a token budget. A replaced goal opens prefilled.
export function GoalSheet(props: { open: boolean; onClose: () => void; handle: number; caps: GoalCaps; replacing: Goal | null }) {
  const text = signal(props.replacing?.text ?? '')
  const budget = signal(props.replacing?.tokenBudget != null ? String(props.replacing.tokenBudget) : '')
  const refusal = signal<string | null>(null)
  const saving = signal(false)
  const save = async () => {
    saving.set(true)
    try {
      await Core.setGoal(props.handle, text(), budget())
      props.onClose()
    } catch (error) {
      refusal.set(error instanceof Error ? error.message : String(error))
    } finally {
      saving.set(false)
    }
  }
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={props.replacing ? 'Replace goal' : 'Set goal'}
      detents={['large']}
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={props.onClose} />
          <Button
            label={props.replacing ? 'Replace' : 'Set goal'}
            loading={saving()}
            disabled={!text().trim()}
            onPress={() => void save()}
            testID="goal-save"
          />
        </>
      }
    >
      <View class="gap-4 px-4 pb-6 pt-3">
        <Field
          label="Goal"
          value={text()}
          onChange={(value) => {
            refusal.set(null)
            text.set(value)
          }}
          placeholder="When is the work done? e.g. all tests in packages/core pass"
          multiline
          error={refusal()}
          testID="goal-text"
        />
        <Text class="text-sm text-muted-foreground">
          {props.caps.budget
            ? 'The agent keeps working, turn after turn, until the goal is met. The engine stops at the token budget.'
            : 'The agent keeps working, turn after turn, until the goal is met. Each turn ends with a check against it.'}
        </Text>
        <If when={props.caps.budget}>
          <Field
            label="Token budget"
            value={budget()}
            onChange={(value) => {
              refusal.set(null)
              budget.set(value.replace(/\D/g, ''))
            }}
            placeholder="No budget"
            keyboardType="decimal-pad"
            testID="goal-budget"
          />
        </If>
      </View>
    </Sheet>
  )
}
