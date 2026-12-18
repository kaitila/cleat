// Drives the first run in the island (D0085) in headless Chromium, against a real runner with the fake
// agent, a new config and a temp home with two project folders: the steps one at a time with their dots,
// the island at each step's measured size and springing to the next, the sign-in with its code, folders
// switched on and added, the accounts (Google for Calendar, and a plugin of the test's own that asks a
// choice and a secret in its row), Esc and the pop-up putting it away, Done, and Reduce Motion. Run it on
// this machine: `bun test/web/welcome-ui.ts`. It uses the playwright installed globally for bun, and
// prints "skipped" and exits 0 without one. Screenshots go to a temp folder, named on the last line.
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/runner/config";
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

interface Options { scheme?: "light" | "dark"; notch?: boolean; reduce?: boolean; plugins?: boolean; loggedIn?: boolean; mark?: boolean; path?: string; many?: boolean }
const runners: { stop(): Promise<void> }[] = [];
const errors: string[] = [];

/** A runner of its own, with its own config, data and home, and a page on it: the scenarios run side by side. */
async function open(o: Options = {}) {
  const own = mkdtempSync(join(dir, "run-"));
  const home = join(own, "home");
  for (const p of ["code/app/.git", "notes", "plain", ...(o.many ? Array.from({ length: 14 }, (_, i) => `many/project-${i}/.git`) : [])]) mkdirSync(join(home, p), { recursive: true });
  writeFileSync(join(home, "notes", "CLAUDE.md"), "# notes\n");
  const env = { CLEAT_CONFIG: join(own, "config.json"), CLEAT_DATA_DIR: join(own, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
  const mark = join(env.CLEAT_DATA_DIR, FIRST_RUN_FILE);
  if (o.plugins) ownPlugin(own);
  loadConfig(env);
  if (o.mark === false) rmSync(mark);
  writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces: [], shell: { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", chatHotkey: "Control+Alt+C", dock: true, startOnLogin: true }, plugins: { calendar: { enabled: o.plugins === true }, codes: { enabled: false }, mail: { enabled: true } } }));
  const agent = { loggedIn: o.loggedIn === true };
  const status = async () => ({ agents: [{ agent: "claude" as const, installed: true, version: "2", loggedIn: agent.loggedIn, login: agent.loggedIn ? ("in" as const) : ("out" as const), reason: null, detail: "", fix: "", ...(agent.loggedIn ? { plan: "Claude Max" } : {}) }], checkedAt: "" });
  const runner = startServer(loadConfig(env), undefined, undefined, undefined, undefined, status, {}, {}, home);
  runners.push(runner);
  await runner.pluginsLoaded;
  const context = await browser.newContext({ viewport: { width: 960, height: 680 }, deviceScaleFactor: 2, colorScheme: o.scheme ?? "dark", reducedMotion: o.reduce ? "reduce" : "no-preference" });
  const page = await context.newPage();
  const here = running.getStore();
  if (here) here.page = page;
  page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as Any;
    w.__calls = [];
    w.__opened = [];
    w.open = (url: string) => void w.__opened.push(url);
    w.cleatDock = {
      setState: (state: string, _wings: boolean, size?: object) => void w.__calls.push({ state, size }),
      onFirstRun: (f: () => void) => void (w.__first = f),
      onAway: (f: () => void) => void (w.__away = f),
      pickFolder: async () => w.__pick ?? null,
    };
  });
  await page.goto(`${runner.url}${o.path ?? `/dock${o.notch === false ? "" : "?notch=179x32"}`}`);
  // The desktop behind the see-through window, in the screenshots only.
  await page.addStyleTag({ content: `html { background: ${o.scheme === "light" ? "#d8dbe6" : "#2a2d3a"} !important }` });
  const p = {
    page,
    agent,
    home,
    marked: () => existsSync(mark),
    stored: () => JSON.parse(readFileSync(env.CLEAT_CONFIG, "utf8")) as { workspaces: { name: string; path: string }[] },
    /** As the shell tells the page, once it is loaded. */
    offer: () => page.evaluate(() => (window as Any).__first()),
    step: (name: string) => page.waitForFunction((n: string) => document.getElementById("island")!.dataset.state === "first" && document.querySelector(`.first-step[data-step="${n}"]:not([hidden]):not(.leaving)`) !== null, name, { timeout: 5000 }),
    state: () => page.evaluate(() => document.getElementById("island")!.dataset.state),
    /** What shows: the steps on screen, the dots, the size asked for, the content's and the shell's. */
    look: () =>
      page.evaluate(() => {
        const island = document.getElementById("island")!;
        const shown = [...document.querySelectorAll<HTMLElement>(".first-step:not([hidden]):not(.leaving)")];
        const dots = [...document.querySelectorAll("#first-dots:not([hidden]) .first-dot")];
        const last = (window as Any).__calls.at(-1);
        return {
          steps: shown.map((e) => e.dataset.step),
          dots: dots.length,
          current: dots.findIndex((d) => d.hasAttribute("data-current")),
          island: [parseFloat(island.style.getPropertyValue("--island-w")), parseFloat(island.style.getPropertyValue("--island-h"))],
          content: [shown[0]?.offsetWidth, shown[0]?.offsetHeight],
          told: last,
          others: ["pill", "peek", "panel"].filter((id) => !document.getElementById(id)!.hidden),
        };
      }),
    shot: async (name: string) => {
      await page.waitForTimeout(o.reduce ? 60 : 1000);
      await page.screenshot({ path: join(shots, `${name}.png`), clip: { x: 200, y: 0, width: 560, height: 500 } });
    },
    close: () => context.close(),
  };
  return p;
}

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

/** One step on screen, the island at its measured size, the shell told the same. */
async function fits(p: Awaited<ReturnType<typeof open>>, step: string, dots: [number, number]) {
  await p.step(step);
  await p.page.waitForTimeout(250);
  const l = await p.look();
  check(`${step}: alone on screen, ${dots[1]} dots`, JSON.stringify(l.steps) === JSON.stringify([step]) && l.others.length === 0 && l.dots === dots[1] && l.current === dots[0], l);
  check(`${step}: the island is the step's measured size, and the shell is told it`, l.island[0] === l.content[0] && l.island[1] === l.content[1] && l.told.state === "first" && l.told.size.width === l.island[0] && l.told.size.height === l.island[1], l);
}

/** The first run from end to end, out of a notch, with plugins that use accounts. */
async function whole(scheme: "dark" | "light") {
  const p = await open({ scheme, plugins: true });
  const { page } = p;
  await page.waitForTimeout(400);
  check("until the shell says so, the page stays the notch", (await p.state()) === "idle");
  await p.offer();
  await fits(p, "setup", [-1, 0]);
  await p.shot(`${scheme}-1-setup`);

  // The spring, frame by frame: the height first, past its size and back, the width a moment later.
  const frames: { w: number; h: number; blur: string }[] = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const island = document.getElementById("island")!;
        const out: { w: number; h: number; blur: string }[] = [];
        const start = performance.now();
        document.getElementById("first-start")!.click();
        const next = document.querySelector('.first-step[data-step="signin"]')!;
        const tick = () => {
          const s = getComputedStyle(island);
          out.push({ w: parseFloat(s.getPropertyValue("--island-w")), h: parseFloat(s.getPropertyValue("--island-h")), blur: getComputedStyle(next).opacity });
          if (performance.now() - start < 1100) requestAnimationFrame(tick);
          else resolve(out);
        };
        tick();
      }),
  );
  const [h0, h1] = [frames[0]!.h, frames.at(-1)!.h];
  const past = h1 > h0 ? Math.max(...frames.map((f) => f.h)) - h1 : h1 - Math.min(...frames.map((f) => f.h));
  const half = (k: "w" | "h") => frames.findIndex((f) => Math.abs(f[k] - frames[0]![k]) >= Math.abs(frames.at(-1)![k] - frames[0]![k]) / 2);
  check("the next shape springs: hardly past its size, the height before the width", past <= Math.abs(h1 - h0) * 0.04 + 0.5 && half("h") < half("w"), { h0, h1, past, h: half("h"), w: half("w") });
  check("the content comes in after the shape: unseen while it starts to move", Number(frames[Math.max(1, half("h") - 1)]!.blur) < 0.5 && Number(frames.at(-1)!.blur) === 1, frames.map((f) => f.blur).join(" "));

  await fits(p, "signin", [0, 5]);
  check("sign in: its one line", (await page.textContent("#first-signin .first-row-line")) === "Sessions run on it.");
  await p.shot(`${scheme}-2-signin`);
  await page.click("#first-signin button");
  await page.waitForSelector(".inline-code");
  check("sign in: the page opened in the browser once", JSON.stringify(await page.evaluate(() => (window as Any).__opened)).includes("oauth/authorize") && (await page.evaluate(() => (window as Any).__opened.length)) === 1);
  await aside(p, "Paste code");
  await fits(p, "signin", [0, 5]);
  await p.shot(`${scheme}-2-signin-code`);
  await page.fill(".inline-code", "bad");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#first-signin button")?.textContent === "Try again");
  check("sign in: a code that is refused says so, with Try again", ((await page.textContent("#first-signin .first-row-line")) ?? "").startsWith("It didn't work"));
  await page.click("#first-signin .first-end button");
  await page.waitForSelector(".inline-code");
  await aside(p, "Paste code");
  p.agent.loggedIn = true;
  await page.fill(".inline-code", "good");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#first-signin .first-row-line")?.textContent === "Signed in · Claude Max");
  await page.screenshot({ path: join(shots, `${scheme}-2-signed-in.png`), clip: { x: 200, y: 0, width: 560, height: 500 } });
  await fits(p, "workspaces", [1, 5]);
  check("signed in: the island moved on by itself", true);

  const labels = await page.evaluate(() => [...document.querySelectorAll("#first-folders .first-folder-path")].map((e) => e.textContent));
  check("workspaces: the projects under home are suggested", JSON.stringify([...labels].sort()) === JSON.stringify(["~/code/app", "~/notes"]), labels);
  await page.click('#first-folders li[data-path$="/notes"] .first-folder');
  await page.evaluate((path: string) => void ((window as Any).__pick = { path }), join(p.home, "plain"));
  await page.click("#first-pick");
  await page.waitForFunction(() => document.querySelectorAll("#first-folders li").length === 3);
  await page.waitForTimeout(200);
  check("workspaces: one switched on and one picked are stored", JSON.stringify(p.stored().workspaces.map((w) => w.name)) === JSON.stringify(["notes", "plain"]), p.stored().workspaces);
  await page.evaluate((path: string) => void ((window as Any).__pick = { path }), join(p.home, "nowhere"));
  await page.click("#first-pick");
  await page.waitForSelector("#first-folders-error", { state: "visible" });
  check("workspaces: a missing folder is refused and not listed", (await page.evaluate(() => document.querySelectorAll("#first-folders li").length)) === 3);
  await fits(p, "workspaces", [1, 5]);
  await p.shot(`${scheme}-3-workspaces`);
  await page.click("#first-continue");

  // Plugins (D0091): each with its line and its switch; Codes turned on here is stored.
  await fits(p, "plugins", [2, 5]);
  const offered = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#first-plugins > li")].map((e) => e.dataset.plugin));
  check("plugins: every plugin with a tab", JSON.stringify(offered) === JSON.stringify(["calendar", "codes", "mail"]), offered);
  check("plugins: each says what it gives", ((await page.textContent('[data-plugin="calendar"] .first-row-line')) ?? "").includes("Google Calendar"));
  await page.click('[data-plugin="codes"] .first-plugin');
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[data-plugin="codes"] .switch')?.checked === true);
  await page.waitForTimeout(300);
  check("plugins: a switch turned on is stored", (p.stored() as Any).plugins?.codes?.enabled === true, (p.stored() as Any).plugins);
  await p.shot(`${scheme}-3-plugins`);
  await page.click("#first-plugged");

  await fits(p, "accounts", [3, 5]);
  const rows = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#first-accounts > li")].map((e) => e.dataset.account));
  check("accounts: Google, for Calendar, and the plugin with a login of its own", JSON.stringify(await rows()) === JSON.stringify(["google", "mail"]), await rows());
  await p.shot(`${scheme}-4-accounts`);
  await page.click('[data-account="mail"] button');
  await page.waitForSelector('[data-account="mail"] .inline-choices');
  await fits(p, "accounts", [3, 5]);
  check("accounts: what the plugin asks is in its row, in no dialog", (await page.evaluate(() => document.querySelector("dialog"))) === null);
  await p.shot(`${scheme}-4-accounts-asks`);
  await page.click('[data-account="mail"] .inline-choices .primary');
  await page.waitForSelector('[data-account="mail"] input[type="password"]');
  await page.fill('[data-account="mail"] input[type="password"]', "hush");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('[data-account="mail"] .first-check') !== null);
  check("accounts: connected", (await page.textContent('[data-account="mail"] .first-row-line')) === "Connected");

  // Put away and back: Esc, then the pointer on the notch.
  await page.keyboard.press("Escape");
  check("Esc puts it back into the notch", (await p.state()) === "idle");
  await page.waitForTimeout(600);
  await page.mouse.move(480, 400);
  await page.mouse.move(480, 10);
  await fits(p, "accounts", [3, 5]);
  await page.evaluate(() => (window as Any).__away());
  check("the pop-up puts it away too", (await p.state()) === "idle");
  await page.mouse.move(480, 400);
  await page.waitForTimeout(100);
  await page.mouse.move(480, 10);
  await p.step("accounts");
  await page.click("#first-linked");

  await fits(p, "shortcut", [4, 5]);
  check("shortcut: the new-task keys as keycaps", (await page.evaluate(() => document.querySelectorAll("#first-keys kbd").length)) === 3);
  await p.shot(`${scheme}-5-shortcut`);
  check("the mark is there until Done", p.marked());
  await page.click("#first-done");
  await fits(p, "done", [-1, 0]);
  check("Done takes the first run's mark away", !p.marked());
  await p.shot(`${scheme}-6-done`);
  await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "idle", undefined, { timeout: 5000 });
  await page.waitForTimeout(700);
  const size = await page.evaluate(() => getComputedStyle(document.getElementById("island")!).getPropertyValue("--island-w"));
  check("then the island is the notch again", parseFloat(size) === 179, size);
  await page.mouse.move(480, 400);
  await page.mouse.move(480, 10);
  await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "open", undefined, { timeout: 3000 });
  check("and opens as the dock from now on", true);
  await p.close();
}

