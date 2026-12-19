// Drives the pop-up prompt in headless Chromium, in a window as the shell makes it (the sheet and the room for its shadow,
// shell/src/popup.ts): a stand-in bridge takes the page's fits, as the shell does, and records them and what else it asks,
// against a runner with the fake agent. Run it on this machine: `bun test/web/prompt-ui.ts`.
// It uses the playwright installed globally for bun, and prints "skipped" and exits 0 without one.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type EventsResponse, OPEN_IN_TERMINAL, type SessionsResponse, type WorkspacesResponse } from "../../src/shared/protocol";
import { loadConfig } from "../../src/runner/config";
import { startServer } from "../../src/runner/server";
import { LET_GO_MS, letGoY, POPUP_MAX_HEIGHT, POPUP_MIN_HEIGHT, POPUP_ROOM, POPUP_WIDTH, popupBounds } from "../../shell/src/popup";
import { atRest, type FramePage } from "./motion-frames";

// The little of playwright's API this script uses (the package isn't a dependency, so no types).
interface Page {
  goto(url: string): Promise<unknown>;
  evaluate<T>(fn: (() => T) | string): Promise<T>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  waitForFunction(fn: () => unknown, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
  waitForEvent(event: "close", options?: { timeout?: number }): Promise<unknown>;
  screenshot(options: { path?: string; clip?: { x: number; y: number; width: number; height: number }; fullPage?: boolean }): Promise<Uint8Array>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  exposeFunction(name: string, fn: (...args: never[]) => unknown): Promise<void>;
  setContent(html: string): Promise<unknown>;
  isClosed(): boolean;
  close(): Promise<void>;
  addInitScript(fn: () => void): Promise<void>;
  route(url: string, handler: (route: { request(): { postData(): string | null }; abort(): Promise<void>; continue(): Promise<void>; fulfill(answer: { status?: number; contentType?: string; body: string }): Promise<void> }) => unknown): Promise<void>;
  unroute(url: string): Promise<void>;
  keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void> };
}
interface Browser {
  newContext(options: { viewport: { width: number; height: number }; colorScheme: "light" | "dark"; deviceScaleFactor?: number; reducedMotion?: "reduce" | "no-preference" }): Promise<{
    newPage(): Promise<Page>;
    on(event: "request", listener: (request: { url(): string }) => void): void;
  }>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(options: { headless: boolean; args?: string[] }): Promise<Browser> };
}

function skip(why: string): never {
  console.log(`skipped: ${why}`);
  process.exit(0);
}

if (process.env.CI) skip("CI has no browser for this check");
const playwrightPath = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
let browser: Browser;
/** A second Chromium at two device pixels per CSS pixel. The flag is needed: an emulated deviceScaleFactor alone still snaps borders to whole CSS pixels. */
let dense: Browser;
try {
  const mod = (await import(playwrightPath)) as Playwright & { default?: Playwright };
  const chromium = mod.chromium ?? mod.default!.chromium;
  browser = await chromium.launch({ headless: true });
  dense = await chromium.launch({ headless: true, args: ["--force-device-scale-factor=2"] });
} catch (e) {
  skip(`no browser is available (${playwrightPath}): ${(e as Error).message.split("\n")[0]}`);
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures++;
}

// A throwaway config: one workspace whose folder is missing (first, so the default has to skip it)
// and two that exist, so "the chosen one" and "the last used one" differ from "the first". beta runs
// on Codex, so the agent switch follows the workspace.
const dir = mkdtempSync(join(tmpdir(), "cleat-prompt-ui-"));
for (const name of ["alpha", "beta"]) mkdirSync(join(dir, name));
const env = {
  CLEAT_CONFIG: join(dir, "config.json"),
  CLEAT_DATA_DIR: join(dir, "data"),
  CLEAT_PORT: "0",
  CLEAT_FAKE_AGENT: "1",
};
writeFileSync(
  env.CLEAT_CONFIG,
  JSON.stringify({ workspaces: ["gone", "alpha", "beta"].map((name) => ({ name, path: join(dir, name), ...(name === "beta" ? { agent: "codex" } : {}) })) }),
);
const runner = startServer(loadConfig(env));
const shots = join(dir, "screenshots");
mkdirSync(shots);

