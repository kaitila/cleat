// The landing page (site/, built by scripts/build-site.ts): it loads nothing from another host, its
// links work from any folder, every colour, length, font and spring is a token (site/tokens.css, then the
// app's base.css), and it is a gallery of six pictures, the first with the living mark and the install line (D0092, D0102). Beside it, the brand
// page (site/brand/: the sixteen live slides), and the privacy policy and the terms, pages of text (D0080).
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { buildSite, placeholders, SITE, WEB } from "../scripts/build-site";

const out = mkdtempSync(join(tmpdir(), "cleat-site-test-"));
const files = buildSite(out);
afterAll(() => rmSync(out, { recursive: true, force: true }));
const read = (file: string) => readFileSync(join(out, file), "utf8");
const html = read("index.html");
const css = read("site.css");
const js = read("site.js");
const tokens = read("tokens.css");
const brand = read("brand/index.html");
const deck = read("brand/deck.css");
const base = readFileSync(join(WEB, "base.css"), "utf8");
const noComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");

/** The repository: the one other place the page links to (links, not loads). */
const REPO = "https://github.com/kaitila/cleat";
/** bun's installer, named in the install line (D0045). */
/** The install line's script, on the site's own address (D0047, D0049). */
const INSTALL_SCRIPT = "https://cleat.kaitila.dev/install.sh";
// The link preview's addresses (D0135): read by the host that draws a preview, never loaded by the page.
const PREVIEW = ["https://cleat.kaitila.dev/", "https://cleat.kaitila.dev/img/preview.png"];
/** The SVG namespace in base.css's grain: a name inside a data: URL, not a request. */
const SVG_NS = "http://www.w3.org/2000/svg";
/** The pages of text beside the landing page: the privacy policy and the terms. */
const LEGAL = ["privacy.html", "terms.html"];
const pages = ["index.html", "brand/index.html", ...LEGAL, "error/index.html"];

