import { mount, nativeComponent, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Core } from "wd-core";

const Probe = nativeComponent<{ text: string }, {}>("wd.probe", { props: ["text"] });

function App() {
  return (
    <View class="flex-1 items-center justify-center gap-4 bg-background">
      <Text class="text-foreground">WorkerDeck</Text>
      <Text class="text-fg-3">Protocol {Core.protocolVersion()}</Text>
      <Probe text="Drawn by Swift" style={{ width: 240, height: 44 }} />
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
