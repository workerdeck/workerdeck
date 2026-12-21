import { mount, signal } from 'nsh'
import { Window } from 'nsh/desktop'
import { PromptBar } from '../src/pages/Session'
import { Button } from '../src/ui'

mount(() => {
  const blocking = signal(true)
  const items = [{ header: 'Order', question: 'What comes first?', options: [{ label: 'Prompts' }, { label: 'Images' }], multiSelect: false }]
  const questions = [{ id: 'q1', updatedAt: 42, context: 'Parked question', items }]
  const prompt = {
    requestId: 'ask',
    kind: 'question',
    heading: 'Blocking question',
    waiting: 1,
    shellLines: [],
    planLines: [],
    question: '',
    choices: [],
    denyPlaceholder: '',
    questions: items,
  }
  const live = { name: 'Agent', state: 'attention', text: 'Asking a question', hue: 120, questionCount: 2 }
  return (
    <Window id="main">
      <Button label="Clear blocking question" onPress={() => blocking.set(false)} testID="clear-blocking" />
      <PromptBar handle={1} hostId="test" view={{ questions, prompt: blocking() ? prompt : null, live: blocking() ? live : null }} />
    </Window>
  )
})
