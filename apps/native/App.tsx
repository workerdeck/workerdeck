import { mount, View } from 'nsh'
import { NavStack } from 'nsh/base'
import { Window } from 'nsh/desktop'
import { nav, type Route } from './src/nav'
import { Gallery } from './src/pages/Gallery'
import { Gateway } from './src/pages/Gateway'
import { Gateways } from './src/pages/Gateways'
import { NewAgent } from './src/pages/NewAgent'
import { NewProject } from './src/pages/NewProject'
import { Scan } from './src/pages/Scan'
import { Session } from './src/pages/Session'
import { Sessions } from './src/pages/Sessions'

function screen(route: Route) {
  switch (route.name) {
    case 'sessions': {
      return <Sessions />
    }
    case 'gateways': {
      return <Gateways />
    }
    case 'gateway': {
      return <Gateway id={route.id} />
    }
    case 'scan': {
      return <Scan id={route.id} />
    }
    case 'session': {
      return <Session hostId={route.hostId} sessionId={route.sessionId} title={route.title} />
    }
    case 'gallery': {
      return <Gallery />
    }
    case 'new-project': {
      return <NewProject />
    }
    case 'new-agent': {
      return <NewAgent hostId={route.hostId} cwd={route.cwd} project={route.project} />
    }
  }
}

mount(() => (
  <Window id="main">
    <View class="flex-1 bg-background">
      <NavStack state={nav} class="flex-1">
        {screen}
      </NavStack>
    </View>
  </Window>
))
