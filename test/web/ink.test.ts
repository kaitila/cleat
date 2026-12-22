// Where an answer being written may stop (src/web/ink.js, revealCut): between words, and never on
// markdown whose shape isn't known yet, so nothing is drawn as one thing and then as another.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INK_LEVELS, revealCut } from "../../src/web/ink.js";

const shown = (text: string, at = text.length, streaming = true) => text.slice(0, revealCut(text, at, streaming));

describe("revealCut", () => {
  test("all of it once all of it has come", () => {
    expect(shown("Done. It works", 14, false)).toBe("Done. It works");
    expect(shown("- ", 2, false)).toBe("- ");
  });

  test("whole words only while it streams: a word is never cut, so it never jumps a line", () => {
    expect(shown("The runner keeps eac")).toBe("The runner keeps ");
    expect(shown("The runner keeps each session", 19)).toBe("The runner keeps ");
    expect(shown("The runner keeps ")).toBe("The runner keeps ");
  });

  test("a very long word (a URL) is shown as it comes", () => {
    const url = `see https://example.com/${"a".repeat(80)}`;
    expect(shown(url)).toBe(url);
  });

  test("a marker alone waits for what it marks", () => {
    expect(shown("Intro.\n\n- ")).toBe("Intro.\n\n");
    expect(shown("Intro.\n\n## ")).toBe("Intro.\n\n");
    expect(shown("Intro.\n\n1. ")).toBe("Intro.\n\n");
    expect(shown("Intro.\n\n--")).toBe("Intro.\n\n");
    expect(shown("Intro.\n\n- the first ")).toBe("Intro.\n\n- the first ");
  });

  test("a fence waits for its first line's end", () => {
    expect(shown("Code:\n\n```ts")).toBe("Code:\n\n");
    expect(shown("Code:\n\n```ts\nconst a ")).toBe("Code:\n\n```ts\nconst a ");
  });

  test("a table's rows wait for the line that makes them one", () => {
    expect(shown("Sizes:\n\n| Part | What |")).toBe("Sizes:\n\n");
    expect(shown("Sizes:\n\n| Part | What |\n| --- | -")).toBe("Sizes:\n\n");
    expect(shown("Sizes:\n\n| Part | What |\n| --- | --- |\n| runner ")).toBe("Sizes:\n\n| Part | What |\n| --- | --- |\n| runner ");
  });

  test("a link waits for its close; brackets that close as words don't", () => {
    expect(shown("Read [the design doc](https://exa")).toBe("Read ");
    expect(shown("Read [the design doc](https://example.com) now ")).toBe("Read [the design doc](https://example.com) now ");
    expect(shown("A [sic] word ")).toBe("A [sic] word ");
  });

  test("an emphasis mark at the end comes with what it marks", () => {
    expect(shown("It is **")).toBe("It is ");
    expect(shown("It is **very ")).toBe("It is **very ");
  });

  test("the steps fade to each part's own colour, never through currentColor", () => {
    // In a ::highlight, currentColor is black in Electron 45's Chromium: new words came in black and then
    // snapped to their colour. Each part of an answer with a colour of its own names it as --ink-own too.
    const css = ["base.css", "chat.css", "dock.css"].map((f) => readFileSync(join(import.meta.dir, "../../src/web", f), "utf8")).join("\n");
    for (const [, rule] of css.matchAll(/(::highlight\(ink-\d\)[^}]*\})/g)) expect(rule).not.toContain("currentColor");
    const missing = [...css.matchAll(/(^|\n)([^{}\n]*(?:\.md\b|\.outcome\b)[^{}\n]*)\{([^}]*)\}/g)]
      // Generated content (a marker, a label) is never under a highlight.
      .filter(([, , selector, body]) => !selector!.includes("::") && /(^|[;\s])color\s*:/.test(body!) && !body!.includes("--ink-own"))
      .map(([, , selector]) => selector!.trim());
    expect(missing).toEqual([]);
  });

  test("base.css has a step of ink for each level", () => {
    const base = readFileSync(join(import.meta.dir, "..", "..", "src", "web", "base.css"), "utf8");
    for (let i = 0; i < INK_LEVELS; i++) expect(base).toContain(`::highlight(ink-${i})`);
    expect(base).not.toContain(`::highlight(ink-${INK_LEVELS})`);
  });
});
