import { mount } from 'nsh'
import { Window } from 'nsh/desktop'
import { ParkedQuestions } from '../src/pages/Prompt'

mount(() => {
  const items = [{ header: 'Order', question: 'What comes first?', options: [{ label: 'Prompts' }, { label: 'Images' }], multiSelect: false }]
  const packs = ['q1', 'q2'].map((id) => ({ id, updatedAt: 42, context: 'Pack ' + id, items }))
  return (
    <Window id="main">
      <ParkedQuestions
        handle={1}
        packs={packs}
        answer={() => new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Review the edited question')), 1000))}
      />
    </Window>
  )
})
