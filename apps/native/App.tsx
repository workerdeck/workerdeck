import { mount, View } from 'nsh'
import { NavStack } from 'nsh/base'
import { Window } from 'nsh/desktop'
import { nav } from './src/nav'
import { Gallery } from './src/pages/Gallery'

mount(() => (
  <Window id="main">
    <View class="flex-1 bg-background">
      <NavStack state={nav} class="flex-1">
        {() => <Gallery />}
      </NavStack>
    </View>
  </Window>
))
