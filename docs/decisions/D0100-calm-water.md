# D0100: Calm water, an inbox of what is afloat, and what to say next

Date: 2026-12-19. Changes how D0093 groups the list and what the chat and the notch open on (D0036, D0042).

## Why
The chat and the open notch listed every session there is. Forty rows of the same weight say nothing about which one matters, and there was never an end to it. The owner: "It doesn't have that sort of inbox vibe... We want to achieve a place where we have calm water." And, when an agent ends with "do you want me to do this next?", the page should offer the answer.

## Decision
**Afloat or sunk.** One rule (`inbox` in `states.js`) for the notch and the chat. Afloat: what needs the person, what is at work, what ended since they last looked (New), and what they pinned. All else has sunk, behind one line: "42 earlier sessions". In the notch a press on the line lists today's. The chat, a place to look around in, has today's from the start. Under them one line, "37 older sessions", has the rest (in the chat by day). On a day with none yet, the last day that has some stands in for today. Down past the last row, and Ctrl+Tab or Alt+Down from session to session, go on into them too. The find and the archive list everything.
- Nothing sinks while it is being read: what was afloat stays until the list is next opened. The session on the chat's sheet is in its list even if it has sunk, under Open.
- A session that began in a terminal was seen there, so it is never New until it has been opened here.

**Calm water.** With nothing afloat the list is the brand's still water and "Nothing needs you". The chat shows the same where the sheet would be when no session is picked, with what goes on in a line under it ("2 at work · 1 new"). It picks a session by itself only for a reason: the one asked for, else the newest that waits, else the newest at work. Opened again within a minute, it is on the session it was closed on. Esc on the chat's own page puts the sheet away.
- There are two pictures of one scene, both masks drawn in `--text`; the theme picks one (`--water` in base.css). A single file drawn light on dark and dark on light was tried first: on paper it was a negative, and the light behind the water became grey smog (the owner: "a bit iffy").
  - **Night**, `src/web/water.webp` (56 kB), made from `site/img/water.jpg`: cropped to 2000×1000 from (200, 60), resized to 1120×560, its brightness `((l - 0.03) / 0.97) ^ 1.55` as the alpha, faded at the edges.
  - **Day**, `src/web/water-day.webp` (21 kB), ray-traced for this: the same ball (glass, index 1.46) over bright rippled water in a bright field, so the paper is the background and only the glass's rim, the ripples, the shadow and the reflection are ink. Its alpha is how much darker than paper each point is.
  - Both are saved as webp with lossless alpha (a lossy one has bands).

**What to say next.** When the agent's closing words offer something, the offer is over the empty answer field as the person's own reply: "Yes, push it", or one line for each of the ways it names (`next-steps.js`). A press, or Up from the empty field and Enter, puts the words in the field. It never sends them: the person does.
- It is plain rules over the agent's last words, and gives nothing rather than a wrong guess.

**Less in a row.** The terminal's `>_` mark is now only in the row's tooltip, and a title in a list leaves out the "[Image #1]" it began with.

## Not chosen
- **The Claude Agent SDK's prompt suggestions** (`promptSuggestions`). They come after the turn's result, are left out on a session's first turn, work for Claude only, and would need a new message in the protocol. The agent's own question is already on the sheet.
- **Buttons that send.** A guess at the person's words must not act for them.
- **Hiding sessions by age.** An old session that ended unseen matters more than a read one from an hour ago.
