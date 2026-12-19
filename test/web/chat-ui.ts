// Drives the chat view in headless Chromium: `bun test/web/chat-ui.ts`.
// This machine only: it needs the playwright that is installed globally for bun and its browser,
// and prints a "skipped" line and exits 0 where there is none (and in CI).
// The runner is real, on a free port with temp folders, with the fake agent (CLEAT_FAKE_AGENT=1).
import { existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDriver } from "../../src/runner/agent-fake";
import { Store } from "../../src/runner/store";
import { startServer, type Runner } from "../../src/runner/server";
import { testRunner } from "../runner/helpers";
import { MARKDOWN_EXPECTED, markdownProblems, seedMarkdown } from "./markdown-sample";
import { assistantEntry, MemoryTranscripts, userEntry } from "./chat-transcripts";
import { atRest } from "./motion-frames";
import { call, deckSeeds, done, HOSTILE, longSession, says, seedSessions, user, type Seed } from "./sheet-sessions";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");

function skip(why: string): never {
  console.log(`chat-ui: skipped (${why})`);
  process.exit(0);
}

// Playwright isn't a dependency of this project, so it has no types here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * A headless Chromium. `args` are its command line: an emulated deviceScaleFactor alone still snaps
 * borders to whole CSS pixels, so the 2x pass starts one with --force-device-scale-factor=2.
 */
async function launch(args: string[] = []): Promise<Any> {
  if (process.env.CI) skip("CI is set: no browser there");
  if (!existsSync(PLAYWRIGHT)) skip(`no playwright at ${PLAYWRIGHT}`);
  try {
    const playwright: Any = await import(PLAYWRIGHT);
    return await (playwright.chromium ?? playwright.default.chromium).launch({ args });
  } catch (e) {
    skip(`no browser available: ${String((e as Error).message ?? e).split("\n")[0]}`);
  }
}

const passed: string[] = [];
function check(ok: unknown, what: string): void {
  if (!ok) throw new Error(`failed: ${what}`);
  passed.push(what);
  console.log(`  ok  ${what}`);
}

/** A stored session full of text that must stay text, with a failed tool call and a long result. */
function seed(dataDir: string): string {
  const store = new Store(dataDir);
  const id = crypto.randomUUID();
  const at = new Date(Date.now() - 3 * 3_600_000).toISOString();
  store.create({ id, claudeSessionId: null, workspace: "work", cwd: "/nowhere", title: HOSTILE, status: "idle", createdAt: at, updatedAt: at, lastSeq: 0 });
  const long = [HOSTILE, ...Array.from({ length: 120 }, (_, i) => `line ${i + 1}`), "the last line"].join("\n");
  store.append(id, { kind: "user", text: `${HOSTILE}\nsecond line`, imagePath: "/mnt/c/Users/x/AppData/Local/Temp/cleat/clip-1.png" });
  store.append(id, { kind: "tool_use", toolUseId: "t1", name: "Read", input: { file_path: `/tmp/${HOSTILE}.txt` } });
  store.append(id, { kind: "tool_result", toolUseId: "t1", content: long, isError: true });
  store.append(id, { kind: "approval_request", approvalId: "a1", toolName: "Write", input: { file_path: "/tmp/x" } });
  store.append(id, { kind: "approval_request", approvalId: "a2", toolUseId: "t2", toolName: "Bash", input: { command: `echo ${HOSTILE}` }, reason: `because ${HOSTILE}` });
  store.append(id, { kind: "approval_resolved", approvalId: "a2", decision: "deny" });
  store.append(id, { kind: "approval_request", approvalId: "a3", toolName: HOSTILE, input: { query: HOSTILE, lines: Array.from({ length: 40 }, (_, i) => `row ${i}`) } });
  store.append(id, { kind: "approval_resolved", approvalId: "a3", decision: "allow" });
  // A kind this page doesn't know (a newer runner's).
  store.append(id, { kind: "compacted" } as never);
  store.append(id, { kind: "assistant_text", text: `Markup stays text: ${HOSTILE}\n\nRun \`bun test\` like this:\n\n\`\`\`ts\nconst html = '${HOSTILE}';\n\`\`\`\n\nThat is all.` });
  store.append(id, { kind: "result", ok: true, durationMs: 4200, costUsd: 0.031 });
  // Appending set the time to now: put it back three hours, so the session started below is the newest.
  store.get(id)!.updatedAt = at;
  store.create(store.get(id)!);
  markdownId = seedMarkdown(store);
  return id;
}
let markdownId = "";

const browser = await launch();
const dir = mkdtempSync(join(tmpdir(), "cleat-chat-ui-"));
const shots = mkdtempSync(join(tmpdir(), "cleat-chat-shots-"));

/**
 * The controls on the page that a person can't tell apart without a name or a tooltip: every visible
 * button and link needs an accessible name, and one that is only a glyph (two characters or fewer, or
 * none) needs a tooltip too (D0046).
 */
function unnamedControls(): string[] {
  const out: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("button, a[href], [role=button], [role=menuitem]")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === "hidden" || el.closest("[hidden], [inert]")) continue;
    const words = (el.textContent ?? "").trim();
    const labelled = el.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").join("") ?? "";
    const name = el.getAttribute("aria-label") || labelled || words || el.title || el.dataset.tip;
    const tooltip = el.title || el.dataset.tip;
    if (!name) out.push(`no name: ${el.outerHTML.slice(0, 120)}`);
    else if (words.length <= 2 && !labelled && !tooltip) out.push(`no tooltip: ${el.outerHTML.slice(0, 120)}`);
  }
  return out;
}

/** Lists what has sunk too (D0100), as a press on its line does; nothing when none has, or they are listed. */
async function unfold(page: Any): Promise<void> {
  const line = page.locator("button.sunk");
  await page.locator("#sessions .session, button.sunk").first().waitFor();
  if (await line.count()) await line.click();
}

const hostileId = seed(join(dir, "data"));
const api = testRunner({ dir });
let runner: Runner = api;
let failed = false;

