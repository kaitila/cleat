# D0101: An option's preview is drawn with its question, and a question form lists no raw fields

Date: 2026-12-19. Changes a part of D0093 for an agent's questions, and draws what D0039 left out.

## Why
D0093 lists every field of a call that the page doesn't draw. The form of questions (D0096) didn't draw an option's `preview`, so under every question stood the previews of all of them, named `questions[3].options[0].preview`. The owner: "there's a bunch of redundant information. Clean it up."

## Decision
- **One block under the options shows one preview**: of the option that is pointed at or has the keyboard, else of the picked one, at first of the first. That option is marked. It is plain text in mono, its hidden characters written out.
- **The block is as high as its longest preview**, so that nothing moves under the pointer.
- **In the notch's list a form may take the panel's height** (14 controls, other approvals keep 10), so that a preview is seen without scrolling.
- **A question form lists no other fields.** D0093's rule is for a call that Allow lets run; answering a question runs nothing. Questions the form can't draw are still a plain approval, with all of their input.

## Not chosen
- **The preview under its own option**: the options below it would move away from the pointer.
