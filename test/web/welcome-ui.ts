// Drives the first run in the island (D0085) in headless Chromium, against a real runner with the fake
// agent, a new config and a temp home with two project folders: the steps one at a time with their dots,
// the island at each step's measured size and springing to the next, the sign-in with its code, folders
// switched on and added, the accounts (Google for Calendar, and a plugin of the test's own that asks a
// choice and a secret in its row), Esc and the pop-up putting it away, Done, and Reduce Motion. Run it on
// this machine: `bun test/web/welcome-ui.ts`. It uses the playwright installed globally for bun, and
// prints "skipped" and exits 0 without one. Screenshots go to a temp folder, named on the last line.
import { pageContrast, type Seen } from "./page-contrast";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/runner/config";
import { DOCK_SIZES } from "../../shell/src/dock";
import { startServer } from "../../src/runner/server";
import { FIRST_RUN_FILE } from "../../src/runner/welcome";

// biome-ignore lint: the page is reached through an untyped global playwright.
type Any = any;

function skip(why: string): never {
  console.log(`skipped: ${why}`);
  process.exit(0);
}
if (process.env.CI) skip("CI has no browser for this check");
const playwrightPath = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
let browser: Any;
try {
  const mod: Any = await import(playwrightPath);
  browser = await (mod.chromium ?? mod.default.chromium).launch({ headless: true });
} catch (e) {
  skip(`no browser is available (${playwrightPath}): ${(e as Error).message.split("\n")[0]}`);
}