try {
  const context = await browser.newContext({ viewport: { width: 1100, height: 720 }, colorScheme: "light" });
  /** Every URL the pages asked for: none may be on another host (the fonts are the runner's own files). */
  const requested: string[] = [];
  context.on("request", (r: Any) => requested.push(r.url()));
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e: Error) => pageErrors.push(e.message));
  page.on("console", (m: Any) => {
    if (m.type() === "error") pageErrors.push(m.text());
  });
  const text = (selector: string) => page.locator(selector).allTextContents() as Promise<string[]>;
  const shot = async (name: string) => {
    const path = join(shots, `${name}.png`);
    // Away from whatever was clicked, and after the springs and the colour transitions.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    await atRest(page);
    await page.screenshot({ path });
    console.log(`  screenshot: ${path}`);
  };

  /** The shown session's turn has ended, as its head says. */
  const tied = (p: Any = page) => p.locator('#meta[data-state="tied"]').waitFor({ timeout: 20_000 });
  const outcome = (p: Any = page) => p.locator(".turn:not([data-past]) .turn-body > .outcome");
  const asked = (p: Any = page) => p.locator(".turn:not([data-past]) .asked");
  const fold = (p: Any = page) => p.locator(".turn:not([data-past]) button.fold-link");
  const steps = (p: Any = page) => p.locator(".turn:not([data-past]) .turn-steps");
  const ask = (p: Any = page) => p.locator(".ask-place .ask");

  // ---- a session started through the API, with a tool call ----
  const prompt = "Please use tool and then tell me";
  const session = await api.startSession(prompt);
  // It may have ended before this first look, and so have sunk (D0100): asked for, it is there.
  await page.goto(`${runner.url}/?session=${session.id}`);
  await page.locator(".session", { hasText: prompt }).waitFor();
  check(true, "the session is in the sidebar");
  check((await page.locator('.session[aria-current="true"] .entry-title').textContent()) === prompt, "and selected");
  check((await page.locator(".new-task").getAttribute("href")) === "/prompt", "'New task' links to /prompt");
  await outcome().filter({ hasText: `You said: ${prompt}` }).waitFor();
  await tied();
  check(true, "what came of it is on the sheet, and the head says it is tied up");
  check((await page.locator("#meta").textContent())?.replace(/\s+/g, "").includes("work·ClaudeCode·tiedup"), "the meta: workspace, agent, how it stands");
  check((await page.locator("#title").textContent()) === prompt && (await asked().isHidden()), "what was asked is the title, so it isn't said twice");
  check((await outcome().count()) === 1 && (await page.locator(".outcome").count()) === 1, "the streamed text became the complete one, once");
  check((await page.locator(".turn-work .working").count()) === 0, "and nothing says it works any more");
  check((await fold().textContent()) === "The one step" && (await steps().isHidden()), "what it did is one line, closed");
  await fold().click();
  const tool = steps().locator("details.tool");
  check((await tool.count()) === 1 && !(await tool.evaluate((el: HTMLDetailsElement) => el.open)), "opened, the call and its result are one closed row");
  check((await tool.locator(".tool-name").textContent()) === "Bash" && (await tool.locator(".tool-line").textContent()) === "echo fake", "that names the tool and the command");
  await tool.locator("summary").click();
  check((await tool.locator(".tool-input").textContent()) === "echo fake" && (await tool.locator(".tool-result").textContent()) === "fake", "the row opens to the whole command and its result");
  check((await fold().getAttribute("aria-expanded")) === "true", "the fold says it is open");
  await fold().click();
  check(await steps().isHidden(), "and closes");
  await page.locator("#reply-text:not([disabled])").waitFor();
  await page.evaluate(() => document.fonts.ready);
  check(await page.evaluate(() => document.fonts.check('13px "Geist Variable"') && document.fonts.check('12px "Geist Mono Variable"')), "the interface font and the code font are loaded");
  check(requested.some((u) => new URL(u).pathname === "/assets/fonts/geist-latin.woff2"), "from the runner's own /assets/fonts");
  const borderOf = (p: Any) => p.locator(".tell").evaluate((el: Element) => getComputedStyle(el).borderBottomWidth) as Promise<string>;
  check((await borderOf(page)) === "1px", "a hairline is 1px where a CSS pixel is one device pixel");
  await shot("chat-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("chat-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // ---- the keyboard shortcuts (D0046): the ? in the sidebar's head, or ? itself ----
  await page.locator("#keys-button").click();
  await page.locator(".sheet:not([hidden])").waitFor();
  const guideTitles = (await text(".sheet .guide-title")).join(",");
  check(guideTitles === "Anywhere,In the notch,Chat,New task and snip,Slash commands", `the ? button opens every shortcut: ${guideTitles}`);
  const caps = async (key: string) => (await page.locator(`.sheet .guide-row[data-key="${key}"] .combo`).first().locator("kbd").allTextContents()).join("");
  check((await caps("chatHotkey")) === "⌘⇧J" && (await caps("hotkey")) === "⌘⇧Space" && (await caps("chat.find")) === "⌘K", `with the defaults before the shell has sent its own, in a Mac's words (${await caps("hotkey")}, ${await caps("chatHotkey")})`);
  await shot("chat-shortcuts-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("chat-shortcuts-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Escape");
  check((await page.locator(".sheet:not([hidden])").count()) === 0, "Esc closes it");
  await page.locator("#archived-view").focus();
  await page.keyboard.press("Shift+Slash");
  check((await page.locator(".sheet:not([hidden])").count()) === 1, "? opens it away from a text box");
  await page.locator(".sheet-close").click();
  check((await page.locator(".sheet:not([hidden])").count()) === 0, "and its Close button closes it");
  await page.locator("#search").focus();
  await page.keyboard.press("Shift+Slash");
  check((await page.locator(".sheet:not([hidden])").count()) === 0 && (await page.locator("#search").inputValue()) === "?", "in the search ? is typed, not taken");
  await page.locator("#search").fill("");
  await page.locator("#search").dispatchEvent("input");
  await page.locator("#reply-text").focus();
  await page.keyboard.press("Meta+k");
  check((await page.evaluate(() => document.activeElement?.id)) === "search", "⌘K finds a session in the chat window too");
  // Tooltips: the page's own, with the keys.
  await page.locator("#keys-button").hover();
  await page.locator(".tip:not([hidden])").waitFor({ timeout: 2000 });
  check((await page.locator(".tip").textContent()) === "Keys (?)", "the ? button's tooltip says what it is and its key");
  await page.locator(".sidebar .new-task").hover();
  await page.waitForFunction(() => document.querySelector(".tip:not([hidden])")?.textContent === "New task (⌘⇧Space)", null, { timeout: 2000 });
  check(true, "New task's tooltip has the global hotkey: New task (⌘⇧Space)");
  const unnamed = await page.evaluate(unnamedControls);
  await page.locator("#search").blur();
  await page.mouse.move(700, 400);
  await page.locator("#search").hover();
  await page.locator(".tip:not([hidden])").waitFor({ timeout: 2000 });
  await page.locator("#search").focus();
  await page.mouse.move(700, 400);
  await page.locator("#search").hover();
  await page.waitForTimeout(700);
  check(await page.locator(".tip").isHidden(), "a field somebody types in has no tooltip over what it finds");
  await page.locator("#search").blur();
  check(unnamed.length === 0, `every button and link has a name, and every glyph-only one a tooltip (${unnamed.join("; ") || "all"})`);

  // ---- the agent: the head names it, and a row only when it isn't Claude Code ----
  check((await page.locator('.session[aria-current="true"] .agent-mark').count()) === 0, "a Claude Code session's row has no glyph: it is the usual");
  const codexPrompt = "Please answer on codex";
  const codexRes = await api.post("/api/sessions", { workspace: "work", prompt: codexPrompt, agent: "codex" });
  const codexId = ((await codexRes.json()) as { session: { id: string } }).session.id;
  await page.goto(`${runner.url}/?session=${codexId}`);
  await outcome().filter({ hasText: `You said: ${codexPrompt}` }).waitFor();
  await tied();
  const codexRow = page.locator('.session[aria-current="true"] .agent-mark');
  check((await codexRow.getAttribute("data-agent")) === "codex" && (await codexRow.getAttribute("aria-label")) === "Runs on Codex" && (await codexRow.locator("svg").count()) === 1, "a Codex session's row has Codex's glyph, named for screen readers");
  check((await page.locator("#meta").textContent())?.includes("Codex") && (await page.locator("#reply-text").getAttribute("placeholder"))?.includes("Codex"), "its head names Codex, and so does the answer field");
  await page.goto(`${runner.url}/?session=${session.id}`);
  await tied();

  // ---- the theme setting (docs/design.md, "Themes"): theme.js first, then live ----
  check(await page.evaluate(() => document.head.querySelector("script, link")?.getAttribute("src") === "/assets/theme.js"), "theme.js is the first thing the page loads");
  const gear = page.locator(".sidebar .settings-link");
  check((await gear.getAttribute("href")) === "/settings" && (await gear.getAttribute("aria-label")) === "Settings", "the sidebar has a gear that opens Settings (in the dock's island, D0088)");
  const colours = () => page.evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color })) as Promise<{ theme: string | null; bg: string; text: string }>;
  const LIGHT = { bg: "rgb(250, 249, 247)" };
  const DARK = { bg: "rgb(21, 24, 26)" };
  // Another page of the runner chooses a theme (as the settings page does), and this one follows
  // it live, without a reload: theme.js's storage listener. Each is forced against the scheme.
  const other = await context.newPage();
  await other.goto(`${runner.url}/assets/base.css`);
  for (const [forced, scheme, want] of [["light", "dark", LIGHT], ["dark", "light", DARK]] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await other.evaluate((t: string) => localStorage.setItem("cleat.theme", t), forced);
    await page.waitForFunction((t: string) => document.documentElement.getAttribute("data-theme") === t, forced);
    await page.waitForTimeout(250);
    const c = await colours();
    check(c.bg === want.bg, `forced ${forced} under a ${scheme} scheme, the chat view follows live (${c.bg}, text ${c.text})`);
    await shot(`chat-forced-${forced}`);
  }
  // The runner's own answer (GET /api/settings, "system" here) replaces the cache as soon as it
  // comes, so hold it back to see what the page starts in, then let it through.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/settings", async (route: Any) => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.reload();
  await outcome().waitFor();
  check((await colours()).theme === "dark", "a page opened later starts in the cached theme");
  release();
  await page.waitForFunction(() => !document.documentElement.hasAttribute("data-theme"));
  check(true, "and then follows the runner's setting (system)");
  await page.unroute("**/api/settings");
  await other.evaluate(() => localStorage.setItem("cleat.theme", "system"));
  await page.waitForFunction(() => !document.documentElement.hasAttribute("data-theme"));
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(250);
  check((await colours()).bg === LIGHT.bg, "back on system, it follows the scheme again");
  await other.close();
  // The same session at two device pixels per CSS pixel: hairlines become half a CSS pixel.
  const denseBrowser = await launch(["--force-device-scale-factor=2"]);
  for (const colorScheme of ["light", "dark"] as const) {
    const dense = await denseBrowser.newContext({ viewport: { width: 1100, height: 720 }, colorScheme, deviceScaleFactor: 2 });
    dense.on("request", (r: Any) => requested.push(r.url()));
    const densePage = await dense.newPage();
    await densePage.goto(`${runner.url}/?session=${session.id}`);
    await tied(densePage);
    await densePage.evaluate(() => document.fonts.ready);
    if (colorScheme === "light") check((await borderOf(densePage)) === "0.5px", "and 0.5px where it is two");
    const path = join(shots, `chat-${colorScheme}-2x.png`);
    await densePage.screenshot({ path });
    console.log(`  screenshot: ${path}`);
    await dense.close();
  }
  await denseBrowser.close();

  // ---- replying ----
  const reply = "and a second message";
  const box = page.locator("#reply-text");
  const past = page.locator(".turn[data-past]");
  await box.fill("first line");
  await box.press("Shift+Enter");
  check((await box.inputValue()) === "first line\n", "Shift+Enter is a new line and sends nothing");
  // A runner without the reply route answers 404: the page says so quietly and keeps what was typed.
  const messages = `**/api/sessions/${session.id}/messages`;
  await page.route(messages, (route: Any) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not found" }) }));
  await box.fill(reply);
  await box.press("Enter");
  await page.locator("#reply-hint", { hasText: "Couldn’t send it: not found" }).waitFor();
  check((await box.inputValue()) === reply, "a 404 from the reply route is shown quietly and the typed reply is kept");
  check((await page.locator(".turn").count()) === 1, "and nothing is added to the sheet");
  await page.unroute(messages);
  await box.press("Enter");
  await asked().filter({ hasText: reply }).waitFor();
  check((await past.count()) === 1 && (await past.locator(".turn-body > .outcome").isVisible()), "a reply begins a turn under the last one, which stays open as it was read");
  await outcome().filter({ hasText: `You said: ${reply}` }).waitFor();
  await tied();
  check((await box.inputValue()) === "" && (await page.evaluate(() => document.activeElement?.id === "reply-text")), "answered, the field is empty and has the keyboard");
  await past.locator(".turn-asked").dblclick({ position: { x: 20, y: 8 } });
  await page.waitForTimeout(400);
  check((await page.evaluate(() => getSelection()!.toString().trim())).length > 0 && (await past.locator(".turn-body").count()) === 1, "a word of what was asked can be picked, and picking it folds nothing");
  await past.locator(".turn-row").click();
  await page.waitForTimeout(400);
  check((await past.locator(".turn-body").count()) === 1, "nor does the press that lets go of it");
  await past.locator(".turn-row").click();
  await past.locator(".turn-body").waitFor({ state: "detached" });
  check((await past.locator(".turn-body").count()) === 0 && (await past.locator(".turn-came").textContent()) === `You said: ${prompt}`, "an earlier turn folds to two quiet lines: what was asked, what came of it");
  await page.reload();
  await tied();
  check((await past.locator(".turn-body").count()) === 0 && (await outcome().textContent()) === `You said: ${reply}`, "after a reload the newest turn is open, the earlier one a row");
  await past.locator(".turn-row > button").focus();
  await page.keyboard.press("Enter");
  check((await past.locator(".turn-row > button").getAttribute("aria-expanded")) === "true" && (await past.locator("button.fold-link").textContent()) === "The one step", "which opens in place from the keyboard, with its own steps");

  // ---- a picture pasted into the reply, and replies queued while a turn runs (D0066) ----
  {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await box.click();
    await box.fill("look at");
    await page.evaluate((b64: string) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "shot.png", { type: "image/png" }));
      document.getElementById("reply-text")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, png);
    await page.locator(".reply-pictures .chip:not([data-state])").waitFor();
    check((await box.inputValue()) === "look at [Image #1] " && (await page.locator(".reply-pictures .chip-label").textContent()) === "Image 1", "a pasted picture puts [Image #1] at the caret, and its chip above the field");
    await shot("chat-picture-light");
    await box.press("Enter");
    await page.locator(".turn:not([data-past]) .turn-pictures .msg-image").waitFor();
    check((await page.locator(".reply-pictures").isHidden()) && (await box.inputValue()) === "", "sent, the picture is under what was asked, and the field and its tray are empty");
    await outcome().filter({ hasText: "look at" }).waitFor();
    await tied();

    await box.fill("please count slowly");
    await box.press("Enter");
    await page.locator('#meta[data-state="running"]').waitFor();
    check(!(await box.isDisabled()), "while the turn runs the field stays on");
    await box.fill("queued after the count");
    check((await page.locator("#reply-hint").textContent()) === "Enter queues it for when this turn ends", "and says what Enter does now");
    await box.press("Enter");
    await page.locator(".queue .queued", { hasText: "queued after the count" }).waitFor();
    check((await box.inputValue()) === "" && (await asked().textContent()) === "please count slowly", "Enter mid-turn queues the reply: a row above the field, not yet on the sheet");
    await shot("chat-queued-light");
    await asked().filter({ hasText: "queued after the count" }).waitFor({ timeout: 30_000 });
    check((await page.locator(".queue .queued").count()) === 0, "when the turn ends, the queued reply goes in by itself");
    await outcome().filter({ hasText: "You said: queued after the count" }).waitFor();
    await tied();

    await box.fill("please count slowly");
    await box.press("Enter");
    await page.locator('#meta[data-state="running"]').waitFor();
    await box.fill("held after stop");
    await box.press("Enter");
    await page.locator(".queue .queued", { hasText: "held after stop" }).waitFor();
    await page.locator("#stop").click();
    await page.locator(".queue .queued-send", { hasText: "Send now" }).waitFor();
    check((await page.locator(".queue-note").textContent()) === "Paused after Stop." && (await asked().textContent()) === "please count slowly", "Stop pauses the queue: nothing goes in, and its first row offers Send now");
    await page.locator(".queue .queued-send").click();
    await asked().filter({ hasText: "held after stop" }).waitFor();
    check((await page.locator(".queue .queued").count()) === 0, "Send now sends it");
    await outcome().filter({ hasText: "You said: held after stop" }).waitFor();
    await tied();
  }

  // ---- a turn at work here moves to the terminal (D0111) ----
  {
    const moving = testRunner();
    try {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: moving.url });
      const { id } = await moving.startSession("count slowly and move");
      await page.goto(`${moving.url}/?session=${id}`);
      await page.locator("#reply-text").fill("queued before the move");
      await page.keyboard.press("Enter");
      await page.locator(".queue .queued").waitFor();
      await page.locator("#head-more").click();
      await page.locator(".menu-item", { hasText: "Move to terminal" }).click();
      await page.locator("#undo", { hasText: "It goes on in the terminal" }).waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      check(copied.includes("&& claude --resume fake-"), `Move to terminal hands the turn over and copies the command that opens it there (${copied})`);
      check((await page.locator(".queue-note").textContent()) === "Paused after Stop.", "what was queued waits, so it doesn't pull the session back out of the terminal");
      await page.locator("#head-more").click();
      check((await page.locator(".menu-item", { hasText: "Continue in terminal" }).count()) === 1, "there already, it is only continued by its command");
      await page.keyboard.press("Escape");
    } finally {
      await moving.stop();
    }
  }

  // ---- a session from the terminal: its mark, a turn arriving from it, Send anyway, Continue in terminal ----
  {
    const transcripts = new MemoryTranscripts();
    const term = testRunner({ sync: { transcripts, pollMs: 50, idleMs: 400 } });
    try {
      const work = term.config.workspaces.find((w) => w.name === "work")!.path;
      const first = "started in a terminal";
      // Written five minutes ago: imported idle, and not taken as open in a terminal.
      transcripts.write("term-1", work, [userEntry(first), assistantEntry("hello from the terminal")], Date.now() - 5 * 60_000);
      await term.startSession("one of the runner's own");
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: term.url });
      await page.goto(`${term.url}/`);
      const termRow = page.locator(".session", { hasText: first });
      await termRow.waitFor();
      check((await termRow.getAttribute("title"))?.includes("started in the terminal"), "where a session began is in its row's tooltip");
      await termRow.click();
      await outcome().filter({ hasText: "hello from the terminal" }).waitFor();
      check(true, "its history is read from the transcript");
      await page.locator("#head-more").click();
      await page.locator(".menu-item", { hasText: "Continue in terminal" }).click();
      await page.locator("#undo", { hasText: "Copied: paste it in a terminal" }).waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      check(copied === `cd ${work} && claude --resume term-1`, `Continue in terminal, in the menu, copies the command that continues it and says so (${copied})`);
      // A turn arrives from the terminal: the transcript grows while the runner runs nothing.
      const typedThere = "typed in the terminal";
      transcripts.write("term-1", work, [userEntry(typedThere)]);
      await page.locator("#meta", { hasText: "in the terminal" }).waitFor();
      await asked().filter({ hasText: typedThere }).waitFor();
      check((await page.locator('#meta[data-state="running"]').count()) === 1, "a turn arriving from the terminal: its prompt is on the sheet, and the head says where it works");
      check(!(await page.locator("#reply-text").isDisabled()), "the answer field stays on");
      await shot("chat-terminal-turn-light");
      const replyBox = page.locator("#reply-text");
      const here = "and this from cleat";
      await replyBox.fill(here);
      await replyBox.press("Enter");
      const anyway = page.locator("#reply-hint button", { hasText: "Send anyway" });
      await anyway.waitFor();
      check((await page.locator("#reply-hint").textContent())?.startsWith("It looks open in a terminal."), "a reply answered 409 'open in a terminal' says so inline");
      check((await replyBox.inputValue()) === here && (await asked().textContent()) === typedThere, "the typed text is kept, and nothing was added to the sheet");
      await shot("chat-send-anyway-light");
      const bodies: unknown[] = [];
      page.on("request", (req: Any) => {
        if (req.method() === "POST" && req.url().endsWith("/messages")) bodies.push(req.postDataJSON());
      });
      await anyway.click();
      await outcome().filter({ hasText: `You said: ${here}` }).waitFor();
      check(JSON.stringify(bodies) === JSON.stringify([{ prompt: here, force: true }]), "'Send anyway' repeats the request with force: true, and it goes through");
      await tied();
      check((await replyBox.inputValue()) === "" && (await page.locator("#reply-hint button").count()) === 0, "then the field is empty and the offer gone");
    } finally {
      await term.stop();
    }
  }

  // ---- a tool call that needs approval: one row above the answer field ----
  const waiting = await api.startSession("this one needs approval");
  await page.goto(`${runner.url}/?session=${waiting.id}`);
  const allow = ask().locator("button.primary");
  const deny = ask().locator("button.ask-deny");
  await allow.waitFor();
  check((await page.locator(".ask-place .ask").count()) === 1 && (await ask().locator(".ask-words").textContent()) === "Let it write fake.txt?", "a call that needs approval is one question above the answer field");
  check((await ask().locator(".ask-full").textContent()) === `${api.dir}/work/fake.txt` && (await ask().locator(".ask-why").textContent()) === "the fake agent asks before it writes", "with the whole path and why");
  await ask().locator("summary").click();
  check((await ask().locator(".ask-added").textContent()) === "fake", "and what would be written, one press away");
  check((await allow.textContent()) === "Allow" && (await deny.textContent()) === "Deny", "Allow and Deny");
  check((await page.locator(".turn-work .working").getAttribute("data-asking")) !== null && (await page.locator(".working-word").textContent()) === "Waiting for you", "the mark waits too, and says so");
  check((await page.locator('.group[data-group="needs"] .session[aria-current="true"] .entry-line[data-tone="sand"]').textContent()) === "Let it write fake.txt?", "in the list it is under Needs you, its question in sand");
  check((await box.getAttribute("placeholder")) === "Tell Claude something for after this" && (await page.locator("#reply-hint").textContent()) === "", "the field says it is for after this, and no line sends the person elsewhere");
  const gap = await page.evaluate(() => document.querySelector(".working")!.getBoundingClientRect().top - document.getElementById("meta")!.getBoundingClientRect().bottom);
  check(gap < 40, `with nothing between them the mark is close under the head (${Math.round(gap)}px)`);
  check((await page.evaluate(() => document.activeElement?.id)) !== undefined && !(await allow.evaluate((el: Element) => el === document.activeElement)), "Allow never takes the keyboard by itself");
  check(!(await box.isDisabled()), "and the answer field stays on, to queue a reply");
  await shot("chat-approval-open-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("chat-approval-open-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await allow.click();
  await outcome().filter({ hasText: "The tool call was allowed." }).waitFor();
  await tied();
  check(await page.locator(".ask-place").isHidden(), "allowed, the turn goes on and the question is gone");
  await page.reload();
  await tied();
  await fold().click();
  const decision = steps().locator(".step-ask");
  check((await decision.getAttribute("data-state")) === "allow" && (await decision.locator(".tool-mark").textContent()) === "allowed", "after a reload what was asked is among the steps, with the answer");
  await decision.locator("summary").click();
  check((await decision.locator(".tool-why").textContent()) === "the fake agent asks before it writes" && (await decision.locator(".tool-after").textContent()) === "fake", "and opens to all of it");
  await shot("chat-approval-decided-light");
  // Deny, and an answer the runner no longer takes.
  const second = await api.startSession("this needs approval as well");
  await page.goto(`${runner.url}/?session=${second.id}`);
  await deny.waitFor();
  await page.waitForTimeout(700);
  const approvalRoute = `**/api/sessions/${second.id}/approvals/*`;
  await page.route(approvalRoute, (route: Any) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "no such open approval" }) }));
  await allow.click();
  await ask().locator(".ask-error", { hasText: "Couldn’t send it: it is no longer waiting" }).waitFor();
  check((await ask().locator("button:not([disabled])").count()) === 2, "an answer the runner refuses is said quietly under the question, which stays");
  await page.unroute(approvalRoute);
  await deny.click();
  await outcome().filter({ hasText: "The tool call was denied." }).waitFor();
  check(true, "Deny denies it, and the turn goes on");
  await tied();

  // ---- an agent's questions, from the keyboard ----
  {
    const q = await api.startSession("please ask me something");
    await page.goto(`${runner.url}/?session=${q.id}`);
    await ask().locator(".questions").waitFor();
    const shown = () => ask().locator(".question:not([hidden]) .question-words").allTextContents();
    check((await shown()).join() === "Which colour should the button be?" && (await ask().locator(".question:not([hidden]) .question-at").textContent()) === "1 of 2", "questions: one at a time, and which of how many it is");
    check((await allow.textContent()) === "Next" && (await allow.isDisabled()) && (await ask().locator(".ask-back").isHidden()), "Next waits for an answer, and there is nothing to go back to");
    const whole = (await page.evaluate(() => {
      const body = document.querySelector(".ask-questions .ask-body")!;
      return { all: body.scrollHeight <= body.clientHeight + 1, more: (document.querySelector(".ask-more") as HTMLElement).hidden };
    })) as { all: boolean; more: boolean };
    check(whole.all && whole.more, "all of the question is in sight");
    await shot("chat-question-light");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("chat-question-dark");
    await page.emulateMedia({ colorScheme: "light" });
    await ask().locator("input[type=radio]").first().focus();
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(400);
    check((await shown()).join() === "Which colour should the button be?", "an arrow key picks, and stays");
    await page.keyboard.press("Enter");
    check((await shown()).join() === "Which pages should get it?" && (await allow.textContent()) === "Answer" && (await allow.isDisabled()), "Enter goes on to the next, and the last one has Answer, off until it is answered");
    check(await page.evaluate(() => (document.activeElement as HTMLInputElement).type === "checkbox"), "the keyboard is on its first option");
    await page.keyboard.press("Enter");
    check((await ask().count()) === 1 && (await shown()).join() === "Which pages should get it?", "Enter with nothing answered sends nothing");
    await shot("chat-question-last");
    await ask().locator(".ask-back").click();
    check((await shown()).join() === "Which colour should the button be?" && (await ask().locator("input[type=radio]").nth(1).isChecked()), "Back: the first one again, with what was picked");
    // Slower than the next question comes: its second click lands on what came.
    const green = (await ask().locator(".option", { hasText: "Green" }).boundingBox())!;
    await page.mouse.click(green.x + 60, green.y + 10);
    await page.waitForTimeout(260);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(300);
    check((await shown()).join() === "Which pages should get it?" && (await ask().locator("input[type=checkbox]:checked").count()) === 0, "a click on an option goes on by itself, and a double click picks nothing in the next one");
    await page.waitForTimeout(700);
    await ask().locator("input[type=checkbox]").first().focus();
    await page.keyboard.press("1");
    check((await ask().locator("input[type=checkbox]").first().isChecked()) && !(await allow.isDisabled()), "a digit picks");
    await page.keyboard.press("Enter");
    await outcome().filter({ hasText: "You answered: Which colour should the button be? Green; Which pages should get it? Chat" }).waitFor();
    check(true, "Enter on the last one answers: the agent has the words");
    await tied();
    await fold().click();
    await steps().locator(".step-ask summary").click();
    check((await steps().locator(".question-answers").textContent())?.includes("Green"), "and the steps keep what was asked and answered");
  }

  // ---- another session that waits: one line at the foot, answered there, and never the wrong one ----
  {
    const other = testRunner();
    try {
      const calm = await other.startSession("a calm one");
      await page.goto(`${other.url}/?session=${calm.id}`);
      await tied();
      const a = await other.startSession("First waits: needs approval");
      await ask().waitFor();
      check((await ask().locator(".ask-words").textContent()) === "First waits: needs approval asks: Let it write fake.txt?" && (await ask().locator(".ask-full").textContent())?.endsWith("/work/fake.txt"), "another session that waits is one line at the foot: its name, its question, the whole path");
      await shot("chat-foreign-ask-light");
      const at = async () => JSON.stringify(await allow.boundingBox());
      await allow.hover();
      const before = await at();
      const b = await other.startSession("Second waits: needs approval");
      await page.locator('.group[data-group="needs"] .session').nth(1).waitFor();
      await page.waitForTimeout(300);
      check((await at()) === before && (await ask().getAttribute("data-session")) === a.id, "a second one that comes while the pointer is on Allow moves nothing");
      // Answered elsewhere while the pointer is on it: the place keeps it, unusable, and doesn't show the next.
      const pendingOf = async (id: string) => ((await (await other.get(`/api/sessions/${id}/events`)).json()) as { events: Any[] }).events.find((e) => e.kind === "approval_request").approvalId as string;
      await other.post(`/api/sessions/${a.id}/approvals/${await pendingOf(a.id)}`, { decision: "deny" });
      await page.locator(".ask[data-over]").waitFor();
      check((await ask().getAttribute("data-session")) === a.id && (await ask().locator("button:not([disabled])").count()) === 0, "answered elsewhere, it stays under the pointer with its buttons off: the next is not swapped in there");
      await page.mouse.move(400, 5);
      await page.locator(`.ask[data-session="${b.id}"]`).waitFor();
      check(true, "once the pointer has left, the next one shows");
      const sent: string[] = [];
      page.on("request", (req: Any) => req.method() === "POST" && req.url().includes("/approvals/") && sent.push(req.url()));
      await allow.evaluate((el: HTMLElement) => el.click());
      await page.waitForTimeout(100);
      check(sent.length === 0, "and takes no press in its first moment");
      await page.waitForTimeout(700);
      await allow.click();
      await page.locator(".ask-place").waitFor({ state: "hidden" });
      check(sent.length === 1 && sent[0]!.includes(b.id), "Allow there answers that session, and only that one");
      const c = await other.startSession("Third: ask me something");
      await ask().locator("button", { hasText: "Answer" }).waitFor();
      check((await ask().locator(".ask-words").textContent()) === "Third: ask me something asks: Which colour should the button be?", "a question from another session says what it asks");
      await page.waitForTimeout(700);
      await ask().locator("button", { hasText: "Answer" }).click();
      await ask().locator(".questions").waitFor();
      check(new URL(page.url()).searchParams.get("session") === c.id, "and Answer goes to its sheet, where the options are");
    } finally {
      await other.stop();
    }
  }

  // ---- untrusted text, a failed call, a long result, an unknown event ----
  await page.goto(`${runner.url}/`);
  await unfold(page);
  await page.locator(".session", { hasText: "<img" }).click();
  check(new URL(page.url()).searchParams.get("session") === hostileId, "clicking a session selects it and puts it in the URL");
  await page.goto(`${runner.url}/?session=${hostileId}`);
  await page.locator(".turn-took", { hasText: "4s · $0.03" }).waitFor();
  check((await page.locator('.session[aria-current="true"] .entry-title').textContent()) === HOSTILE, "/?session=<id> opens that session; how long it took and its cost are beside the steps");
  await page.locator("#head-more").click();
  check((await text(".menu:not([hidden]) .menu-item")).join(",") === "Rename,Pin,Fork,Archive,Delete", "a session with no Claude Code session id has no 'Continue in terminal'");
  await page.keyboard.press("Escape");
  check((await page.locator(`.session-item[data-id="${hostileId}"] .entry-time`).textContent()) === "3h", "the list shows a short relative time");
  check((await asked().textContent()) === "second line", "under a title that is its first line comes the rest of what was asked");
  check((await text(".turn-pictures .attachment"))[0] === "Picture /mnt/c/Users/x/AppData/Local/Temp/cleat/clip-1.png", "an imagePath the runner does not keep is shown as its path");
  check((await text(".outcome p"))[0] === `Markup stays text: ${HOSTILE}` && (await text(".outcome p code"))[0] === "bun test" && (await text(".outcome pre.code-block"))[0] === `const html = '${HOSTILE}';`, "the outcome's markup is text, its code is code");
  await fold().click();
  const bad = steps().locator("details.tool").first();
  check((await bad.locator(".tool-mark").textContent()) === "didn’t work" && (await bad.locator(".tool-line").textContent()) === `/tmp/${HOSTILE}.txt`, "a call that failed says so, with its path");
  await bad.locator("summary").click();
  check((await bad.locator(".tool-result").textContent())?.startsWith(`${HOSTILE}\nline 1\n`) && !(await bad.locator(".tool-result").textContent())?.includes("the last line"), "its long result is text, and cut");
  await shot("chat-tool-open-light");
  await bad.locator("button.show-all").click();
  check((await bad.locator(".tool-result").textContent())?.endsWith("the last line"), "'Show all' shows all of it");
  check((await text(".step-note")).some((n) => n.includes("compacted")), "an unknown event kind is a quiet one-line note");
  const decided = steps().locator(".step-ask");
  check((await decided.count()) === 3 && (await text(".step-ask .tool-mark")).join(",") === "not answered,denied,allowed", "each approval says what was decided, or that nobody answered before the turn ended");
  await decided.nth(1).locator("summary").click();
  check((await decided.nth(1).locator(".tool-input").textContent()) === `echo ${HOSTILE}` && (await decided.nth(1).locator(".tool-why").textContent()) === `because ${HOSTILE}`, "a Bash approval shows its command, and markup in it and in the reason is text");
  await decided.nth(2).locator("summary").click();
  const json = decided.nth(2).locator(".tool-input");
  check((await json.textContent())?.startsWith(`{\n  "query": ${JSON.stringify(HOSTILE)}`) && !(await json.textContent())?.includes("row 39"), "another tool's input is shown as JSON, cut");
  await decided.nth(2).locator("button.show-all").click();
  check((await json.textContent())?.includes("row 39"), "'Show all' shows the whole input");
  check((await page.locator("body img, body script").count()) === 0 && (await page.evaluate(() => (window as Any).__xss)) === undefined, "markup in a title, a prompt, an answer, a tool's name and a result made no element and ran nothing");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("chat-steps-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 390, height: 720 });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "nothing scrolls sideways at 390 wide");
  await shot("chat-narrow-light");
  await page.setViewportSize({ width: 1100, height: 720 });

  // ---- every markdown construct, in light and dark ----
  await page.goto(`${runner.url}/?session=${markdownId}`);
  await outcome().filter({ hasText: "SPRING MEETUP" }).waitFor();
  const mdWrong = (await page.evaluate(markdownProblems, [MARKDOWN_EXPECTED])) as string[];
  check(mdWrong.length === 0, `every markdown construct is drawn, links only to http(s) and mailto, and nothing widens the sheet (${mdWrong.join("; ") || "all there"})`);
  check((await page.evaluate(() => (window as Any).__xss)) === undefined, "and nothing in it ran");
  check((await asked().textContent()) === "Show me **every** construct", "what was asked stays plain text");
  await page.setViewportSize({ width: 1100, height: 1500 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await shot(`chat-markdown-${scheme}`);
  }
  await page.setViewportSize({ width: 600, height: 1600 });
  await shot("chat-markdown-narrow-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1100, height: 720 });

  // ---- how every kind of turn reads (sheet-sessions.ts) ----
  {
    const cdir = mkdtempSync(join(tmpdir(), "cleat-chat-cases-"));
    const cwd = "/nowhere/cleat";
    const DAY = 86_400_000;
    const plan = "# The plan\n\n1. Read it\n2. Write it";
    const extra: Seed[] = [
      { title: "A plan and a helper", ago: 2 * DAY, events: [user("Plan it, then do it"), ...call("Agent", { description: "Find the callers", prompt: "Find every caller", subagent_type: "Explore" }, "Four callers."), { kind: "approval_request", approvalId: "p1", toolUseId: "plan-1", toolName: "ExitPlanMode", input: { plan } }, { kind: "approval_resolved", approvalId: "p1", decision: "allow" }, { kind: "auto_denied", toolUseId: "d1", toolName: "Bash", input: "curl example.com", reason: "it reaches the network" }, { kind: "permission_mode", requested: "auto", mode: "default" }, says("Planned, and done."), done()] },
      { title: "The runner went away", ago: 2 * DAY + 1000, meta: { status: "error" }, events: [user("Do a long thing"), says("Halfway there."), { kind: "approval_request", approvalId: "r1", toolName: "Bash", input: { command: "git push" } }, { kind: "approval_resolved", approvalId: "r1", decision: "deny" }, { kind: "error", message: "Cleat restarted" }] },
      { title: "A very long prompt", ago: 2 * DAY + 2000, events: [user(`${"Please look at every file in the folder and say what it is for. ".repeat(12)}\n\nThen stop.`), says("Done."), done()] },
      { title: "Forty turns", ago: 2 * DAY + 3000, events: longSession(40, 50) },
      ...Array.from({ length: 300 }, (_, i) => ({ title: `Number ${i}`, ago: (4 + i) * DAY, events: [user("x"), says("y"), done()] })),
    ];
    const ids = seedSessions(join(cdir, "data"), cwd, [...deckSeeds(cwd), ...extra]);
    const c = testRunner({ dir: cdir });
    const open = async (title: string) => {
      await page.goto(`${c.url}/?session=${ids[title]}`);
      await page.locator("#title", { hasText: title }).waitFor();
      await page.locator(".turn:not([data-past])").waitFor();
    };
    const note = page.locator(".turn:not([data-past]) .turn-note");
    const changed = () => page.locator(".turn:not([data-past]) .changed-file").evaluateAll((els: Element[]) => els.map((e) => [...e.children].map((x) => x.textContent).join(" "))) as Promise<string[]>;
    try {
      await open("Installer: calm output");
      check((await outcome().textContent()) === "One calm line per step, and every failure links to its own page. PR #117 is merged.", "slide 12: the outcome, alone, in reading size");
      check((await changed()).join("|") === "src/cli/errors.ts +212|site/error/index.html +148|src/cli/ui.ts +31 −40", `what changed, with real counts (${(await changed()).join("|")})`);
      check((await fold().textContent()) === "The 14 steps", "and The 14 steps");
      await shot("sheet-12-light");
      await page.emulateMedia({ colorScheme: "dark" });
      await shot("sheet-12-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await fold().click();
      check((await steps().locator("details.tool").count()) === 14 && (await steps().locator(".step-text").count()) === 2, "opened: the 14 calls and what was said between them, in order");
      await shot("sheet-steps-light");

      await open("Self-test on the linux layout");
      await page.locator('.session[aria-current="true"] .entry-line', { hasText: "Didn’t finish: no display" }).waitFor();
      check((await page.locator("#meta").textContent())?.includes("didn’t finish") && (await note.locator(".turn-why").textContent()) === "Didn’t finish: no display" && (await note.locator(".turn-more").textContent()) === "The self-test needs a desktop to open its window on." && (await page.locator('.session[aria-current="true"] .entry-line').textContent()) === "Didn’t finish: no display", "an error says it didn't finish and why, whole on the sheet and in a few words in the list");
      await shot("sheet-failed-light");
      await open("Tidy the release notes");
      check((await note.textContent()) === "You stopped it here." && (await outcome().textContent()) === "Reading them now.", "a turn the person stopped keeps what it had said");
      await open("Bump the fonts");
      check((await note.textContent()) === "It finished without a word." && (await outcome().isHidden()), "a turn with no text at all says so");
      await open("Rename the settings keys");
      check((await outcome().textContent()) === "I'll rename them in one pass." && (await asked().isHidden()), "with no closing text, the last thing it said stands");
      await open("Moved from the terminal");
      check((await outcome().textContent()) === "Both are from the same author." && (await page.locator(".turn-took:visible").count()) === 0 && (await fold().count()) === 1 && (await fold().isHidden()), "a session from a terminal, without times or steps, is only its words");
      await open("Port the parser");
      check((await changed()).map((x) => x.split(" ")[0]).join("|") === "src/parser.ts|src/parser.py", `Codex's changes are named, without counts it never gave (${(await changed()).join("|")})`);
      await open("The runner went away");
      check((await note.textContent())?.includes("Cleat restarted") && (await outcome().textContent()) === "Halfway there.", "a turn the runner lost says so, under what it had said");

      await open("A plan and a helper");
      await fold().click();
      check((await text(".turn:not([data-past]) .turn-steps .tool-name")).join(",").includes("Asked you"), "a helper's call and a plan are steps");
      await steps().locator(".step-ask summary").click();
      check((await steps().locator(".step-ask .md h1").textContent()) === "The plan", "the plan reads as it was written");
      const notes = await text(".step-note");
      check(notes.some((n) => n.startsWith("Wasn’t allowed: Bash curl example.com")) && notes.some((n) => n.includes("default mode")), "what auto mode refused, and the mode it fell back to, are said");

      await open("A very long prompt");
      check((await asked().getAttribute("data-clip")) !== null && (await asked().boundingBox()).height <= 24, "a long prompt is one line");
      await asked().click();
      check((await asked().locator("button").getAttribute("aria-expanded")) === "true" && (await asked().boundingBox()).height > 60, "until it is pressed");

      await open("Why is the dock slow to open?");
      check((await past.count()) === 2 && (await outcome().textContent())?.includes("now fails"), "several turns: the newest is the sheet, the ones before it two lines each");
      await shot("sheet-turns-light");

      const started = Date.now();
      await open("Forty turns");
      const nodes = await page.evaluate(() => document.querySelectorAll("#stream *").length);
      check((await page.locator(".earlier").textContent()) === "37 earlier turns" && nodes < 400, `forty turns of fifty steps draw the newest and two rows (${nodes} elements, ${Date.now() - started} ms)`);
      await page.locator(".earlier").click();
      check((await past.count()) === 39 && (await page.locator(".earlier").isHidden()), "the 37 earlier ones are one press away");
      await past.first().locator(".turn-row").click();
      check((await past.first().locator("button.fold-link").textContent()) === "The 50 steps", "and each still has all it did");

      check((await text(".entry-group")).at(-1) !== "Earlier" && (await page.locator(".session").count()) < 200 && /^\d{3} older sessions$/.test((await page.locator("button.sunk").textContent()) as string), "hundreds of sessions, none of them new: today's, and one line for the rest (D0100)");
      await unfold(page);
      check((await text(".entry-group")).join(",") === "Today,Yesterday,Earlier" || (await text(".entry-group")).join(",") === "Today,Earlier", `a press lists them in groups by day (${(await text(".entry-group")).join(", ")})`);
      check((await page.locator(".session").count()) >= 300, "with hundreds of sessions in it");
      const rowsWide = await page.evaluate(() => document.querySelector(".sessions")!.scrollWidth <= document.querySelector(".sessions")!.clientWidth);
      check(rowsWide, "none wider than it");

      // Under 700px the list and the sheet take turns.
      await page.setViewportSize({ width: 390, height: 760 });
      await open("Installer: calm output");
      check((await page.locator(".sidebar").isHidden()) && (await page.locator("#back").isVisible()), "at phone width a link to a session is its sheet alone, with a way back");
      await shot("sheet-narrow-light");
      await page.locator("#back").click();
      check((await page.locator(".main").isHidden()) && (await page.locator(".sidebar").isVisible()), "to the list");
      await shot("sheet-narrow-list-light");
      await unfold(page);
      await page.locator(".session", { hasText: "Calendar: week view" }).click();
      await page.locator("#title", { hasText: "Calendar" }).waitFor();
      check(await page.locator(".main").isVisible(), "and a press on a row opens its sheet");
      await page.goto(`${c.url}/`);
      await page.locator("button.sunk").waitFor();
      check(await page.locator(".main").isHidden(), "without a session in the address it opens on the list");
      await page.setViewportSize({ width: 1100, height: 720 });
    } finally {
      await c.stop();
    }
  }

  // ---- calm water, and what the agent offers to do next (D0100) ----
  {
    const dir = mkdtempSync(join(tmpdir(), "cleat-chat-calm-"));
    const ids = seedSessions(join(dir, "data"), dir, [
      { title: "Flaky test", ago: 2 * 60_000, events: [user("Fix the flaky test"), says("It has its own clock now.\n\nWant me to commit it, or look for the same mistake in the other tests?"), done()] },
      { title: "Plain answer", ago: 3 * 60_000, events: [user("Is it merged?"), says("It is merged."), done()] },
      { title: "Cut off", ago: 4 * 60_000, meta: { status: "error", claudeSessionId: null }, events: [user("Tidy the list"), says("Looking at it."), { kind: "error", message: "Cleat restarted" }] },
      { title: "Days ago", ago: 5 * 24 * 60 * 60_000, events: [user("Old"), says("Yes."), done()] },
    ]);
    const c = testRunner({ dir, driver: fakeDriver(5) });
    const fresh = await browser.newContext({ viewport: { width: 1100, height: 720 }, colorScheme: "light" });
    try {
      const p = await fresh.newPage();
      await p.goto(`${c.url}/`);
      await p.locator("#calm .calm-title", { hasText: "Nothing needs you" }).waitFor();
      check((await p.locator(".session").count()) === 3 && (await p.locator("button.sunk").textContent()) === "1 older session", "nothing going on, the chat opens on calm water, beside today's sessions and a line for the older ones");
      check((await p.locator("#reply-text").isHidden()) && (await p.locator(".calm-water").evaluate((el: Element) => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage)).includes("water-day.webp"), "with the still water in daylight, and no field for nobody");
      await p.screenshot({ path: join(shots, "chat-calm-light.png") });
      await p.locator("button.sunk").click();
      check((await p.locator(".session").count()) === 4 && (await p.locator("button.sunk").count()) === 0, "a press lists those too");
      await p.locator(".session", { hasText: "Flaky test" }).click();
      await p.locator(".next-step").first().waitFor();
      const offers = p.locator(".next-step .next-words");
      check((await offers.allTextContents()).join("|") === "Commit it|Look for the same mistake in the other tests", "what the agent asks is over the answer field, as the person's answers");
      check((await p.locator("#calm").isHidden()) && (await p.locator("#reply-text").isVisible()), "and the water is gone");
      await p.screenshot({ path: join(shots, "chat-next-light.png") });
      await p.locator("#reply-text").focus();
      await p.keyboard.press("ArrowUp");
      await p.keyboard.press("ArrowUp");
      await p.keyboard.press("Enter");
      check((await p.locator("#reply-text").inputValue()) === "Commit it" && (await p.evaluate(() => document.activeElement?.id)) === "reply-text", "Up from the empty field reaches them, Enter puts one in the field");
      check((await p.locator(".next-step:visible").count()) === 0 && (await p.locator(".turn").count()) === 1, "and sends nothing: the field has it, the offers go");
      await p.locator("#reply-text").fill("");
      await p.locator(".next-step").first().waitFor();
      check(true, "emptied, they are back");
      await p.goto(`${c.url}/?session=${ids["Plain answer"]}`);
      await p.locator("#title", { hasText: "Plain answer" }).waitFor();
      await p.locator(".turn").first().waitFor();
      check((await p.locator(".next-step:visible").count()) === 0, "an answer that offers nothing has none");
      check(await p.locator(".go-on").isHidden(), "nor has one that finished a Continue");
      await p.goto(`${c.url}/?session=${ids["Cut off"]}`);
      await p.locator(".go-on").waitFor();
      check((await p.locator(".go-on:visible").count()) === 1 && (await p.locator("#reply-hint").textContent()) === "", "one that was cut off has one button: Continue");
      await p.screenshot({ path: join(shots, "chat-continue-light.png") });
      await p.locator(".go-on").click();
      // It had no conversation yet, so it is asked the same again.
      await p.locator(".outcome", { hasText: "You said: Tidy the list" }).waitFor();
      await p.locator(".go-on").waitFor({ state: "hidden" });
      check((await p.locator(".turn").count()) === 2, "a press and it goes on, with the button gone");
      await p.locator("#title").click();
      await p.keyboard.press("Escape");
      await p.locator("#calm").waitFor();
      check(!p.url().includes("session="), "Esc puts the sheet away: calm water again");
    } finally {
      await fresh.close();
      await c.stop();
    }
  }

  // ---- inside the dock (D0042): dark, its way back, and nothing that leaves the island ----
  {
    const ids = [hostileId, session.id];
    await page.goto(`${runner.url}/?embed=dock&session=${ids[1]}`);
    await tied();
    check((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgba(0, 0, 0, 0)" && !(await page.locator(".sidebar .new-task").isVisible()), "in the dock the page has no ground of its own, and New task is in the strip over it");
    check((await page.evaluate(() => document.activeElement === document.body)), "it takes no keyboard before the dock shows it");
    await page.evaluate((id: string) => (window as Any).cleatEmbed.show(id), ids[0]);
    await page.locator("#title", { hasText: HOSTILE }).waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "reply-text");
    check((await page.evaluate(() => (window as Any).cleatEmbed.selected())) === hostileId, "shown on a session, it has the keyboard in its answer field");
    await page.evaluate(() => {
      document.documentElement.style.background = "black";
    });
    await shot("sheet-embed-dark");
    await page.evaluate(() => (window as Any).cleatEmbed.hide());
    check(await page.evaluate(() => document.activeElement === document.body), "hidden, it lets go of it");
  }

  // ---- from session to session by the keyboard (D0040) ----
  {
    await page.goto(`${runner.url}/`);
    await unfold(page);
    await page.locator(".session").first().click();
    await tied();
    const order: string[] = await page.locator(".session-item").evaluateAll((all: HTMLElement[]) => all.map((e) => e.dataset.id!));
    check(order.length > 2, `the list has sessions to step through (${order.length})`);
    const on = async (id: string | undefined) => (await page.locator('.session[aria-current="true"]').evaluateAll((all: Element[]) => all.map((e) => (e.closest(".session-item") as HTMLElement).dataset.id))).join() === id;
    const focusOn = () => page.evaluate(() => document.activeElement?.id || (document.activeElement?.closest(".session-item") as HTMLElement | null)?.dataset.id);
    await page.locator(".session").first().click();
    await page.locator("#reply-text").focus();
    await page.keyboard.type("half a reply");
    await page.keyboard.press("Alt+ArrowDown");
    check((await on(order[1])) && (await page.locator("#reply-text").inputValue()) === "", "Option+Down in the answer field shows the next session of the list");
    await page.keyboard.press("Control+Tab");
    check(await on(order[2]), "Ctrl+Tab the one after");
    await page.keyboard.press("Control+Shift+Tab");
    await page.keyboard.press("Alt+ArrowUp");
    check((await on(order[0])) && (await page.locator("#reply-text").inputValue()) === "half a reply", "Ctrl+Shift+Tab and Option+Up go back, to the words left there");
    await page.keyboard.press("Alt+ArrowUp");
    check(await on(order[0]), "and stop at the first");
    await page.locator("#reply-text").fill("");
    await page.locator(".session").first().focus();
    await page.keyboard.press("Alt+ArrowDown");
    check((await on(order[1])) && (await focusOn()) === order[1], "on a row, the keyboard moves along the rows");
    await page.locator("#search").focus();
    await page.keyboard.press("Alt+ArrowDown");
    check((await on(order[2])) && (await focusOn()) === "search", "in the search, it stays there");
  }

  // ---- heard, held and hit (D0093) ----
  {
    await page.goto(`${runner.url}/?session=${session.id}`);
    await tied();
    check((await page.locator("#said").textContent()) === "" && (await page.locator("#stream, #stream *").evaluateAll((all: Element[]) => all.filter((e) => e.matches("[aria-live], [role=log], [role=status], [role=alert]")).length)) === 0, "the sheet itself is not live, and what was there already is not read out");
    const field = page.locator("#reply-text");
    await field.fill("please count slowly");
    await field.press("Enter");
    await page.locator('#meta[data-state="running"]').waitFor();

    // New pages come while a reply is half written and another is queued.
    await field.fill("queued over the reload");
    await field.press("Enter");
    await page.locator(".queued", { hasText: "queued over the reload" }).waitFor();
    await page.locator(".queued-remove").focus();
    await page.keyboard.press("Enter");
    check((await page.locator(".queued").count()) === 0 && (await page.evaluate(() => document.activeElement?.id)) === "reply-text", "a queued reply taken away with the keyboard leaves it in the field");
    await field.fill("after the reload");
    await field.press("Enter");
    await field.fill("half a thought");
    await page.reload();
    await page.locator(".queued", { hasText: "after the reload" }).waitFor();
    check((await field.inputValue()) === "half a thought", "over a reload the field keeps what was typed, and the queue what waits");
    const sentTimes = async () => ((await (await fetch(`${runner.url}/api/sessions/${session.id}/events`)).json()) as Any).events.filter((e: Any) => e.kind === "user" && e.text === "after the reload").length;
    for (let i = 0; i < 300 && (await sentTimes()) === 0; i++) await page.waitForTimeout(100);
    await page.reload();
    await tied();
    await page.waitForTimeout(500);
    check((await sentTimes()) === 1 && (await page.locator(".queued").count()) === 0, "the queued one then goes in, once");
    check((await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("cleat.kept")).length)) === 0, "and nothing is kept twice");
    await field.fill("");

    const small = await page.evaluate(() =>
      [...document.querySelectorAll(".app :is(button, a.button, select)")]
        .filter((e) => (e as HTMLElement).offsetParent !== null && !e.closest("select ~ *, select > *"))
        .map((e) => ({ name: e.id || e.className, r: e.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && (r.width < 24 || r.height < 24))
        .map(({ name, r }) => `${name} ${Math.round(r.width)}x${Math.round(r.height)}`));
    check(small.length === 0, `every control is at least 24 px each way (${small.join(", ")})`);
  }
  {
    const said = await context.newPage();
    const live = await api.startSession("hello there");
    await said.goto(`${runner.url}/?session=${live.id}`);
    await tied(said);
    await said.evaluate(() => {
      const w = window as Any;
      w.heard = [];
      new MutationObserver(() => w.heard.push(document.getElementById("said")!.textContent)).observe(document.getElementById("said")!, { childList: true, characterData: true, subtree: true });
    });
    await said.locator("#reply-text").fill("please use tool and tell me");
    await said.locator("#reply-text").press("Enter");
    await said.locator("#said", { hasText: "You said: please use tool" }).waitFor();
    const heard = (await said.evaluate(() => (window as Any).heard)) as string[];
    check(heard.filter((t) => t.includes("You said")).length === 1 && heard.length <= 5 && !heard.some((t) => /\d+s\b/.test(t)), `a turn is told in a few words, its outcome once (${heard.join(" | ")})`);
    await said.close();
  }

  // ---- staying where the person reads ----
  await page.goto(`${runner.url}/?session=${hostileId}`);
  await fold().click();
  await steps().locator("details.tool").first().locator("summary").click();
  await steps().locator("button.show-all").first().click();
  const atBottom = () => page.evaluate(() => {
    const s = document.getElementById("scroller")!;
    return s.scrollHeight - s.scrollTop - s.clientHeight < 4;
  });
  await page.evaluate(() => (document.getElementById("scroller")!.scrollTop = 0));
  await page.waitForTimeout(100);
  check(!(await atBottom()), "the person can scroll up in a long sheet");

  // ---- the runner goes away and comes back ----
  const port = runner.port;
  await runner.stop();
  await page.locator("#connection", { hasText: "Reconnecting" }).waitFor();
  check(true, "when the WebSocket closes the page says 'Reconnecting'");
  runner = startServer({ ...api.config, port });
  await page.locator("#connection").waitFor({ state: "hidden" });
  check(true, "and it reconnects by itself");
  const post = (path: string, body: unknown) => fetch(runner.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const later = "started after the restart";
  check((await post("/api/sessions", { workspace: "work", prompt: later })).status === 201, "a session starts on the restarted runner");
  await page.locator(".session", { hasText: later }).waitFor();
  check((await text(".session .entry-title"))[0] === later, "a session started afterwards is the first in the list");
  check((await page.locator('.session[aria-current="true"] .entry-title').textContent()) === HOSTILE, "without taking the selection");
  const left = (await page.evaluate(() => [document.getElementById("scroller")!.scrollTop, document.getElementById("scroller")!.scrollHeight, document.getElementById("scroller")!.clientHeight])) as number[];
  check(left[0] === 0 && !(await atBottom()), `and the sheet stays where the person scrolled to (${left.join(", ")})`);

  // ---- managing sessions: search, filter, menu, rename, pin, fork, archive with undo, delete, stop ----
  {
    const mdir = mkdtempSync(join(tmpdir(), "cleat-chat-manage-"));
    {
      // A session in another workspace, for the filter.
      const store = new Store(join(mdir, "data"));
      const when = new Date(Date.now() - 60 * 60_000).toISOString();
      store.create({ id: crypto.randomUUID(), claudeSessionId: "fake-gamma", workspace: "elsewhere", cwd: "/nowhere", title: "gamma notes", status: "idle", createdAt: when, updatedAt: when, lastSeq: 0, source: "cleat" });
    }
    const transcripts = new MemoryTranscripts();
    const m = testRunner({ dir: mdir, driver: fakeDriver(5), sync: { transcripts, pollMs: 50, idleMs: 400 } });
    try {
      const work = m.config.workspaces.find((w) => w.name === "work")!.path;
      transcripts.write("term-m", work, [userEntry("from the terminal"), assistantEntry("hi")], Date.now() - 5 * 60_000);
      const listed = async () => ((await (await m.get("/api/sessions")).json()) as { sessions: { id: string; title: string }[] }).sessions;
      const alpha = await m.startSession("alpha task");
      const beta = await m.startSession("beta task");
      await page.goto(`${m.url}/?session=${alpha.id}`);
      const row = (t: string) => page.locator(".session-item", { hasText: t });
      await page.locator("#sessions .session").first().waitFor();
      await unfold(page);
      await row("from the terminal").waitFor();
      await tied();
      const titles = () => text(".session-item .entry-title");

      // Search and filter.
      await page.locator("#search").fill("alpha");
      check((await titles()).join("|") === "alpha task", "the search box narrows the list to titles that match, as you type");
      await page.locator("#search").fill("elsewhere");
      check((await titles()).join("|") === "gamma notes", "it matches the workspace too");
      await page.locator("#search").fill("nothing like this");
      check((await page.locator("#sessions-empty").textContent()) === "Nothing matches" && (await page.locator("#sessions-empty").isVisible()), "with no match it says so quietly");
      await page.locator("#search").press("Escape");
      check((await page.locator(".session-item").count()) === 4, "Esc in the search box clears it");
      check((await page.locator("#workspace-filter option").allTextContents()).join("|") === "All workspaces|elsewhere|work", "the workspace filter offers every workspace a session is in");
      await page.locator("#workspace-filter").selectOption("elsewhere");
      check((await titles()).join("|") === "gamma notes", "and narrows the list to one");
      await page.locator("#workspace-filter").selectOption("");

      // Groups by what is afloat (D0100).
      const group = (key: string) => page.locator(`.group[data-group="${key}"]`);
      const shownTitles = (key: string) => group(key).locator(".entry-title").allTextContents() as Promise<string[]>;
      check((await shownTitles("news")).join("|") === "beta task|alpha task", `what ended since the person last looked is New, newest first (${(await text(".entry-group, .entry-title")).join("|")})`);
      await page.locator("#search").fill("notes");
      await page.locator(".session", { hasText: "gamma notes" }).click();
      await page.locator("#search").press("Escape");
      check((await page.locator("#title").textContent()) === "gamma notes", "a session found by searching opens");
      await row("alpha task").locator("a").click();
      await page.locator("#title", { hasText: "alpha task" }).waitFor();
      await shot("chat-manage-list-light");

      // The menu.
      await row("alpha task").hover();
      await row("alpha task").locator(".more").click();
      const items = () => text(".menu:not([hidden]) .menu-item");
      check((await items()).join(",") === "Rename,Pin,Fork,Continue in terminal,Archive,Delete", "the … button opens the menu: Rename, Pin, Fork, Continue in terminal, Archive, Delete");
      check(await page.evaluate(() => document.activeElement?.classList.contains("menu-item")), "with the focus on its first item");
      await shot("chat-manage-menu-light");
      await page.emulateMedia({ colorScheme: "dark" });
      await shot("chat-manage-menu-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.keyboard.press("Escape");
      check(await page.locator(".menu").isHidden(), "Esc closes it");
      await row("from the terminal").locator("a").click({ button: "right" });
      check((await items()).join(",") === "Rename,Pin,Fork,Continue in terminal,Archive", "right-click opens it too; a session from the terminal has no Delete, only Archive");
      await page.keyboard.press("Escape");

      // Rename: inline from the menu, and F2.
      await row("alpha task").locator("a").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Rename" }).click();
      const input = page.locator(".session-item input.rename");
      check((await input.inputValue()) === "alpha task", "Rename edits the title in its row");
      await input.fill("alpha renamed");
      await input.press("Enter");
      await row("alpha renamed").waitFor();
      check((await listed()).some((x) => x.id === alpha.id && x.title === "alpha renamed"), "Enter saves it in the runner");
      check((await page.locator("#title").textContent()) === "alpha renamed", "and the head follows");
      await row("beta task").locator("a").focus();
      await page.keyboard.press("F2");
      await input.fill("beta via F2");
      await input.press("Enter");
      await row("beta via F2").waitFor();
      check(true, "F2 renames the focused session");
      await page.keyboard.press("F2");
      await input.press("Escape");
      check((await input.count()) === 0 && (await row("beta via F2").count()) === 1, "Esc leaves the title as it was");

      // Pin.
      await row("from the terminal").locator("a").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Pin" }).click();
      await group("pinned").locator(".session", { hasText: "from the terminal" }).waitFor();
      check((await text(".entry-group")).slice(0, 2).join(",") === "New,Pinned", "a pinned session stays afloat, under Pinned, after what is new");
      await row("from the terminal").locator("a").click({ button: "right" });
      check((await items())[1] === "Unpin", "and its menu offers Unpin");
      await page.keyboard.press("Escape");

      // Fork.
      await row("alpha renamed").locator("a").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Fork" }).click();
      await page.locator('.session[aria-current="true"]', { hasText: "alpha renamed (fork)" }).waitFor();
      check(true, "Fork makes '<title> (fork)' and shows it");
      await outcome().filter({ hasText: "You said: alpha task" }).waitFor();
      await tied();
      check(true, "with the conversation so far, tied up until replied to");

      // Archive with the Delete key, and Undo.
      await row("beta via F2").locator("a").focus();
      await page.keyboard.press("Delete");
      await page.locator("#undo", { hasText: "Archived “beta via F2”" }).waitFor();
      await row("beta via F2").waitFor({ state: "detached" });
      check(true, "the Delete key archives the focused session: it leaves the list");
      check(await page.locator("#undo button", { hasText: "Undo" }).isVisible(), "and a line says so, with Undo");
      await shot("chat-manage-undo-light");
      await page.locator("#undo button", { hasText: "Undo" }).click();
      await row("beta via F2").waitFor();
      check(!(await listed()).every((x) => x.id !== beta.id), "Undo brings it back");
      await row("beta via F2").locator("a").focus();
      await page.keyboard.press("Delete");
      await page.locator("#undo", { hasText: "Archived" }).waitFor();
      await page.locator("#undo").waitFor({ state: "hidden", timeout: 8000 });
      check(true, "the line goes after a few seconds");

      // The Archived view.
      await page.locator("#archived-view").click();
      await row("beta via F2").waitFor();
      check((await page.locator("#archived-view").getAttribute("aria-pressed")) === "true" && (await titles()).join("|") === "beta via F2", "Archived shows the archived sessions only");
      await shot("chat-manage-archived-light");
      await row("beta via F2").locator("a").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Unarchive" }).click();
      await page.locator("#sessions-empty", { hasText: "No archived sessions" }).waitFor();
      check(true, "Unarchive takes it out of the Archived view");
      await page.locator("#archived-view").click();
      await row("beta via F2").waitFor();
      check(true, "and back in the list");

      // Delete, after a confirmation that says what goes.
      const fork = (await listed()).find((x) => x.title === "alpha renamed (fork)")!;
      await row("alpha renamed (fork)").locator("a").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Delete" }).click();
      const dialog = page.locator("#confirm");
      await dialog.waitFor();
      check((await page.locator("#confirm-title").textContent()) === "Delete “alpha renamed (fork)”?", "Delete asks first, naming the session");
      check((await page.locator("#confirm-body").textContent())?.includes("deletes its Claude Code transcript"), "and saying its transcript goes too, for good");
      check(await page.evaluate(() => document.activeElement?.getAttribute("value") === "cancel"), "with the focus on Cancel");
      await shot("chat-manage-confirm-light");
      await page.emulateMedia({ colorScheme: "dark" });
      await shot("chat-manage-confirm-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      check((await listed()).some((x) => x.id === fork.id), "Esc (or Cancel) deletes nothing");
      await row("alpha renamed (fork)").locator("a").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Delete" }).click();
      await page.locator("#confirm-ok").click();
      await row("alpha renamed (fork)").waitFor({ state: "detached" });
      check(!(await listed()).some((x) => x.id === fork.id), "confirmed, the session is deleted and leaves the list");
      check((await page.locator(".session[aria-current]").count()) === 0 && (await page.locator("#calm").isVisible()) && (await page.locator("#stream").isHidden()), "and no other takes its place: calm water (D0100)");

      // Stop.
      const slow = await m.startSession("please count slowly");
      await page.goto(`${m.url}/?session=${slow.id}`);
      const stop = page.locator("#stop");
      await stop.waitFor();
      check((await stop.textContent()) === "Stop", "a running session has Stop in the head");
      await shot("chat-manage-stop-light");
      await stop.click();
      await page.locator(".turn-note", { hasText: "You stopped it here." }).waitFor();
      await page.locator('#meta[data-state="stopped"]').waitFor();
      check((await page.locator(".turn-work .working").count()) === 0, "Stop ends the turn: the sheet and its head say so");
      check(await stop.isHidden(), "the session is idle and Stop is gone");
      check(!(await page.locator("#reply-text").isDisabled()), "and the reply box is on");
      await page.setViewportSize({ width: 390, height: 720 });
      check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "nothing scrolls sideways at 390 wide with the finder");
      await shot("chat-manage-narrow-light");
      await page.setViewportSize({ width: 1100, height: 720 });
    } finally {
      await m.stop();
    }
  }

  // ---- the motion: the mark dives, steps settle down, it ties up without a jump ----
  {
    // A slow fake agent, so what it does arrives while the page watches, not with the session's history.
    const slow = testRunner({ driver: fakeDriver(400) });
    const m = await browser.newContext({ viewport: { width: 1100, height: 720 }, colorScheme: "light" });
    try {
      const mp = await m.newPage();
      mp.on("pageerror", (e: Error) => pageErrors.push(e.message));
      const s = await slow.startSession("first things");
      await mp.goto(`${slow.url}/?session=${s.id}`);
      await tied(mp);
      await mp.reload();
      await tied(mp);
      check((await mp.locator("#stream .arrive").count()) === 0, "a session's history doesn't rise in: it is there");
      const strip: string[] = [];
      const snap = async () => strip.push((await mp.screenshot({ clip: { x: 280, y: 60, width: 820, height: 560 } })).toString("base64"));
      /** Where the title of the turn under way is, at every frame until it has tied up. */
      await mp.evaluate(() => {
        const tops: number[] = ((window as Any).__tops = []);
        const tick = () => {
          const el = document.querySelector('.turn:not([data-past]) .asked');
          if (el && el.textContent === "use tool please") tops.push(Math.round(el.getBoundingClientRect().top));
          const said = document.querySelector(".turn:not([data-past]) .turn-body > .outcome") as HTMLElement | null;
          if (said?.textContent?.startsWith("You said: use tool") && document.querySelector("#meta")!.textContent!.includes("tied")) (window as Any).__said = said.offsetTop;
          else if (said?.textContent?.startsWith("You said: use tool")) (window as Any).__saying = said.offsetTop;
          requestAnimationFrame(tick);
        };
        tick();
      });
      await mp.locator("#reply-text").fill("use tool please");
      await mp.locator("#reply-text").press("Enter");
      await mp.locator(".turn-work .working").waitFor();
      await snap();
      await mp.locator(".working-word", { hasText: "Running a command" }).waitFor();
      check((await mp.locator(".working .ledge[data-move]").count()) === 1, "while it works: the living mark, and the step in words");
      await snap();
      await mp.locator(".trail-step").waitFor();
      check((await mp.locator(".trail-step").first().textContent())?.includes("echo fake"), "the steps done fade down under it");
      await snap();
      await mp.locator(".turn:not([data-past]) .turn-body > .outcome:visible").waitFor();
      await mp.waitForTimeout(400);
      await snap();
      await mp.locator(".turn-work .working").first().waitFor({ state: "detached", timeout: 15_000 });
      await snap();
      await tied(mp);
      await mp.waitForTimeout(60);
      await snap();
      await mp.waitForTimeout(700);
      await snap();
      const tops = (await mp.evaluate(() => (window as Any).__tops)) as number[];
      const down = tops.slice(1).filter((t, i) => t > tops[i]! + 1).length;
      check(down === 0, `nothing on the sheet drops under the reader as it ties up (${[...new Set(tops)].join(", ")})`);
      const said = (await mp.evaluate(() => [(window as Any).__saying, (window as Any).__said])) as number[];
      check(said[0] !== undefined && said[0] === said[1], `and what it says stays where it was written (${said.join(", ")})`);
      check((await mp.locator(".turn-ghost").count()) === 0, "and what faded is gone");
      const film = await m.newPage();
      await film.setViewportSize({ width: 1260, height: 900 });
      await film.setContent(`<body style="margin:8px;background:#888;display:flex;flex-wrap:wrap;gap:8px">${strip.map((png) => `<img width="408" src="data:image/png;base64,${png}">`).join("")}</body>`);
      const path = join(shots, "chat-strip-turn.png");
      await film.screenshot({ path });
      await film.close();
      console.log(`  frames: ${path}`);

      // Somebody who reads further up is left there, and what they read is not taken away.
      await mp.setViewportSize({ width: 1100, height: 360 });
      await mp.waitForTimeout(150);
      await mp.evaluate(() => (document.getElementById("scroller")!.scrollTop = 0));
      await mp.waitForTimeout(100);
      await fetch(`${slow.url}/api/sessions/${s.id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "use tool again" }) });
      await mp.locator('#meta[data-state="running"]').waitFor();
      await mp.locator(".outcome", { hasText: "You said: use tool again" }).waitFor({ state: "attached", timeout: 15_000 });
      await tied(mp);
      check((await mp.evaluate(() => document.getElementById("scroller")!.scrollTop)) === 0, "a turn that runs and ends below never moves somebody who reads above it");
    } finally {
      await m.close();
    }

    // Reduced motion: only short plain fades, and a mark that rests.
    const r = await browser.newContext({ viewport: { width: 1100, height: 720 }, colorScheme: "dark", reducedMotion: "reduce" });
    try {
      const rp = await r.newPage();
      const asks = await slow.startSession("reduced: this needs approval");
      await rp.goto(`${slow.url}/?session=${asks.id}`);
      await rp.locator(".ask-place .ask").waitFor({ timeout: 15_000 });
      const names = (await rp.evaluate(() => document.getAnimations().map((a) => (a as CSSAnimation).animationName).filter(Boolean))) as string[];
      check(names.every((n) => /fade|in$/.test(n)) && !names.some((n) => /rise|step-down/.test(n)), `prefers-reduced-motion: nothing travels (${[...new Set(names)].join(", ") || "nothing moves"})`);
      const path = join(shots, "chat-reduced-dark.png");
      await rp.screenshot({ path });
      console.log(`  screenshot: ${path}`);
    } finally {
      await r.close();
      await slow.stop();
    }
  }

  // ---- long titles ----
  {
    const ldir = mkdtempSync(join(tmpdir(), "cleat-chat-long-"));
    const long = "Summarise the notes from Tuesday's planning call and send them round to everyone who was there, and to the ones who weren't, with the open questions first and what was decided after them, in that order";
    const ids = seedSessions(join(ldir, "data"), "/nowhere", [{ title: long, ago: 7_200_000, events: [user(long), says("Sent."), done()] }, { title: "W".repeat(300), ago: 7_300_000, events: [user("x"), says("y"), done()] }]);
    const l = testRunner({ dir: ldir });
    try {
      for (const title of [long, "W".repeat(300)]) {
        await page.goto(`${l.url}/?session=${ids[title]}`);
        await tied();
        const f = (await page.evaluate(() => {
          const list = document.querySelector(".sessions")!;
          const t = document.getElementById("title")!;
          return { wide: list.scrollWidth > list.clientWidth || document.querySelector("#scroller")!.scrollWidth > document.querySelector("#scroller")!.clientWidth, lines: t.clientHeight / parseFloat(getComputedStyle(t).lineHeight), times: [...document.querySelectorAll(".entry-time")].every((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right <= list.getBoundingClientRect().right) };
        })) as { wide: boolean; lines: number; times: boolean };
        check(!f.wide && f.lines <= 2.1 && f.times, `a title of ${title.length} characters is two lines at most on the sheet and one in the list, its time kept (${JSON.stringify(f)})`);
      }
      await shot("chat-long-titles-light");
    } finally {
      await l.stop();
    }
  }

  // ---- no sessions at all ----
  const empty = testRunner();
  try {
    await page.goto(`${empty.url}/?session=nothing`);
    await page.locator("#empty").waitFor();
    check((await page.locator("#sessions-empty").isVisible()) && (await page.locator("#reply").isHidden()), "with no sessions there is a quiet empty state and no reply box");
    await shot("chat-empty-light");
  } finally {
    await empty.stop();
  }

  const elsewhere = requested.filter((u) => !/^(?:data|blob|about):/.test(u) && new URL(u).hostname !== "127.0.0.1");
  check(requested.length > 0 && elsewhere.length === 0, `no request left 127.0.0.1 (${elsewhere.join(" ") || "none did"})`);
  check(pageErrors.length === 0 || pageErrors.every((e) => /WebSocket|ERR_CONNECTION_REFUSED|404|409/.test(e)), `the page logged no errors of its own (${pageErrors.join(" | ") || "none"})`);
  console.log(`chat-ui: passed (${passed.length} checks)`);
} catch (e) {
  failed = true;
  console.error(`chat-ui: FAILED. ${(e as Error).message}`);
} finally {
  await browser.close();
  await runner.stop();
}
console.log(`screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
