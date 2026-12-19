# D0096: An agent's questions come one at a time

Date: 2026-12-19. Changes how D0039 draws them; what is sent to the agent is the same.

## Why
All of an agent's questions stood in one form. Two or more didn't fit the notch, so they were a list that scrolled, with a line saying how many more were below. The owner: "I don't like that UX with the multiple questions being a scrollable list. One comes up at a time."

## Decision
- **One question is shown**, with "2 of 3" at its line's end. The next comes from the right, an earlier one from the left.
- **A click on an option goes on by itself**, after a moment in which the pick is seen. Where several can be picked, or the words are the person's own, Next does.
- **Back** keeps every answer. It stands at the other end of the line, never where Next was.
- **Only the last question has Answer.** Nothing is sent by picking, however few questions there are: the answers go together, on a press or Enter. As Next turns into Answer in its place, it must stand still again before a press counts (`dock-press.js`).
- **A double click picks once**: its second click never picks in the question that came meanwhile.
- **Keys**: arrows and Space pick, a digit picks and goes on, Enter goes on or, last, sends. The digits show on the options once the keyboard is on them.
- **Skip is "Skip all"** when there are more than one, as the agent can't be told that only some were skipped.

## Not chosen
- **A list of the answers before sending.** There are at most four, and Back is one press.
- **A fixed height for the longest question**, so that nothing moves: short ones would have a hole under them. The notch grows and shrinks on its own spring instead.
