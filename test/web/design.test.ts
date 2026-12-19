// The design system's rules that a reader can't see on a page (docs/design.md): raw values live
// only in base.css, the tokens meet their contrast, hairlines are one device pixel, and the fonts
// are the runner's own files with their licences.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { testRunner } from "../runner/helpers";
import { contrast, grounds, over, parse, worst } from "./glass";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const read = (file: string) => readFileSync(join(WEB, file), "utf8");
const files = readdirSync(WEB).filter((f) => /\.(css|html|js)$/.test(f));
const base = read("base.css");
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const COLOUR_PROPERTY = /^(?:color|background(?:-color)?|border(?:-[a-z]+)*-color|outline-color|caret-color|fill|stroke|scrollbar-color)$/;

/** What breaks the rule in a page's stylesheet, as "property: value (why)" lines. */
function rawValues(css: string): string[] {
  const found: string[] = [];
  const text = noComments(css);
  if (/@import|url\(/.test(text)) found.push("@import or url(): a page's stylesheet loads nothing");
  // Declarations only: the conditions of @media rules may name a width.
  for (const [, property, raw] of text.replace(/@media[^{]*\{/g, "{").matchAll(/(?:^|[;{\s])([a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/g)) {
    const value = raw!.trim();
    const why = (reason: string) => found.push(`${property}: ${value} (${reason})`);
    if (COLOUR.test(value)) why("a raw colour");
    if (/\d(?:px|pt|rem|cm|mm|in)\b/.test(value)) why("a raw length: use a token");
    if (COLOUR_PROPERTY.test(property!) && !/^(?:var\(--[a-z0-9-]+\)|transparent|inherit|none)$/.test(value)) why("a colour that is not a token");
    if (/^(?:border|outline)(?:-(?:top|right|bottom|left|block|inline))?$/.test(property!) && !/^(?:0|none|var\(--[a-z0-9-]+\) (?:solid|dashed) (?:var\(--[a-z0-9-]+\)|transparent))$/.test(value)) {
      why("a border that is not `width-token style colour-token`");
    }
    if (property === "font-size" && !/^var\(--text-[a-z]+\)$/.test(value)) why("a font size that is not on the scale");
    if (property === "font" || property === "font-family") why("pages don't set fonts");
    if (property === "font-weight" && !/^var\(--(?:regular|medium|semibold)\)$/.test(value)) why("a weight that is not a token");
    if (/^border(?:-[a-z]+)*-radius$/.test(property!) && !/^(?:0|50%|inherit|var\(--radius(?:-[a-z]+)?\)(?: var\(--radius(?:-[a-z]+)?\)){0,3})$/.test(value)) why("a radius that is not a token");
    if (property === "box-shadow" && !/^(?:none|var\(--(?:shadow|glass-edge|snip-edge)\))$/.test(value)) why("a shadow that is not a token");
    if (/^(?:-webkit-)?(?:backdrop-)?filter$/.test(property!) && !/^(?:none|var\(--[a-z0-9-]+\))$/.test(value)) why("a filter that is not a token");
    if (/^(?:transition|animation)(?:-duration)?$/.test(property!) && /\d(?:ms|s)\b/.test(value.replace(/var\(--[a-z0-9-]+\)/g, ""))) why("a duration that is not the token");
  }
  return found;
}

describe("raw values live only in base.css", () => {
  const defined = new Set([...base.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));

  test("the lint catches a raw colour, a px font size, a raw border, radius and shadow", () => {
    expect(rawValues(".a { color: #fff; }")).toHaveLength(2);
    expect(rawValues(".a { color: red; }")).toHaveLength(1);
    expect(rawValues(".a { background: rgb(0 0 0 / 0.1); }")).toHaveLength(2);
    expect(rawValues(".a { font-size: 13px; }")).toHaveLength(2);
    expect(rawValues(".a { font-size: 1.2em; }")).toHaveLength(1);
    expect(rawValues(".a { border: 1px solid var(--line); }")).toHaveLength(2);
    expect(rawValues(".a { border-top: var(--hairline) solid grey; }")).toHaveLength(1);
    expect(rawValues(".a { border-radius: 6px; }")).toHaveLength(2);
    expect(rawValues(".a { box-shadow: 0 1px 2px var(--line); }")).toHaveLength(2);
    expect(rawValues(".a { padding: 4px; }")).toHaveLength(1);
    expect(rawValues(".a { transition: color 200ms; }")).toHaveLength(1);
    expect(rawValues(".a { backdrop-filter: blur(20px); }")).toHaveLength(2);
    expect(rawValues(".a { border-radius: var(--radius-m) var(--radius-m) var(--radius-xs) var(--radius-m); box-shadow: var(--glass-edge); filter: var(--blur-in); }")).toEqual([]);
    expect(rawValues("@media (max-width: 700px) { .a { border-bottom: var(--hairline) solid var(--line); border-radius: var(--radius-s); color: var(--muted); font-size: var(--text-s); padding: 0 var(--space-2); } }")).toEqual([]);
  });

  for (const file of files.filter((f) => f.endsWith(".css") && f !== "base.css")) {
    test(`${file} has no raw colour, length, font size, border width, radius or shadow`, () => {
      expect(rawValues(read(file))).toEqual([]);
    });
    test(`${file} uses only tokens that base.css defines`, () => {
      const used = [...noComments(read(file)).matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]);
      expect(used.length).toBeGreaterThan(0);
      expect(used.filter((token) => !defined.has(token))).toEqual([]);
    });
  }

  test("no page styles itself in its markup or from its script", () => {
    for (const file of files.filter((f) => f.endsWith(".html"))) expect({ file, styled: /<style|\sstyle\s*=/i.test(read(file)) }).toEqual({ file, styled: false });
    for (const file of files.filter((f) => f.endsWith(".js"))) {
      const js = read(file);
      expect({ file, colour: /["'`]#[0-9a-f]{3,8}["'`]|\b(?:rgba?|hsla?|oklch)\(/i.test(js) }).toEqual({ file, colour: false });
      expect({ file, fontSize: /fontSize|font-size|\.style\.(?:color|background|border|font)/.test(js) }).toEqual({ file, fontSize: false });
    }
  });

  test("every token base.css uses is one it defines", () => {
    const used = [...noComments(base).matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]);
    expect(used.filter((token) => !defined.has(token))).toEqual([]);
  });
});

// ---------- the tokens ----------

/** The custom properties of the first `:root { }` after `from`. */
function tokens(from: number): Map<string, string> {
  const start = base.indexOf(":root", from);
  const block = base.slice(base.indexOf("{", start) + 1, base.indexOf("}", start));
  return new Map([...noComments(block).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
const light = tokens(0);
const dark = new Map([...light, ...tokens(base.indexOf("@media (prefers-color-scheme: dark)"))]);

describe("the tokens", () => {
  test("dark defines every colour that light does", () => {
    const darkOnly = tokens(base.indexOf("@media (prefers-color-scheme: dark)"));
    const colours = [...light].filter(([, value]) => /^(?:#|rgb)/.test(value)).map(([name]) => name);
    expect(colours.length).toBeGreaterThan(12);
    expect(colours.filter((name) => !darkOnly.has(name))).toEqual([]);
  });

  // Each contrast is on the colour a reader sees, a translucent token composited over every ground it
  // can sit on (test/web/glass.ts): the sheet, a panel, what floats, the notch's black.
  for (const [scheme, t] of [["light", light], ["dark", dark]] as const) {
    const g = grounds(t);
    const at = (fg: string, ground: string, least: number) => expect({ fg, ground, ok: worst(t, g, fg, ground) >= least }).toEqual({ fg, ground, ok: true });
    test(`${scheme}: text is at least 4.5:1 on every ground`, () => {
      for (const ground of Object.keys(g)) at("text", ground, 4.5);
    });
    test(`${scheme}: muted text is at least 4.5:1 on every ground, a hovered and a selected row too`, () => {
      for (const ground of Object.keys(g)) at("muted", ground, 4.5);
    });
    test(`${scheme}: the four low colours are readable as text, and the labels on ink and on the accent`, () => {
      for (const c of ["sand", "rose", "sea", "fjord", "accent", "warn", "danger"]) for (const ground of ["backdrop", "glass", "float", "paper", "surface", "sunken", "hover"]) at(c, ground, 4.5);
      // On a selected row too, but sand in light: there the row takes a paler ground (--selected-ask).
      for (const c of ["rose", "sea", "fjord"]) at(c, "selected", 4.5);
      expect(contrast(parse(t.get("--accent-text")!), parse(t.get("--accent")!))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(parse(t.get("--ink-text")!), parse(t.get("--ink")!))).toBeGreaterThanOrEqual(4.5);
    });
    test(`${scheme}: the state marks are at least 3:1 on what they sit on`, () => {
      for (const c of ["fog", "sand", "rose", "sea"]) for (const ground of Object.keys(g)) at(c, ground, 3);
    });
    test(`${scheme}: a hairline is quiet: under 2:1 on a sheet, but there`, () => {
      expect(worst(t, g, "line", "glass")).toBeGreaterThan(1.1);
      expect(Math.max(...g.glass!.map((c) => contrast(over(parse(t.get("--line")!), c), c)))).toBeLessThan(2);
    });
    test(`${scheme}: every sheet is opaque, and the older names hold the new colours`, () => {
      for (const c of ["bg", "paper", "second", "glass", "glass-float", "notch"]) expect(parse(t.get(`--${c}`)!).a).toBe(1);
      for (const [old, now] of [["warn", "sand"], ["danger", "rose"], ["accent", "fjord"], ["muted", "fog"], ["running", "fog"]]) expect(t.get(`--${old}`)).toBe(t.get(`--${now}`)!);
      expect(t.get("--notch")).toBe("rgb(0 0 0)");
    });
  }

  test("a selected row with a sand line has a ground of its own, where sand is readable", () => {
    expect(noComments(base)).toMatch(/\.entry\[aria-current="true"\]:has\(\[data-tone="sand"\]\) \{ background: var\(--selected-ask\); \}/);
    for (const t of [light, dark]) for (const sheet of ["bg", "notch"].slice(0, t === dark ? 2 : 1)) {
      const under = over(parse(t.get("--selected-ask")!), parse(t.get(`--${sheet}`)!));
      expect(contrast(parse(t.get("--sand")!), under)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(parse(t.get("--muted")!), under)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("the snip's size label is readable over anything on the screen, white or black", () => {
    const token = (name: string) => parse(new RegExp(`--${name}: ([^;]+);`).exec(noComments(base))![1]!);
    for (const screen of ["#ffffff", "#000000"]) {
      const ground = over(token("snip-label"), parse(screen));
      expect(contrast(over(token("snip-mark"), ground), ground)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("nothing glows, blurs, frosts or shimmers, in any page (D0093)", () => {
    for (const file of files.filter((f) => f.endsWith(".css"))) {
      const css = noComments(read(file));
      expect({ file, found: css.match(/backdrop-filter|blur\(|linear-gradient|radial-gradient|mix-blend-mode|background-clip|feTurbulence|text-transform:\s*uppercase/g) ?? [] }).toEqual({ file, found: [] });
    }
  });

  // Faded text fails its contrast where its colour passes: fade with a colour (--muted, --faint).
  test("no text is faded with opacity: only what is off, what has no words, or what still passes", () => {
    const fine = [
      /:disabled|aria-disabled|aria-busy|\[inert\]/,
      /::backdrop$/,
      // A picture still uploading, the notch's empty sliver, and the snip's dim.
      /^\.chip\[data-state="uploading"\] \.chip-thumb$/,
      /^\.island\[data-state="idle"\]\[data-tone="none"\]$/,
      /^\.shade$/,
      // Checked below.
      /^button\.primary:(?:hover|active), \.button\.primary:(?:hover|active)$/,
      /^\.first-enter$/,
    ];
    const faded = (css: string) =>
      [...noComments(css).replace(/@keyframes [\w-]+ \{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, , body]) => /(?:^|[;\s])opacity:(?!\s*(?:0|1)\s*(?:;|$))/.test(body!))
        .map(([, selector]) => selector!.trim());
    expect(faded(".a { opacity: 0.6; } .b { opacity: 0; } .c { color: red; opacity: 1 } @keyframes x { from { opacity: 0.2; } } .d { opacity: var(--x); }")).toEqual([".a", ".d"]);
    for (const file of files.filter((f) => f.endsWith(".css"))) expect({ file, found: faded(read(file)).filter((s) => !fine.some((f) => f.test(s))) }).toEqual({ file, found: [] });
  });

  for (const [scheme, t] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: the steps that fade, a pressed button's words and the key on it are still 4.5:1`, () => {
      const g = grounds(t);
      for (const ground of ["backdrop", "glass", "float"]) expect(worst(t, g, "faint", ground)).toBeGreaterThanOrEqual(4.5);
      expect(worst(t, g, "faint", "backdrop")).toBeLessThan(worst(t, g, "muted", "backdrop"));
      const [ink, words, sheet] = [parse(t.get("--ink")!), parse(t.get("--ink-text")!), parse(t.get("--bg")!)];
      const at = (a: number, c: typeof ink, under: typeof ink) => over({ ...c, a }, under);
      for (const a of [0.88, 0.76]) expect(contrast(at(a, words, sheet), at(a, ink, sheet))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(at(0.6, words, ink), ink)).toBeGreaterThanOrEqual(4.5);
    });
  }

  test("forced colours: what a ground, a shadow or a gradient says is said again in the system's", () => {
    const forced = noComments(base).split("@media (forced-colors: active)")[1]!;
    for (const part of ['[data-mark="ask"]', '[data-mark="done"]', '[data-mark="fail"]', ".switch:checked", ".segments input:checked", '[aria-current="true"]']) expect(forced).toContain(part);
  });

  test("nothing in base.css is animated for ever but the living mark at work", () => {
    const endless = [...noComments(base).matchAll(/([^{}]+)\{[^{}]*\binfinite\b[^{}]*\}/g)].map((m) => m[1]!.trim());
    expect(endless.length).toBeGreaterThan(0);
    for (const selector of endless) expect(selector).toMatch(/^\.ledge\[data-move="dives"\]:not\(\[data-rest\]\) /);
  });

  test("a hairline is 1px, and 0.5px from two device pixels per CSS pixel", () => {
    expect(light.get("--hairline")).toBe("1px");
    expect(noComments(base)).toMatch(/@media \(min-resolution: 2dppx\) \{\s*:root \{ --hairline: 0\.5px; \}\s*\}/);
  });

  test("the type scale is five sizes (the fifth a page's title, D0082), and the radii run from a key hint to the pill", () => {
    expect([...light.keys()].filter((k) => k.startsWith("--text-")).map((k) => light.get(k))).toEqual(["11px", "12px", "13px", "16px", "24px"]);
    expect([...light.keys()].filter((k) => k.startsWith("--radius")).map((k) => `${k} ${light.get(k)}`)).toEqual(["--radius-xs 6px", "--radius-s 8px", "--radius-m 10px", "--radius 12px", "--radius-l 12px", "--radius-island 22px", "--radius-pill 999px"]);
  });

  test("motion is 150ms and stops for prefers-reduced-motion", () => {
    expect(light.get("--motion")).toBe("150ms");
    expect(noComments(base)).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*animation: none !important; transition: none !important;/);
  });
});

// ---------- the fonts ----------

describe("the fonts", () => {
  const runner = testRunner();
  afterAll(() => runner.stop());
  const faces = [...noComments(base).matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]!);
  const urls = faces.flatMap((face) => [...face.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]!));

  test("are four woff2 files under src/web/fonts, Geist and Geist Mono, each family with its licence beside it", () => {
    expect(urls.sort()).toEqual(["fonts/geist-latin-ext.woff2", "fonts/geist-latin.woff2", "fonts/geist-mono-latin-ext.woff2", "fonts/geist-mono-latin.woff2"]);
    for (const url of urls) expect(readFileSync(join(WEB, url)).subarray(0, 4).toString("latin1")).toBe("wOF2");
    expect(faces.filter((face) => face.includes("url(")).map((face) => /font-family:\s*"([^"]+)"/.exec(face)![1]).sort()).toEqual(["Geist Mono Variable", "Geist Mono Variable", "Geist Variable", "Geist Variable"]);
    expect(light.get("--font")).toMatch(/^"Geist Variable"/);
    expect(light.get("--mono")).toMatch(/^"Geist Mono Variable"/);
    for (const family of ["geist", "geist-mono"]) {
      const licence = join(WEB, "fonts", `${family}-LICENSE.txt`);
      expect(existsSync(licence)).toBe(true);
      expect(readFileSync(licence, "utf8")).toContain("SIL Open Font License, Version 1.1");
    }
    expect(readdirSync(join(WEB, "fonts")).filter((f) => f.endsWith(".woff2")).map((f) => `fonts/${f}`).sort()).toEqual(urls);
  });

  test("every face that loads a file swaps, and is variable", () => {
    const loaded = faces.filter((face) => face.includes("url("));
    expect(loaded).toHaveLength(4);
    for (const face of loaded) {
      expect(face).toMatch(/font-display:\s*swap/);
      expect(face).toMatch(/font-weight:\s*100 [89]00/);
    }
  });

  test("the runner serves them and their licences", async () => {
    for (const url of urls) {
      const res = await runner.get(`/assets/${url}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("font/woff2");
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    }
    for (const family of ["geist", "geist-mono"]) expect((await runner.get(`/assets/fonts/${family}-LICENSE.txt`)).status).toBe(200);
  });

  test("no file of the pages names another host", () => {
    for (const file of files) {
      // The SVG namespace is a name, not an address: nothing is fetched from it.
      const text = read(file).replaceAll("xmlns='http://www.w3.org/2000/svg'", "");
      expect({ file, elsewhere: text.match(/(?:https?:)?\/\/(?!127\.0\.0\.1|localhost|\$\{location\.host\})[a-z0-9.-]+\.[a-z]{2,}/gi)?.filter((u) => !/^\/\/\s/.test(u)) ?? [] }).toEqual({ file, elsewhere: [] });
    }
    for (const page of ["chat.html", "prompt.html"]) {
      for (const [, url] of read(page).matchAll(/(?:href|src)="([^"]+)"/g)) expect(url).toMatch(/^\/(?!\/)/);
    }
  });
});
