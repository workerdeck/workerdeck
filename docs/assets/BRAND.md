# WorkerDeck brand

## The mint fold

Use [icon.svg](icon.svg) at 24 px and above. The folded fox has no facial features,
frame or status indicator. The expressive agent avatars and the terminal spinner
are independent. Keep the same colours in both themes.

Draw closed polygons without strokes in a 32 by 32 viewBox. Paint the left ear
and its shadow, mirror that pair with `translate(32) scale(-1 1)`, then paint
the head and chin. The two favicons and the dashboard rail use the 16 px cut.

| Layer | Standard | 16 px |
| --- | --- | --- |
| Ear | 1 2 14 10 5 16 | 0 0 14 10 5 16 |
| Shade | 1 2 10 11 5 16 | 0 0 10 11 5 16 |
| Head | 0 20 6 10 16 7 26 10 32 20 16 32 | Same |
| Chin | 4 23 16 27 28 23 16 32 | 2 21.5 16 25 30 21.5 16 32 |

- Ear and head use mint `oklch(0.7 0.11 174)`, exported as `#43b599`.
- Overlay `#101923` at 32% opacity for the shade.
- Mix mint with 68% white in sRGB for the opaque chin, exported as `#c3e7de`.
- Product blue stays `#0078d4`. Dark hover and focus use `#3794ff`.

For the VS Code view mask in `apps/vscode/media/sidebar.svg`, use standard
geometry in `currentColor`. Paint the ear at 48% with 32% shade over it.
Cut the chin out of the opaque head using evenodd and paint it at 42%.

## Usage

- Keep `packages/web/public/favicon.svg` and `apps/docs/public/favicon.svg` identical.
  Match them in the small size of `packages/web/src/components/shell/BrandMark.tsx`.
- Pair the standard 24 px mark with WorkerDeck in `apps/docs/src/components/Header.astro`.
  Use Gabarito 750 at 22 px with -0.04em tracking and a 9 px gap.
  The font and its SIL Open Font License live in `apps/docs/src/fonts`.
- The banner badge uses the standard 30 px mark with uppercase monospace WORKERDECK.
  Use WorkerDeck in prose and lowercase only for literal identifiers.
- In `icon-loading.svg`, both ear shadows fade from 32% to 18% and back over
  2.1 seconds, then hold for 0.9 seconds. Reduced motion shows the standard mark.
  The animation reads best at 32 px and up.
- Reserve `claude-code.svg` for identifying Anthropic's service.

## Regenerating icon.png

Render the transparent project icon selected by `.workerdeck.json` and the extension
listing icon from the same source. Run from the repo root.

```sh
rsvg-convert -w 192 -h 192 docs/assets/icon.svg -o docs/assets/icon.png
rsvg-convert -w 256 -h 256 docs/assets/icon.svg -o apps/vscode/media/icon.png
```

## Regenerating banner.png

Capture `banner.html` at 1600 by 520 and 2x device scale in Shuttle after fonts
load. Save as `banner.png` and copy to `apps/docs/public/og.png`.

## Regenerating the README showcase cards

Use the same capture settings for the four client cards at 800 by 500 and
`card-server.html` at 1200 by 280. Save each beside its HTML source as PNG.
Check the client cards at 230 px wide in the README. Use the single-colour
mask in the VS Code card and the standard mint fold on the server card.

## Regenerating the product screenshot

`screenshot-web.png` is the one asset here that is **not** a drawing. It is a real session
captured from the running dashboard, and that is the whole point of it - the cards sell the
shape of the product, this sells that the product exists. Re-shoot it whenever the session
surface changes enough that the old frame misrepresents it.

The recipe, in order, because each step is there for a reason:

1. Run `pnpm dev:isolated` in a worktree and open its dashboard in Shuttle. Stop the isolated instance after capture.
2. Size the window to **1440×760**. Width is the usual laptop frame; the short height is
   deliberate - the transcript pane is flexible and the permission panel is pinned to the
   bottom, so a tall window puts a band of dead space between them.
3. Hide the file tree (the rail's own toggle). It is a real feature, but at README width its
   `node_modules` and dotfiles are the most legible thing in the frame, which is the wrong thing
   to draw the eye.
4. Start a session on a real repo with a prompt whose *answer* is short enough to read at a
   glance, then a follow-up that makes the agent propose a **file edit** - the diff plus the
   approve/deny prompt is the product's actual claim, and a shot without one is just a chat log.
5. Capture while the approval is pending, at 2× device scale. Then answer the prompt and revert
   whatever the agent changed; the shot is marketing, not a commit.

What has to be true of the frame before it ships: no other project's secrets in the session
list, a cost and usage line you are willing to publish, and a diff whose content is boring.

`apps/docs/public/screenshot-web.png` is **a copy of this file**, for the same reason `og.png`
is a copy of the banner: Astro serves `public/` verbatim and the asset lives outside the app.
Re-copy it whenever you re-shoot.

## Regenerating the native app icons

Use the standard mint fold in all six platform SVGs. The dark gradient runs
vertically from `#24252a` to `#09090b`, the light one from white to `#ececef`.
The 512 px previews show the masks. Keep the shipped artwork square.

### Apple

Centre the fold at 43/60 of the tile width. Use the dark gradient in
`app-icon-apple-master.svg` and a transparent ground in `app-icon-apple-layer.svg`.
Only the previews have 23% rounded corners. In nsh 0.9.0 the iOS config accepts
one image. It passes the opaque 1024 px master to actool as a universal icon.
The separate layer is a design source. Dark and tinted variants do not ship.

Run from the repo root with librsvg and ImageMagick.

```sh
rsvg-convert -w 1024 -h 1024 docs/assets/app-icon-apple-master.svg |
  magick png:- -alpha off PNG24:apps/native/icon.png
```

### Android

The circular previews show the middle 72 units of a 108-unit canvas.
Centre the 46-unit fold within the 66-unit safe circle. Export at 4x,
giving 184 px of artwork with 124 px clear on each side. Use the Apple
master's gradient alone for the background and the VS Code alpha mask
for the themed layer. Android supplies the tint.

```sh
for layer in foreground monochrome; do
  source=docs/assets/icon.svg
  if [ "$layer" = monochrome ]; then source=apps/vscode/media/sidebar.svg; fi
  sed 's/currentColor/#ffffff/g' "$source" | rsvg-convert -w 184 -h 184 |
    magick png:- -background none -gravity center -extent 432x432 "apps/native/icon-$layer.png"
done
sed '/<g transform/,$d' docs/assets/app-icon-apple-master.svg |
  { cat; echo '</svg>'; } | rsvg-convert -w 432 -h 432 |
  magick png:- -alpha off PNG24:apps/native/icon-background.png
```

Keep all three paths under `icon.android` in `apps/native/nsh.json`.
A single shared PNG would switch Android back to a 192 px legacy icon.
