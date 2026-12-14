# Native core snapshots

What `crates/core/src/snapshot.rs` hands a native renderer, through `crates/ffi` (UniFFI, lib
`wdffi`). Commands, effects and state go through UniFFI records; everything a renderer draws is
one of these byte buffers, so a redraw costs one crossing.

Little-endian. Every buffer opens with `u8 version` (currently **5**, `snapshot_version()`); a
reader that sees another version refuses the buffer. What 5 added over 4 is in § Version 5 below. `str16` / `str32` are a `u16` / `u32` byte
length and UTF-8 bytes (`str16` is cut at a character boundary).

## Transcript layout (`transcript_layout`, `frame_layout`)

```
u8 version
u32 rowCount
rowCount x { str16 key, f32 height, u8 flags (1 gapAbove, 2 prompt, 4 recap) }
i32 revealRow (-1: none), u64 revealNonce
```

`height` already includes the gap line above a row. Keys are stable across updates: diff the list
by key.

## Transcript lines (`transcript_lines`, `frame_lines`, `prompt_plan_lines`)

```
u8 version
u32 startRow, u32 rowCount
rowCount x { u32 lineCount, lineCount x line }
line = u8 tone, u8 gutterTone, u8 band, u8 flags,
       u16 indent, u16 columns, str16 gutter, str32 text,
       u16 runCount, runCount x { u32 byteStart, u32 byteLen, u8 intent },
       [f64 elapsedSince]                       if flags & 0x80
       [str16 toolUseId, i64 sourceSeq, i64 partIndex,
        str16 mediaType, i64 bytes, u16 lines,
        str16 name, str16 placeholder,
        str16 hostPath]                         if flags & 0x40
       u8 role, u8 mark, u16 hue, str16 face,
       u16 inkCount, inkCount x { u32 byteStart, u32 byteLen, u8 kind, u16 value,
                                  [str16 face]  if kind == 3 }
```

An image line opens a box `lines` tall (the following lines are blank); fetch its bytes at
`result_image_path(sessionId, sourceSeq, toolUseId, partIndex)` under the API base. `name` titles the
viewer, `placeholder` (`image · 12 KB`) fills the box until the bytes land, `image_unavailable()` after a failure.
A non-empty `hostPath` is a codex picture named by its path on the host (`CodexImageGeneration`,
`CodexImageView`): fetch `Session.host_image_path(sessionId, hostPath)` instead, a produced file when the
session announced one and `/fs/read` otherwise; `host_image_base64(body, hostPath)` reads the latter's answer.

`prompt_plan_lines` is the same shape with one row at 0: a plan prompt's markdown, planned at the session's metrics.

Flags: 1 bold, 2 italic, 4 nested, 8 pulsing, 16 inOpen, 32 pressable, 64 image, 128 elapsed.
Tone and band index `tone_names()` / `band_names()` (the `planner::Tone` / `planner::Band`
declaration order); key a palette on those names. Run `intent` is a bit set from
`markdown.rs`: 1 em, 2 strong, 4 code, 32 strike. A pressable line is
answered with `press_line(row, line)` (`frame_press_line` in a frame): the core re-plans the row to
recover the press, so no press value ever crosses the boundary.

`transcript_frame(start, end)` is a layout buffer immediately followed by a lines buffer.

### The line tail (version 5)

Everything after the image block. A renderer that reads the tail and ignores it still draws a correct
transcript in the old look: `gutter` keeps its glyph, `tone` and `runs` keep their meaning.

- `role`: 0 body, 1 heading, 2 footer. A **heading** is the name line that opens a speaker's turn ("Mythos-Design",
  "You", "Neon to Mythos-Design"); a **footer** closes a row ("Approved by Tobias · Bash(ls)"). Both are ordinary
  planned lines: they are in the row's `lineCount` and its `height`, so no renderer measures them.
- `mark`: the drawn mark that stands where the `gutter` glyph does, an index into `mark_names()` (0 `none`, then the
  `RowMarkName` order of `packages/ui/src/components/terminal/row-mark.tsx`: `prompt`, `brief`, `thinking`,
  `thinking-live`, `text`, `tool-waiting`, `tool-running`, `tool-done`, `tool-failed`, `result`, `shell`, `peer-in`,
  `peer-out`, `notice`, `fold`, `fold-pending`, `file`, `todo-pending`, `todo-in_progress`, `todo-completed`). The art
  is that file's 12 unit paths, centred in the line's gutter box (`columns` cells wide). Three marks move:
  `thinking-live` and `fold-pending` breathe, `tool-running` runs a dash round the diamond; none under reduced motion.
  A line with a mark still carries the classic glyph in `gutter`, and `pulsing` still says the row is live.
  The three `todo-*` marks are the exception to the place: they stand over the first cell of `text`, where the classic
  box glyph is, and such a line's `gutter` glyph (`⎿` on the first todo) is drawn as the `result` mark.
