import { mount, signal, View } from 'nsh'
import { Window } from 'nsh/desktop'
import type { FreshAllows } from 'wd-core'
import { Button, Confetti } from '../src/ui'

mount(() => {
  const fresh = signal<FreshAllows | null>(null)
  let serial = 0
  const approve = (age: number) => fresh.set({ serial: ++serial, at: Date.now() - age, hues: [58] })
  return (
    <Window id="main">
      <View class="flex-1 justify-end">
        <View>
          <Confetti fresh={fresh()} />
          <Button label="Allow" onPress={() => approve(0)} />
          <Button label="Late" onPress={() => approve(3000)} />
          <Button label="Refresh" onPress={() => fresh.set({ ...fresh()! })} />
        </View>
      </View>
    </Window>
  )
})
