// Errors a person can act on (src/cli/errors.ts, D0089): the link's fragment round-trips, stays under its cap,
// and carries nothing of the person's; every code the CLI and the install script print is explained on the
// error page (site/error/codes.js), and the build makes a page per code.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite, SITE } from "../scripts/build-site";
import { CODES, decodeReport, encodeReport, ERROR_PAGE, errorUrl, explain, MAX_FRAGMENT, plainError, type Report, reportOf, scrub, writeErrorLog } from "../src/cli/errors";
import { makeUi } from "../src/cli/ui";
import { CODES as PAGE_CODES } from "../site/error/codes.js";

const ROOT = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "cleat-errors-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const report = (over: Partial<Report> = {}): Report => ({ code: "runner-start", message: "the runner exited with code 1", step: "setup: starting the runner", os: "darwin arm64 (macos)", bun: "1.4.5", cleat: "0.1.0", at: "2026-12-18T10:00:00.000Z", details: "error: EADDRINUSE\n    at serve (server.ts:1:1)", ...over });

/** Text that compresses badly, as a long log of different lines would. */
function noisy(n: number): string {
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647);
  return Array.from({ length: n }, (_, i) => `line ${i}: ${next().toString(36)} ${next().toString(36)} ${next().toString(36)}`).join("\n");
}

