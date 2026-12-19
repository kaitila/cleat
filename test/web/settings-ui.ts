// Drives Settings in the dock's island (D0088; /settings in a browser) and the themes in headless
// Chromium, against a stub server that implements the settings contract (docs/protocol.md,
// "Settings") and serves src/web as the runner does. One section shows at a time: `tab` picks it. Run it on this machine: `bun test/web/settings-ui.ts`.
// It uses the playwright installed globally for bun, and prints "skipped" and exits 0 without one.
import { pageContrast } from "./page-contrast";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import type { ServerWebSocket } from "bun";
import { refusal } from "../../src/runner/server";

// The little of playwright's API this script uses (the package isn't a dependency, so no types).
interface Page {
  goto(url: string): Promise<unknown>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  selectOption(selector: string, value: string): Promise<unknown>;
  focus(selector: string): Promise<void>;
  waitForFunction<A>(fn: (arg: A) => unknown, arg?: A, options?: { timeout?: number }): Promise<unknown>;
  screenshot(options: { path?: string; fullPage?: boolean }): Promise<Uint8Array>;
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void> };
  mouse: { move(x: number, y: number, options?: { steps?: number }): Promise<void>; down(): Promise<void>; up(): Promise<void> };
}
interface Browser {
  newContext(options: { viewport: { width: number; height: number }; colorScheme: "light" | "dark" }): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(options: { headless: boolean }): Promise<Browser> };
}

function skip(why: string): never {
  console.log(`skipped: ${why}`);
  process.exit(0);
}

if (process.env.CI) skip("CI has no browser for this check");
/** The page writes a Mac's keys by their symbols (headless Chromium on a Mac says MacIntel). */
const MAC = process.platform === "darwin";
const playwrightPath = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
let browser: Browser;
try {
  const mod = (await import(playwrightPath)) as Playwright & { default?: Playwright };
  browser = await (mod.chromium ?? mod.default!.chromium).launch({ headless: true });
} catch (e) {
  skip(`no browser is available (${playwrightPath}): ${(e as Error).message.split("\n")[0]}`);
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures++;
}

// ---------- the stub: the settings contract, and src/web as the runner serves it ----------

type Mode = "auto" | "default";
interface Settings {
  theme: "system" | "light" | "dark";
  permissionMode: Mode;
  agent?: "claude" | "codex";
  workspaces: { name: string; path: string; permissionMode?: Mode; agent?: "claude" | "codex" | null }[];
  shell: { hotkey: string; snipHotkey: string; chatHotkey?: string; dock: boolean; chatStaysOpen?: boolean; startOnLogin: boolean } | null;
  port: number;
}

const dir = mkdtempSync(join(tmpdir(), "cleat-settings-ui-"));
for (const name of ["alpha", "beta"]) mkdirSync(join(dir, name));
const shots = join(dir, "screenshots");
mkdirSync(shots);
const WEB = join(import.meta.dir, "..", "..", "src", "web");

