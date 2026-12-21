// What was asked shows each "[Image #n]" as a small pill, not as the bracketed text (src/web/pictures.js),
// and a row of pictures keeps each one's own shape (base.css).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setSaid } from "../../src/web/pictures.js";

type Node = { text?: string; className?: string; textContent?: string };
function fakeEl() {
  const doc = {
    createTextNode: (text: string): Node => ({ text }),
    createElement: (): Node => ({ className: "", textContent: "" }),
  };
  const el = { ownerDocument: doc, dataset: {} as Record<string, string>, childNodes: [] as Node[], sets: 0, replaceChildren(...nodes: Node[]) { this.childNodes = nodes; this.sets += 1; } };
  return el;
}

describe("pictures in what was asked", () => {
  test("each [Image #n] becomes a pill between the words", () => {
    const el = fakeEl();
    setSaid(el, "[Image #1] too many agents. also: [Image #2] overexplained");
    expect(el.childNodes).toEqual([
      { className: "said-pill", textContent: "Image 1" },
      { text: " too many agents. also: " },
      { className: "said-pill", textContent: "Image 2" },
      { text: " overexplained" },
    ]);
  });

  test("plain text stays text, and the same text again is left alone", () => {
    const el = fakeEl();
    setSaid(el, "<b>no html</b>");
    expect(el.childNodes).toEqual([{ text: "<b>no html</b>" }]);
    setSaid(el, "<b>no html</b>");
    expect(el.sets).toBe(1);
  });

  test("a row of pictures lines them up at the top instead of stretching one to the tallest", () => {
    const css = readFileSync(join(import.meta.dir, "..", "..", "src", "web", "base.css"), "utf8");
    expect(css).toMatch(/\.msg-images \{[^}]*align-items: flex-start/);
    expect(css).toMatch(/\.said-pill \{/);
  });
});
