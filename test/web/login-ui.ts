// Drives Settings' sign-ins (D0077), each drawn in its own row in the island (D0088), in headless Chromium, against a real runner with the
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
    // Every line an account row says, as it says it: a sign-in's last line gives way to the row's own once it is done.
    await page.evaluate(() => {
      const said: string[] = [];
      (window as unknown as { said: string[] }).said = said;
      const record = () => {
        for (const el of document.querySelectorAll("#section-accounts .account-line, #section-accounts .inline-status")) {
          const text = el.textContent ?? "";
          if (said.at(-1) !== text && !said.includes(text)) said.push(text);
        }
      };
      new MutationObserver(record).observe(document.querySelector("#section-accounts")!, { subtree: true, childList: true, characterData: true });
    });
    const said = () => page.evaluate(() => (window as unknown as { said: string[] }).said);
    const claude = '#agents [data-agent="claude"]';
    check(`${scheme}: Claude Code's row offers Sign in again (the fake agent is logged in)`, (await page.textContent(`${claude} .account-action`)) === "Sign in again");

    await page.click(`${claude} .account-action`);
    await page.waitForSelector(`${claude} .account-slot .inline-code`, { state: "visible" });
    check(`${scheme}: no dialog: the code box is in Claude Code's row`, await page.evaluate(() => document.querySelectorAll("dialog").length === 0));
    check(`${scheme}: the row says what to do, and offers Cancel`, (await page.textContent(`${claude} .account-line`)) === "Sign in on the page in your browser, then paste the code it shows." && (await page.textContent(`${claude} .account-action`)) === "Cancel");
    const opened = await page.evaluate(() => (window as unknown as { opened: string[] }).opened);
    check(`${scheme}: the sign-in page was opened once`, opened.length === 1 && opened[0]!.startsWith("https://example.invalid/"), JSON.stringify(opened));
    await page.screenshot({ path: join(shots, `claude-code-${scheme}.png`) });
    await page.fill(`${claude} .inline-code`, "good");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as unknown as { said: string[] }).said.includes("Logged in to Claude Code."));
    await page.waitForFunction(() => !document.querySelector('#agents [data-agent="claude"] .account-slot input, #agents [data-agent="claude"] .account-slot button') && document.querySelector('#agents [data-agent="claude"] .account-action')?.textContent === "Sign in again");
    check(`${scheme}: done, the row said so, then went back to its own line`, true);

    const mail = '#plugin-accounts [data-plugin="mail"]';
    await page.waitForSelector(`${mail} .account-action`, { state: "visible" });
    const label = await page.textContent(`${mail} .account-action`);
    check(`${scheme}: the plugin's row under Accounts offers ${label}`, label === (scheme === "light" ? "Connect" : "Reconnect"));
    await page.click(`${mail} .account-action`);
    await page.waitForSelector(`${mail} .inline-choices`, { state: "visible" });
    check(`${scheme}: the plugin's question is asked in its row, its choices as buttons, the offered one marked`, (await page.textContent(`${mail} .inline-question-text`)) === "What would you like to do?" && (await page.textContent(`${mail} .inline-choices .primary`)) === "Add another inbox over IMAP");
    await page.screenshot({ path: join(shots, `plugin-choice-${scheme}.png`) });
    await page.click(`${mail} .inline-choices .primary`);
    await page.waitForFunction(() => (document.querySelector('#plugin-accounts [data-plugin="mail"] .inline-answer') as HTMLInputElement | null)?.type === "password");
    await page.fill(`${mail} .inline-answer`, "hunter22");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as unknown as { said: string[] }).said.includes("added me@example.invalid (imap, 8 characters)"));
    check(`${scheme}: it ends with the plugin's line`, true);
    check(`${scheme}: the secret is never shown`, !(await said()).some((l) => l.includes("hunter22")) && !(await page.evaluate(() => document.body.innerText.includes("hunter22"))));
    await page.waitForFunction(() => document.querySelector('#plugin-accounts [data-plugin="mail"] .account-action')?.textContent === "Reconnect");
    check(`${scheme}: Reconnect once signed in`, true);
    await page.screenshot({ path: join(shots, `plugin-done-${scheme}.png`) });

    // Cancel: the row's button stops a sign-in that is running.
    const codex = '#agents [data-agent="codex"]';
    await page.click(`${codex} .account-action`);
    await page.waitForSelector(`${codex} .account-slot .inline-code`, { state: "visible" });
    await page.click(`${codex} .account-action`);
    await page.waitForSelector(`${codex} .account-slot .inline-code`, { state: "hidden" });
    check(`${scheme}: Cancel stops it, and the row is its own again`, (await page.textContent(`${codex} .account-action`)) !== "Cancel");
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
