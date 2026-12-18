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

### The sheet (the chat view)
Supersedes [D0033](D0033-sidebar-workspace-groups.md): the sessions are grouped by what needs the person and by day, and the workspace filter is the way to one project. A list by project hid which one waits.

- **A session is a sheet, not a chat** (`turn-sheet.js`). Each turn says what was asked in one quiet line, what came of it in reading size, the files it changed, and folds everything else behind "The 14 steps", where every stored event still is, in order. The outcome is the last thing the agent said; a turn that said nothing says so. Earlier turns are two-line rows that open in place, the last two in sight.
- **Only what is seen is drawn**: an earlier turn's body, the steps and a call's input and result are made when opened. A session of 4,440 events is about 2,400 elements on the page instead of 37,000.
- **Nothing moves under the reader.** The sheet follows only somebody at its end. Text that a newer text replaces stays for whoever is reading further up; a turn that ties up keeps its height, and its working mark fades before the changes and the steps come up in its place.
- **One place to answer** (`ask-place.js`): the shown session's oldest request, else one line for the session that has waited longest, with its name and its whole command. What somebody points at or has the keyboard in is never swapped for another request; one answered elsewhere stays there with its buttons off; a request that has just come takes no press for 600 ms. Another session's questions and plans are opened, not answered from the line.
- **Slim windows** show the list or the sheet, not both.
- Left out of the slide: "Open PR #117" beside the steps. The link is in the outcome, and a page that guessed at actions could guess wrong. Added to it: what was asked, how long it took and what it cost, as the old view showed them.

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