let stored: Settings = {
  theme: "system",
  permissionMode: "auto",
  agent: "claude",
  workspaces: [
    { name: "alpha", path: join(dir, "alpha") },
    { name: "gone", path: join(dir, "gone"), permissionMode: "default" },
  ],
  // From before the chat's hotkey (D0046): none.
  shell: { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", dock: true, startOnLogin: false },
  port: 0,
};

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

/** Every PUT body, for the checks. */
const puts: unknown[] = [];
/** How long GET /api/settings waits before it answers (the cache check sets it). */
let getDelay = 0;

/** The first bad field of a PUT, as the runner answers it: 400 { error, field }. */
function invalid(s: Record<string, unknown>): { error: string; field: string } | null {
  if (!["system", "light", "dark"].includes(s.theme as string)) return { error: "theme must be system, light or dark", field: "theme" };
  if (!["auto", "default"].includes(s.permissionMode as string)) return { error: "permissionMode must be auto or default", field: "permissionMode" };
  if (!Array.isArray(s.workspaces)) return { error: "workspaces must be a list", field: "workspaces" };
  const names = new Set<string>();
  for (const [i, w] of (s.workspaces as Record<string, unknown>[]).entries()) {
    if (typeof w.name !== "string" || w.name.trim() === "") return { error: "A workspace needs a name.", field: `workspaces[${i}].name` };
    if (names.has(w.name)) return { error: `Another workspace is called ${w.name}.`, field: `workspaces[${i}].name` };
    names.add(w.name);
    if (typeof w.path !== "string" || !isAbsolute(w.path)) return { error: "The folder must be an absolute path, like /home/you/project.", field: `workspaces[${i}].path` };
    if (w.permissionMode !== undefined && !["auto", "default"].includes(w.permissionMode as string)) return { error: "bad mode", field: `workspaces[${i}].permissionMode` };
  }
  const shell = s.shell as Record<string, unknown> | null;
  if (shell !== null) {
    if (typeof shell !== "object") return { error: "shell must be an object or null", field: "shell" };
    if (typeof shell.hotkey !== "string" || !shell.hotkey) return { error: "A shortcut is needed.", field: "shell.hotkey" };
    if (typeof shell.snipHotkey !== "string" || !shell.snipHotkey) return { error: "A shortcut is needed.", field: "shell.snipHotkey" };
    if (shell.snipHotkey === shell.hotkey) return { error: "New task already has these keys.", field: "shell.snipHotkey" };
    if (shell.chatHotkey !== undefined && (typeof shell.chatHotkey !== "string" || !shell.chatHotkey)) return { error: "A shortcut is needed.", field: "shell.chatHotkey" };
    for (const k of ["dock", "startOnLogin"]) if (typeof shell[k] !== "boolean") return { error: `${k} must be true or false`, field: `shell.${k}` };
  }
  return null;
}

/** GET /api/platform as the runner answers it: a Mac whose shell runs without Screen Recording. */
let platform = {
  layout: "macos",
  runner: { running: true, version: "0.1.0" },
  shell: { connected: true, report: { os: "macos", startOnLogin: false, hotkeys: { hotkey: true, snipHotkey: true }, dockTransparent: true, screenRecording: "denied", reportedAt: new Date().toISOString() } as Record<string, unknown> | null },
};
/** GET /api/agents as the runner answers it: Claude Code ready, Codex installed but not logged in. */
const agentStatus = {
  agents: [
    { agent: "claude", installed: true, version: "2.1.325 (Claude Code)", loggedIn: true, detail: "2.1.325 (Claude Code), signed in", fix: "" },
    { agent: "codex", installed: true, version: "codex-cli 0.169.0", loggedIn: false, detail: "codex-cli 0.169.0, not signed in", fix: "Log in: codex login" },
  ],
  checkedAt: new Date().toISOString(),
};
/**
 * GET /api/plugins as the runner answers it: twenty made-up plugins (D0061), most of them tabs, one
 * with a hotkey and one that can't be loaded, so the section is the long list it has to hold up as.
 */
const NAMES = ["Notes", "Tickets", "Builds", "Inbox", "Weather", "Standup", "Releases", "Docs", "Alerts", "Bookmarks", "Reading", "Habits", "Snippets", "Feeds", "Timers", "Contacts", "Invoices", "Recipes", "Trips", "Ideas"];
let plugins = NAMES.map((title, i) => ({
  id: title.toLowerCase(),
  title,
  icon: "plug",
  builtIn: i === 0,
  enabled: i % 3 !== 2,
  error: i === 7 ? "no default export" : null,
  tools: i % 2 ? [`mcp__claude_ai_Example__find_${title.toLowerCase()}`] : [],
  view: true,
  search: i % 4 === 0,
  hotkey: i === 1 ? "Control+Alt+T" : null,
})) as { id: string; title: string; enabled: boolean; error: string | null; hotkey: string | null; [k: string]: unknown }[];
/** GET /api/update as the runner answers it (D0098): nothing checked yet; a check finds 0.2.0. */
let update = { current: "0.1.0", latest: null as string | null, available: false, notesUrl: null as string | null, status: "idle", error: null as string | null, checkedAt: null as string | null };
const updateAsks: string[] = [];
/** How many times the page asked the shell to open Screen Recording's pane. */
let screenOpens = 0;

const sockets = new Set<ServerWebSocket<unknown>>();
const broadcast = () => {
  for (const ws of sockets) ws.send(JSON.stringify({ type: "settings", settings: stored }));
};
/** Changes the stored settings from outside the page (another window, the shell), as the runner would. */
function setStored(change: Partial<Settings>): void {
  stored = { ...stored, ...change };
  broadcast();
}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const file = (rel: string) => {
  const f = Bun.file(join(WEB, rel));
  return f.size > 0 ? new Response(f, { headers: { "cache-control": "no-store" } }) : json({ error: "not found" }, 404);
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req, srv) {
    const why = refusal(req, srv.port!);
    if (why) return json({ error: why }, 403);
    const path = new URL(req.url).pathname;
    if (path === "/ws") return srv.upgrade(req) ? undefined : json({ error: "upgrade" }, 400);
    if (path === "/api/settings" && req.method === "GET") {
      if (getDelay) await Bun.sleep(getDelay);
      return json(stored);
    }
    if (path === "/api/settings" && req.method === "PUT") {
      if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: "content-type must be application/json" }, 403);
      const body = (await req.json()) as Record<string, unknown>;
      puts.push(body);
      const bad = invalid(body);
      if (bad) return json(bad, 400);
      const { port: _ignored, ...rest } = body;
      stored = { ...(rest as unknown as Settings), port: stored.port };
      broadcast();
      return json(stored);
    }
    if (path === "/api/plugins" && req.method === "GET") return json({ plugins });
    if (path.startsWith("/api/plugins/") && req.method === "PUT") {
      const id = decodeURIComponent(path.slice("/api/plugins/".length));
      const body = (await req.json()) as Record<string, unknown>;
      plugins = plugins.map((p) => (p.id === id ? { ...p, ...body } : p));
      return json({ plugins });
    }
    if (path === "/api/update") return json(update);
    if (path.startsWith("/api/update/") && req.method === "POST") {
      updateAsks.push(path.slice("/api/update/".length));
      update = path.endsWith("check") ? { ...update, latest: "0.2.0", available: true, notesUrl: "https://github.com/kaitila/cleat/releases/tag/v0.2.0", checkedAt: new Date().toISOString() } : { ...update, status: "installing" };
      return json(update);
    }
    if (path === "/api/platform" && req.method === "GET") return json(platform);
    if (path === "/api/agents" && req.method === "GET") return json(agentStatus);
    if (path === "/api/platform/open-screen-recording" && req.method === "POST") {
      screenOpens++;
      return json({ sent: true }, 202);
    }
    if (path === "/api/workspaces") return json({ workspaces: stored.workspaces.map((w) => ({ ...w, exists: existsSync(w.path) })), lastUsed: null });
    if (path === "/api/clipboard") return json({});
    if (path === "/api/sessions") return json({ sessions: [] });
    if (path === "/health") return json({ ok: true, version: "0.1.0", build: "stub" });
    if (path === "/prompt") return file("prompt.html");
    if (path === "/settings") return file("dock.html");
    if (path.startsWith("/assets/")) {
      const rel = normalize(path.slice("/assets/".length));
      if (rel.startsWith("..")) return json({ error: "not found" }, 404);
      return file(rel);
    }
    return json({ error: "not found" }, 404);
  },
  websocket: {
    open(ws) {
      sockets.add(ws);
    },
    close(ws) {
      sockets.delete(ws);
    },
    message() {},
  },
});
stored.port = server.port!;
const url = `http://127.0.0.1:${server.port}`;

// ---------- helpers ----------

