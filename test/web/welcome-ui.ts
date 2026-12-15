// Drives the welcome page (D0079) in headless Chromium, against a real runner with the fake agent, a new
// config and a temp home with two project folders: the four steps, a suggestion switched on (saved), a
// typed folder added, a missing one refused, a hotkey recorded, Done taking the mark away. Run it on this
// machine: `bun test/web/welcome-ui.ts`. It uses the playwright installed globally for bun, and prints
// "skipped" and exits 0 without one. Screenshots go to a temp folder, named on the last line.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/runner/config";
import { startServer } from "../../src/runner/server";
import { FIRST_RUN_FILE } from "../../src/runner/welcome";

interface Page {
  goto(url: string): Promise<unknown>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  textContent(selector: string): Promise<string | null>;
  isVisible(selector: string): Promise<boolean>;
  waitForSelector(selector: string, options?: { state?: "visible" | "hidden"; timeout?: number }): Promise<unknown>;
  waitForFunction<A>(fn: (arg: A) => unknown, arg?: A, options?: { timeout?: number }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(options: { path?: string; fullPage?: boolean }): Promise<Uint8Array>;
  keyboard: { press(key: string): Promise<void> };
}
interface Browser {
  newContext(options: { viewport: { width: number; height: number }; colorScheme: "light" | "dark" }): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}

function skip(why: string): never {
  console.log(`skipped: ${why}`);
  process.exit(0);
}
if (process.env.CI) skip("CI has no browser for this check");
const playwrightPath = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
let browser: Browser;
try {
  const mod = (await import(playwrightPath)) as { chromium?: { launch(o: { headless: boolean }): Promise<Browser> }; default?: { chromium: { launch(o: { headless: boolean }): Promise<Browser> } } };
  browser = await (mod.chromium ?? mod.default!.chromium).launch({ headless: true });
} catch (e) {
  skip(`no browser is available (${playwrightPath}): ${(e as Error).message.split("\n")[0]}`);
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures++;
}

const dir = mkdtempSync(join(tmpdir(), "cleat-welcome-ui-"));
const shots = join(dir, "shots");
mkdirSync(shots);
const home = join(dir, "home");
for (const p of ["code/app/.git", "notes", "plain"]) mkdirSync(join(home, p), { recursive: true });
writeFileSync(join(home, "notes", "CLAUDE.md"), "# notes\n");
const env = { CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
const stored = () => JSON.parse(readFileSync(env.CLEAT_CONFIG, "utf8")) as { workspaces: { name: string; path: string }[]; shell?: Record<string, unknown> };

let last: Page | null = null;
const runners: { stop(): Promise<void> }[] = [];
try {
  for (const scheme of ["light", "dark"] as const) {
    // A new config each time: the runner writes it, with the first run's mark, and a shell part as setup writes.
    rmSync(env.CLEAT_CONFIG, { force: true });
    rmSync(env.CLEAT_DATA_DIR, { recursive: true, force: true });
    loadConfig(env);
    writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces: [], shell: { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", chatHotkey: "Control+Alt+C", dock: true, startOnLogin: true } }));
    const runner = startServer(loadConfig(env), undefined, undefined, undefined, undefined, undefined, {}, {}, home);
    runners.push(runner);
    await runner.pluginsLoaded;

    const context = await browser.newContext({ viewport: { width: 640, height: 720 }, colorScheme: scheme });
    const page = await context.newPage();
    last = page;
    await page.goto(`${runner.url}/welcome`);
    await page.waitForFunction(() => !document.querySelector(".welcome")?.hasAttribute("aria-busy"));
    await page.waitForFunction(() => document.querySelectorAll("#folders .folder").length === 2);
    const labels = await page.evaluate(() => [...document.querySelectorAll("#folders .folder-path")].map((e) => e.textContent));
    check(`${scheme}: the projects under home are suggested, off`, JSON.stringify([...labels].sort()) === JSON.stringify(["~/code/app", "~/notes"]), JSON.stringify(labels));
    await page.waitForFunction(() => document.querySelector("#login-step")?.getAttribute("data-tone") === "ok");
    check(`${scheme}: the fake agent shows as logged in`, (await page.textContent("#agent-name")) === "Claude Code: logged in");
    check(`${scheme}: no folder picker in a browser`, !(await page.isVisible("#pick-folder")));
    await page.screenshot({ path: join(shots, `welcome-${scheme}.png`), fullPage: true });

    await page.click('#folders .folder[data-path$="/notes"] .setting');
    await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Saved");
    check(`${scheme}: a suggestion switched on is a workspace`, JSON.stringify(stored().workspaces) === JSON.stringify([{ name: "notes", path: join(home, "notes") }]), JSON.stringify(stored().workspaces));

    await page.fill("#folder-path", "~/plain/");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll("#folders .folder").length === 3);
    await page.waitForFunction(() => (document.querySelector("#folder-path") as HTMLInputElement).value === "");
    check(`${scheme}: a typed folder is added, on`, stored().workspaces.some((w) => w.path === join(home, "plain")), JSON.stringify(stored().workspaces));

    await page.fill("#folder-path", "~/nowhere");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-error-for="workspaces"]', { state: "visible" });
    check(`${scheme}: a missing folder is refused and not listed`, (await page.evaluate(() => document.querySelectorAll("#folders .folder").length)) === 3 && !stored().workspaces.some((w) => w.path.endsWith("nowhere")));

    await page.click('[data-shortcut="snipHotkey"]');
    await page.keyboard.press("Control+Alt+KeyX");
    await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Saved");
    check(`${scheme}: a hotkey recorded is saved`, stored().shell?.snipHotkey === "Control+Alt+X", JSON.stringify(stored().shell));
    await page.screenshot({ path: join(shots, `welcome-changed-${scheme}.png`), fullPage: true });

    await page.click("#done");
    await page.waitForSelector("#done-note", { state: "visible" });
    check(`${scheme}: Done takes the first run's mark away`, !existsSync(join(env.CLEAT_DATA_DIR, FIRST_RUN_FILE)));
    await context.close();
  }
} catch (e) {
  check("the run", false, (e as Error).message.split("\n")[0]);
  await last?.screenshot({ path: join(shots, "failed.png") }).catch(() => {});
} finally {
  await browser.close();
  for (const r of runners) await r.stop();
}
console.log(`${failures ? `${failures} failed` : "all ok"}; screenshots in ${shots}`);
process.exit(failures ? 1 : 0);
