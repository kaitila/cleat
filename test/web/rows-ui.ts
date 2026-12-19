// Drives a plugin's rows that open to details (D0062) in headless Chromium: `bun test/web/rows-ui.ts`.
// This machine only, as dock-ui.ts: it needs the playwright that is installed globally for bun, and
// prints a "skipped" line and exits 0 where there is none (and in CI). The runner is real, on a free
// port with temp folders, with the fake agent and a made-up plugin. It saves screenshots for a person
// or an agent to look at.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DOCK_WINDOW } from "../../shell/src/dock";
import { testRunner } from "../runner/helpers";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
const HOSTILE = '<img src=x onerror="window.__xss=1">';
const NOTCH = { width: 180, height: 32 };
const EMAIL = "ada@private.example";

function skip(why: string): never {
  console.log(`rows-ui: skipped (${why})`);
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
const dir = mkdtempSync(join(tmpdir(), "cleat-rows-ui-"));
const shots = mkdtempSync(join(tmpdir(), "cleat-rows-shots-"));
/** A line for each time details were asked for: the plugin writes it, so the script can count them. */
const asked = join(dir, "asked.txt");
writeFileSync(asked, "");
const times = (key: string) => readFileSync(asked, "utf8").split("\n").filter((l) => l === key).length;
mkdirSync(join(dir, "plugins", "crm"), { recursive: true });
writeFileSync(
  join(dir, "plugins", "crm", "plugin.ts"),
  `import { appendFileSync } from "node:fs";
export default {
  title: "Crm", icon: "people",
  search: { run: async (q) => ({ sections: q ? [{ title: "People", rows: [
    { title: "Ada Example", detail: "Founder at Example Oy", meta: "strong", tone: "accent", url: "https://crm.example/ada", task: "Tell me about Ada", more: "ada" },
    { title: "Bo Example", detail: "Investor", more: "slow" },
    { title: "Cy Example", more: "fail" },
    { title: "Plain row", detail: "opens nothing", task: "Tell me more" },
    { title: "Link row", url: "https://crm.example/link" },
    { title: "482913", detail: "Example sign-in code", meta: "12:00", copy: "482913" },
    { title: "Sign-in link", url: "https://crm.example/magic?t=1", copy: "https://crm.example/magic?t=1" },
  ] }] : [], ...(q ? {} : { note: "Type a name." }) }) },
  async details(key) {
    appendFileSync(${JSON.stringify(asked)}, key + "\\n");
    if (key === "fail") throw new Error("the crm is down");
    if (key === "slow") await new Promise((r) => setTimeout(r, 900));
    return {
      fields: [
        { label: "Email", text: ${JSON.stringify(EMAIL)}, copy: true },
        { label: "Phone", text: "+358 40 000 0000", copy: true },
        { label: "Work", text: "Founder at Example Oy, since 2024" },
        { label: "Note", text: ${JSON.stringify(HOSTILE)} },
      ],
      peopleTitle: "Who knows them",
      people: [
        { name: "Max Example", detail: "strong, met 3 Nov", tone: "accent" },
        { name: "Robin Example", detail: "faded, emailed in May", tone: "muted" },
      ],
      links: [{ label: "Profile", url: "https://crm.example/profile" }, { label: "Bad", url: "javascript:alert(1)" }],
    };
  },
};`,
);
// A view that is ready at once: it comes on the socket before the request for it is answered.
mkdirSync(join(dir, "plugins", "quick"), { recursive: true });
writeFileSync(join(dir, "plugins", "quick", "plugin.ts"), `export default { title: "Quick", icon: "list", view: async () => ({ sections: [{ rows: [{ title: "Ready at once" }] }] }) };`);
const runner = testRunner({ dir });
let failed = false;

try {
  await runner.pluginsLoaded;
  for (const notch of [NOTCH, null]) {
    const name = notch ? "notch" : "pill";
    console.log(notch ? "out of a notch" : "without a notch");
    const before = times("ada");
    const context = await browser.newContext({ viewport: { ...DOCK_WINDOW }, colorScheme: "dark", deviceScaleFactor: 2 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: runner.url });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.addInitScript(() => void ((window as Any).cleatDock = { setState: () => {}, onPlugin: (f: unknown) => void ((window as Any).__plugin = f), onChatKey: (f: unknown) => void ((window as Any).__chatKey = f) }));
    await page.goto(`${runner.url}/dock${notch ? `?notch=${notch.width}x${notch.height}` : ""}`);
    await page.locator('.tab[data-tab="crm"]').waitFor({ state: "attached" });
    const state = () => page.evaluate(() => document.getElementById("island")!.dataset.state);
    const isState = (s: string) => page.waitForFunction((want: string) => document.getElementById("island")!.dataset.state === want, s);
    /** Whether the private text is anywhere in the page, shown or not. */
    const inPage = () => page.evaluate((text: string) => document.documentElement.outerHTML.includes(text), EMAIL);
    const row = (title: string) => page.locator("button.plugin-row", { hasText: title });
    const openRows = () => page.locator(".plugin-more[data-open] .plugin-row-title").allTextContents();
    const shot = async (what: string) => {
      const path = join(shots, `${what}-${name}.png`);
      await page.evaluate(() => document.documentElement.style.setProperty("background", "#59606e"));
      await page.screenshot({ path, clip: { x: DOCK_WINDOW.width / 2 - 250, y: 0, width: 500, height: 500 } });
      await page.evaluate(() => document.documentElement.style.removeProperty("background"));
      console.log(`  screenshot: ${path}`);
    };
    const opened = async () => {
      await page.evaluate(() => (window as Any).__plugin("crm"));
      await isState("open");
      await page.waitForTimeout(900);
    };

    // ---- a quick plugin: the older answer, "loading", comes last and changes nothing ----
    const late = async (route: Any) => {
      const answer = await (await route.fetch()).json();
      await Bun.sleep(400);
      await route.fulfill({ json: { ...answer, view: null, at: null, loading: true } });
    };
    await page.route("**/api/plugins/quick/view*", late);
    await page.evaluate(() => (window as Any).__plugin("quick"));
    await isState("open");
    await page.locator(".plugin-refresh:visible").click();
    await page.waitForTimeout(900);
    const quick = (await page.locator(".plugin").textContent()) as string;
    check(quick.includes("Ready at once") && !/Loading|updating/.test(quick), `a view that came on the socket isn't replaced by an older answer (${quick})`);
    await page.unroute("**/api/plugins/quick/view*", late);

    await opened();
    await page.locator(".find:visible").fill("ada");
    await page.keyboard.press("Enter");
    await row("Ada Example").waitFor();
    check((await page.locator("button.plugin-row:not([data-copy])").count()) === 3 && (await page.locator("a.plugin-row").count()) === 2, "only rows with details are buttons; a link is still a link");

    // ---- rows that copy (D0076) ----
    await row("482913").click();
    await page.waitForFunction(() => document.querySelector("[data-copy] .plugin-meta")?.textContent === "Copied");
    check((await page.evaluate(() => navigator.clipboard.readText())) === "482913", "a click on a code row copies the code and says so");
    await page.waitForFunction(() => document.querySelector("[data-copy] .plugin-meta")?.textContent === "12:00");
    check(true, "then its own meta comes back");
    // Like Ask, the button shows (and takes the pointer) while its row is under the pointer.
    const linkItem = page.locator(".plugin-item", { hasText: "Sign-in link" });
    await linkItem.hover();
    await linkItem.getByRole("button", { name: "Copy" }).click();
    await page.waitForFunction(() => navigator.clipboard.readText().then((t) => t === "https://crm.example/magic?t=1"));
    check(true, "a link row with copy has a Copy button beside it that copies the link");
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.locator(".find:visible").focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => navigator.clipboard.readText().then((t) => t === "482913"));
    check(true, "picked with the arrow keys, Enter copies the code");
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await shot("copy");
    check(times("ada") === before && !(await inPage()), "showing the rows asks for no details");
    await shot("rows");

    // ---- a row opens in place ----
    const closedBox = (await row("Ada Example").boundingBox())!;
    /** Where Ada's name and time are, in her row. */
    const head = () => row("Ada Example").evaluate((el: HTMLElement) => {
      const at = el.getBoundingClientRect();
      return [".plugin-row-title", ".plugin-meta"].map((q) => el.querySelector(q)?.getBoundingClientRect()).map((r) => r && [r.left - at.left, r.top - at.top].map(Math.round));
    });
    const headWas = await head();
    await row("Ada Example").click();
    const details = page.locator(".plugin-more[data-open] .event-details");
    await details.waitFor();
    await page.waitForTimeout(500);
    check((await row("Ada Example").getAttribute("aria-expanded")) === "true" && times("ada") === before + 1, "a click opens a row, and asks for its details once");
    const controls = await row("Ada Example").getAttribute("aria-controls");
    check(controls && (await page.locator(`#${controls} .event-details`).count()) === 1, "the button names the box it opens");
    const nowBox = (await row("Ada Example").boundingBox())!;
    const box = (await details.boundingBox())!;
    const next = (await row("Bo Example").boundingBox())!;
    check(Math.abs(nowBox.x - closedBox.x) <= 2 && box.y >= nowBox.y + nowBox.height - 1 && next.y >= box.y + box.height - 1, "in its own place: its details under it, and the next row under them");
    const text = (await details.textContent()) as string;
    check(text.includes(EMAIL) && text.includes("+358 40 000 0000") && text.includes("Who knows them") && text.includes("strong, met 3 Nov"), "with its fields, and the people with how well they know them");
    check((await details.locator("a").allTextContents()).join() === "Profile,Open link" && (await details.locator("button", { hasText: "Ask" }).count()) === 1, "its http(s) links, the row's own link and Ask, and not the javascript: one");
    check(text.includes(HOSTILE) && (await page.locator(".plugin img").count()) === 0 && !(await page.evaluate(() => (window as Any).__xss)), "and markup in it stays text");
    check(await page.evaluate(() => { const s = document.querySelector(".plugin-scroll")!; return s.scrollWidth <= s.clientWidth; }), "nothing scrolls sideways");
    await shot("open");

    const titles = await page.evaluate(() =>
      [...document.querySelectorAll(".plugin-item:not([data-open]) .plugin-row-title")].map((t) => `${getComputedStyle(t).color} ${getComputedStyle(t).fontWeight}`),
    );
    check(new Set(titles).size === 1, "every closed row's title looks the same: the ones that open and the ones that don't");
    const size = (sel: string) => page.evaluate((s: string) => parseFloat(getComputedStyle(document.querySelector(s)!).fontSize), sel);
    check((await size(".plugin-item[data-open] .plugin-row-title")) === (await size(".plugin-item:not([data-open]) .plugin-row-title")), "the open one's title keeps its size (D0093)");
    const headNow = await head();
    check(JSON.stringify(headNow) === JSON.stringify(headWas), `and its name and its time are where they were (${JSON.stringify([headWas, headNow])})`);

    // ---- Copy ----
    check((await details.locator(".event-copy").count()) === 2, "only the fields that ask for it have Copy");
    const copy = details.getByRole("button", { name: `Copy Email: ${EMAIL}` });
    await copy.click();
    await page.waitForFunction(() => document.querySelector(".event-copy")?.textContent === "Copied");
    check((await page.evaluate(() => navigator.clipboard.readText())) === EMAIL, "Copy puts the field's text on the clipboard and says so");
    await page.evaluate(() => navigator.clipboard.writeText(""));

    // ---- one at a time, Loading, a late answer, an error ----
    await row("Bo Example").click();
    check((await openRows()).join() === "Bo Example" && !(await inPage()), "another row closes the one that was open, and its details leave the page");
    check((await page.locator(".plugin-details-status").textContent()) === "Loading…", "Loading shows until the details come");
    await row("Bo Example").click();
    await page.waitForTimeout(1300);
    check((await openRows()).length === 0 && !(await inPage()), "closed while it loads, its details never reach the page");
    await row("Cy Example").click();
    await page.waitForFunction(() => document.querySelector(".plugin-details-status")?.textContent === "Couldn’t load: the crm is down");
    check(true, "a failure says why, under its row");
    await shot("failed");

    // ---- Esc, then closing and opening the dock ----
    await row("Ada Example").focus();
    await page.keyboard.press("Enter");
    await details.waitFor();
    await page.keyboard.press("Escape");
    check((await openRows()).length === 0 && (await state()) === "open" && !(await inPage()), "Esc closes the row and not the dock, and its details leave the page");
    check(await page.evaluate(() => document.activeElement?.textContent?.includes("Ada Example")), "and its button keeps the keyboard");
    await page.keyboard.press("Enter");
    await details.waitFor();
    const asks = times("ada");
    check(asks === before + 3, "each opening asks again: nothing was kept");
    // Pressed on its own tab, the plugin's hotkey closes the dock with the row still open.
    await page.evaluate(() => (window as Any).__plugin("crm"));
    await isState("idle");
    check(!(await inPage()), "closing the dock takes an open row's details out of its page at once");
    await opened();
    check((await openRows()).length === 0 && !(await inPage()) && times("ada") === asks, "opened again, every row is closed and nothing was asked for");

    // ---- other tabs, typing, and growing into the chat ----
    const reopen = async () => {
      await row("Ada Example").click();
      await details.waitFor();
      if (!(await inPage())) throw new Error("the details did not show");
    };
    await reopen();
    await page.locator('.tab[data-tab="sessions"]').click();
    check(!(await inPage()), "another tab takes them out too");
    await page.locator('.tab[data-tab="crm"]').click();
    await row("Ada Example").waitFor();
    await reopen();
    await page.locator(".find:visible").fill("adam");
    check(!(await inPage()), "so does typing another search");
    await page.locator(".find:visible").fill("ada");
    await row("Ada Example").waitFor();
    await reopen();
    await page.evaluate(() => (window as Any).__chatKey());
    await isState("chat");
    check(!(await inPage()), "and growing into the chat");
    check(errors.length === 0, `no errors on the page (${errors.join("; ") || "none"})`);
    await context.close();
  }
  console.log(`rows-ui: ${passed} checks passed`);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await runner.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
