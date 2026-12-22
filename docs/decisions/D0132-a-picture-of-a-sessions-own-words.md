# D0132: A picture of a session's own words goes on with it

Date: 2026-12-22. Status: active. Changes a part of [D0131](D0131-what-is-around-a-task.md).

## Why
The owner took a screenshot of the launch post draft that the session "Launch post angles" had written, typed "I like this sort of structure, help build it out a bit more", and nothing was offered. The model had read the picture as "Cleat Claude Codex": D0131's prompt asked only for names and errors, so the words of a body of text were left out. And a match needed a word of the session's title, which a picture of its own answer seldom has.

## Decision
- **The picture is read for its text.** The small model answers with what kind of thing it shows ("launch post draft"), then the text in it, at most 100 words, the most telling first (up to 800 characters are kept).
- **A picture of what came of a session is a plain match:** 12 or more of its words in the session's title or newest answer. Three words of the title in it, no longer two, are a plain match too.
- **With picture words in a match, the best session has to be 1.6 times as likely as the next**, not 1.3: a long text shares a few words with many sessions.

## Measured
Each of the owner's 33 tasks with a picture so far, replayed with what every session in its workspace had said by then: of 15 replies, it now offers the right session for 5 (D0131 as shipped: 1), another for 2 (one of them a near-twin session), and nothing for 8; of 18 new tasks it offers a session for 5 (before: 3). Lower bars offered the right session for 7 but a session for 10 new tasks.