async function open(path: string, colorScheme: "light" | "dark", size = { width: 720, height: 900 }): Promise<Page> {
  const context = await browser.newContext({ viewport: size, colorScheme });
  const page = await context.newPage();
  await page.goto(`${url}${path}`);
  return page;
}
const loaded = (page: Page) => page.waitForFunction(() => !document.querySelector(".settings")!.hasAttribute("aria-busy"), undefined, { timeout: 5000 });
/** Chooses a section by its pill: the island shows only that one (D0088). */
async function tab(page: Page, key: string): Promise<void> {
  await page.click(`[data-tab="${key}"]`);
  await page.waitForFunction((k) => !document.querySelector<HTMLElement>(`[data-section="${k}"]`)!.hidden, key, { timeout: 2000 });
}
async function until(name: string, fn: () => boolean | Promise<boolean>, detail: () => unknown = () => stored): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if (await fn()) return check(name, true);
    await Bun.sleep(50);
  }
  check(name, false, JSON.stringify(await detail()));
}
async function shot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await Bun.sleep(400);
  const path = join(shots, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  console.log(`screenshot: ${path}`);
}
// The scheme a page is in, by its ground (--bg): the pop-up's own page is see-through (D0028), so its colour is the token's.
const theme = (page: Page) => page.evaluate(() => ({ attr: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() }));
const LIGHT_BG = "#faf9f7";
const DARK_BG = "#15181a";
const visibleError = (page: Page, selector: string) =>
  page.evaluate((s) => {
    const el = document.querySelector<HTMLElement>(s);
    return el && !el.hidden ? el.textContent ?? "" : null;
  }, selector);