let failures = 0;
/** The scenario a check belongs to, and its page for the screenshot of a failure. */
const running = new AsyncLocalStorage<{ name: string; page: Any }>();
function check(name: string, ok: boolean, detail: unknown = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} [${running.getStore()?.name ?? "all"}] ${name}${ok || detail === "" ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

const dir = mkdtempSync(join(tmpdir(), "cleat-first-ui-"));
const shots = join(dir, "shots");
mkdirSync(shots);

/** Two that read Google, as a person may have: the app ships none (D0114). */
function googlePlugins(dir: string): void {
  for (const [id, title, scope] of [["calendar", "Calendar", "calendar.readonly"], ["codes", "Codes", "gmail.readonly"]]) {
    mkdirSync(join(dir, "plugins", id!), { recursive: true });
    writeFileSync(join(dir, "plugins", id!, "plugin.ts"), `export default { title: "${title}", about: "What ${title} shows", google: ["https://www.googleapis.com/auth/${scope}"], view: async () => ({ sections: [] }) };`);
  }
}

/** The plugin of the test's own: its login asks a choice, then a secret. */
function ownPlugin(dir: string): void {
  mkdirSync(join(dir, "plugins", "mail"), { recursive: true });
  writeFileSync(
    join(dir, "plugins", "mail", "plugin.ts"),
    `import { existsSync, writeFileSync } from "node:fs";
export default {
  title: "Mail",
  view: async () => ({ sections: [] }),
  async login(ctx) {
    const what = await ctx.input("Which inbox?", { initial: "imap", choices: [{ value: "gmail", label: "Gmail" }, { value: "imap", label: "Another, over IMAP" }] });
    await ctx.input("An app password for it", { secret: true });
    writeFileSync(ctx.dataDir + "/ok", what);
    return "added me@example.invalid";
  },
  signedIn: (ctx) => existsSync(ctx.dataDir + "/ok"),
};`,
  );
}

type Sign = "in" | "out" | "unknown" | "missing";
interface Options {
  scheme?: "light" | "dark";
  notch?: boolean;
  reduce?: boolean;
  plugins?: boolean;
  /** Each agent's sign-in; Claude Code signed out and no Codex, when left out. */
  claude?: Sign;
  codex?: Sign;
  /** The config's agent. */
  agent?: "claude" | "codex";
  mark?: boolean;
  path?: string;
  many?: boolean;
  /** No projects under home. */
  bare?: boolean;
  /** A workspace is in the config already, as `cleat setup` leaves one. */
  known?: boolean;
  /** A plain browser: no shell's bridge, no shell on the socket. */
  browser?: boolean;
  /** The shell says another program has the new-task keys. */
  keysTaken?: boolean;
  size?: { width: number; height: number };
}
const runners: { stop(): Promise<void> }[] = [];
const errors: string[] = [];
/** The faintest texts of each picture, for the one line at the end. */
const faintest: (Seen & { shot: string })[] = [];

/** A runner of its own, with its own config, data and home, and a page on it: the scenarios run side by side. */
async function open(o: Options = {}) {
  const own = mkdtempSync(join(dir, "run-"));
  const home = join(own, "home");
  mkdirSync(join(home, "plain"), { recursive: true });
  const past = (path: string, hours: number) => utimesSync(path, Date.now() / 1000 - hours * 3600, Date.now() / 1000 - hours * 3600);
  for (const p of o.bare ? [] : ["notes", "code/app", ...(o.many ? Array.from({ length: 14 }, (_, i) => `many/project-${i}`) : [])]) {
    mkdirSync(join(home, p, ".git"), { recursive: true });
    // The app is the one worked in last.
    if (p !== "code/app") for (const f of [join(home, p, ".git"), join(home, p)]) past(f, 48);
  }
  const env = { CLEAT_CONFIG: join(own, "config.json"), CLEAT_DATA_DIR: join(own, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
  const mark = join(env.CLEAT_DATA_DIR, FIRST_RUN_FILE);
  googlePlugins(own);
  if (o.plugins) ownPlugin(own);
  loadConfig(env);
  if (o.mark === false) rmSync(mark);
  const workspaces = o.known ? [{ name: "plain", path: join(home, "plain") }] : [];
  writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces, ...(o.agent ? { agent: o.agent } : {}), shell: { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", chatHotkey: "Control+Alt+C", dock: true, startOnLogin: true }, plugins: { calendar: { enabled: false }, codes: { enabled: false }, mail: { enabled: false } } }));
  const agents: { claude: Sign; codex: Sign } = { claude: o.claude ?? "out", codex: o.codex ?? "missing" };
  const one = (agent: "claude" | "codex") => {
    const s = agents[agent];
    return { agent, installed: s !== "missing", version: "2", loggedIn: s === "in", login: s === "missing" ? ("out" as const) : s, reason: s === "unknown" ? "claude auth status timed out after 10 s" : null, detail: "", fix: s === "missing" ? "cleat update installs it again with the app, then press Sign in." : "", ...(s === "in" ? { plan: agent === "claude" ? "Claude Max" : "ChatGPT" } : {}) };
  };
  const status = async () => ({ agents: [one("claude"), one("codex")], checkedAt: "" });
  let runner = startServer(loadConfig(env), undefined, undefined, undefined, undefined, status, {}, {}, home);
  runners.push(runner);
  await runner.pluginsLoaded;
  let shell: WebSocket | null = null;
  const report = async (taken: boolean) => {
    const res = await fetch(`${runner.url}/api/platform/shell`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ os: "macos", startOnLogin: true, hotkeys: { hotkey: !taken, snipHotkey: true, chatHotkey: true }, dockTransparent: true, screenRecording: "granted" }) });
    if (!res.ok) throw new Error(`the shell's report was refused: ${await res.text()}`);
  };
  if (!o.browser) {
    shell = new WebSocket(`${runner.url.replace("http", "ws")}/ws?client=shell`);
    await new Promise((resolve) => shell!.addEventListener("open", resolve, { once: true }));
    await report(o.keysTaken === true);
  }
  const context = await browser.newContext({ viewport: o.size ?? { width: 960, height: 680 }, deviceScaleFactor: 2, colorScheme: o.scheme ?? "dark", reducedMotion: o.reduce ? "reduce" : "no-preference" });
  const page = await context.newPage();
  const here = running.getStore();
  if (here) here.page = page;
  page.on("pageerror", (e: Error) => errors.push(e.message));
  if (!o.browser) await page.addInitScript(() => {
    const w = window as Any;
    w.__calls = [];
    w.__opened = [];
    w.open = (url: string) => void w.__opened.push(url);
    w.cleatDock = {
      setState: (state: string, _wings: boolean, size?: object) => void w.__calls.push({ state, size }),
      onFirstRun: (f: () => void) => void (w.__first = f),
      onAway: (f: () => void) => void (w.__away = f),
      onSettings: (f: (section?: string) => void) => void (w.__settings = f),
      pickFolder: async () => w.__pick ?? null,
    };
    // The shell opens the pop-up for a link to /prompt, and tells the dock to step away.
    document.addEventListener("click", (e) => {
      if (e.defaultPrevented || !(e.target as Element).closest('a[href="/prompt"]')) return;
      e.preventDefault();
      w.__opened.push("/prompt");
      w.__away();
    });
  });
  const address = () => `${runner.url}${o.path ?? `/dock${o.notch === false ? "" : "?notch=179x32"}`}`;
  // The desktop behind the see-through window, in the screenshots only.
  const desktop = () => (o.browser ? undefined : page.addStyleTag({ content: `html { background: ${o.scheme === "light" ? "#d8dbe6" : "#2a2d3a"} !important }` }));
  await page.goto(address());
  await desktop();
  const p = {
    page,
    agents,
    home,
    report,
    /** Clicks and keys of the person, for the count from the install line's end to the first task. */
    acts: 0,
    async click(selector: string) {
      p.acts++;
      await page.click(selector);
    },
    async press(key: string) {
      p.acts++;
      await page.keyboard.press(key);
    },
    /** The page starts over, as after the app was started again. */
    async again() {
      await page.reload();
      await desktop();
      await page.waitForTimeout(200);
    },
    stopRunner: () => runner.stop(),
    /** The runner started again, on the port it had. */
    startRunner: async () => {
      runner = startServer(loadConfig({ ...env, CLEAT_PORT: new URL(runner.url).port }), undefined, undefined, undefined, undefined, status, {}, {}, home);
      runners.push(runner);
      await runner.pluginsLoaded;
    },
    marked: () => existsSync(mark),
    stored: () => JSON.parse(readFileSync(env.CLEAT_CONFIG, "utf8")) as { agent?: string; permissionMode?: string; workspaces: { name: string; path: string }[]; plugins?: Record<string, { enabled: boolean }> },
    /** As the shell tells the page, once it is loaded. */
    offer: () => page.evaluate(() => (window as Any).__first()),
    step: (name: string) => page.waitForFunction((n: string) => document.getElementById("island")!.dataset.state === "first" && document.querySelector(`.first-step[data-step="${n}"]:not([hidden]):not(.leaving)`) !== null, name, { timeout: 5000 }),
    state: () => page.evaluate(() => document.getElementById("island")!.dataset.state),
    text: async (selector: string) => ((await page.textContent(selector)) ?? "").trim(),
    /** What shows: the steps on screen, the dots, the size asked for, the content's and the shell's. */
    look: () =>
      page.evaluate(() => {
        const island = document.getElementById("island")!;
        const shown = [...document.querySelectorAll<HTMLElement>(".first-step:not([hidden]):not(.leaving)")];
        const dots = [...document.querySelectorAll("#first-dots:not([hidden]) .first-dot")];
        const last = (window as Any).__calls?.at(-1);
        const primary = [...(shown[0]?.querySelectorAll<HTMLElement>(".primary") ?? [])].filter((e) => e.offsetParent);
        return {
          steps: shown.map((e) => e.dataset.step),
          dots: dots.length,
          current: dots.findIndex((d) => d.hasAttribute("data-current")),
          island: [parseFloat(island.style.getPropertyValue("--island-w")), parseFloat(island.style.getPropertyValue("--island-h"))],
          content: [shown[0]?.offsetWidth, shown[0]?.offsetHeight],
          told: last,
          primary: primary.map((e) => (e.querySelector("[data-word]") ?? e).textContent),
          sideways: shown[0] ? shown[0].scrollWidth > shown[0].clientWidth : false,
          others: ["pill", "peek", "panel"].filter((id) => !document.getElementById(id)!.hidden),
        };
      }),
    shot: async (name: string) => {
      await page.waitForTimeout(o.reduce ? 60 : 1000);
      const seen: Seen[] = await page.evaluate(pageContrast, "#first");
      faintest.push(...seen.slice(0, 3).map((t) => ({ ...t, shot: name })));
      check(`${name}: every text has a contrast of 4.5 or more (${seen[0]?.ratio ?? "none shown"}: ${seen[0]?.text ?? ""})`, seen.every((t) => t.ratio >= 4.5), seen.filter((t) => t.ratio < 4.5));
      const v = o.size ?? { width: 960, height: 680 };
      await page.screenshot({ path: join(shots, `${name}.png`), ...(o.browser || o.size ? {} : { clip: { x: (v.width - 560) / 2, y: 0, width: 560, height: 500 } }) });
    },
    close: async () => {
      shell?.close();
      await context.close();
    },
  };
  return p;
}
type Page = Awaited<ReturnType<typeof open>>;

/**
 * The island steps aside while the sign-in's page is in the browser (D0090): it gathers into the notch,
 * the pill says `pill`, passing over the notch brings nothing back, and a click on the pill brings back
 * the step, with the keyboard in its code box.
 */
async function aside(p: Awaited<ReturnType<typeof open>>, pill: string) {
  const { page } = p;
  await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "idle", undefined, { timeout: 5000 });
  check(`aside: the pill says ${pill}`, (await page.textContent("#pill")).includes(pill), await page.textContent("#pill"));
  await page.mouse.move(480, 400);
  await page.mouse.move(480, 10);
  await page.waitForTimeout(400);
  check("aside: passing over the notch brings nothing back", (await p.state()) === "idle");
  await page.mouse.click(480, 10);
  await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "first", undefined, { timeout: 5000 });
  await page.waitForTimeout(200);
  check("aside: a click brings the step back, the keyboard in its code box", await page.evaluate(() => document.activeElement?.classList.contains("inline-code") === true));
  await page.mouse.move(480, 400);
}

