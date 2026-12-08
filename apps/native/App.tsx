import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Core } from "wd-core";

function App() {
  return (
    <View class="flex-1 items-center justify-center gap-4 bg-background">
      <Text class="text-foreground">WorkerDeck</Text>
      <Text class="text-muted-foreground">Protocol {Core.protocolVersion()}</Text>
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
