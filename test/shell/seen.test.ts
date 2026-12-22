// The titles of the windows on screen as the pop-up opens (D0131): shell/src/popup.ts.
import { expect, test } from "bun:test";
import { SEEN_MAX, SEEN_TITLE_MAX, seenTitles } from "../../shell/src/popup";

test("seenTitles keeps the order, leaves out the shell's own and untitled windows, and cuts them short", () => {
  const sources = [
    { id: "window:1:0", name: "Cleat" },
    { id: "window:2:0", name: "installer.ts — cleat" },
    { id: "window:3:0", name: "  " },
    { id: "window:4:0", name: "x".repeat(SEEN_TITLE_MAX + 5) },
  ];
  expect(seenTitles(sources, new Set(["window:1:0"]))).toEqual(["installer.ts — cleat", "x".repeat(SEEN_TITLE_MAX)]);
  expect(seenTitles(Array.from({ length: 30 }, (_, i) => ({ id: `window:${i}:0`, name: `w${i}` })), new Set())).toHaveLength(SEEN_MAX);
});