/** One step on screen with one primary button, the island at its measured size, the shell told the same. */
async function fits(p: Page, step: string, dots: [number, number]) {
  await p.step(step);
  await p.page.waitForTimeout(250);
  const l = await p.look();
  check(`${step}: alone on screen, ${dots[1]} dots`, JSON.stringify(l.steps) === JSON.stringify([step]) && l.others.length === 0 && l.dots === dots[1] && l.current === dots[0], l);
  check(`${step}: the island is the step's measured size, and the shell is told it`, l.island[0] === l.content[0] && l.island[1] === l.content[1] && (!l.told || (l.told.state === "first" && l.told.size.width === l.island[0] && l.told.size.height === l.island[1])) && !l.sideways, l);
  check(`${step}: one primary button at most`, l.primary.length <= 1, l.primary);
}

const agentLine = (agent: string) => `#first-agents [data-agent="${agent}"] .first-row-line`;
const agentButton = (agent: string) => `#first-agents [data-agent="${agent}"] .first-end button`;
const lineIs = (p: Page, selector: string, text: string) => p.page.waitForFunction(([s, t]: string[]) => document.querySelector(s!)?.textContent === t, [selector, text], { timeout: 5000 });

/** The first run from end to end, out of a notch: signed in to neither, plugins with accounts, a bad code, a bad path. */
async function whole(scheme: "dark" | "light") {
  const p = await open({ scheme, plugins: true, codex: "out" });
  const { page } = p;
  await page.waitForTimeout(400);
  check("until the shell says so, the page stays the notch", (await p.state()) === "idle");

  // It opens on the first real step, and the mark drops onto its ledge.
  if (scheme === "dark") await film(p, "open", () => p.offer());
  else await p.offer();
  await fits(p, "signin", [0, 4]);
  check("sign in: both agents, the config's first and its button the primary one", (await p.look()).primary.join() === "Sign in" && (await page.$$eval("#first-agents > li", (e: HTMLElement[]) => e.map((x) => x.dataset.agent).join())) === "claude,codex");
  await p.shot(`${scheme}-1-signin`);
  await p.click(agentButton("claude"));
  await page.waitForSelector(".inline-code");
  check("sign in: the page opened in the browser once", JSON.stringify(await page.evaluate(() => (window as Any).__opened)).includes("oauth/authorize") && (await page.evaluate(() => (window as Any).__opened.length)) === 1);
  await aside(p, "Paste code");
  await fits(p, "signin", [0, 4]);
  await p.shot(`${scheme}-1-signin-code`);
  await page.fill(".inline-code", "bad");
  await page.keyboard.press("Enter");
  await lineIs(p, agentLine("claude"), "Didn’t sign in: OAuth error: Invalid code");
  check("sign in: a code that is refused says so, with Try again", (await p.text(agentButton("claude"))) === "Try again");
  await p.shot(`${scheme}-1-signin-refused`);
  await page.click(agentButton("claude"));
  await page.waitForSelector(".inline-code");
  await page.click(agentButton("claude"));
  await lineIs(p, agentLine("claude"), "Not signed in");
  check("sign in: Cancel puts the row back as it was", (await p.text(agentButton("claude"))) === "Sign in");
  await page.click(agentButton("claude"));
  await page.waitForSelector(".inline-code");
  await aside(p, "Paste code");
  p.agents.claude = "in";
  await page.fill(".inline-code", "good");
  await page.keyboard.press("Enter");
  await lineIs(p, agentLine("claude"), "Signed in · Claude Max");
  if (scheme === "dark") await film(p, "next", () => p.step("workspaces"));

  await fits(p, "workspaces", [1, 4]);
  check("signed in: the island moved on by itself", true);
  const folders = () => page.evaluate(() => [...document.querySelectorAll("#first-folders li")].map((e) => `${e.querySelector(".first-folder-path")!.textContent}${e.querySelector<HTMLInputElement>(".switch")!.checked ? " on" : ""}`).join(", "));
  check("workspaces: the projects under home, the one worked in last on already and not stored yet", (await folders()) === "~/code/app on, ~/notes" && p.stored().workspaces.length === 0, await folders());
  check("workspaces: what tasks may do by themselves is said, and on", (await p.text("#first-mode-line")) === "It edits files and runs commands by itself, and asks when it isn’t sure." && (await page.isChecked("#first-auto")));
  await p.shot(`${scheme}-2-workspaces`);
  await page.click("#first-auto");
  await page.waitForTimeout(200);
  check("workspaces: asking for everything is one click, there", p.stored().permissionMode === "default" && (await p.text("#first-mode-line")).startsWith("Every step"), p.stored().permissionMode);
  await page.click("#first-mode");
  await page.waitForTimeout(200);
  check("workspaces: and back", p.stored().permissionMode === "auto");
  await page.click('#first-folders li[data-path$="/notes"] .first-folder');
  await page.evaluate((path: string) => void ((window as Any).__pick = { path }), join(p.home, "plain"));
  await page.click("#first-pick");
  await page.waitForFunction(() => document.querySelectorAll("#first-folders li").length === 3);
  await page.waitForTimeout(200);
  check("workspaces: the one that was on, one switched on and one picked are stored", JSON.stringify(p.stored().workspaces.map((w) => w.name)) === JSON.stringify(["app", "notes", "plain"]), p.stored().workspaces);
  await page.evaluate((path: string) => void ((window as Any).__pick = { path }), join(p.home, "nowhere"));
  await page.click("#first-pick");
  await page.waitForSelector("#first-folders-error", { state: "visible" });
  check("workspaces: a missing folder is refused in words, and not listed", (await page.evaluate(() => document.querySelectorAll("#first-folders li").length)) === 3 && (await p.text("#first-folders-error")) === "No folder at ~/nowhere", await p.text("#first-folders-error"));
  await fits(p, "workspaces", [1, 4]);
  await p.shot(`${scheme}-2-workspaces-error`);

  // Left in the middle, and the app started again: the same step, the same dots.
  await p.again();
  check("a restart: the notch until the shell says so", (await p.state()) === "idle");
  await p.offer();
  await fits(p, "workspaces", [1, 4]);
  await page.click("#first-continue");

  // Plugins (D0091), and the accounts the ones that are on use, in the same step.
  await fits(p, "plugins", [2, 4]);
  const offered = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#first-plugins > li")].map((e) => e.dataset.plugin));
  check("plugins: every plugin with a tab, and no account before one is on", JSON.stringify(offered) === JSON.stringify(["calendar", "codes", "mail"]) && (await page.$$("#first-accounts > li")).length === 0, offered);
  check("plugins: with none on, the button says so", (await p.look()).primary.join() === "Continue without");
  await p.shot(`${scheme}-3-plugins`);
  for (const id of ["calendar", "codes", "mail"]) {
    await page.click(`#first-plugins [data-plugin="${id}"] .first-choice`);
    await page.waitForTimeout(250);
  }
  check("plugins: a switch turned on is stored", ["calendar", "codes", "mail"].every((id) => p.stored().plugins?.[id]?.enabled === true), p.stored().plugins);
  const rows = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#first-accounts > li")].map((e) => e.dataset.account));
  check("accounts: Google once, for both that read it, and the plugin with a login of its own", JSON.stringify(await rows()) === JSON.stringify(["google", "mail"]) && (await p.text('[data-account="google"] .first-row-line')) === "Calendar and Codes read it", await rows());
  await fits(p, "plugins", [2, 4]);
  await p.shot(`${scheme}-3-plugins-accounts`);
  await page.click('[data-account="mail"] .first-end button');
  await page.waitForSelector('[data-account="mail"] .inline-choices');
  await fits(p, "plugins", [2, 4]);
  check("accounts: what the plugin asks is in its row, in no dialog", (await page.evaluate(() => document.querySelector("dialog"))) === null);
  await p.shot(`${scheme}-3-plugins-asks`);
  await page.click('[data-account="mail"] .inline-choices .primary');
  await page.waitForSelector('[data-account="mail"] input[type="password"]');
  await page.fill('[data-account="mail"] input[type="password"]', "hush");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('[data-account="mail"] .first-check') !== null);
  check("accounts: connected", (await p.text('[data-account="mail"] .first-row-line')) === "Connected");

  // Put away and back: Esc, then the pointer on the notch.
  await page.keyboard.press("Escape");
  check("Esc puts it back into the notch", (await p.state()) === "idle");
  await page.waitForTimeout(600);
  await page.mouse.move(480, 400);
  await page.mouse.move(480, 10);
  await fits(p, "plugins", [2, 4]);
  await page.evaluate(() => (window as Any).__away());
  check("the pop-up puts it away too, and it isn't over", (await p.state()) === "idle" && p.marked());
  await page.mouse.move(480, 400);
  await page.waitForTimeout(100);
  await page.mouse.move(480, 10);
  await p.step("plugins");
  await page.click("#first-plugged");

  await fits(p, "task", [3, 4]);
  check("the first task: the new-task keys as keycaps, and nothing left to do", (await page.evaluate(() => document.querySelectorAll("#first-keys kbd").length)) === 3 && (await page.$$("#first-needs > li")).length === 0);
  await p.shot(`${scheme}-4-task`);
  check("the mark is there until it is over", p.marked());
  await page.click("#first-done");
  await fits(p, "done", [-1, 0]);
  check("Later takes the first run's mark away, and what this browser kept", !p.marked() && (await page.evaluate(() => localStorage.getItem("cleat-first-run"))) === null);
  check("the last word says what is left", (await p.text("#first-done-title")) === "Almost set" && (await p.text("#first-done-line")) === "Calendar and Codes wait for an account: Settings\u00a0→\u00a0Accounts.");
  await p.shot(`${scheme}-5-done`);
  await page.mouse.move(480, 640);
  await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "idle", undefined, { timeout: 8000 });
  await page.waitForTimeout(700);
  const size = await page.evaluate(() => getComputedStyle(document.getElementById("island")!).getPropertyValue("--island-w"));
  check("then the island is the notch again", parseFloat(size) === 179, size);
  check("and nothing is left moving", (await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)) === 0);
  await page.mouse.move(480, 10);
  await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "open", undefined, { timeout: 3000 });
  check("and opens as the dock from now on", true);
  await p.close();
}

