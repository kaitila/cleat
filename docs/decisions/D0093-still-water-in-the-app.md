# D0093: Still water, the brand's design in the app

Date: 2026-12-19. Status: active. No foreman task (asked for in a session by the owner). Supersedes the look of [D0028](D0028-glass-design.md) (Glass), the springs of [D0017](D0017-lively-dock-and-chat-motion.md), the hopping mark of [D0051](D0051-quiet-tool-calls-and-working-mark.md) and [D0055](D0055-lively-working-indicator-and-tool-icons.md), and the twenty words of [D0053](D0053-working-mark-dock-and-island-words.md). It carries on [D0084](D0084-intuition.md) and takes its language from [D0092](D0092-calm-landing-and-brand-page.md).

## Context
The owner, on 2026-12-18: "execute the new design in the app. look at the new design we have done in the artifact and on the brand page, and dont stop until its done."

The brand page shows the app as it should be (slides 5 to 13). The app was still Glass: frosted panels over blurred colour, a grain, glowing dots, pills that lift and squash, springs that pass their end by 12%. Each page also worked out a session's state, its words and its order for itself.

## Decision
- **The look is base.css's alone.** Paper, ink, hairlines, and four low colours with one meaning each: sand needs you, rose didn't finish, sea has finished and is not yet seen, fjord is a link. Grain, fields, frost, glow, sweep, lift and squash are gone, with their tokens. Names that pages use keep working with new values (`--warn` is sand, `--danger` rose, `--accent` fjord, `.glass-float` an opaque sheet), so every page took the palette at once and can be rebuilt one at a time.
- **One source for a state** (`states.js`): name, mark, line, order, groups, and what has been seen. Marks differ by shape as well as colour, and none pulses.
- **An approval is one question** (`askText`), built from the real call, with the exact call always beside it. The question never says less than the truth: every program of a compound command is named, and one that can't be read with certainty is "this command". Characters that hide or reorder text are written out.
- **What a turn changed is counted, never estimated** (`changes.js`): from the turn's own edits that went through. A file written over, a replace-all, a notebook and Codex's changes have no numbers, as their events don't say what was there before.
- **One living mark** (`ledge.js`): the Ledge as a liquid, in five moves. It replaces the hop and the poke. Its filter and mask ids are its own, it has no style attribute, and it holds still off the screen.
- **Springs come to rest.** All are made by `motion.js`; none passes its end by 1% but `drop`, the island's, at under 4%. `--ease-bouncy` keeps its name.
- **Six sea words**, only while a turn works. Everything else is plain words.

### First run and Settings

- The first run is four steps at most: sign in, folders, tabs, the first task. No "Set up" screen; the mark dropping onto its ledge is the greeting. What the config or the terminal answered is left out, and the place is kept over a restart.
- The project worked in last is switched on already. Nothing is stored until the person presses Continue, so it is a proposal, not a choice made for them.
- That tasks work on their own is said once, beside the folders, as a switch. Both agents are offered, so someone with Codex alone is never held at Claude Code.
- Enter presses the one primary button, and is ignored for the first second, because the person's last Enter was meant for the terminal.
- The last step ends in a real task, written in the pop-up. What still stands before one is said there, with the way to it.
- Settings keeps its sections and controls. Workspace rows read as text until pointed at, choices are base.css's `.segments`, and words name what the person sees: the notch, the app, keys.

## Alternatives
- New token names throughout: every page would have had to change in the same commit, with four surfaces being rebuilt at once.
- A model writing the question of an approval: it could be wrong, or be talked into it by what it reads.
- Reading a file from disk to give Codex's changes numbers: the file may have changed since, and a page would show a guess as a fact.
- Asking the runner for a line per session: a change to the contract for what a session's last events already say. `glances.js` reads the newest 60 of the rows on show.

## Consequences
- Where a colour failed its contrast the ground moved: a selected row with a sand line in it has a paler ground in light (`--selected-ask`). Coloured text is not put on `--second`.
- The deck draws a running session as a sea dot and a stopped one as a fog ring (slide 5). The app has a fog dot and no mark, as slides 10 and 12 do: sea is then only for a result you have not seen.
- "Seen" is kept by each browser, not by the runner: a session opened in the notch is seen there, and in another browser it is not.
- `bun test/web/gallery-ui.ts` draws every shared piece in light, dark and on the notch, under a content policy stricter than any page's.
- [docs/design.md](../design.md) still describes Glass. Until it is rewritten, this file and the comments in `src/web/base.css` hold where the two differ.
