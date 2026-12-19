# D0093: Still water, the brand's design in the app

Date: 2026-12-19. Status: active, with "Continue <session>", "Open PR", the workspace pill, the sixth word and the stopped ring since taken from the slides ([D0099](D0099-rest-of-still-water.md)). No foreman task (asked for in a session by the owner). Supersedes the look of [D0028](D0028-glass-design.md) (Glass), the springs of [D0017](D0017-lively-dock-and-chat-motion.md), the hopping mark of [D0051](D0051-quiet-tool-calls-and-working-mark.md) and [D0055](D0055-lively-working-indicator-and-tool-icons.md), and the twenty words of [D0053](D0053-working-mark-dock-and-island-words.md). It carries on [D0084](D0084-intuition.md) and takes its language from [D0092](D0092-calm-landing-and-brand-page.md).

## Context
The owner, on 2026-12-18: "execute the new design in the app. look at the new design we have done in the artifact and on the brand page, and dont stop until its done."

The brand page shows the app as it should be (slides 5 to 13). The app was still Glass: frosted panels over blurred colour, a grain, glowing dots, pills that lift and squash, springs that pass their end by 12%. Each page also worked out a session's state, its words and its order for itself.

## Decision
- **The look is base.css's alone.** Paper, ink, hairlines, and four low colours with one meaning each: sand needs you, rose didn't finish, sea has finished and is not yet seen, fjord is a link. Grain, fields, frost, glow, sweep, lift and squash are gone, with their tokens. Names that pages use keep working with new values (`--warn` is sand, `--danger` rose, `--accent` fjord, `.glass-float` an opaque sheet), so every page took the palette at once and can be rebuilt one at a time.
- **One source for a state** (`states.js`): name, mark, line, order, groups, and what has been seen. Marks differ by shape as well as colour, and none pulses.
- **An approval is one question** (`askText`), built from the real call, with the exact call always beside it. The question never says less than the truth: every program of a compound command is named, and one that can't be read with certainty is "this command". Characters that hide or reorder text are written out.
- **Nobody presses Allow without the page showing, or plainly saying it isn't showing, everything the call will do** (`askText`, `askRow`, `visible.js`). Every field of the input that the question and the command don't hold is listed, worked out from what they did use, so a field a later agent adds shows up by itself; only a switch that is off (`replace_all: false`) is left out. A tool that isn't built in has its exact name under the question, as two servers can differ by a capital. A long run of empty lines or spaces is one marked line ("40 empty lines"), what is out of sight is counted under the box ("61 lines, 45 below"), and folded text says it is folded and how much it is. Leaving the sandbox is in the question. A plan is drawn as markdown only when no word of it is lost, with its links' addresses and its source one press away. What an agent says its command does is in quotes: it is a claim, not a reason.
- **Hidden characters** are all written out in commands, paths and names, spaces that aren't a space too. In text people write, an emoji and a script that needs joiners read normally; the same characters anywhere else are written out.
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

### The sheet (the chat view)
Supersedes [D0033](D0033-sidebar-workspace-groups.md): the sessions are grouped by what needs the person and by day, and the workspace filter is the way to one project. A list by project hid which one waits.

- **A session is a sheet, not a chat** (`turn-sheet.js`). Each turn says what was asked in one quiet line, what came of it in reading size, the files it changed, and folds everything else behind "The 14 steps", where every stored event still is, in order. The outcome is the last thing the agent said; a turn that said nothing says so. Earlier turns are two-line rows that open in place, the last two in sight.
- **Only what is seen is drawn**: an earlier turn's body, the steps and a call's input and result are made when opened. A session of 4,440 events is about 2,400 elements on the page instead of 37,000.
- **Nothing moves under the reader.** The sheet follows only somebody at its end. Text that a newer text replaces stays for whoever is reading further up; a turn that ties up keeps its height, and its working mark fades before the changes and the steps come up in its place.
- **One place to answer** (`ask-place.js`): the shown session's oldest request, else one line for the session that has waited longest, with its name and its whole command. What somebody points at or has the keyboard in is never swapped for another request; one answered elsewhere stays there with its buttons off; a request that has just come takes no press for 600 ms. Another session's questions and plans are opened, not answered from the line.
- **Not known is not answered.** After a lost connection a request keeps its place and its buttons until its session has been read again, and a read that fails for a waiting session is tried again, further and further apart. One that ended says how: answered, or stopped. A half-filled answer is kept until its request is over.
- **The sheet always keeps a quarter of its column.** The request has the limit, its command scrolls inside it, and Allow, Deny and the count stay in view, also at 200%. Narrow, the buttons come last: question, why, command, buttons. Each request is announced to a screen reader once.
- **Slim windows** show the list or the sheet, not both.
- **The sheet is not a live region.** It is redrawn at every word; a screen reader hears one quiet status instead: the step when it changes, that it waits, and once what came of the turn. Never the time.
- **The title is said once.** A title cut short ends in "…" after a whole word, and the line under it goes on from there. A title stored before, cut at the 80th character, counts as the same one, so a name the person gave stays.
- **What was asked can be selected**: the button that opens it lies under the words, with the whole row as its ring. An open one folds a moment after the press, as a second press may be picking a word.
- **New pages don't take a reply with them** (`kept-replies.js`): the typed text, the queue and the pictures' paths are in sessionStorage only while the page is gone. A page where somebody types, or with something on its way, reloads three seconds after. A queued reply that was on its way comes back paused, as it may have gone in.
- **An API error** says its message first; the JSON it came in is behind "The full error".
- **Fading text is done with a colour** (`--faint`), never with opacity, which design.test.ts refuses. In forced colours the marks keep their shapes in the system's colours.
- Left out of the slide: "Open PR #117" beside the steps. The link is in the outcome, and a page that guessed at actions could guess wrong. Added to it: what was asked, how long it took and what it cost, as the old view showed them.
- **A question has a short form** (`short` of `askText`) for a list line, a notification, the pill and a peek: what runs, not how ("Allow git push?"). Every program is named, or it says "this command" (pipes into a shell, redirects, `sudo git`, more than three). It is never beside an Allow: there the whole command stands.
- **One guard for every Allow, Deny and Answer** (`dock-press.js`, used by the chat too): a press counts once the buttons have stood still for 600 ms. The old wait began only when a request came, so a double click on a queued reply took the row away and its second click landed on Allow. A held key's repeats send nothing, as the focus goes on from Allow to the answer field.
- **A failure has one line everywhere** (`failure` in `states.js`): "Didn’t finish: no display", and under it, on the sheet, what the line leaves out.
- **A form of questions takes the height it needs** and the sheet gives way first. What is out of sight is counted in questions, "1 more question". Any other ask keeps its limit of half the window and its count of lines.
- **"Tying up" is not a working word any more** (it was the sixth): "tied up" means finished, and the two were read as one.
- A step is said as what is being done, the agent's own words too: "Run the type check" is "Running the type check" when its first word is a verb the page knows, else it is left as it is.