/** Frames of a move, side by side to be looked at: a picture every 60 ms or so. */
async function film(p: Page, name: string, start: () => Promise<unknown>) {
  mkdirSync(join(shots, "film"), { recursive: true });
  const session = await p.page.context().newCDPSession(p.page);
  let i = 0;
  session.on("Page.screencastFrame", async (f: Any) => {
    writeFileSync(join(shots, "film", `${name}-${String(i++).padStart(3, "0")}.jpg`), Buffer.from(f.data, "base64"));
    await session.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await session.send("Page.startScreencast", { format: "jpeg", quality: 90, everyNthFrame: 1 });
  await start();
  await p.page.waitForTimeout(1500);
  await session.send("Page.stopScreencast");
}

/** The shortest way there is: signed in by the terminal's setup, one project worked in last. Keyboard alone. */
async function shortest() {
  const p = await open({ claude: "in" });
  const { page } = p;
  await p.offer();
  await fits(p, "workspaces", [0, 3]);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  check("an Enter meant for the terminal, as the island opens, does nothing", (await p.look()).steps.join() === "workspaces" && p.stored().workspaces.length === 0);
  await page.waitForTimeout(1000);
  await p.press("Enter");
  await p.step("plugins");
  check("Enter takes the folder that was on", p.stored().workspaces.map((w) => w.name).join() === "app", p.stored().workspaces);
  await page.waitForTimeout(300);
  await p.press("Enter");
  await p.step("task");
  await page.waitForTimeout(300);
  await p.press("Enter");
  await page.waitForTimeout(300);
  check(`the pop-up is open after ${p.acts} keys, and the first run is over`, p.acts === 3 && (await page.evaluate(() => (window as Any).__opened.at(-1))) === "/prompt" && !p.marked() && (await p.state()) === "idle", p.acts);
  await p.close();
}

/** The keyboard alone through a list, and back to what was left for later. */
async function keyboard() {
  const p = await open({ codex: "out", notch: false });
  const { page } = p;
  await p.offer();
  await p.step("signin");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await p.step("workspaces");
  check("Tab reaches Later, and Enter presses it", true);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await page.waitForTimeout(250);
  check("the arrows go along the folders, Space switches one", p.stored().workspaces.map((w) => w.name).join() === "app,notes", p.stored().workspaces);
  await p.shot("keyboard-2-workspaces");
  await page.keyboard.press("Enter");
  await p.step("plugins");
  await page.keyboard.press("Enter");
  await fits(p, "task", [3, 4]);
  check("left for later, the sign-in stands before the first task, with the way to it", (await p.text('[data-need="signin"] .first-row-name')) === "Claude Code isn’t signed in" && (await p.look()).primary.join() === "Sign in" && !(await page.isVisible("#first-try")));
  await p.shot("needs-4-task");
  // The hotkey now opens a pop-up that can't run a task: the first run isn't over.
  await page.evaluate(() => (window as Any).__away());
  check("the pop-up opening then doesn't end it", (await p.state()) === "idle" && p.marked());
  await page.mouse.move(480, 400);
  await page.mouse.move(480, 5);
  await p.step("task");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await fits(p, "signin", [0, 4]);
  await page.click(agentButton("codex"));
  await page.waitForSelector(".inline-code");
  p.agents.codex = "in";
  await page.fill(".inline-code", "good");
  await page.keyboard.press("Enter");
  await fits(p, "task", [3, 4]);
  check("signed in to the other agent, tasks run on it, and it goes straight back", p.stored().agent === "codex" && (await page.$$("#first-needs > li")).length === 0, p.stored().agent);
  await p.close();
}

/** Codex in the config, signed in to it alone; the other way round; both; a check that failed. */
async function agentsEach() {
  const codex = await open({ agent: "codex", claude: "out", codex: "in", known: true });
  await codex.offer();
  await codex.step("plugins");
  check("Codex in the config and signed in: no sign-in is asked, nor a folder there is", (await codex.look()).dots === 2);
  await codex.close();

  const none = await open({ agent: "codex", claude: "out", codex: "out" });
  await none.offer();
  await fits(none, "signin", [0, 4]);
  check("Codex in the config: it comes first, with the primary button", (await none.page.$$eval("#first-agents > li", (e: HTMLElement[]) => e.map((x) => x.dataset.agent).join())) === "codex,claude");
  await none.shot("codex-1-signin");
  none.agents.codex = "in";
  await none.page.click(agentButton("codex"));
  await none.page.waitForSelector(".inline-code");
  await none.page.fill(".inline-code", "good");
  await none.page.keyboard.press("Enter");
  await none.step("workspaces");
  check("Codex: what it may do is said as it is", (await none.text("#first-mode-line")) === "Codex edits files in your folders without asking.");
  await none.close();

  const other = await open({ claude: "out", codex: "in", known: true });
  await other.offer();
  await fits(other, "signin", [0, 3]);
  check("signed in to the other one: it is offered as it is", (await other.text(agentButton("codex"))) === "Use Codex" && (await other.text(agentLine("codex"))) === "Signed in · ChatGPT");
  await other.shot("other-1-signin");
  await other.page.click(agentButton("codex"));
  await other.step("plugins");
  check("one click, and tasks run on it", other.stored().agent === "codex");
  await other.close();

  const both = await open({ claude: "in", codex: "in", known: true });
  await both.offer();
  await both.step("plugins");
  check("signed in to both: straight on", true);
  await both.close();

  const unsure = await open({ claude: "unknown", known: true, keysTaken: true });
  await unsure.offer();
  await unsure.step("plugins");
  await unsure.page.click("#first-plugged");
  await fits(unsure, "task", [1, 2]);
  check("a check that failed is said where it matters, and stops nothing", (await unsure.text('[data-need="check"] .first-row-line')).startsWith("Couldn’t check the sign-in") && (await unsure.page.isVisible("#first-try")));
  check("keys another program has are said, with the way to others", (await unsure.text('[data-need="keys"] .first-row-name')) === "Another program has these keys");
  await unsure.shot("unsure-4-task");
  unsure.agents.claude = "in";
  await unsure.page.click('[data-need="check"] button');
  await unsure.page.waitForFunction(() => !document.querySelector('[data-need="check"]'));
  await unsure.page.click('[data-need="keys"] button');
  await unsure.page.waitForFunction(() => document.getElementById("island")!.dataset.state === "settings" && !document.getElementById("section-keys")!.hidden);
  await unsure.report(false);
  await unsure.page.keyboard.press("Escape");
  await unsure.step("task");
  await unsure.page.waitForFunction(() => !document.querySelector("#first-needs > li"));
  check("Change keys opens Settings on Keys, and Esc there comes back, with nothing left to do", true);
  await unsure.close();
}

/** Reduce Motion, no notch, light: steps at once, and the pop-up's own key ends it. */
async function reduced() {
  const p = await open({ scheme: "light", reduce: true, notch: false, claude: "in" });
  const { page } = p;
  await p.offer();
  await fits(p, "workspaces", [0, 3]);
  await p.shot("reduced-2-workspaces");
  await page.click("#first-continue");
  await p.step("plugins");
  const moving = await page.evaluate(() => {
    document.getElementById("first-plugged")!.click();
    return document.getAnimations().length;
  });
  check("Reduce Motion: the next step is there at once, nothing animates", moving === 0, moving);
  await fits(p, "task", [2, 3]);
  await p.shot("reduced-4-task");
  await page.evaluate(() => (window as Any).__away());
  await page.waitForTimeout(300);
  check("the pop-up opening by its key ends it: the mark is gone", (await p.state()) === "idle" && !p.marked());
  await p.close();
}

/** A list with more than fits ends inside a row, well off its edges, so it shows there is more. */
async function endsMidRow(p: Page, list: string) {
  const part = await p.page.evaluate((s: string) => {
    const l = document.querySelector<HTMLElement>(s)!;
    const end = l.getBoundingClientRect().bottom - 1;
    const row = [...l.querySelectorAll("li")].map((e) => e.getBoundingClientRect()).find((r) => r.top < end && r.bottom > end);
    return { more: l.scrollHeight > l.clientHeight + 1, part: row ? (end - row.top) / row.height : 0 };
  }, list);
  check(`${list} ends in the middle of a row when there is more`, part.more && part.part > 0.5 && part.part < 0.7, part);
}

/** More folders than fit; none at all. */
async function folders() {
  const p = await open({ claude: "in", many: true });
  await p.offer();
  await fits(p, "workspaces", [0, 3]);
  await p.shot("many-2-workspaces");
  await endsMidRow(p, "#first-folders");
  const at = await p.page.evaluate(() => {
    const list = document.getElementById("first-folders")!;
    return { rows: list.children.length, scrolls: list.scrollHeight > list.clientHeight, foot: document.getElementById("first-continue")!.getBoundingClientRect().bottom, height: parseFloat(document.getElementById("island")!.style.getPropertyValue("--island-h")) };
  });
  check("the list scrolls inside the step, and Continue stays on the island", at.rows === 12 && at.scrolls && at.height <= 480 && at.foot < at.height, at);
  await p.close();

  const bare = await open({ claude: "in", bare: true });
  await bare.offer();
  await fits(bare, "workspaces", [0, 3]);
  check("no projects: choosing a folder is what to do, and it can wait", (await bare.look()).primary.join() === "Choose folder…" && (await bare.text("#first-continue [data-word]")) === "Later");
  await bare.shot("none-2-workspaces");
  await bare.page.evaluate((path: string) => void ((window as Any).__pick = { path }), join(bare.home, "plain"));
  await bare.page.waitForTimeout(1000);
  await bare.page.keyboard.press("Enter");
  await bare.page.waitForFunction(() => document.querySelectorAll("#first-folders li").length === 1);
  check("chosen: Continue is the primary button", (await bare.look()).primary.join() === "Continue");
  await bare.page.click('#first-folders .first-folder');
  await bare.page.waitForTimeout(200);
  await bare.page.click("#first-continue");
  await bare.step("plugins");
  await bare.page.click("#first-plugged");
  await fits(bare, "task", [2, 3]);
  check("without a folder, the first task says so, with the way to one", (await bare.look()).primary.join() === "Choose a folder");
  await bare.page.click('[data-need="workspaces"] button');
  await bare.page.click('#first-folders .first-folder');
  await bare.page.click("#first-continue");
  await bare.step("task");
  check("a folder chosen: straight back to the task", (await bare.look()).primary.join() === "Write your first task");
  await bare.close();
}

/** A small laptop, with a display without a notch; and a window lower than a step. */
async function small() {
  for (const size of [{ width: 1024, height: 600 }, { width: 420, height: 400 }]) {
    // The app's window is never smaller than the largest step: so small a one is a browser's.
    const p = await open({ claude: "in", many: true, plugins: true, notch: false, size, ...(size.width < 480 ? { browser: true, path: "/welcome" } : {}) });
    if (size.width >= 480) await p.offer();
    await fits(p, "workspaces", [0, 3]);
    const l = await p.look();
    check(`${size.width} by ${size.height}: all of the step is on the screen`, l.island[0]! <= size.width && l.island[1]! <= size.height, l.island);
    await endsMidRow(p, "#first-folders");
    await p.shot(`small-${size.width}-2-workspaces`);
    await p.page.click("#first-continue");
    await p.step("plugins");
    await p.page.waitForTimeout(300);
    for (const id of ["calendar", "codes", "mail"]) {
      await p.page.click(`#first-plugins [data-plugin="${id}"] .first-choice`);
      await p.page.waitForTimeout(200);
    }
    await p.page.evaluate(() => document.querySelector(".first-scroll")!.scrollTo({ top: 0, behavior: "instant" }));
    if (size.height < 480) await endsMidRow(p, ".first-scroll");
    const moved = await p.page.evaluate(() => { const out = []; for (let e: Element | null = document.querySelector('[data-step="plugins"]'); e; e = e.parentElement) if (e.scrollTop || e.scrollLeft) out.push(`${e.id || e.className || e.tagName} ${e.scrollLeft},${e.scrollTop}`); return out; });
    check(`${size.width}: the step itself never scrolls out of place`, moved.length === 0, moved);
    await p.shot(`small-${size.width}-3-plugins`);
    await p.close();
  }
}

/**
 * Without a compositor the dock's window is opaque and only as large as the island (shell main.ts, fitOpaqueDock): here
 * the viewport follows each size the page asks for, from the idle pill's. Every step, and Settings, comes to the size it
 * has in the large window: nothing is measured by the window it decides.
 */
async function opaque() {
  const sizes = async (small: boolean) => {
    const p = await open({ many: true, plugins: true, notch: false });
    const out: Record<string, number[]> = {};
    if (small) {
      let last = Promise.resolve();
      await p.page.exposeFunction("__resize", (width: number, height: number) => (last = last.then(() => p.page.setViewportSize({ width: Math.round(width), height: Math.round(height) }).catch(() => {}))));
      await p.page.evaluate((most: Any) => {
        const bridge = (window as Any).cleatDock;
        const tell = bridge.setState;
        bridge.setState = (state: string, wings: boolean, size?: { width: number; height: number }) => {
          tell(state, wings, size);
          const s = size ?? most[state];
          void (window as Any).__resize(s.width, s.height);
        };
      }, DOCK_SIZES);
      await p.page.setViewportSize(DOCK_SIZES.idle);
    }
    const at = async (name: string) => {
      await p.page.waitForTimeout(900);
      const l = await p.page.evaluate(() => {
        const island = document.getElementById("island")!;
        return { island: ["--island-w", "--island-h"].map((v) => parseFloat(island.style.getPropertyValue(v))), view: [innerWidth, innerHeight] };
      });
      out[name] = l.island;
      if (small) check(`opaque: ${name}: the window is the island's size`, l.view[0] === l.island[0] && l.view[1] === l.island[1], l);
      if (small) await p.page.screenshot({ path: join(shots, `opaque-${name}.png`) });
    };
    await p.offer();
    await p.step("signin");
    await at("signin");
    await p.page.click("#first-later");
    await p.step("workspaces");
    await at("workspaces");
    await p.page.click("#first-continue");
    await p.step("plugins");
    await at("plugins");
    await p.page.click("#first-plugged");
    await p.step("task");
    await at("task");
    await p.page.evaluate(() => (window as Any).__settings("general"));
    await p.page.waitForFunction(() => document.getElementById("island")!.dataset.state === "settings");
    await at("settings");
    await p.close();
    return out;
  };
  const large = await sizes(false);
  const small = await sizes(true);
  check("opaque: every step and Settings is as large as in the large window", JSON.stringify(small) === JSON.stringify(large) && Object.values(small).every(([w, h]) => w! >= 440 && h! > 150), { large, small });
}

/** The runner goes away while a sign-in waits: the island says so, and the row can be tried again once it is back. */
async function offline() {
  const p = await open({});
  await p.offer();
  await p.step("signin");
  await p.page.click(agentButton("claude"));
  await p.page.waitForSelector(".inline-code");
  await p.stopRunner();
  await p.page.waitForFunction(() => document.getElementById("first-brand-text")?.textContent === "Reconnecting…");
  await p.page.waitForTimeout(300);
  const away = await p.page.evaluate(() => ({ text: (document.getElementById("first") as HTMLElement).innerText, inert: document.querySelector<HTMLElement>('[data-step="signin"]')!.inert }));
  check("the runner away: said once, beside the mark, and the step waits", away.inert && away.text.includes("Reconnecting…") && !/stopped|answering|Didn't/.test(away.text), away);
  await p.shot("offline-1-signin");
  await p.startRunner();
  await p.page.waitForFunction(() => document.getElementById("first-brand-text")?.textContent === "Cleat", undefined, { timeout: 20000 });
  await lineIs(p, agentLine("claude"), "Didn’t sign in: Cleat stopped meanwhile");
  check("back: the sign-in lost with it says so in its row, and can be tried again", (await p.text(agentButton("claude"))) === "Try again" && !(await p.page.evaluate(() => document.querySelector<HTMLElement>('[data-step="signin"]')!.inert)));
  await p.shot("offline-2-back");
  await p.close();
}

/** Only the agent is signed out; nothing is due. */
async function signedOut() {
  const p = await open({ mark: false, known: true, codex: "out" });
  await p.offer();
  await fits(p, "signin", [-1, 0]);
  check("an old config, signed out: its own agent alone, and why", (await p.page.$$("#first-agents > li")).length === 1 && (await p.text("#first-signin-line")) === "Claude Code is signed out, and tasks can’t run until it’s back.");
  await p.shot("signed-out");
  await p.page.click("#first-later");
  check("Later puts the one step away", (await p.state()) === "idle");
  await p.close();
  const q = await open({ mark: false, claude: "in", known: true });
  await q.offer();
  await q.page.waitForTimeout(500);
  check("nothing due: the notch stays the notch", (await q.state()) === "idle");
  await q.close();
}

/** What shows as on is what is stored before the step is passed, whatever was refused on the way; and the last step reads the runner's settings. */
async function unsaved() {
  const on = (p: Page) => p.page.evaluate(() => [...document.querySelectorAll("#first-folders li")].filter((e) => e.querySelector<HTMLInputElement>(".switch")!.checked).map((e) => e.querySelector(".first-folder-path")!.textContent).join());
  const names = (p: Page) => p.stored().workspaces.map((w) => w.name).join();

  // A path that isn't there, refused; then on with the folder that was proposed.
  const a = await open({ claude: "in", path: "/welcome", browser: true });
  await a.step("workspaces");
  await a.page.fill("#first-path", "~/nothere");
  await a.page.keyboard.press("Enter");
  await a.page.waitForSelector("#first-folders-error", { state: "visible" });
  check("a refused path leaves the proposed folder on, and unsaved", (await on(a)) === "~/code/app" && names(a) === "", [await on(a), names(a)]);
  await a.page.fill("#first-path", "");
  await a.page.click("#first-continue");
  await a.step("plugins");
  check("Continue stores it", names(a) === "app", names(a));

  // The page's copy says there is a folder, the runner has none: the last step goes by the runner.
  await a.page.route("**/api/settings", async (route: Any) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), workspaces: [] } });
  });
  await a.page.click("#first-plugged");
  await a.step("task");
  await a.page.waitForSelector('[data-need="workspaces"]');
  check("the last step reads what the runner has stored", !(await a.page.isVisible("#first-try")) && (await a.text('[data-need="workspaces"] .first-row-name')) === "No folder yet");
  await a.close();

  // The runner can't be reached while a folder is switched, then while Continue is pressed.
  const b = await open({ claude: "in", path: "/welcome", browser: true });
  await b.step("workspaces");
  let down = true;
  await b.page.route("**/api/settings", (route: Any) => (down ? route.abort() : route.continue()));
  await b.page.click('#first-folders li[data-path$="/notes"] .first-folder');
  await b.page.waitForSelector("#first-folders-error", { state: "visible" });
  check("a switch that wasn't stored goes back, the proposed one stays", (await on(b)) === "~/code/app" && names(b) === "", await on(b));
  for (const time of ["once", "twice"]) {
    await b.page.click("#first-continue");
    await b.page.waitForTimeout(250);
    check(`Continue failing ${time}: it stays, the folder still on, and says why`, (await b.look()).steps.join() === "workspaces" && (await on(b)) === "~/code/app" && (await b.text("#first-folders-error")).startsWith("Cleat isn't answering"), [await b.look(), await on(b)]);
  }
  down = false;
  await b.page.click("#first-continue");
  await b.step("plugins");
  check("and once it answers, Continue stores the folder and goes on", names(b) === "app", names(b));
  await b.close();

  // A switch still on its way when Continue is pressed, and refused.
  const c = await open({ claude: "in", path: "/welcome", browser: true });
  await c.step("workspaces");
  await c.page.click('#first-folders li[data-path$="/notes"] .first-folder');
  await c.page.waitForFunction(() => document.querySelectorAll("#first-folders .switch:checked").length === 2);
  await c.page.waitForTimeout(200);
  let held = true;
  await c.page.route("**/api/settings", async (route: Any) => {
    if (held && route.request().method() === "PUT") {
      await new Promise((r) => setTimeout(r, 400));
      return route.abort();
    }
    return route.continue();
  });
  await c.page.click('#first-folders li[data-path$="/notes"] .first-folder');
  await c.page.click("#first-continue");
  await c.page.waitForTimeout(700);
  check("Continue waits for a switch on its way, and stays when it is refused", (await c.look()).steps.join() === "workspaces" && (await on(c)) === "~/code/app,~/notes" && names(c) === "app,notes", [await on(c), names(c)]);
  held = false;

  // The proposed folder switched off is never stored; a half-typed path outlives the page.
  await c.close();
  const d = await open({ claude: "in", path: "/welcome", browser: true });
  await d.step("workspaces");
  await d.page.click('#first-folders li[data-path$="/app"] .first-folder');
  await d.page.fill("#first-path", "~/pla");
  await d.page.reload();
  await d.step("workspaces");
  check("a path half typed is still there after the page starts over", (await d.page.inputValue("#first-path")) === "~/pla");
  await d.page.fill("#first-path", "");
  await d.page.click('#first-folders li[data-path$="/app"] .first-folder');
  await d.page.click("#first-continue");
  await d.step("plugins");
  check("with every folder off, none is stored", names(d) === "", names(d));
  await d.page.click("#first-plugged");
  await d.step("task");
  check("and the last step says so", (await d.text('[data-need="workspaces"] .first-row-name')) === "No folder yet");
  await d.close();
}

