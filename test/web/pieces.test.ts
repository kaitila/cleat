// What a reader of the shared pieces (src/web/pieces.js, ledge.js, D0093) must be able to rely on
// without a browser: session text never becomes HTML, and a living mark's ids and styles are its own.
// How they look and move is test/web/gallery-ui.ts's.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const source = (file: string) => readFileSync(join(WEB, file), "utf8");
const base = source("base.css").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the shared pieces", () => {
  test("no session text is set as HTML: only textContent, in pieces.js and working.js", () => {
    for (const file of ["pieces.js", "working.js", "states.js", "ask.js", "changes.js", "turns.js", "glances.js", "visible.js"]) expect({ file, html: /innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source(file)) }).toEqual({ file, html: false });
    // The mark's own drawing is the one fixed markup, and takes nothing but its counter.
    expect([...source("ledge.js").matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]).sort()).toEqual(["++count", "el.dataset.id", "el.dataset.id", "id", "id", "shapes(id)"]);
  });

  test("every class they give has its look in base.css", () => {
    const classes = new Set([...source("pieces.js").matchAll(/h\(doc, "[a-z0-9]+", "([a-z -]+)"/g)].flatMap((m) => m[1]!.split(" ")));
    expect(classes.size).toBeGreaterThan(15);
    // Places a page may want to find, with no look of their own.
    const bare = ["lead-dot", "ask-added"];
    for (const name of classes) if (!bare.includes(name)) expect({ name, styled: new RegExp(`\\.${name}(?![\\w-])`).test(base) }).toEqual({ name, styled: true });
  });

  test("a living mark carries no style attribute, and an id for its filter and mask that no other has", () => {
    const js = source("ledge.js");
    expect(js).not.toMatch(/\sstyle=|\.style\b/);
    expect(js).toContain('id="${id}-goo"');
    expect(js).toContain('id="${id}-ring"');
  });

  test("every move has its resting picture without animation, and its keyframes move transform (or translate and scale, its parts) and opacity alone", () => {
    for (const [, name, body] of base.matchAll(/@keyframes ((?:ledge|icon|mark)-[\w-]+) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      for (const [, property] of body!.matchAll(/([a-z-]+)\s*:/g)) expect({ name, property, ok: ["transform", "translate", "scale", "opacity", "animation-timing-function"].includes(property!) }).toEqual({ name, property, ok: true });
    }
    const used = [...base.matchAll(/animation: (ledge-[\w-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(20);
    for (const name of used) expect(base).toContain(`@keyframes ${name} {`);
  });
});
