# Design

Cleat is calm water: a small, quiet thing at the edge of the screen that is still until it has something to say. The look is **Still water** ([D0093](decisions/D0093-still-water-in-the-app.md)), drawn from the brand page (https://cleat.kaitila.dev/brand/, [D0092](decisions/D0092-calm-landing-and-brand-page.md)): paper and ink, hairlines, four low colours with one meaning each, and one mark that moves.

This file has the rules; the decisions have the reasons. The values are in `src/web/base.css`, which holds the tokens, the type and the shared components. To see every shared piece at once, in light, in dark and on the notch: `bun test/web/gallery-ui.ts`.

## The rules
1. **Still unless something happens.** Nothing pulses, glows, shimmers or breathes. The only thing that moves for long is the living mark, and only while a session works and is in sight.
2. **Colour means something, or it isn't there.** Sand: it needs you. Rose: it didn't finish. Sea: it finished and you haven't seen it. Fjord: a link, or where the keyboard is. The rest is ink, paper and fog.
3. **Never by colour alone.** Each state has its own shape too.
4. **Lines and space, not boxes.** Things are set apart by a hairline and room. No cards in cards, no rows of chips, no bubbles.
5. **A sheet, not a chat.** A session shows what came of it first. How it got there is folded away, all of it one press down.
6. **Ask one thing, in full.** Where Allow can be pressed, the page shows everything the call will do, or says plainly what it isn't showing.
7. **Nothing moves under the hand.** What is pointed at, typed in or being read stays where it is.
8. **Plain words.** No small label over a title, no capitals for emphasis, no full stop after a title.

`test/web/design.test.ts` enforces what a test can: no raw colour, length, font size, border, radius, shadow, filter or duration outside `base.css`; no styles in the markup or set from a script; no glow, blur or frost; the contrasts below. A page's own stylesheet is layout only.

## Colour
| Token | Light | Dark | For |
|---|---|---|---|
| `--bg` | `#faf9f7` | `#15181a` | A sheet: the ground of every window and panel |
| `--paper` | `#f3f2ee` | `#0b0d0e` | What a sheet lies on |
| `--text` | `#121517` | `#d9dee0` | Text |
| `--muted` | `#5e676b` | `#868e92` | Everything said quietly: times, meta lines, hints. `--fog` is the same, as a mark's colour |
| `--faint` | `#6b7478` | `#7a8286` | A trail's steps |
| `--ink`, `--ink-text` | `#121517`, `#f3f2ee` | `#d9dee0`, `#0b0d0e` | The one filled ground (the primary button, a switch that is on, a tooltip) and the words on it |
| `--sand` | `#9a6229` | `#c8a27f` | Needs you |
| `--rose` | `#94524d` | `#bf938f` | Didn't finish |
| `--sea` | `#4f6f68` | `#9db2ac` | Finished, not yet seen |
| `--fjord` | `#2f5a60` | `#8fb0b6` | Links and focus |

- **Quiet grounds** are ink at a few per cent: `--sunken` and `--surface` (wells, an approval), `--hover`, `--selected`. A selected row with a sand line in it takes `--selected-ask`, as sand on `--selected` is too weak in light: the ground gives, not the colour.
- **The notch** is `--notch`, pure black in every theme, so that it and a Mac's own notch are one shape: at rest, at work and in a peek. **Opened**, all of it fades into `--island`, the theme's sheet, to its very top ([D0099](decisions/D0099-rest-of-still-water.md)).
- **Older names** still work with the new values: `--accent` is fjord, `--warn` sand, `--danger` rose, `--running` fog. Use the new ones. `--glass` and `--glass-float` are opaque sheets now.
- **Contrast.** Text, muted text and the four colours as text are at least 4.5:1 on the grounds they are used on, and the marks at least 3:1. `design.test.ts` measures the colour a reader sees, with translucent grounds laid over what is under them (`test/web/glass.ts`).
- **Text is never faded with opacity**, only with a quieter colour. What is switched off is the exception.

## Themes
The setting `theme` is `system`, `light` or `dark` ([D0018](decisions/D0018-themes-and-settings-page.md)). `src/web/theme.js` puts `data-theme="light"` or `"dark"` on `<html>`, and nothing for `system`, which leaves it to `prefers-color-scheme`. A page that follows the setting loads it first, as a plain script before its stylesheets.

One palette is designed per scheme, and base.css repeats it where it is needed: `:root`, `prefers-color-scheme: dark`, `:root[data-theme]`, and `.light` and `.dark`, which give one part of a page a scheme of its own. `test/web/theme.test.ts` and `test/web/dock.test.ts` fail when two copies differ. In the dock, the notch with its wings and the peek have `class="dark"`; everything it opens into, Settings and the chat too, follows the theme.

## Type
Geist for everything, Geist Mono for code and the snip's size. Both are served from `src/web/fonts`: the pages ask no other host for anything.

| Token | Size | For |
|---|---|---|
| `--text-xs` | 11px | Key hints, a timeline's hours |
| `--text-s` | 12px | Meta lines, times, captions, all code |
| `--text-m` | 13px | The interface and prose, line height 1.5 |
| `--text-l` | 16px | A session's title, what came of it, the pop-up's field |
| `--text-xl` | 24px | A page's own title and a first-run step's line |

- Two weights: `--regular` 400 and `--medium` 500. No bold, also in markdown.
- Sentence case everywhere. A caption (`.label`) is small and muted, never capitals, and never stands over a title.
- Times, counts and costs use tabular figures (`time`, `.num`).
- A line of reading is at most `--reading` (64 characters).

## Space and shape
- **Space**: `--space-1` to `--space-6` are 4, 8, 12, 16, 24 and 40px.
- **Hairlines**: every border is `--hairline`, 1px, or 0.5px where the screen has two device pixels to one. `--line` between things, `--line-strong` round controls.
- **Corners**: 6px key hints (`--radius-xs`), 8px rows and buttons (`--radius-s`), 10px inputs and an approval (`--radius-m`), 12px panels and windows (`--radius`), 22px the island (`--radius-island`). Full round (`--radius-pill`) is for dots and switches: a button is not a pill, but for the workspaces over the pop-up's field.
- **Shadow**: only for what floats (`--shadow` on the pop-up, a menu, the snip's box, a dialog): a hairline ring and one soft shadow. Nothing in a page has one, nor has the dock.
- **Heights**: 28px for buttons, inputs and rows (`--control`), 20px for small ones (`--control-s`). These are desktop windows used with a pointer and a keyboard, so controls are not touch sized.

## States
`src/web/states.js` is the one place that knows a session's state: its name, mark, line, order and group. No page works one out for itself.

| State | Said | Mark |
|---|---|---|
| Running | "Running", or the step: "Editing notch.ts" | A fog dot, or the living mark |
| Needs you | The question itself, else "Needs you" | A hollow sand ring |
| Finished | What came of it, then "3 files changed" once seen | A filled sea dot until you have seen it, then nothing |
| Didn't finish | "Didn’t finish: no display" | A rose pie, a quarter out |
| Stopped | "You stopped it 2m ago" | A fog ring, smaller and thinner than the sand one |

A mark is one `--dot` (7px) wide, so titles line up. It stands still, after one small arrival. When its state changes it morphs ([D0128](decisions/D0128-a-state-mark-morphs.md)): a dot drains to a ring, a ring fills, a dot opens its quarter, the colour turns; one that goes fades away as itself. The living Ledge hands over in the mark's middle: its dot glides there as it fades and the still shape grows.

## Words
- **Say what the person sees**: the notch, the app, Cleat, keys. Not the runner, the shell, the dock or a hotkey: those are the code's names.
- **Accounts are "signed in"**; "log in" is only for the computer.
- **A step is what is being done**: "Reading design.md", "Running the type check".
- **The sea stays in a few words.** "Tied up" is finished. While a turn works with no step to name, one of `WORKING_WORDS` ("Reading the tides…"), the same one for the whole turn. Nowhere else: never in a question, an error or a setting.
- **An error says what happened, then what to do**: "Cleat isn’t running. Start it in a terminal: cleat up". The details go to the log, or behind a fold.
- **A question names what runs** (`askText` in `src/web/ask.js`). In full where Allow is; in its short form ("Allow git push?") on a list line, the pill, a peek or a notification, never beside an Allow. What can't be named with certainty is "this command".
- **Apostrophes are curly** (’) in everything the pages show.

## Motion
Things arrive and are at rest. The springs are made by `src/web/motion.js` as `linear()` curves, and each is always used with its own duration (a move cut short excepted, below):

| Curve | Goes past its end | With | For |
|---|---|---|---|
| `--ease-gentle` | Under 1% | `--dur-gentle` 290ms | Something that slides or appears |
| `--ease-snappy` | Under 0.2% | `--dur-snappy` 190ms | An answer to a key or a click |
| `--ease-bouncy` | Under 1% (the name is older than the calm) | `--dur-bouncy` 530ms | Opening and arriving |
| `--ease-soft` | Under 1% | `--dur-soft` 350ms | Closing and settling |
| `--ease-drop` | Under 4% | `--dur-drop` 470ms | The island alone, which grows out of the notch like a droplet |

- **A task handed over** isn't a spring: the sheet draws together and is gone, on `--ease-let-go` over `--dur-let-go` (320ms).
- **Colour changes** take `--motion` (150ms). Fades take `--dur-fade` in and `--dur-out` out: opacity doesn't spring.
- **What is built fades evenly**: the island's contents, a view stepped to, a row that comes or goes, on `--ease-fade` over `--dur-fade-in` (220ms) and `--dur-fade-out` (160ms), so no frame of a fade takes more than a fifth of the way.
- **What changes in place crosses over** (`gone.js`): a row's line, the pill's words, a peek's line. The old words, a copy where they were, are mostly gone before the new ones fade in. Nothing blinks and two lines are never read over each other.
- **A state mark morphs** (`setMark` in `pieces.js`, D0128): one shape whose ring, pie and colour turn on the soft spring, never two marks and never none.
- **A list glides** (a FLIP, `glideFrom` in `gone.js`): rows that move go from where they are drawn to their new place, in the dock on the island's own `--ease-soft`. One already moving turns from where it is seen and at the speed it has there; nothing jumps back to start, or stops dead to start again from rest.
- **What is cut short keeps its momentum.** A move that takes over from one still under way (a row's glide sent somewhere else, the island's shape changing its mind) goes on at that one's speed: its own spring set off at that speed (`setOff` in `motion.js`, made at runtime, kept by speed) and with no delay. The tokens stay the springs let go at rest; only an interruption makes another curve.
- **A change of mind turns round.** The island's contents fade as transitions, not keyframes, so the pointer coming back while it closes turns the fade from where it is.
- **Travel is small**: `--rise` (6px) and `--pop` (0.98).
- **Move `transform` and `opacity` only** (or `translate` and `scale`, its parts, where two directions need timings of their own). A change of size is drawn from where it was with a transform (a FLIP), never animated as a size. The exceptions are the island's `clip-path`, and the height of the pop-up's row for the session a task goes on with, as a transform would pull the sheet's edge and shadow out of shape.
- **What follows the pointer follows it exactly**, with no easing.
- **A button changes colour and nothing else.** It doesn't lift, squash or spring.
- **Animate what just happened, not what was there.** A session's history is drawn at once.
- **Reduced motion**: nothing travels, grows or loops. A page that keeps a fade says so in its own rule.

To change a spring, edit it in `motion.js`, run `bun src/web/motion.js` and paste what it prints into base.css; `test/web/motion.test.ts` fails when the two differ.

## The mark
The logo is the Ledge ([D0044](decisions/D0044-the-ledge-logo.md)): a dot resting on a ledge, off to one side. It is in the text's colour, and in a Mac's menu bar a template image that macOS colours.

**The living mark** (`src/web/ledge.js`) is the same shape as a liquid. It has five moves:

| Move | When | How long |
|---|---|---|
| `dives` | A turn works | A slow cycle, more than two fifths of it at rest |
| `drop` | A task was handed over | Once |
| `buoy` | It needs you: the dot comes up as a sand ring | Once, then it stays a ring |
| `surface` | A result has come, in sea | Once |
| `calm` | Otherwise | Still |

It holds still off the screen and in a page that isn't shown. Under reduced motion each move is its resting picture.

- **No speed jumps.** The keyframes are made by `src/web/ledge-motion.js` from poses: between two poses a part follows the Hermite curve that leaves each pose with the speed it came in with, and each direction that needs its own timing is a property of its own (the dot's sideways move is on the `<g class="ledge-fly">` round it, so its hop arcs). The one jump is the drop's hit on the ledge. `bun src/web/ledge-motion.js` prints them for base.css and site/mark.css, and `test/web/ledge-motion.test.ts` fails when they differ or a speed jumps.
- **No cuts between moves.** A new move waits for the dot to rest (a dive's rest, or the end of a move made once); surface joins a dive under the ledge; leaving the Buoy, the ring fills and the dot rises back first (`rise`, `--dur-rise`). An unseen mark changes at once.
- **Crisp at every size.** The liquid edge is cut to about one device pixel at the size the mark is drawn, and the parts keep their own colours inside it. At rest the ledge's top is set on a whole device pixel.

**Tool icons** (`tool-icons.js`, [D0055](decisions/D0055-lively-working-indicator-and-tool-icons.md)) are line glyphs in the text's colour. Each makes its one small move when its step begins, then is still.

## Components
The styles are in base.css, with the markup in a comment over each. The scripts draw them with `pieces.js` unless another file is named.

- **Button**: a hairline round it. `.primary` is ink, one to a view at most. `.quiet` is words alone until pointed at. `.small` is 20px tall.
- **Input** (`.input`): a hairline box; focus is a fjord edge and a soft halo. **The answer field** (`.tell`) is words on a hairline, with no box.
- **Dropdown** (`.select`), **switch** (`.switch`), **segments** (`.segments`, a choice of a few words): real form controls, so the keyboard and a screen reader work them as they are.
- **Row** (`.row`): one line, 28px. **Entry** (`.entry`): a session in a list, its mark, title and time, and under them what it is doing or what came of it.
- **Afloat and sunk** ([D0100](decisions/D0100-calm-water.md)): a list of sessions shows what needs you, is at work, is new or is pinned. The rest is one quiet line (`.sunk`), "42 earlier sessions"; a press lists today's, and a second one the older. In the chat today's are there from the start. Nothing sinks while it is being read.
- **Calm water** (`.calm`, `calmWater` in `pieces.js`): the brand's still water in the text colour, a short title ("Nothing needs you") and at most one line. Where there is nothing to do, not where something is missing or broken.
- **What to say next** (`.next`, `next-steps.js`): what the agent offers, as the person's reply, a line each over an empty answer field. A press fills the field and never sends.
- **Continue** (`.go-on`, `go-on.js`): the one button of a session that was cut off, in the same place. It sends at once ([D0109](decisions/D0109-continue-what-was-cut-off.md)).
- **Sheet**: from the top, `.lead` (title and one meta line), `.asked` (what was asked, quiet), `.outcome` (what came of it, in reading size), `.fold` ("The 14 steps", with "Open PR #117" beside it when the outcome links to exactly one), and one place to answer. The class `.sheet` is something else: the overlay with the keys.
- **Trail** (`.trail`): while it works, the two steps before the one under way, under the working line's icon: each its tool's icon and one faint line, the newest first. The working line is what to look at. They fade by motion, not by tone: a step comes in on top and the oldest fades out where it was.
- **Approval** (`.ask`): the sand ring, the question, why, Deny and Allow, and under them all of what is being allowed. That part scrolls inside its limit, what is out of sight is counted ("61 lines, 45 below"), and the buttons stay in view. An agent's own questions take the same place, one at a time ([D0096](decisions/D0096-questions-one-at-a-time.md)): a click on an option goes on to the next, and only the last one has Answer. Options with previews have one block under them for the one pointed at ([D0105](decisions/D0105-previews-of-options.md)).
- **Tool call** (`.tool`): one quiet line until opened.
- **Well** (`.well`): code and output. **Markdown** (`.md`, `markdown.js`): compact, its headings hardly larger than the text; code and tables scroll inside themselves and never widen the page.
- **Key hint** (`kbd`): one to a key, and it looks like one: a raised ground, an edge heavier at its foot, the letter in Geist. Never bare text. Its meaning is in quiet text beside it. Every key a page names comes from `shortcuts.js` ([D0046](decisions/D0046-chat-hotkey-and-shortcuts-guide.md)).
- **Tooltip** (`.tip`): what the control does, then its key. Not on a text field that has the focus.
- **A plugin's rows, marks and timeline** ([plugins](plugins.md); `plugin-rows.js`, `plugin-marks.js`, `timeline.js`): the same parts as everything else. A plugin gives text, never its own look.

**Pressing Allow.** Allow, Deny and Answer go through one guard (`dock-press.js`): a press counts only on buttons that have stood still for 600 ms, and never as the second click of a double click that was meant for something else. A held Enter is one press. Any new place with an Allow uses the same guard.

## The surfaces
- **The notch** (`dock.html`). Black until it opens, then a sheet in the theme, hanging from the top edge, out of a Mac's own notch where there is one. At rest it is the notch itself, and nothing runs. At work it has a mark on one side and a few words on the other, as wide as the words need. A peek is one line; one that needs you stays until it is answered. Open, it is what is afloat, with what waits first, or calm water; a session's sheet is one step in, and Esc undoes one step at a time. The same shape grows into Settings, the first run and the chat: never a window of its own.
- **The chat** (`chat.html`). In the notch, under a strip with the living mark, the name, New task and the way back ([D0097](decisions/D0097-the-strip-is-cleats.md)). What is afloat beside one sheet, or beside calm water when no session is picked. On a narrow window, one or the other.
- **The pop-up** (`prompt.html`). One field on one line. The workspaces are pills over it, each with its key and the chosen one in ink, and the agent a word under it. When the task plainly goes on from a session, a row offers it, "↳ Continue <session>" (with "in <workspace>" for one of another workspace, D0133), and ⌘K takes it: never by itself. When it is plainly about another workspace, the same row offers "↳ Switch to <workspace>". Besides the words, the guess weighs the windows on screen, what a picture in the task shows and which session was at work just now (D0131). It lets go upwards, towards the notch, when the task has started and not before. Closing it doesn't lose what was typed.
- **The snip** (`snip.html`). The frozen screen, dimmed, with the selection cut clear. Its marks are white and neutral, the same in both themes (the `--snip-` tokens), and its box is the pop-up's, smaller.
- **The first run** ([D0085](decisions/D0085-first-run-in-the-island.md)). In the island, at most four steps, one at a time: a line, what there is to answer, one primary button. What is already answered is left out.
- **Settings** ([D0088](decisions/D0088-settings-in-the-island.md)). In the island, one section at a time. A name on the left, its control on the right, a hairline between rows. An explanation only where a person would otherwise go wrong.
- **The terminal** ([D0094](decisions/D0094-seamless-install.md)). The install line and `cleat` have the same voice and the same low colours: one line to a step, with the mark moving while it works.

How the notch's window, its sizes and its clip work is in [protocol](protocol.md), "Dock".

## For everyone
- **Focus is always visible**: a 2px fjord ring. In the answer field, its line turns fjord.
- **Everything works from the keyboard.** After Allow, the keyboard goes on to the answer field.
- **A screen reader hears a state once**, from one quiet status line. A sheet is redrawn at every word, so it is not a live region.
- **200% zoom** keeps Allow, Deny and a quarter of the sheet in view.
- **Forced colours** (Windows high contrast): the marks keep their shapes in the system's colours.
- **Text from an agent, a tool or the web is untrusted.** It is set as text, and characters that hide or reorder it are written out.

## Changing it
1. Use a token or a component that is there. A new one goes into base.css, with a comment on what it is for.
2. Run `bun run check`, then the page's own browser script (`test/web/*-ui.ts`) and the gallery, and look at the pictures in both themes.
3. A choice that isn't obvious gets a decision file, and this page changes with it.