describe("the link's fragment", () => {
  test("round-trips: what the CLI encodes is what the page decodes", () => {
    const r = report();
    const fragment = encodeReport(r);
    expect(fragment).toStartWith("1.");
    expect(fragment).toMatch(/^1\.[A-Za-z0-9_-]+$/);
    expect(decodeReport(fragment)).toEqual(r);
    expect(decodeReport(`#${fragment}`)).toEqual(r);
    expect(errorUrl(r)).toBe(`${ERROR_PAGE}runner-start#${fragment}`);
  });

  test("decodes the install script's plain-text form (0.) and refuses what it can't read", () => {
    const text = "code: install-cleat\nmessage: Cleat couldn't be downloaded\nstep: install.sh\nos: Darwin arm64\n\nbun add v1.4.5\nerror: 404\n";
    const fragment = `0.${Buffer.from(text).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
    expect(decodeReport(fragment)).toMatchObject({ code: "install-cleat", message: "Cleat couldn't be downloaded", step: "install.sh", os: "Darwin arm64", details: "bun add v1.4.5\nerror: 404\n" });
    expect(decodeReport("1.not-deflate")).toBeNull();
    expect(decodeReport("2.abc")).toBeNull();
  });

  test("is capped: long details are cut to their end, and the newest lines are kept", () => {
    const details = noisy(2000);
    const fragment = encodeReport(report({ details }));
    expect(fragment.length).toBeLessThanOrEqual(MAX_FRAGMENT);
    const back = decodeReport(fragment)!;
    expect(back.details!.startsWith("…\n")).toBe(true);
    expect(details.endsWith(back.details!.slice(2))).toBe(true);
    expect(back.details!).toContain("line 1999:");
    // A smaller cap, still honoured; and a long message is cut once the details are gone.
    expect(encodeReport(report({ details }), 600).length).toBeLessThanOrEqual(600);
    expect(encodeReport(report({ details, message: noisy(40) }), 600).length).toBeLessThanOrEqual(600);
  });

  test("carries nothing of the person's: the home folder, their name, tokens, keys, passwords and email addresses", () => {
    const secret = [
      "/Users/ada/.local/share/cleat/runner.log",
      "/home/ada/x",
      "/mnt/c/Users/Ada/AppData",
      "ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnop",
      "Authorization: Bearer abc.def.ghi",
      "ghp_abcdefghijklmnopqrstuvwx",
      '"password": "hunter22"',
      "ada@example.com",
      "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2Q",
    ].join("\n");
    const back = decodeReport(encodeReport(report({ message: "at /Users/ada/code", details: secret })))!;
    const all = JSON.stringify(back);
    for (const gone of ["ada", "Ada", "sk-ant", "abc.def", "ghp_", "hunter22", "example.com", "eyJ"]) expect({ gone, found: all.includes(gone) }).toEqual({ gone, found: false });
    expect(back.message).toBe("at ~/code");
    expect(back.details).toContain("~/.local/share/cleat/runner.log");
    expect(back.details).toContain("ANTHROPIC_API_KEY=[hidden]");
    expect(back.details).toContain('"password": "[hidden]');
  });

  test("scrub takes out the home folder given and the user's name, and leaves words that are names alone", () => {
    expect(scrub("/opt/me/x and me", "/opt/me", "zed")).toBe("~/x and me");
    expect(scrub("zed ran it", "/nowhere", "zed")).toBe("<user> ran it");
    expect(scrub("at fn (unknown)", "/nowhere", "unknown")).toBe("at fn (unknown)");
  });
});

describe("what the terminal shows", () => {
  test("a failure: its headline, what happened, what to try, one link and the log; no stack", () => {
    let out = "";
    const ui = makeUi({ term: { interactive: false, color: false, unicode: true, columns: 80 }, write: (t) => void (out += t) });
    const e = new Error("boom");
    const { url, log } = explain(ui, [{ code: "runner-start", message: "the runner exited with code 1", step: "start", details: e.stack }], { dataDir: join(dir, "data"), home: "/nowhere" });
    expect(out).toStartWith("✗ Couldn't start Cleat's runner\n  The runner exited with code 1\n  The log below has what it said. Then run cleat start\n\nWhy, and what else to try:\nhttps://cleat.kaitila.dev/error/runner-start#1.");
    expect(out).toContain(`${url}\n`);
    expect(out).not.toContain("    at ");
    expect(log).toStartWith(join(dir, "data", "logs", "error-"));
    expect(readFileSync(log!, "utf8")).toContain("Error: boom\n    at ");
    expect(readFileSync(log!, "utf8")).toContain(`page:    ${url}`);
  });

  test("a terminal that draws links gets a short one that opens the whole URL", () => {
    let out = "";
    const ui = makeUi({ term: { interactive: true, color: false, unicode: true, columns: 80, links: true }, write: (t) => void (out += t), margin: true });
    const { url } = explain(ui, [{ code: "shell-start", message: "no display" }], { dataDir: join(dir, "data"), home: "/nowhere" });
    expect(out).toContain(`\x1b]8;;${url}\x07cleat.kaitila.dev/error/shell-start\x1b]8;;\x07`);
    // The URL itself is never printed bare, so nothing long wraps.
    expect(out.replace(/\x1b\]8;;[^\x07]*\x07/g, "")).not.toContain("#1.");
  });

  test("a terminal that doesn't draw links gets the short address alone, with the whole one in the log", () => {
    let out = "";
    const ui = makeUi({ term: { interactive: false, live: true, color: false, unicode: true, columns: 80 }, write: (t) => void (out += t), margin: true });
    const { url, log } = explain(ui, [{ code: "shell-start", message: "no display" }], { said: true, dataDir: join(dir, "data"), home: "/nowhere" });
    expect(out).toStartWith("  Why, and what else to try: cleat.kaitila.dev/error/shell-start\n  The details:");
    expect(out).not.toContain("#1.");
    expect(readFileSync(log!, "utf8")).toContain(`page:    ${url}`);
  });

  test("a command that fixes it is printed whole, at the line's start, so it can be copied", () => {
    let out = "";
    const ui = makeUi({ term: { interactive: false, live: true, color: false, unicode: true, columns: 40 }, write: (t) => void (out += t), margin: true });
    const run = `sudo chmod 4755 "/a/very/long/path/that/is/wider/than/the/terminal"`;
    explain(ui, [{ code: "shell-start", message: "x", run }], { said: true, dataDir: join(dir, "data"), home: "/nowhere" });
    expect(out).toContain(`\n${run}\n`);
  });

  test("Node's error codes in plain words", () => {
    const err = Object.assign(new Error("EACCES: permission denied, mkdir '/h/x'"), { code: "EACCES", path: "/h/x" });
    expect(plainError(err, "/h")).toBe("permission denied (~/x)");
    expect(plainError(Object.assign(new Error("x"), { code: "ENOTDIR", path: "/a/b" }), "/h")).toBe("a file is where a folder should be (/a/b)");
    expect(plainError(new Error("something else"))).toBe("something else");
  });

  test("the log falls back to the temp folder when the data folder can't be written", () => {
    const r = reportOf({ code: "unexpected", message: "x" });
    const path = writeErrorLog(r, errorUrl(r), "/dev/null/nope");
    expect(path).toStartWith(join(tmpdir(), "cleat-logs"));
    rmSync(path!);
  });
});

describe("the catalogue", () => {
  const page = PAGE_CODES as Record<string, { title: string; what: string; fixes: string[] }>;

  test("every code the CLI can print is on the page, with the same headline, an explanation and fixes", () => {
    for (const [code, { title }] of Object.entries(CODES)) {
      expect({ code, onPage: code in page }).toEqual({ code, onPage: true });
      expect(page[code]!.title).toBe(title);
      expect(page[code]!.what.length).toBeGreaterThan(20);
      expect(page[code]!.fixes.length).toBeGreaterThan(0);
    }
  });

  test("every code used in src and in the install script is in the catalogue", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".ts") ? [join(d, e.name)] : []));
    const used = new Set<string>();
    for (const file of files(join(ROOT, "src"))) for (const m of readFileSync(file, "utf8").matchAll(/\bcode: "([a-z][a-z0-9-]*)"/g)) used.add(m[1]!);
    for (const m of readFileSync(join(SITE, "install.sh"), "utf8").matchAll(/\bfail ([a-z][a-z0-9-]*) /g)) used.add(m[1]!);
    // Codes from both sides were found: the scan works.
    expect(used.has("config-write")).toBe(true);
    expect(used.has("install-cleat")).toBe(true);
    expect([...used].filter((code) => !(code in page))).toEqual([]);
  });

  test("the build makes a page per code beside the error page, the same page each", () => {
    const out = join(dir, "site");
    const built = buildSite(out);
    for (const code of Object.keys(page)) expect(built).toContain(`error/${code}.html`);
    for (const f of ["error/index.html", "error/error.js", "error/error.css", "error/codes.js"]) expect(built).toContain(f);
    expect(readFileSync(join(out, "error", "config-write.html"), "utf8")).toBe(readFileSync(join(SITE, "error", "index.html"), "utf8"));
    expect(existsSync(join(out, "error", "index.html"))).toBe(true);
  });

  test("the page shows the details as text, never as HTML, and sends nothing by itself", () => {
    const js = readFileSync(join(SITE, "error", "error.js"), "utf8");
    // innerHTML only for the catalogue's own text.
    expect([...js.matchAll(/\.innerHTML = (.+);/g)].map((m) => m[1])).toEqual(["html", "entry.what", 'entry.fixes.map((f) => `<li>${f}</li>`).join("")']);
    expect(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket/.test(js)).toBe(false);
    expect(js).toContain("https://github.com/kaitila/cleat");
    const html = readFileSync(join(SITE, "error", "index.html"), "utf8");
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain("Copy for Claude");
    expect(html).toContain("Send to Arttu");
    // No personal address anywhere on the page: sending is a GitHub issue the person reads first.
    for (const text of [js, html, readFileSync(join(SITE, "error", "codes.js"), "utf8")]) expect(/mailto:|@[a-z0-9-]+\.[a-z]{2,}/i.test(text)).toBe(false);
  });
});