/** /welcome in a browser, over ssh say: no shell, no folder dialog, no keys; a task is written on its own page. */
async function inBrowser(scheme: "light" | "dark") {
  const b = await open({ claude: "in", path: "/welcome", browser: true, scheme });
  await fits(b, "workspaces", [0, 3]);
  await b.shot(`browser-${scheme}-2-workspaces`);
  await b.page.fill("#first-path", "~/nowhere");
  await b.page.waitForTimeout(800);
  await b.page.click("#first-continue");
  await b.page.waitForSelector("#first-folders-error", { state: "visible" });
  check("browser: Continue takes the path still in the field, and says when it isn't there", (await b.text("#first-folders-error")) === "No folder at ~/nowhere" && (await b.look()).steps.join() === "workspaces", await b.text("#first-folders-error"));
  await b.page.fill("#first-path", "~/plain");
  await b.page.keyboard.press("Enter");
  await b.page.waitForFunction(() => document.querySelectorAll("#first-folders li").length === 3);
  await b.page.click("#first-continue");
  await b.step("plugins");
  await b.page.click("#first-plugged");
  await fits(b, "task", [2, 3]);
  check("browser: no keys where no app takes them", !(await b.page.isVisible("#first-keys")));
  await b.shot(`browser-${scheme}-4-task`);
  await b.page.click("#first-try");
  await b.page.waitForURL("**/prompt");
  check("browser: the first task is written on the pop-up's page, and the first run is over", !b.marked());
  await b.page.goBack();
  await b.step("plugins");
  await b.page.click("#first-plugged");
  await b.step("task");
  await b.page.click("#first-done");
  await b.page.waitForURL((u: URL) => u.pathname === "/", { timeout: 8000 });
  check("browser: Later ends in the chat", true);
  await b.close();
}

