import { open, test } from "nsh/test";

test("the app links the Rust core", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("WorkerDeck");
  await app.waitFor("Protocol 2");
});
