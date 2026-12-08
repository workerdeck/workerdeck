# WorkerDeck native app

The iOS and Android app, built with [Native Shell](https://nsh.dev) (nsh 0.8.0, pinned: the CLI and the `nsh-*`
crates move in lockstep). It replaces `apps/ios` and `apps/android` screen by screen. Outside pnpm and turbo, like
Android.

- `App.tsx` and `src/`: the screens, in TSX (hot reload).
- `ext/wd-core`: the app's Rust, an nshm crate over `crates/core` (`wd-native`), imported as `wd-core`.
- The transcript is drawn by today's native renderers, wrapped as nsh native components.

```sh
nsh check     # cargo check of ext/wd-core, then tsc
nsh test      # cargo test, then *.test.tsx headless
nsh run       # macOS window with hot reload; --target ios | android
```

Develop against a private test gateway, never the everyday one.