/** No plugin uses an account, Reduce Motion, no notch, light. */
async function reduced() {
  const p = await open({ scheme: "light", reduce: true, notch: false, loggedIn: true });
  const { page } = p;
  await p.offer();
  await fits(p, "setup", [-1, 0]);
  const moving = await page.evaluate(() => {
    document.getElementById("first-start")!.click();
    return document.getAnimations().length;
  });
  check("Reduce Motion: the next step is there at once, nothing animates", moving === 0, moving);
  check("signed in already: it says so", (await page.textContent("#first-signin .first-row-line")) === "Signed in · Claude Max");
  await fits(p, "workspaces", [1, 4]);
  await p.shot("reduced-3-workspaces");
  await page.click("#first-continue");
  await fits(p, "plugins", [2, 4]);
  await page.click("#first-plugged");
  await fits(p, "shortcut", [3, 4]);
  check("accounts is left out with nothing to link", true);
  await page.evaluate(() => (window as Any).__away());
  await page.waitForTimeout(300);
  check("the pop-up from Try it ends it: the mark is gone", (await p.state()) === "idle" && !p.marked());
  await p.close();
}

/** More folders than fit. */
async function long() {
  const p = await open({ loggedIn: true, many: true });
  const { page } = p;
  await p.offer();
  await p.step("setup");
  await page.click("#first-start");
  await fits(p, "workspaces", [1, 4]);
  await p.shot("many-3-workspaces");
  const at = await page.evaluate(() => {
    const list = document.getElementById("first-folders")!;
    return { rows: list.children.length, scrolls: list.scrollHeight > list.clientHeight, foot: document.getElementById("first-continue")!.getBoundingClientRect().bottom, height: parseFloat(document.getElementById("island")!.style.getPropertyValue("--island-h")) };
  });
  check("the list scrolls inside the step, and Continue stays on the island", at.rows === 12 && at.scrolls && at.height <= 480 && at.foot < at.height, at);
  await p.close();
}

/** Only the agent is signed out; nothing is due; a browser. */
async function signedOut() {
  const p = await open({ mark: false });
  await p.offer();
  await fits(p, "signin", [-1, 0]);
  await p.page.click("#first-later");
  check("Later puts the one step away", (await p.state()) === "idle");
  await p.close();
  const q = await open({ mark: false, loggedIn: true });
  await q.offer();
  await q.page.waitForTimeout(500);
  check("nothing due: the notch stays the notch", (await q.state()) === "idle");
  await q.close();
  const b = await open({ mark: false, loggedIn: true, path: "/welcome" });
  await fits(b, "setup", [-1, 0]);
  check("/welcome opens into it in a browser, whatever is due", true);
  await b.close();
}

const scenarios: [string, () => Promise<void>][] = [["dark", () => whole("dark")], ["light", () => whole("light")], ["reduced", reduced], ["long", long], ["signed out", signedOut]];
await Promise.all(
  scenarios.map(([name, run]) => {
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
console.log(`${failures ? `${failures} failed` : "all ok"}; screenshots in ${shots}`);
process.exit(failures ? 1 : 0);
