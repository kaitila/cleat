// What the agent offers to do next, read from its closing words (src/web/next-steps.js, D0098).
import { describe, expect, test } from "bun:test";
import { nextSteps, STEP_CHARS } from "../../src/web/next-steps.js";

describe("what the agent offers to do next", () => {
  test("its closing question becomes the person's yes", () => {
    for (const [text, says] of [
      ["All 14 tests pass.\n\nWant me to push it?", "Yes, push it"],
      ["Done. Do you want me to commit this and open a PR?", "Yes, commit this and open a PR"],
      ["Would you like me to **also** run `bun run check`?", "Yes, run bun run check"],
      ["Should I go ahead and delete your old branch?", "Yes, delete my old branch"],
      ["Shall I show you the diff first?", "Yes, show me the diff first"],
      ["If you'd like, I can add a test for it.", "Yes, add a test for it"],
      ["I can wire up the fix I described if you want.", "Yes, wire up the fix you described"],
      ["Let me know if you’d like me to update the docs.", "Yes, update the docs"],
      ["Say the word and I’ll merge it.", "Yes, merge it"],
    ] as const) expect({ text, steps: nextSteps(text) }).toEqual({ text, steps: [says] });
  });

  test("two ways are two answers", () => {
    expect(nextSteps("Want me to fix it now, or leave it for later?")).toEqual(["Fix it now", "Leave it for later"]);
    expect(nextSteps("Should I rename the old one or should I delete it?")).toEqual(["Rename the old one", "Delete it"]);
    expect(nextSteps("Want me to push it, or is there something else first?")).toEqual(["Yes, push it"]);
  });

  test("a short list it asks to pick from is the answers, by their bold words when they have them", () => {
    expect(nextSteps("Two ways:\n\n1. **Cache the list**: quick, but stale for a minute\n2. **Ask each time**: always right, slower\n\nWhich would you prefer?")).toEqual(["Cache the list", "Ask each time"]);
    expect(nextSteps("All done. Next I can:\n\n- Add a test\n- Update the docs")).toEqual(["Add a test", "Update the docs"]);
    expect(nextSteps(`Which one?\n\n${Array.from({ length: 9 }, (_, i) => `- Part ${i}`).join("\n")}`)).toEqual([]);
  });

  test("what isn't surely an offer gives nothing", () => {
    for (const text of [
      "",
      null,
      "Everything's working.\n\nWhat would you like to try?",
      "The tests pass and it is merged.",
      "- The tests pass\n- It is merged",
      "- The tests pass\n- It is merged\n\nAnything else?",
      "Which file did you mean?",
      "Want me to check it when you're back?",
      "Want me to push to main or staging?",
      "Want me to push it?\n\nActually, it is pushed already.",
      "```\nWant me to push it?\n```",
      `Want me to ${"very ".repeat(STEP_CHARS / 4)}carefully look?`,
    ]) expect({ text, steps: nextSteps(text) }).toEqual({ text, steps: [] });
  });

  test("characters that hide or reorder text are written out, so what is picked is what is read", () => {
    expect(nextSteps("Want me to run it\u202egnp?")[0]).not.toContain("\u202e");
  });
});