/** The window the shell opens, the room for the shadow included. */
const WINDOW = popupBounds({ x: 0, y: 0 }, POPUP_MIN_HEIGHT, true);
const SIZE = { width: WINDOW.width, height: WINDOW.height };
const state = () => ({
  focus: document.activeElement?.id ?? "",
  workspaces: [...document.querySelectorAll<HTMLInputElement>("#workspaces input")].map((r) => ({
    name: r.value,
    disabled: r.disabled,
    checked: r.checked,
  })),
  task: document.querySelector<HTMLElement>("#task")!.textContent ?? "",
  placeholder: document.querySelector<HTMLElement>("#task")!.dataset.placeholder ?? "",
  agent: document.querySelector<HTMLElement>("#agent")!.hidden ? null : (document.querySelector<HTMLElement>("#agent")!.dataset.agent ?? null),
  agentText: document.querySelector<HTMLElement>("#agent")!.textContent ?? "",
  word: document.querySelector<HTMLButtonElement>('.aim-pill[aria-checked="true"]')?.value ?? "",
  listOpen: !document.querySelector<HTMLElement>("#workspaces")!.hidden,
  status: document.querySelector("#status")!.textContent ?? "",
  link: document.querySelector<HTMLAnchorElement>("#status a")?.getAttribute("href") ?? null,
  noClipboard: document.querySelector("#clipboard") === null,
  // No scrollbars: nothing is wider or taller than the window, and no scrollbar takes room from it.
  overflow: [document.documentElement, document.body, document.querySelector("#task")!].some(
    (el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
  ),
  gutter: window.innerWidth - document.documentElement.clientWidth + (window.innerHeight - document.documentElement.clientHeight),
});
const ready = () => document.querySelectorAll("#workspaces input").length > 0;
const sessions = async () => ((await (await fetch(`${runner.url}/api/sessions`)).json()) as SessionsResponse).sessions;
const checkedOf = (s: ReturnType<typeof state>) => s.workspaces.find((w) => w.checked)?.name ?? null;

/** Every URL the pages asked for: none may be on another host (the fonts are the runner's own files). */
const requested: string[] = [];
async function newPage(colorScheme: "light" | "dark", from = browser, reducedMotion: "reduce" | "no-preference" = "no-preference"): Promise<Page> {
  const context = await from.newContext({ viewport: SIZE, colorScheme, reducedMotion, ...(from === dense ? { deviceScaleFactor: 2 } : {}) });
  context.on("request", (r) => requested.push(r.url()));
  const page = await context.newPage();
  // The shell's preload and its main process, stood in for: the window takes each height the page
  // asks for (D0056), and what else it asks is kept.
  await page.exposeFunction("__resize", ((h: number) => page.setViewportSize({ width: SIZE.width, height: popupBounds({ x: 0, y: 0 }, Math.min(POPUP_MAX_HEIGHT, Math.max(POPUP_MIN_HEIGHT, Math.ceil(h))), true).height }).catch(() => {})) as never);
  await page.addInitScript(() => {
    const w = window as unknown as { __fits: number[]; __asked: string[]; __kept: boolean; __resize(h: number): void; cleatPopup: unknown };
    w.__fits = [];
    w.__asked = [];
    w.cleatPopup = {
      fit: (h: number) => {
        w.__fits.push(h);
        w.__resize(h);
      },
      leave: (moves: boolean) => w.__asked.push(`leave ${moves}`),
      ownEscape: (on: boolean) => w.__asked.push(`escape ${on}`),
      keep: (on: boolean) => (w.__kept = on),
      hide: () => w.__asked.push("hide"),
    };
  });
  return page;
}
async function open(colorScheme: "light" | "dark", from = browser, reducedMotion: "reduce" | "no-preference" = "no-preference"): Promise<Page> {
  const page = await newPage(colorScheme, from, reducedMotion);
  await page.goto(`${runner.url}/prompt?float`);
  await page.waitForFunction(ready);
  await Bun.sleep(80);
  return page;
}
/** How the page moves. */
const motion = () => {
  const prompt = getComputedStyle(document.querySelector(".prompt")!);
  return { page: prompt.animationName, pageEasing: prompt.animationTimingFunction };
};
/** The sheet and its parts as drawn, and the window round them. */
const sheet = () => {
  const r = (q: string) => document.querySelector(q)!.getBoundingClientRect();
  const s = r("#prompt");
  return { x: s.x, y: s.y, right: innerWidth - s.right, bottom: innerHeight - s.bottom, width: s.width, height: s.height, task: r("#task").bottom, aim: r(".aim").top, pill: r("#where").bottom, from: r("#task").top };
};
const blank = async () => (await (await browser.newContext({ viewport: { width: 1200, height: 400 }, colorScheme: "light" })).newPage()) as unknown as FramePage;

async function shot(page: Page, name: string): Promise<void> {
  await atRest(page as unknown as FramePage);
  const path = join(shots, `${name}.png`);
  await page.screenshot({ path });
  console.log(`screenshot: ${path}`);
}

try {
  // First visit, light.
  const page = await open("light");
  let s = await page.evaluate(state);
  check("the task box has focus on load", s.focus === "task", s.focus);
  check("the missing workspace is disabled", s.workspaces.find((w) => w.name === "gone")?.disabled === true);
  check("the workspaces that exist can be picked", s.workspaces.filter((w) => !w.disabled).map((w) => w.name).join() === "alpha,beta");
  check("with none used yet, the first that exists is selected", checkedOf(s) === "alpha", String(checkedOf(s)));
  check("there is no clipboard attachment element (D0056)", s.noClipboard);
  check("no scrollbars in the window as it opens", !s.overflow && s.gutter === 0, JSON.stringify({ overflow: s.overflow, gutter: s.gutter }));
  check("the agent switch shows alpha's agent, Claude Code, and the box asks Claude", s.agent === "claude" && s.agentText === "Claude Code" && s.placeholder === "What should Claude do?", JSON.stringify([s.agent, s.agentText, s.placeholder]));
  const keysFit = await page.evaluate(() => {
    const keys = document.querySelector(".keys")!.getBoundingClientRect();
    const sw = document.querySelector("#agent")!.getBoundingClientRect();
    return keys.right <= document.querySelector("#prompt")!.getBoundingClientRect().right && sw.right <= keys.left && document.querySelector(".keys")!.textContent!.includes("agent");
  });
  check("the hints name Alt+A for the agent, and they and the switch fit the window", keysFit);
  const hint = await page.evaluate(() => [...document.querySelectorAll("#keys > *")].map((el) => el.textContent).join(" "));
  check("the hint line is the guide's, in a Mac's words", hint === "Enter start ⇧ Enter new line ⌥ A agent Esc close", hint);
  await shot(page, "light-empty");
  const fonts = await page.evaluate(() => document.fonts.check('13px "Geist Variable"'));
  check("the interface font is loaded, from the runner's /assets/fonts", fonts && requested.some((u) => new URL(u).pathname === "/assets/fonts/geist-latin.woff2"), requested.join(" "));
  let g = await page.evaluate(sheet);
  check("one sheet: the task, and one line under it, with the room for its shadow around it", g.width === POPUP_WIDTH && g.height === POPUP_MIN_HEIGHT && g.y === POPUP_ROOM.top && g.x === POPUP_ROOM.side && g.right === POPUP_ROOM.side && g.bottom === POPUP_ROOM.bottom && g.task <= g.aim, JSON.stringify(g));
  check("the line says where it goes, in words: the workspace and the agent", s.word === "alpha" && s.agentText === "Claude Code" && !s.listOpen, JSON.stringify([s.word, s.agentText]));
  const pillsOf = () => [...document.querySelectorAll<HTMLElement>("#where button")].filter((b) => !b.hidden).map((b) => `${b.textContent}${b.getAttribute("aria-checked") === "true" ? "*" : ""}`).join();
  check("the workspaces are side by side, each with its key, and the missing one is behind \"1 more\"", (await page.evaluate(pillsOf)) === "alpha⌘2*,beta⌘3,1 more", await page.evaluate(pillsOf));
  const hairline = () => getComputedStyle(document.documentElement).getPropertyValue("--hairline").trim();
  check("a hairline is 1px where a CSS pixel is one device pixel", (await page.evaluate(hairline)) === "1px", await page.evaluate(hairline));

  await page.keyboard.press("Enter");
  await Bun.sleep(200);
  check("Enter on an empty task does nothing", (await sessions()).length === 0 && (await page.evaluate(state)).status === "");

  await page.keyboard.press("ControlOrMeta+1");
  check("⌘1 can't pick the missing workspace", checkedOf(await page.evaluate(state)) === "alpha");
  let m = await page.evaluate(motion);
  check("the sheet comes in on the gentle curve, with a fade", m.page === "page-in, fade-in" && m.pageEasing.startsWith("linear("), JSON.stringify(m));
  await page.keyboard.press("ControlOrMeta+3");
  s = await page.evaluate(state);
  check("⌘3 picks the third workspace and typing stays in the task box", checkedOf(s) === "beta" && s.word === "beta" && s.focus === "task", JSON.stringify([s.word, s.focus]));
  s = await page.evaluate(state);
  check("on beta the switch follows its agent, Codex", s.agent === "codex" && s.agentText === "Codex" && s.placeholder === "What should Codex do?", JSON.stringify([s.agent, s.placeholder]));

  await page.keyboard.type("Tidy the notes");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("and list what changed");
  s = await page.evaluate(state);
  check("Shift+Enter is a new line", s.task === "Tidy the notes\nand list what changed" && (await sessions()).length === 0, JSON.stringify(s.task));
  await shot(page, "light-typed");

  // An error: the runner can't be reached. One quiet line, and the task is kept.
  await page.route("**/api/sessions", (route) => route.abort());
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#status")!.dataset.kind === "error");
  s = await page.evaluate(state);
  check("an unreachable runner is one line, and the task is kept", s.status === "Couldn’t start: Cleat isn’t answering" && s.task.startsWith("Tidy the notes"), s.status);
  check("no scrollbars with the error line", !s.overflow && s.gutter === 0);
  await shot(page, "light-error");
  await page.unroute("**/api/sessions");

  // Changed, the task is said to be wrong no more.
  await page.keyboard.type("!");
  check("typing takes the error away", (await page.evaluate(state)).status === "");
  await page.keyboard.press("Backspace");

  // Enter starts the session. The sheet lets go, and the window closes itself.
  const closed = page.waitForEvent("close", { timeout: 5000 }).then(() => true, () => false);
  const hit = Date.now();
  await page.keyboard.press("Enter");
  await Promise.race([closed, page.waitForFunction(() => document.querySelector("#prompt")!.hasAttribute("data-leaving"), undefined, { timeout: 5000 }).catch(() => {})]);
  const startedIn = Date.now() - hit;
  const asked = await page.evaluate<string[]>("window.__asked").catch(() => [] as string[]);
  check("started, the sheet lets go and the shell is told to carry it up", asked.includes("leave true"), JSON.stringify(asked));
  await Promise.race([closed, page.waitForFunction(() => document.querySelector("#status a") !== null, undefined, { timeout: 5000 }).catch(() => {})]);
  check(`it is gone within a third of a second of the start (started in ${startedIn} ms, gone ${Date.now() - hit - startedIn} ms later)`, Date.now() - hit - startedIn < LET_GO_MS + 300);
  const list = await sessions();
  check("Enter creates one session", list.length === 1, `${list.length} sessions`);
  check("the session is in the chosen workspace", list[0]?.workspace === "beta" && list[0]?.cwd === join(dir, "beta"), JSON.stringify(list[0]));
  check("the session's title is the task's first line", list[0]?.title === "Tidy the notes", list[0]?.title);
  check("the session runs on the agent the switch showed, beta's Codex", list[0]?.agent === "codex", String(list[0]?.agent));
  if (page.isClosed()) {
    check("the window closed itself after the 201", true);
  } else {
    s = await page.evaluate(state);
    check("where the window can't close, it says Started with a link to the session", s.status.startsWith("Started") && s.link === `/?session=${list[0]?.id}`, JSON.stringify(s));
    check("the task box is cleared after the start", s.task === "");
    await shot(page, "light-started");
    await page.close();
  }

  // Second visit, dark: the workspace just used is preselected.
  const again = await open("dark");
  s = await again.evaluate(state);
  const last = ((await (await fetch(`${runner.url}/api/workspaces`)).json()) as WorkspacesResponse).lastUsed;
  check("a second visit preselects the workspace last used", checkedOf(s) === "beta" && last === "beta", `${checkedOf(s)} / ${last}`);
  check("the task box has focus on the second visit", s.focus === "task");
  check("no scrollbars in dark", !s.overflow && s.gutter === 0);
  await shot(again, "dark-empty");
  await again.keyboard.type("A longer task, to see the box with text in the dark theme.");
  await shot(again, "dark-typed");

  s = await again.evaluate(state);
  check("the switch shows beta's Codex on the second visit", s.agent === "codex", String(s.agent));
  await shot(again, "dark-codex");

  // Alt+A flips the agent, and flips it back.
  await again.keyboard.press("Alt+A");
  s = await again.evaluate(state);
  check("Alt+A flips the switch to Claude Code, and nothing is typed", s.agent === "claude" && s.placeholder === "What should Claude do?" && s.task === "A longer task, to see the box with text in the dark theme.", JSON.stringify([s.agent, s.task]));
  await shot(again, "dark-agent-flipped");
  await again.keyboard.press("Alt+A");
  check("Alt+A again turns it back to Codex", (await again.evaluate(state)).agent === "codex");

  // Shift+Tab goes back to "1 more" and the chosen workspace's pill, Tab on to the agent's word. The arrows step the workspace.
  const at = () => again.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value || document.activeElement?.id || "");
  await again.keyboard.press("Shift+Tab");
  check("Shift+Tab from the task reaches the way to the list (a folder is missing)", (await at()) === "more", await at());
  await again.keyboard.press("Shift+Tab");
  check("and then the chosen workspace's pill", (await at()) === "beta", await at());
  await again.keyboard.press("ArrowRight");
  check("the arrows step the workspace, past the missing one", (await again.evaluate(state)).word === "alpha");
  await again.keyboard.press("ArrowLeft");
  check("and back", (await again.evaluate(state)).word === "beta");
  await shot(again, "dark-workspace-focus");
  await again.keyboard.press("Tab");
  await again.keyboard.press("Tab");
  await again.keyboard.press("Tab");
  check("Tab past the task reaches the agent's word", (await at()) === "agent", await at());
  await again.keyboard.press("Space");
  check("Space flips it", (await again.evaluate(state)).agent === "claude");
  await again.keyboard.press("Space");
  await again.keyboard.press("Shift+Tab");
  await again.keyboard.press("Shift+Tab");
  await again.keyboard.press("Space");
  await Bun.sleep(80);
  s = await again.evaluate(state);
  check("Space on 1 more opens the list, on the chosen one", s.listOpen && (await at()) === "beta", JSON.stringify([s.listOpen, await at()]));
  await again.keyboard.press("Escape");
  await again.evaluate(() => document.getElementById("more")!.focus());
  await again.keyboard.press("Enter");
  await Bun.sleep(80);
  s = await again.evaluate(state);
  check("Enter on the word opens it too, and starts nothing", !again.isClosed() && s.listOpen && (await at()) === "beta", JSON.stringify([s.listOpen, await at()]));
  let a1 = await again.evaluate(sheet);
  check("the list is under the line, and the window has grown to hold it", a1.height > POPUP_MIN_HEIGHT + 80 && a1.bottom === POPUP_ROOM.bottom, JSON.stringify(a1));
  await shot(again, "dark-workspaces");
  await again.keyboard.press("ArrowUp");
  check("the arrows choose in it", (await again.evaluate(state)).word === "alpha");
  await again.keyboard.press("Escape");
  await Bun.sleep(80);
  s = await again.evaluate(state);
  check("Esc closes the list, not the pop-up, and typing is back in the task", !again.isClosed() && !s.listOpen && s.focus === "task", JSON.stringify(s));
  check("the shell was told whose Esc it was", (await again.evaluate<string[]>("window.__asked")).join() === "escape true,escape false,escape true,escape false", JSON.stringify(await again.evaluate("window.__asked")));
  await again.click("#more");
  await again.click(".place:last-child");
  await Bun.sleep(80);
  s = await again.evaluate(state);
  check("by mouse: a click on the word, a click on a row, and typing again", s.word === "beta" && !s.listOpen && s.focus === "task" && s.task.startsWith("A longer task"), JSON.stringify(s));
  await again.click('.aim-pill[value="alpha"]');
  s = await again.evaluate(state);
  check("a click on a pill picks it, and typing is back in the task", s.word === "alpha" && checkedOf(s) === "alpha" && !s.listOpen && s.focus === "task", JSON.stringify([s.word, s.focus]));
  await again.click('.aim-pill[value="beta"]');
  await again.click("#more");
  await again.keyboard.press("Enter");
  check("Enter in the list takes the workspace and starts nothing", !(await again.evaluate(state)).listOpen && !(await sessions()).some((x) => x.title?.startsWith("A longer task")));
  await again.close();

  // Nothing is attached by itself any more (D0056): what is wanted is pasted into the task, at the caret.
  const userTexts = async (id: string) =>
    ((await (await fetch(`${runner.url}/api/sessions/${id}/events`)).json()) as EventsResponse).events.flatMap((e) => (e.kind === "user" ? [e] : []));
  /** Types a task, presses Enter and returns the session it started. */
  async function send(p: Page, task: string, title = task) {
    const before = (await sessions()).length;
    if (task) await p.keyboard.type(task);
    const gone = p.waitForEvent("close", { timeout: 5000 }).then(() => true, () => false);
    await p.keyboard.press("Enter");
    await Promise.race([gone, p.waitForFunction(() => document.querySelector("#status a") !== null, undefined, { timeout: 5000 }).catch(() => {})]);
    const list = await sessions();
    check(`"${title}" starts one session`, list.length === before + 1, `${list.length - before} started`);
    if (!p.isClosed()) await p.close();
    return list.find((x) => x.title === title);
  }
  /** Pastes text into the task, as the browser hands a paste to the page. */
  const pasteText = (p: Page, text: string) =>
    p.evaluate(`(() => { const dt = new DataTransfer(); dt.setData("text/plain", ${JSON.stringify(text)}); document.getElementById("task").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  /** Pastes an 8x8 grey picture. */
  const pastePicture = (p: Page) =>
    p.evaluate(`(async () => { const c = document.createElement("canvas"); c.width = 8; c.height = 8; const g = c.getContext("2d"); g.fillStyle = "#808080"; g.fillRect(0, 0, 8, 8); const blob = await new Promise((r) => c.toBlob(r, "image/png")); const dt = new DataTransfer(); dt.items.add(new File([blob], "grey.png", { type: "image/png" })); document.getElementById("task").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  const chips = (p: Page) => p.evaluate<{ kind: string; state: string; label: string }[]>(`[...document.querySelectorAll("#task .chip")].map((c) => ({ kind: c.dataset.kind, state: c.dataset.state ?? "", label: c.querySelector(".chip-label").textContent }))`);
  const CODE = "const answer = 42;\nconsole.log(answer);\n// a third line";

  // A capture posted for the old attachment is not attached.
  await fetch(`${runner.url}/api/clipboard`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: CODE }) });
  const plain = await open("light");
  await Bun.sleep(600);
  s = await plain.evaluate(state);
  check("nothing from the clipboard is attached, and there is no attachment element", s.noClipboard && (await chips(plain)).length === 0, JSON.stringify(s));
  check("the page asks the shell to fit its small size as it opens", (await plain.evaluate<number[]>("window.__fits")).every((h) => h === POPUP_MIN_HEIGHT), JSON.stringify(await plain.evaluate("window.__fits")));

  // A short paste goes in as text, where the caret is: here between two words.
  await plain.keyboard.type("Explain before the release");
  await plain.evaluate(`(() => { const t = document.getElementById("task").firstChild; const r = document.createRange(); r.setStart(t, "Explain".length); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);
  await pasteText(plain, ` this code:\n${CODE}\n`);
  s = await plain.evaluate(state);
  check("a short paste goes in as text at the caret", s.task.startsWith("Explain this code:") && s.task.endsWith(" before the release") && (await chips(plain)).length === 0, JSON.stringify(s.task));
  await shot(plain, "light-pasted-text");
  const explained = await send(plain, "", "Explain this code:");
  check("the session's text is the task with the paste in its place", (explained ? await userTexts(explained.id) : [])[0]?.text === `Explain this code:\n${CODE} before the release`);

  // A long paste becomes a chip at the caret; a click opens it back into the text; Backspace takes one whole.
  const chipped = await open("dark");
  await chipped.keyboard.type("Logs: ");
  const LOG = Array.from({ length: 30 }, (_, i) => `10:${String(i).padStart(2, "0")} INFO step ${i}`).join("\n");
  await pasteText(chipped, LOG);
  let c = await chips(chipped);
  check("a long paste becomes one chip, saying how many lines", c.length === 1 && c[0]!.kind === "paste" && c[0]!.label === "Pasted text · 30 lines", JSON.stringify(c));
  const springing = await chipped.evaluate<string[]>(`document.querySelector("#task .chip").getAnimations().map((a) => a.animationName)`);
  check("the chip pops in", springing.includes("chip-in"), JSON.stringify(springing));
  await shot(chipped, "dark-pasted-chip");
  await chipped.keyboard.press("Backspace");
  await chipped.keyboard.press("Backspace");
  c = await chips(chipped);
  check("Backspace takes the space after a chip, then the chip whole", c.length === 0 && (await chipped.evaluate(state)).task === "Logs: ", JSON.stringify(c));
  await pasteText(chipped, LOG);
  await chipped.click("#task .chip");
  s = await chipped.evaluate(state);
  check("a click on the chip opens it back into the text", (await chips(chipped)).length === 0 && s.task.includes("10:29 INFO step 29"), s.task.slice(0, 60));
  await chipped.close();

  // A picture becomes a chip with its thumbnail, numbered, uploaded, and sent as [Image #1] and its path.
  const pictured = await open("light");
  await pictured.keyboard.type("What is in ");
  await pastePicture(pictured);
  await pictured.waitForFunction(() => document.querySelector("#task .chip[data-kind=image]:not([data-state])") !== null, undefined, { timeout: 5000 }).catch(() => {});
  c = await chips(pictured);
  check("a pasted picture is a chip, numbered, uploaded", c.length === 1 && c[0]!.kind === "image" && c[0]!.label === "Image 1" && c[0]!.state === "", JSON.stringify(c));
  await shot(pictured, "light-pasted-picture");
  const imaged = await send(pictured, "this", "What is in [Image #1] this");
  const imagedUser = imaged ? await userTexts(imaged.id) : [];
  check("the picture goes as [Image #1] in the text and its path in images", imagedUser[0]?.text === "What is in [Image #1] this" && imagedUser[0]?.images?.length === 1 && imagedUser[0]!.images![0]!.endsWith(".png"), JSON.stringify(imagedUser));

  // Two device pixels per CSS pixel, light and dark: hairlines are half a CSS pixel, and still nothing scrolls.
  for (const scheme of ["light", "dark"] as const) {
    const twice = await open(scheme, dense);
    await twice.keyboard.type("Rename the config loader and update its tests");
    s = await twice.evaluate(state);
    const width = await twice.evaluate(() => `${devicePixelRatio} ${getComputedStyle(document.documentElement).getPropertyValue("--hairline").trim()}`);
    check(`at 2x (${scheme}) a hairline is 0.5px and nothing scrolls`, width === "2 0.5px" && !s.overflow && s.gutter === 0, `${width} ${JSON.stringify({ overflow: s.overflow, gutter: s.gutter })}`);
    await shot(twice, `${scheme}-2x`);
    await twice.close();
  }

  const elsewhere = requested.filter((u) => !/^(?:data|blob|about):/.test(u) && new URL(u).hostname !== "127.0.0.1");
  check("no request left 127.0.0.1", requested.length > 0 && elsewhere.length === 0, elsewhere.join(" "));
  // Reduced motion: the window fades in, and nothing grows, slides or bounces.
  const still = await open("light", browser, "reduce");
  m = await still.evaluate(motion);
  check("with prefers-reduced-motion the sheet only fades in, linear", m.page === "fade-in" && m.pageEasing === "linear", JSON.stringify(m));
  await still.keyboard.type("Quietly");
  await still.keyboard.press("Enter");
  await still.waitForFunction(() => document.querySelector("#prompt")!.hasAttribute("data-leaving"), undefined, { timeout: 5000 }).catch(() => {});
  const out = await still.evaluate(() => [getComputedStyle(document.querySelector("#prompt")!).animationName, ...(window as unknown as { __asked: string[] }).__asked].join()).catch(() => "closed");
  check("and only fades out, its window staying where it is", out === "fade-out,leave false", out);
  if (!still.isClosed()) await still.close();

  // What can be missing, each from the runner's own answer.
  const bare = await newPage("light");
  await bare.route("**/api/workspaces", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ workspaces: [], lastUsed: null }) }));
  await bare.goto(`${runner.url}/prompt?float`);
  await bare.waitForFunction(() => document.querySelector("#status a") !== null, undefined, { timeout: 3000 }).catch(() => {});
  s = await bare.evaluate(state);
  check("no workspaces yet: one line, with the way to Settings, and no word for one", s.status === "No workspaces yet: add one in Settings" && s.link === "/settings" && s.word === "" && s.focus === "task", JSON.stringify(s));
  await bare.keyboard.type("Too early");
  await bare.keyboard.press("Enter");
  await Bun.sleep(150);
  s = await bare.evaluate(state);
  check("Enter keeps the task and says the same", s.task === "Too early" && s.status.startsWith("No workspaces yet"), JSON.stringify(s));
  await shot(bare, "light-no-workspaces");
  await bare.close();

  const out2 = await newPage("dark");
  await out2.route("**/api/agents", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ agents: [{ agent: "claude", installed: true, login: "out" }, { agent: "codex", installed: true, login: "in" }], checkedAt: "" }) }));
  await out2.goto(`${runner.url}/prompt?float`);
  await out2.waitForFunction(ready);
  await out2.keyboard.press("ControlOrMeta+2");
  await out2.waitForFunction(() => document.querySelector("#status a") !== null, undefined, { timeout: 3000 }).catch(() => {});
  s = await out2.evaluate(state);
  check("not signed in: said for the agent that isn't, with the way to it", s.status === "Claude Code isn’t signed in: sign in from Settings" && s.link === "/settings", JSON.stringify(s));
  await Bun.sleep(80);
  await shot(out2, "dark-signed-out");
  await out2.keyboard.press("Alt+A");
  check("and not for the other", (await out2.evaluate(state)).status === "");
  await out2.close();

  // Many workspaces, long and hostile names: the line stays one line, the list scrolls, and the sheet never passes its largest.
  const NAMES = ["a-workspace-with-a-name-that-goes-on-and-on-well-past-the-end-of-the-line-it-is-written-on-and-then-some-more", "<img src=x onerror=alert(1)>", ...Array.from({ length: 200 }, (_, i) => `repo-${i}`)];
  const many = await newPage("light");
  await many.route("**/api/workspaces", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ workspaces: NAMES.map((name) => ({ name, path: `/code/${name}`, exists: name !== "repo-3", agent: "claude" })), lastUsed: null }) }));
  await many.goto(`${runner.url}/prompt?float`);
  await many.waitForFunction(ready);
  const inRow = () => many.evaluate(() => {
    const where = document.querySelector("#where")!;
    const shown = [...where.querySelectorAll<HTMLElement>("button")].filter((b) => !b.hidden);
    const rects = shown.map((b) => b.getBoundingClientRect());
    return { words: shown.map((b) => b.textContent), one: rects.every((r) => r.top === rects[0]!.top), inside: Math.max(...rects.map((r) => r.right)) <= document.querySelector("#task")!.getBoundingClientRect().right - 23, chosen: where.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.offsetWidth ?? 0 };
  });
  const few = await inRow();
  check("the pills that fit are on one line, and the rest are counted", few.one && few.inside && few.words.length > 2 && few.words.at(-1) === `${NAMES.length - few.words.length + 1} more`, JSON.stringify(few));
  await shot(many, "light-many-pills");
  await many.keyboard.press("ControlOrMeta+9");
  const ninth = await inRow();
  check("one picked that had no room is in the row", ninth.one && ninth.inside && ninth.chosen > 0 && (await many.evaluate(state)).word === NAMES[8], JSON.stringify(ninth));
  await many.keyboard.press("ControlOrMeta+1");
  await many.click("#more");
  await Bun.sleep(150);
  g = await many.evaluate(sheet);
  const line = await many.evaluate(() => {
    const aim = document.querySelector(".aim")!;
    return { one: aim.scrollWidth <= aim.clientWidth && aim.getBoundingClientRect().height < 40, images: document.querySelectorAll("#workspaces img").length, scrolls: document.querySelector("#workspaces")!.scrollHeight > document.querySelector("#workspaces")!.clientHeight };
  });
  check("a very long name is cut short, a name is never markup, and 202 workspaces scroll", line.one && line.images === 0 && line.scrolls && g.height <= POPUP_MAX_HEIGHT && g.bottom === POPUP_ROOM.bottom, JSON.stringify({ line, g }));
  await shot(many, "light-many-workspaces");
  await many.keyboard.press("Escape");
  await pasteText(many, "word ".repeat(200));
  for (let i = 0; i < 30; i++) await many.keyboard.press("Shift+Enter");
  await Bun.sleep(150);
  g = await many.evaluate(sheet);
  check("a long task grows the sheet to its largest, then scrolls, the line still under it", g.height === POPUP_MAX_HEIGHT && g.bottom === POPUP_ROOM.bottom && g.aim < g.y + g.height - 20, JSON.stringify(g));
  await shot(many, "light-largest");
  await many.close();

  // The slash commands, from the fake agent.
  const slashed = await open("dark");
  await slashed.keyboard.press("ControlOrMeta+2");
  await slashed.keyboard.type("/");
  await slashed.waitForFunction(() => document.querySelector(".slash-row") !== null, undefined, { timeout: 3000 }).catch(() => {});
  await Bun.sleep(80);
  await atRest(slashed as unknown as FramePage);
  g = await slashed.evaluate(sheet);
  check("/ opens the commands between the task and its line, the window grown to hold them", g.height > POPUP_MIN_HEIGHT + 20 && g.bottom === POPUP_ROOM.bottom && (await slashed.evaluate<string[]>("window.__asked")).join() === "escape true", JSON.stringify(g));
  await shot(slashed, "dark-slash");
  await slashed.keyboard.press("Escape");
  check("Esc closes them first", !slashed.isClosed() && (await slashed.evaluate<boolean>("document.querySelector('.slash').hidden")));
  // A click beside the sheet, in the room for its shadow, is one beside the pop-up.
  await slashed.evaluate("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  check("a click beside the sheet puts it away, what is typed kept", (await slashed.evaluate<boolean>("window.__asked.at(-1) === 'hide' && window.__kept")) && !slashed.isClosed());
  await slashed.close();

  // In a browser tab there is no shell: the sheet on paper.
  const tab = await (await browser.newContext({ viewport: { width: 1000, height: 420 }, colorScheme: "light" })).newPage();
  await tab.goto(`${runner.url}/prompt`);
  await tab.waitForFunction(ready);
  await atRest(tab as unknown as FramePage);
  g = await tab.evaluate(sheet);
  check("in a browser tab the same sheet lies on paper", g.width === POPUP_WIDTH && Math.abs(g.x - g.right) <= 1, JSON.stringify(g));
  await shot(tab, "light-tab");
  await tab.close();

  // A window that can't be see-through is the sheet's own size (no ?float), and the sheet is all of it.
  const flush = await (await browser.newContext({ viewport: { width: POPUP_WIDTH, height: POPUP_MIN_HEIGHT }, colorScheme: "dark" })).newPage();
  await flush.addInitScript(() => {
    (window as unknown as { cleatPopup: unknown }).cleatPopup = { fit() {} };
  });
  await flush.goto(`${runner.url}/prompt`);
  await flush.waitForFunction(ready);
  await atRest(flush as unknown as FramePage);
  g = await flush.evaluate(sheet);
  check("where a window can't be see-through, the sheet fills it", g.x === 0 && g.y === 0 && g.right === 0 && g.bottom === 0, JSON.stringify(g));
  await shot(flush, "dark-flush");
  await flush.close();

  // A slow start says so, a refusal says why in the runner's words, and both leave the task where it was.
  const slowly = await open("light");
  await slowly.route("**/api/sessions", (route) => void Bun.sleep(900).then(() => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: 'the folder of workspace "alpha" is missing: /code/alpha' }) })));
  await slowly.keyboard.type("Wait for it");
  await slowly.keyboard.press("Enter");
  await Bun.sleep(150);
  const early = (await slowly.evaluate(state)).status;
  await Bun.sleep(450);
  const waiting = (await slowly.evaluate(state)).status;
  await slowly.waitForFunction(() => document.querySelector<HTMLElement>("#status")!.dataset.kind === "error", undefined, { timeout: 3000 }).catch(() => {});
  s = await slowly.evaluate(state);
  check("only a slow start says Starting…, and one that is refused says why, the task kept", early === "" && waiting === "Starting…" && s.status === 'Couldn’t start: the folder of workspace "alpha" is missing: /code/alpha' && s.task === "Wait for it" && !(await slowly.evaluate<boolean>("document.querySelector('#prompt').hasAttribute('data-leaving')")), JSON.stringify([early, waiting, s.status, s.task]));
  await slowly.close();

  // Put away with a task in it: the shell keeps the page as it is while `keep` is true (shell/src/main.ts), and shows it again.
  // Hidden here as a hidden window's page is: visibilityState, its event, and nothing closed.
  const hidden = (p: Page, on: boolean) =>
    p.evaluate(`(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${on ? '"hidden"' : '"visible"'} }); if (${on}) document.activeElement.blur(); document.dispatchEvent(new Event("visibilitychange")); })()`);
  const kept = (p: Page) => p.evaluate<boolean>("window.__kept === true");
  const draft = await open("dark");
  check("an empty pop-up is not kept: the next opening starts afresh", !(await kept(draft)));
  await draft.keyboard.press("ControlOrMeta+2");
  await draft.keyboard.press("Alt+A");
  await draft.keyboard.type("Why does this fail ");
  await pasteText(draft, LOG);
  await pastePicture(draft);
  await draft.waitForFunction(() => document.querySelector("#task .chip[data-kind=image]:not([data-state])") !== null, undefined, { timeout: 5000 }).catch(() => {});
  check("with a task typed, it is", await kept(draft));
  await draft.keyboard.press("Escape");
  check("Esc puts it away and closes nothing", !draft.isClosed() && (await draft.evaluate<string[]>("window.__asked")).at(-1) === "hide");
  const before = await draft.evaluate<string>("document.getElementById('task').innerHTML");
  await hidden(draft, true);
  await hidden(draft, false);
  await Bun.sleep(150);
  s = await draft.evaluate(state);
  check("opened again: the text, the chips, the workspace, the agent and the caret are as they were", (await draft.evaluate<string>("document.getElementById('task').innerHTML")) === before && (await chips(draft)).length === 2 && s.word === "alpha" && s.agent === "codex" && s.focus === "task" && s.status === "", JSON.stringify(s));

  // Enter, then away before the runner answers no.
  await draft.route("**/api/sessions", (route) => void Bun.sleep(500).then(() => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "the disk is full" }) })));
  await draft.keyboard.press("Enter");
  await hidden(draft, true);
  await Bun.sleep(800);
  check("a start that failed while the pop-up was away is still kept", await kept(draft));
  await hidden(draft, false);
  await Bun.sleep(200);
  s = await draft.evaluate(state);
  check("and opened again it says why, with the text and both chips", s.status === "Couldn’t start: the disk is full" && s.task.startsWith("Why does this fail") && (await chips(draft)).length === 2 && s.focus === "task", JSON.stringify(s));
  await shot(draft, "dark-failed-while-away");
  await draft.unroute("**/api/sessions");
  const had = (await sessions()).length;
  await draft.keyboard.press("Enter");
  await Bun.sleep(150);
  const newest = (await sessions()).find((x) => x.title?.startsWith("Why does this fail"));
  const sent = newest ? (await userTexts(newest.id))[0] : undefined;
  check("sent again it starts one session, the pasted text and the picture in it", (await sessions()).length === had + 1 && !!sent?.text.includes("10:29 INFO step 29") && sent.images?.length === 1, JSON.stringify(sent)?.slice(0, 200));
  if (!draft.isClosed()) {
    await draft.waitForFunction(() => document.querySelector("#status a") !== null, undefined, { timeout: 3000 }).catch(() => {});
    check("and nothing is kept of it", !(await kept(draft)) && (await draft.evaluate(state)).task === "");
    await draft.close();
  }
  // "Continue <session>" (D0099): offered when the task plainly goes on from one of the workspace's sessions, taken by the person, never by itself.
  const made = (await (await fetch(`${runner.url}/api/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace: "alpha", prompt: "Installer: calm output" }) })).json()) as { session: { id: string } };
  await Bun.sleep(400);
  const row = (p: Page) => p.evaluate<{ words: string; keys: string; taken: boolean } | null>(`(() => { const r = document.getElementById("route"); return r.hidden ? null : { words: r.querySelector(".route-words").textContent, keys: r.querySelector(".route-keys").textContent, taken: r.getAttribute("aria-pressed") === "true" }; })()`);
  for (const scheme of ["light", "dark"] as const) {
    const p = await open(scheme);
    await p.keyboard.press("ControlOrMeta+1");
    await p.keyboard.press("ControlOrMeta+2");
    await p.keyboard.type("Also print the error code in the installer’s last line");
    await Bun.sleep(600);
    let r = await row(p);
    check(`${scheme}: the session the task goes on with is offered, not taken`, r?.words === "Continue Installer: calm output" && r.taken === false, JSON.stringify(r));
    const g = await p.evaluate(sheet);
    check("the window has grown to hold the row", g.bottom === POPUP_ROOM.bottom && g.height > POPUP_MIN_HEIGHT + 30, JSON.stringify(g));
    await shot(p, `${scheme}-continue`);
    await p.keyboard.press("ControlOrMeta+k");
    r = await row(p);
    check("⌘K takes it, and the keyboard stays in the task", r?.taken === true && r.keys === "Enter sends it there" && (await p.evaluate(state)).focus === "task", JSON.stringify(r));
    await shot(p, `${scheme}-continue-taken`);
    if (scheme === "light") {
      await p.keyboard.press("ControlOrMeta+k");
      check("⌘K again goes back to a new task", (await row(p))?.taken === false);
      await p.click("#route");
      check("a click takes it too", (await row(p))?.taken === true && (await p.evaluate(state)).focus === "task");
      await p.keyboard.press("ControlOrMeta+3");
      await Bun.sleep(300);
      check("another workspace has other sessions: the row goes", (await row(p)) === null);
      await p.close();
      continue;
    }
    // Open in a terminal: it says so, the task and where it goes stay, and Send anyway sends it.
    await p.route("**/messages", (route) => (JSON.parse(route.request().postData()!).force ? route.continue() : route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: OPEN_IN_TERMINAL }) })));
    const count = (await sessions()).length;
    await p.keyboard.press("Enter");
    await Bun.sleep(400);
    s = await p.evaluate(state);
    check("refused as open in a terminal, it keeps the task and its target", s.status.includes("Send anyway") && s.task.startsWith("Also print") && (await row(p))?.taken === true, JSON.stringify([s.status, s.task]));
    await shot(p, "dark-continue-terminal");
    await p.click("#status button");
    await Bun.sleep(600);
    const texts = (await userTexts(made.session.id)).map((e) => e.text);
    check("sent, it is a reply in that session, and no new one", texts.at(-1) === "Also print the error code in the installer’s last line" && texts.length === 2 && (await sessions()).length === count, JSON.stringify(texts));
    if (!p.isClosed()) await p.close();
  }
  // The workspace a task is about (D0104): offered in the same row, never switched to by itself; a pick is there the next time.
  {
    const last = async () => ((await (await fetch(`${runner.url}/api/workspaces`)).json()) as WorkspacesResponse).lastUsed;
    const p = await open("light");
    await p.keyboard.press("ControlOrMeta+3");
    await Bun.sleep(150);
    check("a pick is kept by the runner with nothing started", (await last()) === "beta", String(await last()));
    await p.close();
    const next = await open("dark");
    check("and the next pop-up opens on it", (await next.evaluate(state)).word === "beta");
    await next.keyboard.type("In alpha, print the code the installer ends with, in calm output");
    await Bun.sleep(500);
    let r = await row(next);
    check("a task that says another workspace is offered it, and nothing switches", r?.words === "Switch to alpha" && (await next.evaluate(state)).word === "beta", JSON.stringify(r));
    await shot(next, "dark-switch");
    await next.keyboard.press("ControlOrMeta+k");
    r = await row(next);
    check("⌘K switches, typing goes on, and what goes on there is offered at once", (await next.evaluate(state)).word === "alpha" && (await next.evaluate(state)).focus === "task" && r?.words === "Continue Installer: calm output" && !r.taken, JSON.stringify(r));
    await next.keyboard.press("ControlOrMeta+3");
    await Bun.sleep(400);
    check("picked by hand with the task written, it isn't argued with", (await row(next)) === null && (await next.evaluate(state)).word === "beta");
    await next.close();
  }
  // The row opens and closes as one movement: what is under it glides, and the window is never smaller than the sheet.
  {
    const p = await open("dark");
    await p.keyboard.press("ControlOrMeta+2");
    await Bun.sleep(400);
    const frames = async (act: () => Promise<void>) => {
      await p.evaluate(`(() => { window.__f = []; const on = () => { if (!window.__f) return; const b = document.getElementById("prompt").getBoundingClientRect(); window.__f.push([Math.round(document.querySelector(".aim").getBoundingClientRect().top * 10) / 10, Number(getComputedStyle(document.getElementById("route")).opacity), innerHeight - b.bottom, innerHeight]); requestAnimationFrame(on); }; on(); })()`);
      await act();
      await Bun.sleep(900);
      return p.evaluate<[number, number, number, number][]>("(() => { const f = window.__f; window.__f = null; return f; })()");
    };
    const glides = (f: [number, number, number, number][], way: 1 | -1) => {
      const tops = f.map((x) => x[0]);
      const far = Math.abs(tops.at(-1)! - tops[0]!);
      const steps = tops.slice(1).map((t, i) => (t - tops[i]!) * way);
      return { ok: far > 40 && new Set(tops).size > 6 && Math.max(...steps) < far / 2 && Math.min(...steps) > -0.5 && f.every((x) => x[2] >= 0) && new Set(f.map((x) => x[3])).size <= 2 && f.at(-1)![2] === POPUP_ROOM.bottom, far, places: new Set(tops).size, most: Math.max(...steps), windows: [...new Set(f.map((x) => x[3]))], room: Math.min(...f.map((x) => x[2])), end: f.at(-1)![2] };
    };
    const opening = await frames(() => p.keyboard.type("Also print the installer output"));
    const opened = glides(opening, 1);
    check("the row opens as one movement, inside the window", opened.ok && opening.some((x) => x[1] > 0.1 && x[1] < 0.9), JSON.stringify(opened));
    const closing = glides(await frames(() => p.keyboard.press("ControlOrMeta+3")), -1);
    check("and closes as one, the window after it", closing.ok, JSON.stringify(closing));
    await p.close();
  }
  const plainly = await open("light");
  await plainly.keyboard.press("ControlOrMeta+2");
  await plainly.keyboard.type("Write a haiku about the sea");
  await Bun.sleep(500);
  check("a task of its own is offered nothing", (await row(plainly)) === null);
  await plainly.close();

  // What is sent is fixed at Enter: what comes after is the next task's, whatever becomes of the first (D0093).
  /** The runner's answer to a start, held until it is let go: the real one, or a refusal. */
  const held = async (p: Page, refuse = false) => {
    const bodies: { prompt: string; images?: string[]; workspace: string; agent: string }[] = [];
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    await p.route("**/api/sessions", (route) => {
      if (route.request().postData() === null) return route.continue();
      bodies.push(JSON.parse(route.request().postData()!));
      void gate.then(() => (refuse ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "the disk is full" }) }) : route.continue()));
    });
    return { bodies, answer: async () => (go(), await Bun.sleep(250), await p.unroute("**/api/sessions")) };
  };
  const left = (p: Page) => p.evaluate<boolean>("window.__asked.some((a) => a.startsWith('leave'))");
  const shown = (p: Page) => p.evaluate<string>("document.querySelector('.sent')?.textContent ?? ''");

  const on = await open("light");
  await on.keyboard.press("ControlOrMeta+2");
  let first = await held(on);
  await on.keyboard.type("first task");
  await atRest(on as unknown as FramePage);
  const tall = await on.evaluate(sheet);
  await on.keyboard.press("Enter");
  await Bun.sleep(80);
  check("while it starts the task shows where it was, and the sheet keeps its size", (await shown(on)) === "first task" && (await on.evaluate(sheet)).height === tall.height, JSON.stringify(await on.evaluate(sheet)));
  await shot(on, "light-starting");
  await on.keyboard.type("second task ");
  await pastePicture(on);
  await on.keyboard.press("ControlOrMeta+3");
  check("typing on shows the next task alone", (await shown(on)) === "" && (await on.evaluate(state)).task.startsWith("second task "));
  await Bun.sleep(150);
  await first.answer();
  s = await on.evaluate(state);
  check("only the first was sent, to where it was aimed", first.bodies.length === 1 && first.bodies[0]!.prompt === "first task" && !first.bodies[0]!.images && first.bodies[0]!.workspace === "alpha" && first.bodies[0]!.agent === "claude", JSON.stringify(first.bodies));
  check("started, the pop-up stays with the second task, text and picture, and the way to the first", !on.isClosed() && !(await left(on)) && s.task.startsWith("second task ") && (await chips(on)).length === 1 && s.status === "Started: open the session" && s.focus === "task" && (await kept(on)), JSON.stringify(s));
  check("the way to the first opens elsewhere, not over the second", (await on.evaluate<string>("document.querySelector('#status a').target")) === "_blank");
  await shot(on, "light-typed-on");
  first = await held(on);
  await on.keyboard.press("Enter");
  await Bun.sleep(150);
  await first.answer();
  check("then the second goes as a task of its own, and the sheet lets go", first.bodies.length === 1 && first.bodies[0]!.prompt.startsWith("second task [Image #1]") && first.bodies[0]!.images?.length === 1 && first.bodies[0]!.workspace === "beta" && (on.isClosed() || (await left(on))), JSON.stringify(first.bodies));
  if (!on.isClosed()) await on.close();

  const no = await open("dark");
  first = await held(no, true);
  await no.keyboard.type("first task ");
  await pasteText(no, LOG);
  await no.keyboard.press("Enter");
  await Bun.sleep(60);
  await no.keyboard.type("second");
  await first.answer();
  await no.keyboard.type(" task");
  s = await no.evaluate(state);
  check("failed, the first is back above the second, its paste a chip, and the caret is still in the second", s.task.startsWith("first task ") && s.task.endsWith("\n\nsecond task") && (await chips(no)).length === 1, JSON.stringify(s.task));
  await no.close();

  for (const how of ["starts", "fails"] as const) {
    const re = await open("dark");
    first = await held(re, how === "fails");
    await re.keyboard.type("first task");
    await re.keyboard.press("Enter");
    await hidden(re, true);
    await Bun.sleep(60);
    await hidden(re, false);
    await Bun.sleep(60);
    s = await re.evaluate(state);
    check(`opened again while one is starting (it ${how}): an empty field for the next`, s.task === "" && (await shown(re)) === "" && s.focus === "task" && (await kept(re)), JSON.stringify(s));
    if (how === "starts") await re.keyboard.type("second task");
    await first.answer();
    s = await re.evaluate(state);
    if (how === "starts") check("the first started, the second is still there", first.bodies[0]?.prompt === "first task" && s.task === "second task" && !(await left(re)), JSON.stringify(s));
    else check("the first failed: it is back, with why", s.task === "first task" && s.status === "Couldn’t start: the disk is full", JSON.stringify(s));
    if (how === "fails") {
      first = await held(re);
      await re.keyboard.press("Enter");
      await hidden(re, true);
      await hidden(re, false);
      await first.answer();
      s = await re.evaluate(state);
      check("opened again for another, and nothing typed yet: it stays, empty, when the first has started", !re.isClosed() && !(await left(re)) && s.task === "" && s.status === "Started: open the session" && !(await kept(re)), JSON.stringify(s));
      await shot(re, "dark-reopened-started");
    }
    await re.close();
  }

  // The same with nothing typed, put away: it goes by itself.
  const gone = await open("light");
  first = await held(gone);
  await gone.keyboard.type("only task");
  await gone.keyboard.press("Enter");
  await hidden(gone, true);
  await first.answer();
  check("put away while it started, with nothing typed since, it goes", gone.isClosed() || (await left(gone)));
  if (!gone.isClosed()) await gone.close();

  const emptied = await open("light");
  await emptied.keyboard.type("No");
  await emptied.keyboard.press("Backspace");
  await emptied.keyboard.press("Backspace");
  check("a task deleted again is not kept", !(await kept(emptied)));
  await emptied.close();

  // Letting go, as the shell shows it: the sheet's own motion, its window carried up meanwhile (popup.ts, letGoY).
  for (const scheme of ["light", "dark"] as const) {
    const go = await (await browser.newContext({ viewport: { width: 1000, height: 420 }, colorScheme: scheme })).newPage();
    await go.addInitScript(() => {
      (window as unknown as { cleatPopup: unknown }).cleatPopup = { fit() {}, leave() {}, ownEscape() {} };
    });
    await go.goto(`${runner.url}/prompt?float`);
    await go.waitForFunction(ready);
    await go.keyboard.type("Also print the error code in the installer's last line");
    await atRest(go as unknown as FramePage);
    const frames: string[] = [];
    const TOP = 190;
    for (const t of [-1, 0, 60, 120, 160, 200, 240, 270, 300, 320]) {
      await go.evaluate(`(() => {
        document.documentElement.style.background = "var(--paper)";
        const form = document.getElementById("prompt");
        document.body.style.paddingTop = ${t < 0 ? TOP : letGoY(TOP, 0, t)} + "px";
        if (${t} >= 0) { form.dataset.leaving = ""; void form.offsetWidth; for (const a of document.getAnimations()) { a.pause(); a.currentTime = ${Math.max(0, t)}; } }
      })()`);
      frames.push(Buffer.from(await go.screenshot({})).toString("base64"));
    }
    const strip = await blank();
    await strip.setContent(`<body style="margin:0;background:#777;display:grid;grid-template-columns:repeat(2,590px);gap:8px">${frames.map((f) => `<img style="width:590px" src="data:image/png;base64,${f}">`).join("")}</body>`);
    await strip.screenshot({ path: join(shots, `strip-let-go-${scheme}.png`), fullPage: true });
    console.log(`screenshot: ${join(shots, `strip-let-go-${scheme}.png`)}`);
    await strip.close();
    await go.close();
  }
} catch (e) {
  check("the run finished", false, (e as Error).stack ?? String(e));
} finally {
  await browser.close();
  await dense.close();
  await runner.stop();
}
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
