// What was asked shows each "[Image #n]" as a small pill, not as the bracketed text (src/web/pictures.js),
// and a row of pictures keeps each one's own shape (base.css).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkLabel, setSaid } from "../../src/web/pictures.js";

type Node = { text?: string; className?: string; textContent?: string; tag?: string; href?: string; src?: string; children?: Node[] };
function fakeEl(tagName = "P") {
  const doc = {
    createTextNode: (text: string): Node => ({ text }),
    createElement: (tag: string): Node => ({ tag, className: "", textContent: "", append(this: Node, ...kids: Node[]) { this.children = kids; } } as Node),
  };
  const el = { tagName, ownerDocument: doc, dataset: {} as Record<string, string>, childNodes: [] as Node[], sets: 0, replaceChildren(...nodes: Node[]) { this.childNodes = nodes; this.sets += 1; } };
  return el;
}

describe("pictures in what was asked", () => {
  test("each [Image #n] becomes a pill between the words", () => {
    const el = fakeEl();
    setSaid(el, "[Image #1] too many agents. also: [Image #2] overexplained");
    expect(el.childNodes).toMatchObject([
      { className: "said-pill", textContent: "Image 1" },
      { text: " too many agents. also: " },
      { className: "said-pill", textContent: "Image 2" },
      { text: " overexplained" },
    ]);
  });

  test("a link becomes a pill with its site's icon and short name, and the rest stays text", () => {
    const el = fakeEl();
    setSaid(el, "look at https://x.com/MaximLevoshin/status/2134111191274328459.");
    const [before, pill, after] = el.childNodes as Node[];
    expect(before).toEqual({ text: "look at " });
    expect(after).toEqual({ text: "." });
    expect(pill!.tag).toBe("a");
    expect(pill!.href).toBe("https://x.com/MaximLevoshin/status/2134111191274328459");
    expect(pill!.children![0]!.src).toBe("https://x.com/favicon.ico");
    expect(pill!.children![1]!.textContent).toBe("x.com/MaximLevoshin…");
    // In a button (the dock's line, which opens on a press) it is not a link of its own.
    const inButton = fakeEl("BUTTON");
    setSaid(inButton, "https://example.com");
    expect((inButton.childNodes[0] as Node).tag).toBe("span");
  });

  test("a link's short name", () => {
    expect(linkLabel("https://www.example.com")).toBe("example.com");
    expect(linkLabel("https://github.com/kaitila/cleat/pull/161")).toBe("github.com/kaitila…");
    expect(linkLabel("https://example.com/page")).toBe("example.com/page");
    expect(linkLabel("https://")).toBeNull();
    // A broken %-escape is shown as written: decoding it threw, and took the whole session down with it.
    expect(linkLabel("https://example.com/%E0%A4%A")).toBe("example.com/%E0%A4%A");
    expect(linkLabel("https://example.com/caf%C3%A9")).toBe("example.com/café");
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