const scenarios: [string, () => Promise<void>][] = [["dark", () => whole("dark")], ["light", () => whole("light")], ["shortest", shortest], ["keyboard", keyboard], ["agents", agentsEach], ["reduced", reduced], ["folders", folders], ["small", small], ["opaque", opaque], ["offline", offline], ["signed out", signedOut], ["unsaved", unsaved], ["browser light", () => inBrowser("light")], ["browser dark", () => inBrowser("dark")]];
const only = process.argv[2];
await Promise.all(
  scenarios.filter(([name]) => !only || name.startsWith(only)).map(([name, run]) => {
    const here = { name, page: null as Any };
    return running.run(here, async () => {
      try {
        await run();
      } catch (e) {
        check("the run", false, (e as Error).message.split("\n")[0]);
        await here.page?.screenshot({ path: join(shots, `failed-${name}.png`) }).catch(() => {});
      }
    });
  }),
);
check("no error on the page", errors.length === 0, errors);
await browser.close();
for (const r of runners) await r.stop();
const low = faintest.sort((a, b) => a.ratio - b.ratio)[0];
if (low) console.log(`the faintest text: ${low.ratio} (${low.text}, ${low.shot})`);
console.log(`${failures ? `${failures} failed` : "all ok"}; screenshots in ${shots}`);
process.exit(failures ? 1 : 0);