- `hue`: the identity this line belongs to, 0 to 359, `0xFFFF` for none. On a `user` band it tints the band (a
  person's prompt wears their colour). The pinned copy of a prompt is its first `body` line alone, band and hue
  kept, never the heading:
  it pins once that line's top is above the top edge, so a name line is never covered by its own copy, and the next
  prompt pushes it out with its first line (heading included). A jump to a prompt lands on its first line, past the
  row's blank line above, where no earlier prompt is pinned; a jump pins to the bottom only when it lands exactly there.
- `face`: a face key, empty for none. Set on a heading that opens a turn: draw that speaker's face in the gutter box,
  centred on the line. A heading without one (the same speaker carrying on after a peer send) draws the name only.
- ink runs colour parts of `text`, over the same UTF-8 byte offsets as `runs`, never overlapping each other:
  kind 1 `tone` (`value` indexes `tone_names()`), kind 2 `hue` (`value` is the hue), kind 3 `face` (`value` is the hue,
  and a mini face of the trailing key is drawn inline before the run, which is that speaker's name). The planner
  reserves the face's room as **two spaces in `text`** directly before a kind 3 run: they count in the wrap, they are
  outside the run, and the face is drawn over those two cells. A kind 3 run never starts a wrapped line without them.

A hue is a colour only together with the theme: `vm::face::identity_color(hue, theme, role)` answers ARGB for the
roles `Name`, `Band` and `FaceWash`, from the oklch sets in `packages/ui/src/styles/terminal.css` § Experience. A
person tile's edge is the `Name` colour at 60%.

A face key is opaque to a renderer: `self` (the session's own agent), `session:<id>` or `agent:<name>` (a peer
agent), `person:<authorKey>` (a person, `person:` alone for the reader with no name). The host answers a key with an
agent's face drawing or a person's tile (an initial on the hue, later a picture); that call lands with the speaker
lane itself.

**The rail is cells, not points.** With the speaker lane on, the planner widens a top-level line's gutter to the rail
(`columns` = the rail's cells, 4 by default) and steps nested lines from the text column, as the web's rail does. So
the geometry rule is the version 4 one, unchanged: the gutter box starts at `indent` cells and is `columns` cells wide,
the text follows it. Faces and marks centre in that box. `indent` and `columns` arrive with the rail already in them,
so a renderer adds nothing for it. The `nested` flag is untouched too: it still adds its two cells on top of `indent`,
exactly as in version 4.

**Turning it on.** `Session::set_speaker_lane(Some(agents))` plans the main transcript in the lane (`None` turns it
off; sub-agent frames never have one). `agents` are the peer agents it can name (`CastAgent { session_id, name, hue }`,
the hue `agent_hue` of the listed session); the session's own agent and the reader come from the attach frame. A peer
in the list is keyed `session:<id>`, any other `agent:<name>` with a hue from its name. Marks need no switch.

What the lane plans, checked by the `*.cast.lines.jsonl` goldens:

- A **heading** has an empty gutter and the line tone `dim`; names are strong runs with a `hue` ink, and the addressee
  of "X to  Y" a `face` ink. A peer send is its own "Self to  Target" heading with the message below in `fg`.
- A **footer** carries its seal as the gutter glyph (`✓` green, `✕` red, no mark), drawn centred in the gutter box
  like a mark: "Approved by  Name · Tool(subject)",
  the verb strong in the line tone, " by" `dim`, the name a `face` ink, the rest `faint`.
- A wrapped `face` ink arrives as a `hue` ink wherever its two cells are not before it on the same line.
- The recap row moves its `※` into the gutter with the `fold` mark.

### Version 5 over version 4

Additive: no field moved or changed meaning.

- Layout and shell grid: the version byte only.
- Lines (`transcript_lines`, `frame_lines`, `prompt_plan_lines`, the pinned prompt): each line gains the tail above,
  after the optional image block. The smallest tail is 8 bytes (`role` 0, `mark` 0, `hue` 0xFFFF, empty `face`, no ink).
- New accessor `mark_names()` beside `tone_names()` and `band_names()`.
- Reactions under a row are not in 5; they will be a later version with their own line role.

## Shell grid (`shell_grid`)

```
u8 version
u64 revision
u16 cols, u16 rows, u32 totalLines (scrollback + screen)
u16 cursorRow, u16 cursorCol
u8 flags (1 cursorVisible, 2 altScreen, 4 canType, 8 running, 16 ended)
str16 title, str16 statusText
u32 startLine, u32 lineCount
lineCount x { u16 runCount, runCount x { u32 fg, u32 bg, u8 style, u16 columns, str32 text } }
```

`startLine` counts from the oldest scrollback line; the live screen is the last `rows` lines.
Colors arrive resolved (version 2): `0` the slot's default (the theme foreground for `fg`, no fill
for `bg`), `0x01000000` the theme foreground, `0x03000000` the theme background, `0x02000000 | rgb`.
The core maps the 256-colour palette to RGB and applies inverse (an unset colour swaps in the theme's
own), so a renderer maps four words onto its palette and never reads the style for colour. Style bits:
1 bold, 2 dim, 4 italic, 8 underline, 16 inverse (already applied), 32 strikethrough, 64 hidden.
`columns` is the run's width in cells: a wide character is one run character in two columns, so a
renderer advances by `columns`, never by the text's length.

## Calling pattern

One `Session` per open session, driven from one thread. Every mutating call returns the effects
it caused (`take_effects` exists for completeness). Batch frames that arrive together with
`received_batch` (newline-separated): one UniFFI call costs 8 to 20 us on the emulator, so an
attach replay of 50k frames must not cross once per frame. Redraw on `Changed`.
