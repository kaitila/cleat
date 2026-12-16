// Drives the settings page's sign-ins (D0077) in headless Chromium, against a real runner with the
// fake agent (its login is login-fake.ts: Claude Code's prompts, nothing signed in) and a plugin of the
// test's own whose login asks a choice and a secret. Run it on this machine: `bun test/web/login-ui.ts`.
// It uses the playwright installed globally for bun, and prints "skipped" and exits 0 without one.
// Screenshots go to a temp folder, named on the last line.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/runner/config";
import { startServer } from "../../src/runner/server";

interface Page {
  goto(url: string): Promise<unknown>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  textContent(selector: string): Promise<string | null>;
  isVisible(selector: string): Promise<boolean>;
  waitForSelector(selector: string, options?: { state?: "visible" | "hidden"; timeout?: number }): Promise<unknown>;
  waitForFunction<A>(fn: (arg: A) => unknown, arg?: A, options?: { timeout?: number }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  addInitScript(fn: () => void): Promise<void>;
  screenshot(options: { path?: string }): Promise<Uint8Array>;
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

const dir = mkdtempSync(join(tmpdir(), "cleat-login-ui-"));
const shots = join(dir, "shots");
mkdirSync(shots);
mkdirSync(join(dir, "plugins", "mail"), { recursive: true });
writeFileSync(
  join(dir, "plugins", "mail", "plugin.ts"),
  `import { existsSync, writeFileSync } from "node:fs";
export default {
  title: "Mail",
  view: async () => ({ sections: [] }),
  async login(ctx) {
    const what = await ctx.input("What would you like to do?", { initial: "imap", choices: [{ value: "gmail", label: "Add a Gmail account" }, { value: "imap", label: "Add another inbox over IMAP" }] });
    const secret = await ctx.input("An app password for it", { secret: true });
    await ctx.openUrl("https://example.invalid/consent");
    ctx.log("Trying the server…");
    writeFileSync(ctx.dataDir + "/ok", what);
    return "added me@example.invalid (" + what + ", " + secret.length + " characters)";
  },
  signedIn: (ctx) => existsSync(ctx.dataDir + "/ok"),
};`,
);
writeFileSync(join(dir, "config.json"), JSON.stringify({ workspaces: [] }));
const config = loadConfig({ CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" });
const runner = startServer(config);
await runner.pluginsLoaded;

let last: Page | null = null;
try {
  for (const scheme of ["light", "dark"] as const) {
    const context = await browser.newContext({ viewport: { width: 760, height: 900 }, colorScheme: scheme });
    const page = await context.newPage();
    last = page;
    // What the page opens is recorded, not opened.
    await page.addInitScript(() => {
      (window as unknown as { opened: string[] }).opened = [];
      window.open = ((url: string) => {
        (window as unknown as { opened: string[] }).opened.push(url);
        return null;
      }) as typeof window.open;
    });
    await page.goto(`${runner.url}/settings`);
    await page.waitForSelector('#agents [data-agent="claude"] .account-action', { state: "visible" });
    check(`${scheme}: Claude Code's row offers Sign in again (the fake agent is logged in)`, (await page.textContent('#agents [data-agent="claude"] .account-action')) === "Sign in again");

    await page.click('#agents [data-agent="claude"] .account-action');
    await page.waitForSelector("#login .login-code", { state: "visible" });
    check(`${scheme}: the dialog's heading`, (await page.textContent("#login .login-title")) === "Sign in to Claude Code");
    const opened = await page.evaluate(() => (window as unknown as { opened: string[] }).opened);
    check(`${scheme}: the sign-in page was opened once`, opened.length === 1 && opened[0]!.startsWith("https://example.invalid/"), JSON.stringify(opened));
    await page.screenshot({ path: join(shots, `claude-code-${scheme}.png`) });
    await page.fill("#login-code", "good");
    await page.click("#login .login-send");
    await page.waitForFunction(() => document.querySelector("#login .login-status")?.textContent === "Logged in to Claude Code.");
    check(`${scheme}: Close once done`, (await page.textContent("#login .login-close")) === "Close");
    await page.screenshot({ path: join(shots, `claude-done-${scheme}.png`) });
    await page.click("#login .login-close");
    await page.waitForSelector("#login", { state: "hidden" });

    await page.waitForSelector('#plugin-accounts [data-plugin="mail"] .account-action', { state: "visible" });
    const label = await page.textContent('#plugin-accounts [data-plugin="mail"] .account-action');
    check(`${scheme}: the plugin's row under Accounts offers ${label}`, label === (scheme === "light" ? "Connect" : "Reconnect"));
    await page.click('#plugin-accounts [data-plugin="mail"] .account-action');
    await page.waitForSelector("#login .login-choices", { state: "visible" });
    check(`${scheme}: the choice offered is checked`, await page.evaluate(() => (document.querySelector("#login .login-choices input:checked") as HTMLInputElement | null)?.value === "imap"));
    await page.screenshot({ path: join(shots, `plugin-choice-${scheme}.png`) });
    await page.click("#login .login-continue");
    await page.waitForFunction(() => (document.querySelector("#login-answer") as HTMLInputElement | null)?.type === "password" && !document.querySelector(".login-question")?.hasAttribute("hidden"));
    await page.fill("#login-answer", "hunter22");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("#login .login-close")?.textContent === "Close");
    const lines = await page.textContent("#login .login-lines");
    check(`${scheme}: the steps show the choice, never the secret`, !!lines && lines.includes("Add another inbox over IMAP") && !lines.includes("hunter22"), lines ?? "");
    check(`${scheme}: it ends with the plugin's line`, (await page.textContent("#login .login-status")) === "added me@example.invalid (imap, 8 characters)");
    await page.screenshot({ path: join(shots, `plugin-done-${scheme}.png`) });
    await page.click("#login .login-close");
    await page.waitForFunction(() => document.querySelector('#plugin-accounts [data-plugin="mail"] .account-action')?.textContent === "Reconnect");
    check(`${scheme}: Reconnect once signed in`, true);

    // Cancel: Esc stops a sign-in that is running.
    await page.click('#agents [data-agent="codex"] .account-action');
    await page.waitForSelector("#login .login-code", { state: "visible" });
    await page.keyboard.press("Escape");
    await page.waitForSelector("#login", { state: "hidden" });
    check(`${scheme}: Esc closes and cancels`, true);
    await context.close();
  }
} catch (e) {
  check("the run", false, (e as Error).message.split("\n")[0]);
  await last?.screenshot({ path: join(shots, "failed.png") }).catch(() => {});
} finally {
  await browser.close();
  await runner.stop();
}
console.log(`${failures ? `${failures} failed` : "all ok"}; screenshots in ${shots}`);
if (!failures) rmSync(join(dir, "data"), { recursive: true, force: true });
process.exit(failures ? 1 : 0);