try {
  // ---------- the page shows what is stored ----------
  const page = await open("/settings", "light");
  await loaded(page);
  const shown = await page.evaluate(() => ({
    theme: document.querySelector<HTMLInputElement>('input[name="theme"]:checked')?.value,
    mode: document.querySelector<HTMLInputElement>('input[name="permissionMode"]:checked')?.value,
    names: [...document.querySelectorAll<HTMLInputElement>(".workspace .name")].map((i) => i.value),
    modes: [...document.querySelectorAll<HTMLSelectElement>(".workspace .mode")].map((i) => i.value),
    caps: [...document.querySelectorAll("[data-shortcut]")].map((b) => [...b.querySelectorAll("kbd")].map((k) => k.textContent).join(" ")),
    dock: document.querySelector<HTMLInputElement>('[data-switch="dock"]')!.checked,
    login: document.querySelector<HTMLInputElement>('[data-switch="startOnLogin"]')!.checked,
    port: document.querySelector("#port")!.textContent,
    version: document.querySelector("#version")!.textContent,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }));
  check("it shows the stored theme and permission mode", shown.theme === "system" && shown.mode === "auto", JSON.stringify(shown));
  check("it shows the workspaces, in order, each with its own mode", shown.names.join() === "alpha,gone" && shown.modes.join() === ",default", JSON.stringify(shown));
  // The chat's from before it was set: its default (D0046).
  check("the shortcuts are keycaps", shown.caps.join("|") === (MAC ? "⌃ ⌥ Space|⌃ ⌥ S|⌘ ⇧ J" : "Ctrl Alt Space|Ctrl Alt S|Ctrl Alt J"), JSON.stringify(shown.caps));
  check("with no notch, the switch doesn't speak of one", (await page.evaluate(() => document.querySelector("#show-dock")!.textContent)) === "Show Cleat at the top of the screen");
  check("dock and startup show their switches", shown.dock && !shown.login);
  check("About shows the version and the port", shown.version === "0.1.0" && shown.port === String(server.port), JSON.stringify(shown));
  check("nothing is wider than the window", !shown.overflow);
  await until("each workspace says whether its folder exists", async () => (await page.evaluate(() => [...document.querySelectorAll(".exists")].map((e) => e.textContent).join())) === ",Not found", () => "");

  // ---------- the island: a pill per section, one section at a time, Accounts first ----------
  const island = await page.evaluate(() => ({
    state: document.querySelector<HTMLElement>(".island")?.dataset.state,
    pills: [...document.querySelectorAll("[data-tab]")].map((b) => b.textContent),
    chosen: document.querySelector('[data-tab][aria-selected="true"]')?.getAttribute("data-tab"),
    shown: [...document.querySelectorAll<HTMLElement>(".settings-section")].filter((s) => !s.hidden).map((s) => s.dataset.section),
    dialogs: document.querySelectorAll("dialog").length,
  }));
  check("/settings opens the island into Settings on Accounts, one section shown", island.state === "settings" && island.chosen === "accounts" && island.shown.join() === "accounts" && island.dialogs === 0, JSON.stringify(island));
  check("its pills: Accounts, General, Agents, Workspaces, Keys, Plugins, Notch, About", island.pills.join() === "Accounts,General,Agents,Workspaces,Keys,Plugins,Notch,About", JSON.stringify(island.pills));
  await shot(page, "settings-island-accounts");

  // ---------- About: a new version (D0098) ----------
  await tab(page, "about");
  const updateRow = () => page.evaluate(() => ({ line: document.querySelector("#update-line")!.textContent, button: document.querySelector("#update-action")!.textContent, off: document.querySelector<HTMLButtonElement>("#update-action")!.disabled, notes: document.querySelector<HTMLAnchorElement>("#update-notes")!.hidden ? null : document.querySelector<HTMLAnchorElement>("#update-notes")!.href }));
  // The page asks on the socket's hello; this stub sends none, so the message stands in for it.
  for (const ws of sockets) ws.send(JSON.stringify({ type: "update", update }));
  await until("About offers to check for updates", async () => (await updateRow()).button === "Check for updates" && !(await updateRow()).off, updateRow);
  await page.click("#update-action");
  await until("a check that finds one offers it, with its notes", async () => JSON.stringify(await updateRow()) === JSON.stringify({ line: "Cleat 0.2.0 is out.", button: "Update to 0.2.0", off: false, notes: "https://github.com/kaitila/cleat/releases/tag/v0.2.0" }), updateRow);
  await shot(page, "settings-island-about-update");
  await page.click("#update-action");
  await until("Update starts it, and says so", async () => (await updateRow()).line === "Updating to 0.2.0. Cleat restarts when it’s ready." && (await updateRow()).off && updateAsks.join() === "check,install", updateRow);

  // ---------- every setting round-trips ----------
  await tab(page, "general");
  const general = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".settings-section")].filter((s) => !s.hidden).map((s) => s.dataset.section).join());
  check("a pill shows its section alone", general === "general", general);
  await page.click('label.theme:has(input[value="dark"])');
  await until("Appearance: Dark is saved", () => stored.theme === "dark");
  let t = await theme(page);
  check("the page takes the theme at once (the live preview)", t.attr === "dark" && t.bg === DARK_BG, JSON.stringify(t));
  await until("a quiet Saved", async () => (await page.evaluate(() => document.querySelector("#status")!.textContent)) === "Saved", () => "");
  await shot(page, "settings-forced-dark");
  await page.click('label.theme:has(input[value="light"])');
  await until("Appearance: Light is saved", () => stored.theme === "light");
  await page.click('label.theme:has(input[value="system"])');
  await until("Appearance: System is saved", () => stored.theme === "system");
  t = await theme(page);
  check("System removes data-theme and follows the scheme (light here)", t.attr === null && t.bg === LIGHT_BG, JSON.stringify(t));

  await tab(page, "agents");
  await page.click('.segments label:has(input[value="default"])');
  await until("Sessions: Ask is saved", () => stored.permissionMode === "default");
  await page.click('.segments label:has(input[value="auto"])');
  await until("Sessions: Auto is saved", () => stored.permissionMode === "auto");

  // ---------- agents ----------
  const agentRows = () => page.evaluate(() => [...document.querySelectorAll("#agents > li")].map((li) => ({ agent: (li as HTMLElement).dataset.agent, tone: (li as HTMLElement).dataset.tone, line: li.querySelector(".account-line")!.textContent, detail: (li as HTMLElement).title, glyph: li.querySelector(".account-name svg") !== null })));
  await until("Agents: one line per agent, from GET /api/agents", async () => (await agentRows()).map((r) => `${r.agent}:${r.tone}`).join() === "claude:ok,codex:off", () => agentRows());
  const [claudeRow, codexRow] = await agentRows();
  check("Accounts → agents: each row says whether it is signed in, after its glyph; what doctor found on hover", claudeRow!.line?.startsWith("Signed in") === true && codexRow!.line === "Not signed in" && claudeRow!.detail === "Needs Claude Code installed and signed in. Found 2.1.325 (Claude Code), signed in." && codexRow!.detail === "Needs Codex installed and signed in. Log in: codex login" && claudeRow!.glyph && codexRow!.glyph, JSON.stringify([claudeRow, codexRow]));
  check("Agents: the default agent shows the stored one", (await page.evaluate(() => document.querySelector<HTMLInputElement>('input[name="agent"]:checked')?.value)) === "claude");
  await page.click('.segments label:has(input[value="codex"])');
  await until("Agents: Codex as the default is saved", () => stored.agent === "codex");
  await until("Agents: Codex not logged in turns red once sessions would run on it", async () => (await agentRows())[1]?.tone === "bad", () => agentRows());
  await shot(page, "settings-agents-codex");
  await page.click('.segments label:has(input[value="claude"])');
  await until("Agents: back to Claude Code", () => stored.agent === "claude");
  await tab(page, "workspaces");
  await page.selectOption(".workspace:nth-child(1) .agent", "codex");
  await until("Workspaces: a workspace's own agent is saved", () => stored.workspaces[0]?.agent === "codex");
  await page.selectOption(".workspace:nth-child(1) .agent", "");
  await until("Workspaces: Default clears the workspace's own agent (null)", () => stored.workspaces[0]?.agent === null);
  const fieldWidths = await page.evaluate(() => [".name", ".path"].map((c) => document.querySelector<HTMLElement>(`.workspace ${c}`)!.getBoundingClientRect().width));
  check("Workspaces: the name and the folder keep their room beside the two choices", fieldWidths[0]! >= 120 && fieldWidths[1]! >= 300, JSON.stringify(fieldWidths));

  await page.fill(".workspace:nth-child(1) .name", "alpha2");
  await page.keyboard.press("Tab");
  await until("Workspaces: a name is saved when the field is left", () => stored.workspaces[0]?.name === "alpha2");
  await page.fill(".workspace:nth-child(2) .path", join(dir, "beta"));
  await page.keyboard.press("Enter");
  await until("Workspaces: a folder is saved on Enter", () => stored.workspaces[1]?.path === join(dir, "beta"));
  await until("the folder check follows the new path (found says nothing)", async () => (await page.evaluate(() => (document.querySelectorAll(".exists")[1] as HTMLElement).dataset.exists)) === "true", () => "");
  await page.selectOption(".workspace:nth-child(1) .mode", "default");
  await until("Workspaces: a workspace's own mode is saved", () => stored.workspaces[0]?.permissionMode === "default");
  await page.selectOption(".workspace:nth-child(1) .mode", "");
  await until("Workspaces: As above takes the workspace's own mode away", () => stored.workspaces[0] !== undefined && !("permissionMode" in stored.workspaces[0]));
  await page.click(".workspace:nth-child(1) .down");
  await until("Workspaces: reorder", () => stored.workspaces.map((w) => w.name).join() === "gone,alpha2");
  const focusAfterMove = await page.evaluate(() => document.activeElement?.className ?? "");
  check("the focus goes with the moved row", focusAfterMove.includes("up"), focusAfterMove);
  await page.click(".workspace:nth-child(2) .up");
  await until("Workspaces: reorder back", () => stored.workspaces.map((w) => w.name).join() === "alpha2,gone");

  const before = puts.length;
  await page.click("#add-workspace");
  const focused = await page.evaluate(() => document.activeElement?.classList.contains("name") && document.activeElement.closest(".workspace") === document.querySelector("#workspaces > .workspace:last-child"));
  check("Add workspace puts the focus in the new row's name", focused === true);
  await page.keyboard.type("new");
  await page.keyboard.press("Tab");
  await Bun.sleep(200);
  check("a new row without a folder isn't sent yet, and shows no error", puts.length === before && (await visibleError(page, ".workspace:last-child .field-error")) === null, `${puts.length - before} puts`);
  await page.keyboard.type(join(dir, "alpha"));
  await page.keyboard.press("Tab");
  await until("Workspaces: add", () => stored.workspaces.map((w) => w.name).join() === "alpha2,gone,new");
  await page.click(".workspace:nth-child(3) .remove");
  await until("Workspaces: remove", () => stored.workspaces.map((w) => w.name).join() === "alpha2,gone");

  await tab(page, "keys");
  await page.click('[data-shortcut="hotkey"]');
  check("a shortcut being recorded says so", (await page.evaluate(() => document.querySelector('[data-shortcut="hotkey"]')!.textContent)) === "Press the keys…");
  await page.keyboard.press("Escape");
  await Bun.sleep(150);
  check("Esc while recording leaves the island open", (await page.evaluate(() => document.querySelector<HTMLElement>(".island")?.dataset.state)) === "settings");
  check("Esc keeps the old shortcut", stored.shell?.hotkey === "Control+Alt+Space" && (await page.evaluate(() => document.querySelector('[data-shortcut="hotkey"] kbd')?.textContent)) === (MAC ? "⌃" : "Ctrl"));
  await page.click('[data-shortcut="hotkey"]');
  await page.keyboard.press("k");
  check("a key without Ctrl, Alt or Win is refused inline", ((await visibleError(page, '[data-error-for="shell.hotkey"]')) ?? "").includes(MAC ? "⌘" : "Ctrl"));
  await page.keyboard.press("Control+Shift+K");
  await until("Shortcuts: New task is recorded from the keys pressed", () => stored.shell?.hotkey === "Control+Shift+K");
  const caps = await page.evaluate(() => [...document.querySelectorAll('[data-shortcut="hotkey"] kbd')].map((k) => k.textContent).join(" "));
  check("and shown as keycaps", caps === (MAC ? "⌃ ⇧ K" : "Ctrl Shift K"), caps);
  await page.click('[data-shortcut="snipHotkey"]');
  await page.keyboard.press("Alt+F9");
  await until("Shortcuts: Snip is recorded", () => stored.shell?.snipHotkey === "Alt+F9");

  // The chat's hotkey (D0046): settings from before it have none, so the row shows the default, and
  // the next save stores it. Recorded like the others; another's keys are refused at once, unsent.
  check("Shortcuts: Chat shows its default before it was ever set", (await page.evaluate(() => [...document.querySelectorAll('[data-shortcut="chatHotkey"] kbd')].map((k) => k.textContent).join(" "))) === (MAC ? "⌘ ⇧ J" : "Ctrl Alt J"));
  check("and the Snip save stored it", stored.shell?.chatHotkey === (MAC ? "Command+Shift+J" : "Control+Alt+J"), JSON.stringify(stored.shell));
  const putsBefore = puts.length;
  await page.click('[data-shortcut="chatHotkey"]');
  await page.keyboard.press("Alt+F9");
  await until("Shortcuts: the Snip shortcut's keys are refused for Chat, under its row", async () => ((await visibleError(page, '[data-error-for="shell.chatHotkey"]')) ?? "") === "Snip already has these keys.", () => "");
  check("and not sent", puts.length === putsBefore && stored.shell?.chatHotkey === (MAC ? "Command+Shift+J" : "Control+Alt+J"));
  await page.click('[data-shortcut="chatHotkey"]');
  await page.keyboard.press("Control+Alt+K");
  await until("Shortcuts: Chat is recorded", () => stored.shell?.chatHotkey === "Control+Alt+K");
  check("and its error goes", (await visibleError(page, '[data-error-for="shell.chatHotkey"]')) === null);
  const pageKeys = await page.evaluate(() => [...document.querySelectorAll("#page-keys .guide-title")].map((t) => t.textContent).join(","));
  check("under the shortcuts, the pages' keys, read-only: the guide's list less the global three", pageKeys === "In the notch,Chat,New task and snip,Slash commands", pageKeys);
  check("in this platform's words", (await page.evaluate(() => [...document.querySelectorAll('#page-keys [data-key="dock.switch"] kbd')].map((k) => k.textContent).join(""))) === (MAC ? "⌘K" : "CtrlK"));
  const unnamed = await page.evaluate(unnamedControls);
  check(`every button and link has a name, and every glyph-only one a tooltip`, unnamed.length === 0, unnamed.join("; "));

  await tab(page, "general");
  await page.click('label.setting:has([data-switch="dock"])');
  await until("Dock: off is saved", () => stored.shell?.dock === false);
  check("the chat staying open is off before it was ever set (D0110)", await page.evaluate(() => !document.querySelector<HTMLInputElement>('[data-switch="chatStaysOpen"]')!.checked));
  await page.click('label.setting:has([data-switch="chatStaysOpen"])');
  await until("Chat: staying open is saved", () => stored.shell?.chatStaysOpen === true);
  await page.click('label.setting:has([data-switch="startOnLogin"])');
  await until("Startup: start at login is saved", () => stored.shell?.startOnLogin === true);
  check("the port is never what the page decides", (puts.at(-1) as Settings).port === server.port);

  // ---------- a 400 shows at its field ----------
  await tab(page, "keys");
  await page.click('[data-shortcut="snipHotkey"]');
  await page.keyboard.press("Control+Shift+K");
  await until("a 400 for the snip shortcut shows under it", async () => ((await visibleError(page, '[data-error-for="shell.snipHotkey"]')) ?? "").includes("already"), () => "");
  check("the field is marked invalid, and the status says it wasn’t saved", await page.evaluate(() => document.querySelector('[data-shortcut="snipHotkey"]')!.getAttribute("aria-invalid") === "true" && document.querySelector("#status")!.textContent === "Not saved"));
  check("nothing was stored", stored.shell?.snipHotkey === "Alt+F9");
  await tab(page, "workspaces");
  await page.fill(".workspace:nth-child(2) .path", "relative/folder");
  await page.keyboard.press("Enter");
  await until("a 400 for a workspace's folder shows in that row", async () => ((await visibleError(page, ".workspace:nth-child(2) .field-error")) ?? "").includes("absolute"), () => "");
  check("only that row's folder is marked", await page.evaluate(() => [...document.querySelectorAll("[aria-invalid=true]")].map((e) => e.getAttribute("data-field")).join() === "workspaces.1.path"));
  await shot(page, "settings-light-error");
  await page.fill(".workspace:nth-child(2) .path", join(dir, "gone"));
  await tab(page, "keys");
  await page.click('[data-shortcut="snipHotkey"]');
  await page.keyboard.press("Control+Alt+S");
  await until("fixed, it saves and the errors go", async () => stored.shell?.snipHotkey === "Control+Alt+S" && (await page.evaluate(() => document.querySelectorAll("[aria-invalid=true]").length === 0 && [...document.querySelectorAll<HTMLElement>(".field-error")].every((e) => e.hidden))), () => stored.shell);

  // ---------- another window's change arrives on /ws ----------
  // The last save's answer lands first: it would otherwise be adopted over the change below.
  await Bun.sleep(300);
  setStored({ theme: "dark", permissionMode: "default" });
  await until("a change from elsewhere shows on the open page", async () => {
    const s = await page.evaluate(() => [document.querySelector<HTMLInputElement>('input[name="theme"]:checked')?.value, document.querySelector<HTMLInputElement>('input[name="permissionMode"]:checked')?.value, document.documentElement.getAttribute("data-theme")]);
    return s.join() === "dark,default,dark";
  }, () => page.evaluate(() => [document.querySelector<HTMLInputElement>('input[name="theme"]:checked')?.value, document.querySelector<HTMLInputElement>('input[name="permissionMode"]:checked')?.value, document.documentElement.getAttribute("data-theme")]));
  setStored({ theme: "system", permissionMode: "auto" });

  // ---------- the close button and Esc gather the island back into the notch ----------
  await page.click("#settings-close");
  await until("the close button gathers Settings into the notch", async () => (await page.evaluate(() => document.querySelector<HTMLElement>(".island")?.dataset.state)) === "idle", () => "");

  // ---------- the shell hasn't sent its values yet ----------
  const shell = stored.shell;
  stored = { ...stored, shell: null };
  const fresh = await open("/settings", "light");
  await loaded(fresh);
  check("with no shell values its controls are off, with a note", await fresh.evaluate(() => (document.querySelector('[data-shortcut="hotkey"]') as HTMLButtonElement).disabled && (document.querySelector('[data-switch="dock"]') as HTMLInputElement).disabled && !document.querySelector<HTMLElement>("#shell-missing")!.hidden));
  for (const width of [960, 390]) {
    await fresh.setViewportSize({ width, height: 700 });
    const note = await fresh.evaluate(() => {
      const n = document.querySelector<HTMLElement>("#shell-missing")!;
      const c = n.querySelector(".mono")!.getBoundingClientRect();
      const box = n.getBoundingClientRect();
      return { whole: n.scrollWidth <= n.clientWidth && c.width > 0 && c.right <= box.right && c.bottom <= box.bottom, text: n.textContent };
    });
    check(`${width}px: the note without the app is whole, its command too`, note.whole && note.text!.endsWith("cleat up"), JSON.stringify(note));
    await shot(fresh, `settings-no-app-${width}`);
  }
  stored = { ...stored, shell };

  // ---------- the theme follows live on an open pop-up ----------
  const prompt = await open("/prompt", "dark", { width: 560, height: 380 });
  await prompt.waitForFunction(() => document.querySelectorAll("#workspaces input").length > 0);
  t = await theme(prompt);
  check("pop-up: System follows the scheme (dark here)", t.attr === null && t.bg === DARK_BG, JSON.stringify(t));
  await shot(prompt, "prompt-dark");
  setStored({ theme: "light" });
  await until("pop-up: Light, set elsewhere, applies live", async () => (await theme(prompt)).bg === LIGHT_BG, () => "");
  check("pop-up: data-theme is light", (await theme(prompt)).attr === "light");
  await shot(prompt, "prompt-forced-light");
  setStored({ theme: "dark" });
  await until("pop-up: Dark applies live", async () => (await theme(prompt)).attr === "dark", () => "");
  setStored({ theme: "system" });
  await until("pop-up: back to System takes data-theme away", async () => { const x = await theme(prompt); return x.attr === null && x.bg === DARK_BG; }, () => "");

  // A light desktop with the dark theme chosen.
  setStored({ theme: "dark" });
  const promptLight = await open("/prompt", "light", { width: 560, height: 380 });
  await promptLight.waitForFunction(() => document.querySelectorAll("#workspaces input").length > 0);
  await until("pop-up: Dark wins over a light scheme", async () => (await theme(promptLight)).bg === DARK_BG, () => "");
  setStored({ theme: "system" });
  await until("pop-up: System on a light desktop is light", async () => (await theme(promptLight)).bg === LIGHT_BG, () => "");
  await shot(promptLight, "prompt-light");

  // ---------- no flash: the cached theme is there before the runner answers ----------
  setStored({ theme: "light" });
  getDelay = 1200;
  const cachedCtx = await browser.newContext({ viewport: { width: 560, height: 380 }, colorScheme: "light" });
  const cached = await cachedCtx.newPage();
  await cached.addInitScript(() => {
    try {
      if (!sessionStorage.getItem("seeded")) localStorage.setItem("cleat.theme", "dark");
      sessionStorage.setItem("seeded", "1");
    } catch {}
  }, undefined);
  await cached.goto(`${url}/prompt`);
  const first = await theme(cached);
  check("the cached theme is applied before GET /api/settings answers", first.attr === "dark" && first.bg === DARK_BG, JSON.stringify(first));
  await until("then the runner's answer wins", async () => (await theme(cached)).attr === "light", () => "");
  getDelay = 0;
  setStored({ theme: "system" });

  // ---------- the snip box follows too ----------
  for (const scheme of ["light", "dark"] as const) {
    const snipCtx = await browser.newContext({ viewport: { width: 900, height: 560 }, colorScheme: scheme });
    const snip = await snipCtx.newPage();
    const grey = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="560"><rect width="900" height="560" fill="#7a8494"/><rect x="80" y="60" width="420" height="260" fill="#e9edf2"/></svg>')}`;
    await snip.addInitScript((capture: string) => {
      (window as unknown as Record<string, unknown>).cleatSnip = { getCapture: async () => capture, crop: async () => "", close: () => {} };
    }, grey);
    await snip.goto(`${url}/assets/snip.html`);
    await snip.waitForFunction(() => (window as unknown as { snipReady?: Promise<boolean> }).snipReady?.then((ok) => ok), undefined, { timeout: 5000 }).catch(() => {});
    await snip.mouse.move(120, 90);
    await snip.mouse.down();
    await snip.mouse.move(460, 280, { steps: 5 });
    await snip.mouse.up();
    await Bun.sleep(500);
    const box = await snip.evaluate(() => getComputedStyle(document.querySelector("#box")!).backgroundColor);
    check(`snip (${scheme}): the box is an opaque sheet in the scheme's colour`, box === (scheme === "light" ? "rgb(250, 249, 247)" : "rgb(21, 24, 26)"), box);
    await shot(snip, `snip-${scheme}`);
  }

  // ---------- the Setup section ----------
  {
    const p = await open("/settings", "light");
    await loaded(p);
    await tab(p, "about");
    const lines = () => p.evaluate(() => [...document.querySelectorAll("#setup [data-setup]")].map((li) => ({ key: (li as HTMLElement).dataset.setup, tone: (li as HTMLElement).dataset.tone, button: !(li.querySelector(".setup-action") as HTMLElement).hidden })));
    await until("setup: layout, runner, shell, start at login, shortcuts and Screen Recording", async () => (await lines()).map((l) => l.key).join() === "layout,runner,shell,startOnLogin,hotkeys,screenRecording", () => lines());
    const screen = (await lines()).find((l) => l.key === "screenRecording");
    check("setup: Screen Recording is not ok and has its button", screen?.tone === "bad" && screen.button === true, JSON.stringify(screen));
    await shot(p, "settings-setup-light");
    await p.click('#setup [data-setup="screenRecording"] .setup-action');
    await until("setup: the button asks the runner to have the shell open System Settings", () => screenOpens === 1, () => screenOpens);
    // The shell reports again (granted now): the line follows the platform message.
    platform = { ...platform, shell: { connected: true, report: { ...platform.shell.report!, screenRecording: "granted", startOnLogin: true } } };
    for (const ws of sockets) ws.send(JSON.stringify({ type: "platform", platform }));
    await until("setup: a platform message redraws it, all ok", async () => (await lines()).every((l) => l.tone === "ok" && !l.button), () => lines());
    // The shell quits.
    platform = { ...platform, shell: { connected: false, report: null } };
    for (const ws of sockets) ws.send(JSON.stringify({ type: "platform", platform }));
    await until("setup: without the shell, it says so", async () => (await lines()).find((l) => l.key === "shell")?.tone === "bad", () => lines());
    await shot(p, "settings-setup-no-shell");
  }

  // ---------- plugins: a short list of rows with a filter, each opening to its settings (D0063) ----------
  {
    setStored({ notchSides: { left: "sessions", right: "notes", below: "sessions" } } as Partial<Settings>);
    const p = await open("/settings", "light");
    await loaded(p);
    await tab(p, "plugins");
    await until("plugins: a row each", async () => (await p.evaluate(() => document.querySelectorAll("#plugins > .plugin").length)) === 20, () => "");
    const closed = await p.evaluate(() => ({
      filter: !document.querySelector<HTMLElement>("#plugin-filter")!.hidden,
      count: document.querySelector("#plugin-filter [data-count]")!.textContent,
      open: document.querySelectorAll("#plugins .plugin-body:not([hidden])").length,
      height: document.querySelector("#plugins")!.getBoundingClientRect().height,
    }));
    check("plugins: the filter shows over many, with a count", closed.filter && closed.count === "20 plugins, 13 on", JSON.stringify(closed));
    check("plugins: every row starts closed, a short line each", closed.open === 0 && closed.height < 20 * 64, JSON.stringify(closed));
    await p.click('[data-plugin="tickets"] .plugin-toggle');
    const opened = await p.evaluate(() => ({
      expanded: document.querySelector('[data-plugin="tickets"] .plugin-toggle')!.getAttribute("aria-expanded"),
      body: !document.querySelector<HTMLElement>('[data-plugin="tickets"] .plugin-body')!.hidden,
      uses: document.querySelector('[data-plugin="tickets"] .plugin-uses')!.textContent,
    }));
    check("plugins: a row opens to what it uses and its hotkey", opened.expanded === "true" && opened.body && opened.uses === "Uses Example find tickets.", JSON.stringify(opened));
    await p.click('[data-plugin="notes"] .switch');
    await until("plugins: a switch saves, and its row stays open over the new list", async () => {
      const s = await p.evaluate(() => ({ open: document.querySelector('[data-plugin="tickets"] .plugin-toggle')?.getAttribute("aria-expanded"), focus: (document.activeElement as HTMLElement)?.closest("[data-plugin]")?.getAttribute("data-plugin") }));
      return plugins[0]!.enabled === false && s.open === "true" && s.focus === "notes";
    }, () => plugins[0]);
    await until("plugins: the side that opened it now says it's off", async () => (await p.evaluate(() => document.querySelector('[data-side="right"] option[value="notes"]')?.textContent)) === "Notes (off)", () => "");
    await p.click('[data-plugin="notes"] .switch');
    await until("plugins: and back on", () => plugins[0]!.enabled === true, () => plugins[0]);
    await p.fill("#plugin-filter input", "tick");
    const filtered = await p.evaluate(() => ({
      shown: [...document.querySelectorAll<HTMLElement>("#plugins > .plugin")].filter((e) => !e.hidden).map((e) => e.dataset.plugin),
      count: document.querySelector("#plugin-filter [data-count]")!.textContent,
    }));
    check("plugins: the filter narrows the list", filtered.shown.join() === "tickets" && filtered.count === "1 of 20", JSON.stringify(filtered));
    await shot(p, "settings-plugins-filtered");
    await p.fill("#plugin-filter input", "nothing like it");
    check("plugins: no match says so", ((await p.evaluate(() => document.querySelector(".plugins-none")?.textContent)) ?? "").startsWith("No plugin matches"));
    await p.fill("#plugin-filter input", "");
    check("plugins: the broken one says why, without a row to open", await p.evaluate(() => !document.querySelector('[data-plugin="docs"] .plugin-toggle') && (document.querySelector('[data-plugin="docs"] .switch') as HTMLInputElement).disabled && (document.querySelector<HTMLElement>('[data-plugin="docs"] .plugin-error')?.offsetHeight ?? 0) > 0 && document.querySelector('[data-plugin="docs"] .plugin-error')!.textContent === "Can’t be loaded: no default export"));

    // The notch's sides as a picture: a select on each side of the notch.
    await tab(p, "notch");
    const sides = await p.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const notch = box(".notch-shape");
      const left = box('[data-tile="left"]');
      const right = box('[data-tile="right"]');
      const below = box('[data-tile="below"]');
      return {
        values: [...document.querySelectorAll<HTMLSelectElement>("[data-side]")].map((s) => s.value).join(),
        placed: left.right <= notch.left && right.left >= notch.right && below.top >= notch.bottom && Math.abs(below.left + below.width / 2 - (notch.left + notch.width / 2)) < 2,
      };
    });
    check("sides: the tiles sit left of, right of and below the notch, showing what they open", sides.placed && sides.values === "sessions,notes,sessions", JSON.stringify(sides));
    await p.focus('[data-side="below"]');
    await Bun.sleep(300);
    const lit = await p.evaluate(() => ({ edge: getComputedStyle(document.querySelector(".notch-shape")!).borderBottomColor, other: getComputedStyle(document.querySelector(".notch-shape")!).borderLeftColor }));
    check("sides: a focused side lights the notch's edge on that side", lit.edge !== lit.other, JSON.stringify(lit));
    const words = await p.evaluate(() => [...document.querySelectorAll(".side-name")].map((e) => e.textContent).join());
    check("sides: named Left, Right and Below", words === "Left,Right,Below", words);
    await p.selectOption('[data-side="below"]', "tickets");
    await until("sides: a tile's choice is saved", () => (stored as unknown as { notchSides: Record<string, string> }).notchSides.below === "tickets");
    await tab(p, "plugins");
    await p.click('[data-plugin="weather"] .plugin-toggle');
    await shot(p, "settings-plugins-light");
    await p.keyboard.press("Escape");
    await until("Esc gathers Settings into the notch", async () => (await p.evaluate(() => document.querySelector<HTMLElement>(".island")?.dataset.state)) === "idle", () => "");
    await p.goto(`${url}/settings`);
    await loaded(p);
    await p.setViewportSize({ width: 400, height: 900 });
    await Bun.sleep(300);
    check("plugins and sides: at 400px the island fits the window", await p.evaluate(() => { const r = document.querySelector("#settings")!.getBoundingClientRect(); return document.documentElement.scrollWidth <= document.documentElement.clientWidth && r.left >= 0 && r.right <= document.documentElement.clientWidth; }));
    await shot(p, "settings-plugins-narrow");
  }

  // ---------- screenshots of the settings page ----------
  for (const scheme of ["light", "dark"] as const) {
    const p = await open("/settings", scheme);
    await loaded(p);
    await shot(p, `settings-${scheme}`);
  }
  const narrow = await open("/settings", "dark", { width: 400, height: 900 });
  await loaded(narrow);
  check("at 400px the island fits the window", await narrow.evaluate(() => { const r = document.querySelector("#settings")!.getBoundingClientRect(); return document.documentElement.scrollWidth <= document.documentElement.clientWidth && r.left >= 0 && r.right <= document.documentElement.clientWidth; }));
  await shot(narrow, "settings-dark-narrow");
  await narrow.setViewportSize({ width: 390, height: 700 });
  const pills = await narrow.evaluate(() => [...document.querySelectorAll<HTMLElement>(".settings-tab")].map((t) => { const r = t.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === t; }));
  check("at 390px every section's pill is in sight", pills.length === 8 && pills.every(Boolean), pills.join());
  await shot(narrow, "settings-390");

  // ---------- every section out of a notch, as the app shows it: nothing sideways, no text cut, calm at rest ----------
  for (const [name, size] of [["notch", { width: 960, height: 680 }], ["small", { width: 960, height: 440 }]] as const) {
    const notched = await open("/settings?notch=179x32", "dark", size);
    await loaded(notched);
    for (const key of ["accounts", "general", "agents", "workspaces", "keys", "plugins", "notch", "about"]) {
      await tab(notched, key);
      await Bun.sleep(700);
      const at = await notched.evaluate(() => {
        const body = document.querySelector<HTMLElement>(".settings-body")!;
        const island = document.getElementById("island")!;
        body.scrollTo({ top: 60 });
        return { sideways: body.scrollWidth > body.clientWidth, height: parseFloat(island.style.getPropertyValue("--island-h")), moving: document.getAnimations().filter((a) => a.playState === "running").length, high: innerHeight };
      });
      await Bun.sleep(250);
      const line = await notched.evaluate(() => {
        const body = document.querySelector<HTMLElement>(".settings-body")!;
        return (body.scrollTop > 0) === body.hasAttribute("data-above");
      });
      check(`${name}: ${key} fits the island, rests, and a line shows under the head once it scrolls`, !at.sideways && at.height <= at.high && at.moving === 0 && line, JSON.stringify(at));
      await notched.evaluate(() => document.querySelector(".settings-body")!.scrollTo({ top: 0 }));
      const seen = await notched.evaluate(pageContrast, "#settings");
      check(`${name}: ${key}: every text has a contrast of 4.5 or more (${seen[0]?.ratio}: ${seen[0]?.text})`, seen.every((t) => t.ratio >= 4.5), JSON.stringify(seen.filter((t) => t.ratio < 4.5)));
      const low = await notched.evaluate(() => [...document.querySelectorAll<HTMLElement>("#settings button, #settings select, #settings a, #settings .input")].filter((e) => e.checkVisibility() && !e.parentElement!.closest("select") && e.getBoundingClientRect().height < 24).map((e) => `${e.id || e.className} ${e.getBoundingClientRect().height}`));
      const rows = await notched.evaluate(() => new Set([...document.querySelectorAll(".settings-tab")].map((t) => t.getBoundingClientRect().top)).size);
      check(`${name}: ${key}: the pills are one row`, rows === 1, String(rows));
      // Another system draws the same type a little wider: a few pixels too few, and one pill alone is on a second row.
      const spare = await notched.evaluate(() => {
        const room = document.querySelector(".settings-tabs")!.getBoundingClientRect();
        return room.right - document.querySelector(".settings-tab:last-child")!.getBoundingClientRect().right;
      });
      check(`${name}: ${key}: with room to spare`, spare >= 12, String(spare));
      check(`${name}: ${key}: nothing to press is under 24 px high`, low.length === 0, low.join(", "));
      await shot(notched, `section-${name}-${key}`);
    }
  }
} finally {
  await browser.close();
  server.stop(true);
  console.log(`screenshots kept in ${shots} (delete ${dir} when done)`);
}
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log("all ok");