describe("the build", () => {
  test("writes the page, its stylesheets and script, the app's base.css, fonts and mark, and the pictures", () => {
    for (const file of ["index.html", "site.css", "site.js", "gallery.js", "lean.js", "tokens.css", "mark.css", "base.css", "fonts.css", "mark.svg", "fonts/geist-latin.woff2", "fonts/geist-mono-latin.woff2", "fonts/geist-LICENSE.txt"]) expect(files).toContain(file);
    for (const file of ["index.html", "brand.css", "brand.js", "fit.js", "glide.js", "scroll.js", "deck.css", "phone.css"]) expect(files).toContain(`brand/${file}`);
    expect(files.filter((f) => /\.(png|jpe?g|webp|gif|avif)$/.test(f))).toEqual(["ash", "glass", "porcelain", "rings-tall", "rings", "stone", "water"].map((n) => `img/${n}.jpg`).concat("img/preview.png").sort().concat("water-day.webp", "water.webp"));
  });

  test("the pictures are compressed, and every <img> has its size, so nothing moves as they load", () => {
    for (const f of files.filter((f) => f.startsWith("img/"))) expect({ f, small: statSync(join(out, f)).size < 450_000 }).toEqual({ f, small: true });
    for (const page of pages) for (const [img] of read(page).matchAll(/<img\b[^>]*>/g)) expect(img).toMatch(/ width="\d+" height="\d+".* alt="[^"]+"| alt="[^"]+".* width="\d+" height="\d+"/);
  });

  test("a placeholder picture is marked on the page and named by the build", () => {
    // Empty once the finished renders are in (scripts/site-art.ts).
    const marked = placeholders(out);
    expect(marked.every((f) => files.includes(`img/${f}`))).toBe(true);
    expect([...brand.matchAll(/data-placeholder/g)].length).toBe(marked.length);
    expect(/preview render/.test(brand)).toBe(marked.length > 0);
  });

  test("the mark is the app's own as the favicon, and the living one, in the text's colour, over the name", () => {
    expect(read("mark.svg")).toBe(readFileSync(join(WEB, "mark.svg"), "utf8"));
    expect(existsSync(join(SITE, "mark.svg"))).toBe(false);
    for (const [page, href] of [[html, "mark.svg"], [brand, "../mark.svg"]]) expect(page).toContain(`<link rel="icon" href="${href}" type="image/svg+xml">`);
    expect(html).toMatch(/<svg id="mark" class="lq" viewBox="0 0 120 120" fill="currentColor" aria-hidden="true">/);
    expect(html).toContain('<h1 class="name">Cleat</h1>');
  });

  test("a link to the page previews with the mark as a small square picture, at a whole address (D0135)", () => {
    expect(files).toContain("img/preview.png");
    const png = readFileSync(join(out, "img/preview.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512]);
    expect(html).toContain('<meta property="og:image" content="https://cleat.kaitila.dev/img/preview.png">');
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    for (const tag of ["og:title", "og:description", "og:url", "og:image:alt"]) expect(html).toContain(`<meta property="${tag}" content="`);
  });

  test("on the landing page the mark dives once and rests, and reduced motion keeps it still (D0092)", () => {
    expect(css).toMatch(/\.lq \{ --lq-times: 1;/);
    expect(read("mark.css")).toContain("linear var(--lq-times,infinite) both");
    expect(read("mark.css")).toContain("@media (prefers-reduced-motion: reduce) { .lq .a { animation: none; } }");
  });

  test("a room is one screen, and a window too short for its words makes it taller rather than cutting them (D0102)", () => {
    expect(css).toMatch(/\.room \{[^}]*min-height: 100svh;/);
    expect(css).not.toMatch(/(?:html|body)[^{]*\{[^}]*overflow: hidden/);
  });

  test("fonts.css is base.css's font faces and nothing else", () => {
    const faces = read("fonts.css");
    expect(faces.match(/@font-face/g)?.length).toBe(base.match(/@font-face/g)!.length);
    expect(faces.replace(/@font-face\s*\{[^}]*\}/g, "").trim()).toBe("");
  });

  test("base.css is the app's own, unchanged: the tokens come from it at build time", () => {
    expect(read("base.css")).toBe(base);
    expect(existsSync(join(SITE, "base.css"))).toBe(false);
  });
});

describe("it loads nothing from outside its own folder", () => {
  const texts = files.filter((f) => /\.(html|css|js)$/.test(f)).map((f) => [f, read(f)] as const);

  test("no http URL in the HTML, CSS or JS other than links to the repository", () => {
    for (const [file, text] of texts) {
      const urls = [...text.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'()<>]*/gi)].map((m) => m[0]);
      // bun's installer is text in the install line, to copy, not something the page loads.
      const foreign = urls.filter((u) => !u.startsWith(REPO) && u !== SVG_NS && !u.startsWith(`${SVG_NS}`) && u !== INSTALL_SCRIPT && !(file === "index.html" && PREVIEW.includes(u)));
      expect({ file, foreign }).toEqual({ file, foreign: [] });
    }
  });

  test("the only absolute URLs are <a href> links (to the repository), never a src, srcset or stylesheet", () => {
    for (const page of pages) {
      const refs = [...read(page).matchAll(/<([a-z]+)[^>]*\s(href|src|srcset)="([^"]*)"/g)].map((m) => ({ page, tag: m[1]!, attr: m[2]!, url: m[3]! }));
      expect(refs.length).toBeGreaterThanOrEqual(5);
      for (const { tag, attr, url } of refs) {
        if (/^[a-z]+:|^\/\//i.test(url)) {
          const allowed = url.startsWith(REPO);
          expect({ page, attr, url, ok: tag === "a" && attr === "href" && allowed }).toEqual({ page, attr, url, ok: true });
        }
      }
    }
  });

  test("every local reference is relative and is a file in the build, so the page works under /cleat/", () => {
    const local = [
      ...pages.flatMap((page) => [...noComments(read(page)).matchAll(/\s(?:href|src|srcset)="([^"]*)"/g)].map((m) => [page, m[1]!] as const)),
      ...files.filter((f) => f.endsWith(".css")).flatMap((f) => [...noComments(read(f)).matchAll(/url\("?([^")]+)"?\)/g)].map((m) => [f, m[1]!] as const)),
    ].filter(([, url]) => !/^[a-z]+:/i.test(url) && !url.startsWith("#"));
    expect(local.length).toBeGreaterThanOrEqual(4);
    for (const [from, url] of local) {
      expect({ url, rooted: url.startsWith("/") }).toEqual({ url, rooted: false });
      // A folder ("./", "../") is its index.html.
      const target = normalize(join(dirname(from), url.split(/[?#]/)[0]!));
      const path = url.endsWith("/") ? normalize(join(target, "index.html")) : target;
      expect({ url, built: files.includes(path) }).toEqual({ url, built: true });
    }
  });

  test("no import, fetch or module from elsewhere in the script", () => {
    for (const script of [js, read("lean.js"), read("gallery.js"), read("brand/scroll.js"), read("brand/brand.js"), read("brand/glide.js"), read("brand/fit.js")]) {
      expect(/\bimport\s*\(|\bimport\s.+from\s+["'](?!\.\/(?:[a-z]+\/)?[a-z]+\.js["'])|\bfetch\s*\(/.test(script)).toBe(false);
    }
  });
});

// The same rule as the app's pages (test/web/design.test.ts): a page's stylesheet takes every colour,
// length, font size, weight, border, radius, shadow, filter and duration from a token. Larger type
// is a whole token scaled (calc(var(--text-l) * 3)).
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const COLOUR_PROPERTY = /^(?:color|background(?:-color)?|border(?:-[a-z]+)*-color|outline-color|caret-color|fill|stroke|scrollbar-color)$/;
function rawValues(sheet: string): string[] {
  const found: string[] = [];
  const text = noComments(sheet);
  if (/@import|url\(/.test(text)) found.push("@import or url(): the stylesheet loads nothing");
  for (const [, property, raw] of text.replace(/@media[^{]*\{/g, "{").matchAll(/(?:^|[;{\s])([a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/g)) {
    const value = raw!.trim();
    const why = (reason: string) => found.push(`${property}: ${value} (${reason})`);
    if (COLOUR.test(value)) why("a raw colour");
    if (/\d(?:px|pt|rem|em|cm|mm|in|vw|vh)\b/.test(value)) why("a raw length: use a token");
    if (COLOUR_PROPERTY.test(property!) && !/^(?:var\(--[a-z0-9-]+\)|transparent|inherit|none)$/.test(value)) why("a colour that is not a token");
    if (/^(?:border|outline)(?:-(?:top|right|bottom|left|block|inline))?$/.test(property!) && !/^(?:0|none|var\(--[a-z0-9-]+\) (?:solid|dashed) (?:var\(--[a-z0-9-]+\)|transparent))$/.test(value)) why("a border that is not `width-token style colour-token`");
    if (property === "font-size" && !/^(?:inherit|var\(--text-[a-z]+\)|calc\(var\(--text-[a-z]+\) \* [\d.]+\))$/.test(value)) why("a font size that is not a type token, or one scaled");
    if (property === "font" || property === "font-family") why("the page doesn't set fonts: base.css does");
    if (property === "font-weight" && !/^var\(--(?:regular|medium|semibold|display)\)$/.test(value)) why("a weight that is not a token");
    if (/^border(?:-[a-z]+)*-radius$/.test(property!) && !/^(?:0|50%|inherit|var\(--radius(?:-[a-z]+)?\)(?: var\(--radius(?:-[a-z]+)?\)){0,3})$/.test(value)) why("a radius that is not a token");
    if (property === "box-shadow" && !/^(?:none|var\(--(?:shadow|glass-edge)\))$/.test(value)) why("a shadow that is not a token");
    if (/^(?:-webkit-)?(?:backdrop-)?filter$/.test(property!) && !/^(?:none|var\(--[a-z0-9-]+\))$/.test(value)) why("a filter that is not a token");
    if (/^(?:transition|animation)(?:-duration|-delay)?$/.test(property!) && /\d(?:ms|s)\b/.test(value.replace(/var\(--[a-z0-9-]+\)/g, ""))) why("a duration that is not a token");
    if (/^(?:transition|animation)(?:-timing-function)?$/.test(property!) && /cubic-bezier|linear\(|\bease(?:-in|-out|-in-out)?\b|steps\(/.test(value.replace(/var\(--[a-z0-9-]+\)/g, ""))) why("a curve that is not a spring token");
  }
  return found;
}

describe("every colour, font and spring is a token", () => {
  const defined = new Set([...(base + tokens).matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));

  test("the lint catches raw values", () => {
    expect(rawValues(".a { color: #fff; }").length).toBeGreaterThan(0);
    expect(rawValues(".a { font-size: 48px; }").length).toBeGreaterThan(0);
    expect(rawValues(".a { font-size: 3rem; }").length).toBeGreaterThan(0);
    expect(rawValues(".a { font-family: Inter; }").length).toBeGreaterThan(0);
    expect(rawValues(".a { transition: transform 300ms ease-out; }").length).toBeGreaterThan(0);
    expect(rawValues(".a { animation: x var(--dur-bouncy) cubic-bezier(0.2, 0, 0, 1); }").length).toBeGreaterThan(0);
    expect(rawValues(".a { background: url(https://example.com/x.png); }").length).toBeGreaterThan(0);
    expect(rawValues(".a { font-size: calc(var(--text-l) * 3); transition: --island-h var(--dur-bouncy) var(--ease-bouncy) calc(var(--lag) * 0.75); }")).toEqual([]);
  });

  test("site.css, legal.css and the error page's error.css have no raw colour, length, font, weight, border, radius, shadow, filter, duration or curve", () => {
    expect(rawValues(css)).toEqual([]);
    expect(rawValues(read("legal.css"))).toEqual([]);
    expect(rawValues(read("error/error.css"))).toEqual([]);
  });

  test("error.css uses only tokens that tokens.css or base.css defines", () => {
    const used = [...noComments(read("error/error.css")).matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter((token) => !defined.has(token))).toEqual([]);
  });

  test("legal.css uses only tokens that tokens.css or base.css defines", () => {
    const used = [...noComments(read("legal.css")).matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter((token) => !defined.has(token))).toEqual([]);
  });

  test("site.css uses only tokens that tokens.css or base.css defines, its own wall, and what site.js says of a room", () => {
    const used = [...noComments(css).matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!);
    const own = ["--wall", "--fall", "--slip", "--d", "--wall-in", "--work-in", "--words-in", "--depth"];
    expect(used.length).toBeGreaterThan(25);
    expect(used.filter((token) => !defined.has(token) && !own.includes(token))).toEqual([]);
    for (const token of own.slice(2)) expect(js).toContain(`"${token}"`);
  });

  test("the palette is tokens.css's alone: the brand page's sheets name no colour but black and white", () => {
    for (const file of ["brand/brand.css", "brand/deck.css", "brand/phone.css", "mark.css"]) {
      const raw = [...noComments(read(file)).matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/gi)].map((m) => m[0]).filter((c) => !/^#(?:000|fff)$/i.test(c));
      expect({ file, raw }).toEqual({ file, raw: [] });
    }
  });

  test("the page styles nothing in its markup, and its script sets no colour or font", () => {
    expect(/<style|\sstyle\s*=/i.test(html)).toBe(false);
    expect(/["'`]#[0-9a-f]{3,8}["'`]|\b(?:rgba?|hsla?|oklch)\(|fontFamily|font-family/i.test(js)).toBe(false);
  });

  test("light only, whatever the visitor's system says, and no glass", () => {
    for (const page of pages) {
      expect(read(page)).toMatch(/<html lang="en" data-theme="light">/);
      expect(read(page)).toContain('<meta name="color-scheme" content="light">');
      expect(read(page)).not.toMatch(/\bbackdrop\b|class="[^"]*\bglass\b/);
    }
  });
});

describe("the gallery (D0102)", () => {
  const ids = [...html.matchAll(/<section id="([a-z-]+)" class="room">/g)].map((m) => m[1]!);

  test("hangs every rendered work once, and the rail names each room in order", () => {
    const works = [...html.matchAll(/<img class="art" src="img\/([a-z]+)\.jpg"/g)].map((m) => m[1]!);
    expect([...works].sort()).toEqual(["ash", "glass", "porcelain", "rings", "stone", "water"]);
    expect(works.length).toBe(ids.length);
    expect([...html.matchAll(/<li><a href="#([a-z-]+)"><span>[^<]+<\/span><\/a><\/li>/g)].map((m) => m[1]!)).toEqual(ids);
  });

  test("the first room says there is more, with a link that works without a script, and it holds still under reduced motion", () => {
    expect(html).toContain(`<a class="label next" href="#${ids[1]}">Scroll</a>`);
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { .next::after { animation: none; } }");
  });

  test("without a script or with reduced motion the rooms are plain pictures: only .lit fixes or fades them", () => {
    for (const [, rule] of noComments(css).matchAll(/([^{}]+)\{[^{}]*(?:position: fixed|opacity: var\(--(?:wall|work|words)-in)/g)) expect(rule).toMatch(/\.(?:lit|heavy) /);
    expect(html).not.toMatch(/class="[^"]*\b(?:lit|heavy|far)\b/);
    expect(js).toContain('classList.toggle("lit", !calm.matches)');
  });

  test("a room's words may reach over the next room on the way, so only the room in view takes a click (D0112)", () => {
    expect(css).toContain(".heavy .room { overflow: visible; }");
    expect(css).toContain(".heavy .away { pointer-events: none; }");
    expect(js).toContain('classList.toggle("away", i !== where)');
  });

  test("neither page snaps in CSS: iOS brakes every flick hard on a page that does (D0112)", () => {
    for (const file of files.filter((f) => f.endsWith(".css"))) expect({ file, snaps: /scroll-snap/.test(noComments(read(file))) && file !== "base.css" }).toEqual({ file, snaps: false });
  });

  test("no title ends in a full stop", () => {
    const titles = [...html.matchAll(/<h[12][^>]*>([^<]+)<\/h[12]>/g)].map((m) => m[1]!);
    expect(titles.length).toBe(ids.length);
    expect(titles.filter((t) => t.endsWith("."))).toEqual([]);
  });
});

describe("the brand page (D0092)", () => {
  const ids = [...brand.matchAll(/<section id="([a-z-]+)" class="page"><div class="s s(\d\d)/g)].map((m) => ({ id: m[1]!, n: Number(m[2]) }));

  test("has the sixteen slides in order, and the rail names each", () => {
    expect(ids.map((s) => s.n)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect([...brand.matchAll(/<li><a href="#([a-z-]+)"><span>[^<]+<\/span><\/a><\/li>/g)].map((m) => m[1]!)).toEqual(ids.map((s) => s.id));
  });

  test("leads back to the landing page from its top and its end, and the landing page leads to it", () => {
    expect(html).toContain('<a href="brand/">Brand</a>');
    expect(brand).toMatch(/<a class="home" href="\.\.\/" aria-label="Back to Cleat"/);
    expect(brand).toMatch(/<footer class="folio"><a href="\.\.\/">Back to Cleat<\/a>/);
  });

  test("the small-screen query is the same in the page, its sheets and its script", () => {
    const query = "(max-width: 600px), (max-width: 900px) and (orientation: portrait)";
    expect(brand).toContain(`<link rel="stylesheet" href="phone.css" media="${query}">`);
    expect(brand).toContain(`<source media="${query}"`);
    expect(read("brand/brand.css")).toContain(`@media ${query} {`);
    for (const file of ["brand.js", "fit.js"]) expect(read(`brand/${file}`)).toContain(`matchMedia("${query}")`);
  });

  test("a slide off screen holds still, and reduced motion gives every slide a resting state", () => {
    expect(read("brand/brand.css")).toContain(".page.off :is(*, *::before, *::after) { animation-play-state: paused !important; }");
    const rest = deck.slice(deck.lastIndexOf("@media (prefers-reduced-motion:reduce)"));
    expect(rest).toContain(".s:not(.s10,.s11,.s13) *{animation:none!important}");
    expect(rest).toContain(".s:is(.s10,.s11,.s13) :is(*,::after){animation-play-state:paused!important}");
    expect(rest).toContain(".s03 .yes{opacity:1}");
  });

  test("no big title ends in a full stop", () => {
    const titles = [...brand.matchAll(/<h[12][^>]*>([^<]+)<\/h[12]>/g)].map((m) => m[1]!);
    expect(titles.length).toBeGreaterThan(12);
    expect(titles.filter((t) => t.endsWith("."))).toEqual([]);
  });
});

describe("the install script (D0047)", () => {
  const script = read("install.sh");

  test("is built beside the page, so the line's address serves it", () => {
    expect(files).toContain("install.sh");
    expect(script).toBe(readFileSync(join(SITE, "install.sh"), "utf8"));
  });

  test("is POSIX sh that parses, and stops on the first error", () => {
    expect(script).toStartWith("#!/bin/sh\n");
    expect(script).toContain("set -eu");
    const parsed = Bun.spawnSync(["sh", "-n", join(SITE, "install.sh")]);
    expect({ code: parsed.exitCode, err: parsed.stderr.toString() }).toEqual({ code: 0, err: "" });
  });

  test("gets bun only when it is missing, installs cleat from GitHub, and runs setup with defaults: the app asks the rest (D0079)", () => {
    expect(script).toContain("if ! bun --version >/dev/null 2>&1; then");
    expect(script).toContain("curl -fsSL --connect-timeout 15 https://bun.sh/install ");
    // Pinned to the newest commit when GitHub says it: bun's cache may hold an older copy (D0083).
    expect(script).toContain('bun install -g "github:kaitila/cleat${sha:+#$sha}"');
    // Setup asks nothing on the terminal: the first run in the app does.
    expect([...script.matchAll(/^\s*(?:exec )?cleat setup.*$/gm)].map((m) => m[0].trim())).toEqual(["exec cleat setup --yes </dev/null"]);
    // Nothing else is fetched or run: the other URLs in it are the line's own, in a comment, and the error page it prints (D0089).
    const urls = [...script.matchAll(/https?:\/\/[^\s"')]+/g)].map((m) => m[0]);
    expect([...new Set(urls)].sort()).toEqual(["https://api.github.com/repos/kaitila/cleat/commits/HEAD", "https://bun.sh/install", "https://cleat.kaitila.dev/error/$1#0.$(report", INSTALL_SCRIPT]);
  });

  test("prints one line per step: what the installers say goes to a log, shown only through a failure's link (D0089)", () => {
    expect(script).toContain('bash >>"$LOG" 2>&1');
    expect(script).toMatch(/bun install -g .* >>"\$LOG" 2>&1 \|\| fail install-cleat/);
    // setup's lines join the script's: it is told the header is said.
    expect(script).toContain("CLEAT_INSTALLER=1");
  });
});

describe("the install script, run with everything it calls faked (D0094)", () => {
  /** A home with the script's tools faked on the PATH; `tools` are sh bodies by name. Returns what it said and did. */
  function go(tools: Record<string, string>, env: Record<string, string | undefined> = {}, script = join(SITE, "install.sh")) {
    const dir = mkdtempSync(join(tmpdir(), "cleat-install-test-"));
    const bin = join(dir, "bin");
    const home = join(dir, "home");
    mkdirSync(bin);
    mkdirSync(home);
    for (const [name, body] of Object.entries(tools)) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    const p = Bun.spawnSync(["sh"], { stdin: readFileSync(script), stdout: "pipe", stderr: "pipe", env: { HOME: home, TMPDIR: dir, PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/zsh", DID: join(dir, "did"), ...env } });
    const did = existsSync(join(dir, "did")) ? readFileSync(join(dir, "did"), "utf8") : "";
    const logs = readdirSync(dir).filter((f) => f.startsWith("cleat-install."));
    const result = { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString(), did, home: readdirSync(home), log: logs[0] ? readFileSync(join(dir, logs[0]), "utf8") : "" };
    rmSync(dir, { recursive: true, force: true });
    return result;
  }
  const cleat = `echo "cleat $* path=$CLEAT_USER_PATH" >>"$DID"`;
  const bun = `[ "$1" = --version ] && { echo 1.4.5; exit 0; }; echo "bun $*" >>"$DID"`;
  const curl = `case "$*" in *api.github.com*) printf '%s' ${"a".repeat(40)} ;; *) exit 22 ;; esac`;

  test("with bun there: three calm lines, the newest commit, then setup, with the person's own PATH passed on; no log is left", () => {
    const r = go({ cleat, bun, curl });
    expect(r).toMatchObject({ code: 0, err: "", log: "" });
    expect(r.out).toBe("\n  Installing Cleat\n  It takes a minute or two.\n\n  ✓ bun 1.4.5 · Cleat runs on it\n  ✓ Cleat downloaded · with its own Claude Code and Codex\n");
    expect(r.did).toStartWith(`bun install -g github:kaitila/cleat#${"a".repeat(40)}\ncleat setup --yes path=`);
    expect(r.did).not.toContain(".bun/bin");
  });

  test("a download that fails: what happened, what to do, the page and the log; setup isn't run", () => {
    const r = go({ cleat, curl, bun: `[ "$1" = --version ] && { echo 1.4.5; exit 0; }; echo "error: ConnectionRefused ghp_abcdefghijk"; exit 1` });
    expect(r.code).toBe(1);
    expect(r.err).toStartWith("  ✗ Couldn't download Cleat\n    Check your connection, and that the disk has room. Then run the line again.\n\n  Why, and what else to try: cleat.kaitila.dev/error/install-cleat\n  The details: ");
    expect(r.did).toBe("");
    const page = /page: \S+#0\.(\S+)/.exec(r.log)![1]!;
    const said = Buffer.from(page, "base64url").toString();
    expect(said).toContain("error: ConnectionRefused gh");
    expect(said).not.toContain("abcdefghijk");
  });

  test("without bun: a new Mac's missing profile is made first, so bun's installer can add its folder to it", () => {
    // The installer is served by curl; it writes to the profile only when that is there, and bun's folder isn't on its PATH.
    const installer = `echo '[ -w "$HOME/.zshrc" ] && echo "# bun" >>"$HOME/.zshrc"; case ":$PATH:" in *.bun/bin*) ;; *) echo "own path" >>"$DID" ;; esac; echo "profile: $(cat "$HOME/.zshrc")" >>"$DID"; mkdir -p "$BUN_INSTALL/bin"; printf "#!/bin/sh\\necho 1.4.5\\n" >"$BUN_INSTALL/bin/bun"; chmod +x "$BUN_INSTALL/bin/bun"'`;
    const r = go({ cleat, unzip: "true", curl: `case "$*" in *bun.sh*) ${installer} ;; *) exit 22 ;; esac` });
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.did).toStartWith("own path\nprofile: # bun\n");
  });

  test("with no SHELL set, as in a container, bun is still got; under sudo it stops and says why", () => {
    const got = `case "$*" in *bun.sh*) echo 'mkdir -p "$BUN_INSTALL/bin"; printf "#!/bin/sh\\necho 1.4.5\\n" >"$BUN_INSTALL/bin/bun"; chmod +x "$BUN_INSTALL/bin/bun"' ;; *) exit 22 ;; esac`;
    const env = { SHELL: undefined };
    expect(go({ cleat, unzip: "true", curl: got }, env)).toMatchObject({ code: 0, err: "" });
    expect(readFileSync(join(SITE, "install.sh"), "utf8")).toContain('shell="${SHELL:-}"');
    const root = go({ cleat, bun, curl, id: "echo 0" }, { SUDO_USER: "ada" });
    expect(root.code).toBe(1);
    expect(root.err).toContain("✗ Cleat installs for you, not for root\n    Run the line again without sudo.");
    expect(root.did).toBe("");
  });

  test("a home that can't be written to: it says so before anything is downloaded, not that the connection failed", () => {
    const r = go({ cleat, curl, bun, mkdir: "exit 1" }, { HOME: "/dev/null/home", BUN_INSTALL: "/usr/lib/.bun" });
    expect(r.code).toBe(1);
    expect(r.err).toStartWith("  ✗ Your home folder can't be written to\n    Cleat installs there. Change the permissions of /usr/lib, then run the line again.\n");
    expect(r.err).toContain("cleat.kaitila.dev/error/install-home");
    expect(r.did).toBe("");
  });

  test("Ctrl+C says the same in the script and in setup", () => {
    const line = "Stopped. Run the install line again to go on from here.";
    expect(readFileSync(join(SITE, "install.sh"), "utf8")).toContain(`printf "  \${FOG}${line}$OFF\\n\\n"`);
    expect(readFileSync(join(SITE, "..", "src", "cli.ts"), "utf8")).toContain(`line: "${line}"`);
  });

  test("a script that arrives cut short does nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "cleat-install-cut-"));
    const whole = readFileSync(join(SITE, "install.sh"), "utf8");
    writeFileSync(join(dir, "cut.sh"), whole.slice(0, whole.lastIndexOf("\n}\n\nmain\n") + 3));
    const r = go({ cleat, bun, curl }, {}, join(dir, "cut.sh"));
    rmSync(dir, { recursive: true, force: true });
    expect({ out: r.out, did: r.did }).toEqual({ out: "", did: "" });
  });
});

describe("what it says", () => {
  test("the install line is the README's, and Copy copies it", () => {
    // The README's line: the first line of its first sh block, under "Install". It needs only bun's installer (D0045).
    const readme = readFileSync(join(SITE, "..", "README.md"), "utf8");
    const line = /## Install[\s\S]*?```sh\n([^\n]+)\n/.exec(readme)?.[1];
    expect(line).toBe(`curl -fsSL ${INSTALL_SCRIPT} | sh`);
    expect(line).not.toContain("git clone");
    // In the first room and again in the last, each with its own Copy.
    const lines = [...html.matchAll(/<code id="([a-z-]+)" class="install-line">([^<]+)<\/code>\s*<button class="copy" type="button" aria-describedby="([a-z-]+)">/g)];
    expect(lines.map((m) => [m[1], m[2], m[3]])).toEqual(["install-line", "install-again"].map((id) => [id, line!.replace(/&/g, "&amp;"), id]));
    expect(js).toContain('navigator.clipboard.writeText(line?.textContent ?? "")');
  });
});

describe("the privacy policy and the terms", () => {
  test("are built, and the landing page's links lead to them", () => {
    for (const page of [...LEGAL, "legal.css"]) expect(files).toContain(page);
    expect(html).toMatch(/<footer class="foot">[\s\S]*<a href="privacy.html">Privacy<\/a>[\s\S]*<a href="terms.html">Terms<\/a>[\s\S]*<\/footer>/);
  });

  test("are plain pages that scroll, in the landing page's light scheme, with no script and no style of their own", () => {
    expect(read("legal.css")).not.toMatch(/overflow:\s*hidden/);
    for (const page of LEGAL) {
      const text = read(page);
      expect(text).toMatch(/<html lang="en" data-theme="light">/);
      expect(text).toContain('<link rel="stylesheet" href="base.css">');
      expect(text).toContain('<link rel="stylesheet" href="tokens.css">');
      expect(text).toContain('<link rel="stylesheet" href="legal.css">');
      expect(text).not.toContain("site.css");
      expect(/<script|<style|\sstyle\s*=/i.test(text)).toBe(false);
      expect(text).toContain('<a class="home" href="./">');
      expect(text).toMatch(/Last updated \d{1,2} [A-Z][a-z]+ \d{4}/);
    }
    expect(read("privacy.html")).toContain('<a href="terms.html">Terms</a>');
    expect(read("terms.html")).toContain('<a href="privacy.html">Privacy</a>');
  });

  test("no page speaks of plugins or a Google sign-in the app doesn't ship (D0114)", () => {
    for (const name of ["index.html", "privacy.html", "terms.html"]) expect(read(name)).not.toMatch(/built-in plugin|Codes plugin|Calendar plugin|gmail\.readonly|calendar\.readonly/);
  });
});