### The notch
- **It opens on the list**, since one look at it answers "does anything need me?", and what waits is first. The old dock opened on one session, so the one that waited could be behind a switcher. With exactly one waiting, its whole question is in its row with Allow and Deny: hover, read, press. With several, each row has its question and the buttons are one step in, so that no two Allows sit under each other.
- **It opens one step in only when the list would be a detour**: on a peek, the sheet that peeked (a single question stays in the list, where it is answered); within a minute of leaving a sheet, or with words typed there, that sheet, unless something waits or another session has had news.
- **Esc undoes one step at a time**: the find, the sheet, the dock. Typing on a row goes to that session's field, so "reply at once" is as short as it was.
- **Closed, nothing runs.** The pill's dot is still while a session works. Tickers exist only while the dock is open, the living mark only on a running sheet in sight and for a peek's one move. `dock-ui.ts` counts animations, timers and frames at rest, and what the browser did.
- **The pill says the question when it fits** ("Allow git push?", by its measured width), else "Needs you": a command cut in half says less than nothing. The peek has room for the whole question and stays until it is answered.
- The find and the workspace filter are out of sight until asked for ("…", ⌘K); a filter that is on stays in sight.
- A press on Allow or Deny counts only once the buttons have stood still in view for 600 ms (`dock-press.js`). The wait starts again each time they come into view or move: opening, stepping in, a new order, a layout that shifts, a scroll. It holds for a key as for a click, a held Enter and the second click of a double click never count, and the buttons go to the other side when they would lie where the row was pressed. One wait per request, as before, left a double click on a row able to allow a command.
- There is one element per request, kept over a reconnect until its session's events say it is over, with what was picked and typed in it. When a second session starts to wait the buttons leave the list, unless the pointer or the keyboard is on them: then nothing there moves until it has left.
- The wings are as wide as their words, up to 134 pixels: about 362 in all for a short sea word instead of always 448, so the menu bar keeps its room. The page tells the shell the width, which takes the mouse on no more. A peek is 460 by 48 (was 380 by 40).
- A task started elsewhere takes an open sheet only while nobody is in the answer field and nothing is written in it.
- The sheet has the chat's order, the answer before the steps, at work too: nothing jumps up as a turn ends. The chat fades in while the dock's words fade out, so the shape is never empty between them.
- A spring back into a Mac's notch is never drawn smaller than the notch, which would show the real one under it.
- One row in the list is the active one, and only it has a ground: what is typed goes to it. It is the row with the keyboard (Tab, the arrows, a row's Allow), and the pointer takes it along as it moves. Before, Tab could leave the keyboard on one row and the words going to another.
- A held Enter is one press anywhere in the open dock, so the one that opened a sheet doesn't send the draft kept there. Nor does the second of two quick ones: an Enter in the answer field within 600 ms of one pressed elsewhere is the same press, unless something was typed in between (`enterFor`, in the chat too).
- A press that comes before the buttons are live makes them paler until they are; unpressed, nothing shows. A run of clicks counts from the second one that finds them live, if all of it was on this request, so impatience works and a double click meant for something else doesn't. A click without a pointer (a screen reader, voice control) needs only the buttons' wait.
- A plugin's row that opens keeps its name's size and its time's place (D0069 made the name a title); only a picture still grows.
- "Paste code" on the pill has the sand ring, not the running dot (D0090): it waits for the person.

## Alternatives
- New token names throughout: every page would have had to change in the same commit, with four surfaces being rebuilt at once.
- A model writing the question of an approval: it could be wrong, or be talked into it by what it reads.
- Reading a file from disk to give Codex's changes numbers: the file may have changed since, and a page would show a guess as a fact.
- Asking the runner for a line per session: a change to the contract for what a session's last events already say. `glances.js` reads the newest 60 of the rows on show.

## Consequences
- Where a colour failed its contrast the ground moved: a selected row with a sand line in it has a paler ground in light (`--selected-ask`).
- The deck draws a running session as a sea dot and a stopped one as a fog ring (slide 5). The app has a fog dot and no mark, as slides 10 and 12 do: sea is then only for a result you have not seen.
- "Seen" is kept by each browser, not by the runner: a session opened in the notch is seen there, and in another browser it is not.
- `bun test/web/gallery-ui.ts` draws every shared piece in light, dark and on the notch, under a content policy stricter than any page's.
- [docs/design.md](../design.md) is written anew for Still water: the rules of the look, with the values in `src/web/base.css` and the reasons here.

## The pop-up and the snip
- **One field, one line.** The sheet is slide 11's, 640 wide; the task is at 16px. The workspace and the agent are words under it, not the slide's ink pill over it: no chip row, and the first thing seen is the task. The workspace's word opens a list of real radio buttons under the line; the arrows on the word step it; ⌘1..9 and Alt+A work as before. The key hints show until the first letter, then only the task does.
- **The window is larger than the sheet** (`POPUP_ROOM`, the same numbers as `--float-*`), so the one soft shadow is seen. A click in that room closes the pop-up, as a click beside it always did. That ends the Windows 11 acrylic: it would fill the room with a rectangle, and nothing of it showed through an opaque sheet. A window that can't be see-through is the sheet's own size.
- **Letting go** is the session's start, never a promise of one: it begins when the runner has answered, so a start that fails leaves the sheet and its text where they were. The page draws the sheet together (transform and opacity, 320 ms) and the shell moves the window up meanwhile. The slide only fades it; going up says where the task went. From that moment the window is not the pop-up any more: clicks go through it and the hotkey opens a new one. The snip's box does the same inside its overlay. In the dark the sheet goes a step lighter (`--going`) as its words fade: on a dark desktop it could not be seen going.
- **What is typed is never lost.** Put away (Esc, a click outside, another app) with anything in it, or with a start on its way, the pop-up's page is kept as it is in its hidden window, and the hotkey shows it again: the text, the chips, the workspace, the agent, the caret, and "Couldn't start: why" when that is what came of it. The page says when it holds something (`keep`), and the shell then doesn't load it again. Kept in memory only, not in `localStorage`: a task can hold a pasted log or a secret, pictures on their way up go on uploading, and a start still running is seen through rather than cut off, so a task that did start never comes back. Once started, or emptied, the next opening is empty. It goes with the shell: quitting Cleat forgets it.
- **What is sent is fixed at Enter**: the text, its pictures, the workspace and the agent. The field is empty from then on, the sent task still drawn over it until it has started, so a usual start looks the same. Anything typed or pasted before the answer is the next task: it takes the field, and the sheet stays for it once the first has started. Opened again while one is starting, the field is empty for another. A start that fails puts its task back, above the newer one when there is one. The snip does the same, the next task being about the same snip. Once the sheet is letting go (a third of a second) it takes no more keys.
- **Esc closes an open list first.** The shell takes Esc before the page does, so a stuck page can still be put away; it closed the pop-up with its text when a list of commands was open. The page now says when Esc is its own.
- **Not signed in is said before Enter**, once `GET /api/agents` has answered. It is asked after the page is up, so opening doesn't wait for it, and only a definite "out" is said.
- **The snip's foot** overflowed on a Mac: two pills and boxed keycaps, none of which could shrink, were wider than the 400px box. The words take less, a long name is cut short, and a message has its own line.
- Not taken from slide 11: "Continue <session>" under the task. The pop-up starts new tasks only; the snip has the choice (⌘K).

## The notch's keyboard on Linux
- **The dock is a window the window manager looks after.** It was made unfocusable, which on X11 means no window manager ever sees it: the first run showed a caret while the typing went to the window behind, and the chat's hotkey opened a chat that closed at once, as its page found itself without the keyboard. Windows and macOS keep their options; what differs is in `shell/src/os.ts` and tested there.
- **It gives the keyboard back by going away for a moment** (hidden, then shown without activating it). `blur()` does nothing there, and a second window that takes the keyboard and closes, as on a Mac, hands it straight back to the dock. The cost is about one frame without the notch as it closes.
- **The snip comes above the notch**, and the notch takes no mouse while a snip is up, on every OS. The open notch stays in the picture, as it may be what the snip is of.
- Not chosen: setting the X11 focus ourselves. It needs an X11 client, and has no answer under Wayland.
- Details and what was tried: [platforms](../platforms.md).
