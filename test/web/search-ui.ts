// Drives a live plugin search in headless Chromium (D0069): `bun test/web/search-ui.ts`. This machine
// only, as rows-ui.ts: it needs the playwright installed globally for bun, and prints a "skipped" line
// and exits 0 where there is none (and in CI). The runner is real, on a free port with temp folders,
// with the fake agent and a made-up plugin that says how each search came about.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DOCK_WINDOW } from "../../shell/src/dock";
import { RESET_AFTER_MS } from "../../src/web/dock-plugins.js";
import { testRunner } from "../runner/helpers";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");

function skip(why: string): never {
  console.log(`search-ui: skipped (${why})`);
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

const browser = await launch();
const dir = mkdtempSync(join(tmpdir(), "cleat-search-ui-"));
/** A line per search the plugin ran: its query and how it came about. */
const ran = join(dir, "ran.txt");
writeFileSync(ran, "");
const searches = () => readFileSync(ran, "utf8").split("\n").filter(Boolean);
mkdirSync(join(dir, "plugins", "crm"), { recursive: true });
writeFileSync(
  join(dir, "plugins", "crm", "plugin.ts"),
  `import { appendFileSync } from "node:fs";
export default {
  title: "Crm", icon: "people",
  search: {
    live: true,
    async run(q, ctx, how) {
      appendFileSync(${JSON.stringify(ran)}, q + (how.submitted ? " (enter)" : "") + "\\n");
      // A slow one, so what shows while it runs can be seen.
      if (q.startsWith("slow")) await new Promise((r) => setTimeout(r, 1200));
      if (!q) return { sections: [], note: "Type a name." };
      return { sections: [{ title: "People", rows: [
        { title: "Found " + q + (how.submitted ? " on Enter" : ""), more: "first" },
        { title: "Second", more: "second" },
        { title: "Third", more: "third" },
      ] }] };
    },
  },
  async details(key) {
    return { fields: [{ label: "Key", text: key }] };
  },
};`,
);
const runner = testRunner({ dir });
let failed = false;

try {
  await runner.pluginsLoaded;
  const context = await browser.newContext({ viewport: { ...DOCK_WINDOW }, colorScheme: "dark", deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.addInitScript(() => void ((window as Any).cleatDock = { setState: () => {}, onPlugin: (f: unknown) => void ((window as Any).__plugin = f), onChatKey: () => {} }));
  await page.goto(`${runner.url}/dock`);
  await page.locator('.tab[data-tab="crm"]').waitFor({ state: "attached" });
  const isState = (s: string) => page.waitForFunction((want: string) => document.getElementById("island")!.dataset.state === want, s);
  const find = page.locator(".find:visible");
  const titles = async () => (await page.locator(".plugin-row-title").allTextContents()).slice(0, 1);
  const status = () => page.locator(".plugin-status").textContent();
  const opened = async () => {
    await page.evaluate(() => (window as Any).__plugin("crm"));
    await isState("open");
    await page.waitForTimeout(600);
  };

  await opened();
  await page.locator(".plugin-note", { hasText: "Type a name." }).waitFor();
  check(true, "an empty field shows the plugin's hint");

  // ---- as the person types, with no Enter ----
  await find.pressSequentially("ada", { delay: 40 });
  await page.locator(".plugin-row-title", { hasText: "Found ada" }).waitFor();
  check(searches().at(-1) === "ada", "a live search runs as the person types, told it wasn't Enter");
  check(!searches().includes("a") && !searches().includes("ad"), "and only once they stop");
  check((await status()) === "", "with no Enter to search line");

  // ---- Enter: the same words again, told so ----
  await page.keyboard.press("Enter");
  await page.locator(".plugin-row-title", { hasText: "Found ada on Enter" }).waitFor();
  check(searches().at(-1) === "ada (enter)", "Enter searches again, told it was Enter");

  // ---- the last answer stays while the next one comes ----
  await find.fill("slow ada");
  await page.waitForFunction(() => document.querySelector(".plugin-status")?.textContent === "Searching…");
  check((await titles()).join() === "Found ada on Enter", "while a search runs, the last answer stays: the list doesn't blink empty");
  check(await page.locator(".plugin-body[aria-busy]").count(), "and the list says it is busy");
  await page.locator(".plugin-row-title", { hasText: "Found slow ada" }).waitFor();
  check((await status()) === "" && !(await page.locator(".plugin-body[aria-busy]").count()), "then the new answer takes its place");

  // ---- a newer search of the same words wins ----
  await find.fill("slow bo");
  await page.waitForFunction(() => document.querySelector(".plugin-status")?.textContent === "Searching…");
  await page.keyboard.press("Enter");
  await page.locator(".plugin-row-title", { hasText: "Found slow bo on Enter" }).waitFor();
  await page.waitForTimeout(300);
  check((await status()) === "", "Enter during a live search of the same words: its answer shows, and the stopped one is no error");

  // ---- the arrow keys (D0070) ----
  const picked = () => page.locator(".plugin-row[data-picked] .plugin-row-title").allTextContents();
  const inFind = () => page.evaluate(() => document.activeElement?.classList.contains("find"));
  await page.keyboard.press("ArrowDown");
  check((await picked()).join() === "Found slow bo on Enter" && (await inFind()), "Down picks the first row, and the keyboard stays in the find field");
  check((await page.locator(".find:visible").getAttribute("aria-activedescendant")) === (await page.locator(".plugin-row[data-picked]").getAttribute("id")), "the field names the picked row for a screen reader");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  check((await picked()).join() === "Third", "Down goes through the rows and stops at the last");
  await page.keyboard.press("ArrowUp");
  check((await picked()).join() === "Second", "Up goes back");
  await page.keyboard.press("Enter");
  await page.locator(".plugin-more[data-open] .event-details").waitFor();
  check((await page.locator(".plugin-more[data-open] .plugin-row-title").textContent()) === "Second" && (await inFind()), "Enter opens the picked row, the keyboard still in the field");
  check(searches().at(-1) === "slow bo (enter)", "and doesn't search");
  await page.keyboard.press("Escape");
  check((await page.locator(".plugin-more[data-open]").count()) === 0 && (await inFind()) && (await find.inputValue()) === "slow bo", "Esc closes the row and keeps the field and its words");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  check((await picked()).length === 0, "Up from the first row picks none");
  await page.keyboard.press("ArrowDown");
  await find.press("End");
  await find.pressSequentially("x");
  check((await picked()).length === 0, "typing lets the pick go");
  await find.fill("slow bo");
  await page.keyboard.press("Enter");
  await page.locator(".plugin-row-title", { hasText: "Found slow bo on Enter" }).waitFor();
  await page.waitForTimeout(300);

  // ---- Esc: the field first, then the dock ----
  await page.keyboard.press("Escape");
  check((await find.inputValue()) === "" && (await page.evaluate(() => document.getElementById("island")!.dataset.state)) === "open", "Esc empties the find field and leaves the dock open");
  await page.locator(".plugin-note", { hasText: "Type a name." }).waitFor();
  check((await page.locator(".plugin-row").count()) === 0, "and the hint comes back");
  await page.keyboard.press("Escape");
  await isState("idle");
  check(true, "a second Esc puts the dock away");

  // ---- away a moment: kept; away a while: empty ----
  await opened();
  await find.fill("cy");
  await page.locator(".plugin-row-title", { hasText: "Found cy" }).waitFor();
  await page.evaluate(() => (window as Any).__plugin("crm"));
  await isState("idle");
  await page.waitForTimeout(1000);
  await opened();
  check((await find.inputValue()) === "cy" && (await titles()).join() === "Found cy", "opened again within moments, the search is still there");
  await page.evaluate(() => (window as Any).__plugin("crm"));
  await isState("idle");
  await page.waitForTimeout(RESET_AFTER_MS + 500);
  await opened();
  check((await find.inputValue()) === "", `opened again after ${RESET_AFTER_MS / 1000} s away, the find field is empty`);
  await page.locator(".plugin-note", { hasText: "Type a name." }).waitFor();
  check((await page.locator(".plugin-row").count()) === 0, "and the last answer is gone");
  check(await page.evaluate(() => document.activeElement?.classList.contains("find")), "with the keyboard in the field");
  check(errors.length === 0, `no errors on the page (${errors.join("; ") || "none"})`);
  await context.close();
  console.log(`search-ui: ${passed} checks passed`);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await runner.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
