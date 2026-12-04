// Drives a plugin's avatars (D0068) in headless Chromium: `bun test/web/avatars-ui.ts`. This machine only,
// as rows-ui.ts: it needs the playwright installed globally for bun, and prints a "skipped" line and exits
// 0 where there is none (and in CI). The runner is real, on a free port with temp folders, with the fake
// agent and a made-up plugin whose pictures are drawn here. It saves screenshots, light and dark.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DOCK_WINDOW } from "../../shell/src/dock";
import { testRunner } from "../runner/helpers";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");

function skip(why: string): never {
  console.log(`avatars-ui: skipped (${why})`);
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
const dir = mkdtempSync(join(tmpdir(), "cleat-avatars-ui-"));
const shots = mkdtempSync(join(tmpdir(), "cleat-avatars-shots-"));
const pictures = join(dir, "pictures");
mkdirSync(pictures, { recursive: true });

// Made-up pictures: soft gradients with a head-and-shoulders shape, and a logo, drawn by the browser.
{
  const page = await browser.newPage({ viewport: { width: 160, height: 160 } });
  const draw = async (file: string, html: string) => {
    await page.setContent(`<body style="margin:0">${html}</body>`);
    writeFileSync(join(pictures, file), await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: 160, height: 160 } }));
  };
  const face = (a: string, b: string, skin: string) =>
    `<div style="width:160px;height:160px;background:linear-gradient(160deg,${a},${b});position:relative;overflow:hidden">
      <div style="position:absolute;left:50px;top:30px;width:60px;height:70px;border-radius:50%;background:${skin}"></div>
      <div style="position:absolute;left:20px;top:105px;width:120px;height:90px;border-radius:60px 60px 0 0;background:${b};filter:brightness(.7)"></div></div>`;
  await draw("ada.png", face("#f3c9a8", "#5b7bd5", "#e7b293"));
  await draw("bo.png", face("#c8e6d8", "#2f7d63", "#c99a7d"));
  await draw("acme.png", `<div style="width:160px;height:160px;background:#fff;display:grid;place-items:center"><div style="width:84px;height:84px;border-radius:22px;background:linear-gradient(135deg,#ff7a45,#ffb347);transform:rotate(12deg)"></div></div>`);
  await page.close();
}

mkdirSync(join(dir, "plugins", "crm"), { recursive: true });
writeFileSync(
  join(dir, "plugins", "crm", "plugin.ts"),
  `import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const PICTURES = ${JSON.stringify(pictures)};
export default {
  title: "Crm", icon: "people",
  search: { run: async (q) => ({ sections: q ? [
    { title: "People", rows: [
      { title: "Ada Example", detail: "Founder & CEO at Example Oy", meta: "strong", tone: "accent", avatar: { picture: "ada" }, more: "ada", task: "Tell me about Ada Example" },
      { title: "Bo Example", detail: "Partner at Example Capital", meta: "Team: warm", avatar: { picture: "bo" }, more: "bo" },
      { title: "Cy Example", detail: "Engineer · Helsinki", badges: [{ icon: "people", text: "2", label: "2 on the team know them" }], avatar: { picture: "missing" }, more: "cy" },
      { title: "Dee Example", detail: "No contact yet", tone: "muted", avatar: {}, more: "dee" },
    ] },
    { title: "Companies", rows: [
      { title: "Acme Example", detail: "Fintech · 51–200", meta: "12 on the team know", avatar: { picture: "acme", shape: "square" }, url: "https://crm.example/acme" },
      { title: "Beta Example", detail: "Climate", meta: "3 on the team know", avatar: { shape: "square" }, url: "https://crm.example/beta" },
    ] },
  ] : [] }) },
  async picture(key) {
    const file = join(PICTURES, key + ".png");
    return existsSync(file) ? new Uint8Array(readFileSync(file)) : null;
  },
  async details() {
    return {
      fields: [
        { label: "Email", text: "ada@private.example", copy: true, group: "Contact" },
        { label: "Phone", text: "+358 40 000 0000", copy: true, group: "Contact" },
        { label: "Knows best", text: "You", strength: { level: 4, label: "Strong" }, group: "Relationship" },
        { label: "Your warmth", text: "72", strength: { level: 3, label: "72 of 100, peak 80" }, group: "Relationship" },
        { label: "Talked", text: "3 Nov 2026", badges: [{ icon: "mail", text: "9", label: "5 emails sent, 4 received" }, { icon: "message", text: "5", label: "5 messages" }], group: "Relationship" },
        { label: "Based in", text: "Helsinki", group: "About" },
        { label: "Tags", text: "fintech, repeat founder", group: "About" },
        { label: "2024–now", text: "Founder & CEO, Example Oy", group: "Career" },
        { label: "2019–2024", text: "Product lead, Example Labs", group: "Career" },
        { label: "2013–2018", text: "Example University, MSc", group: "Career" },
      ],
      peopleTitle: "Who on the team knows them",
      peopleGroup: "Relationship",
      people: [
        { name: "Max Example (you)", detail: "3 Nov 2026", tone: "accent", avatar: {}, strength: { level: 4, label: "Strong" }, badges: [{ icon: "mail", text: "14", label: "14 emails" }, { icon: "calendar", text: "3", label: "3 meetings" }, { icon: "link", label: "Connected" }] },
        { name: "Robin Example", detail: "2 May 2026", tone: "muted", avatar: {}, strength: { level: 1, label: "Faded" }, badges: [{ icon: "mail", text: "2", label: "2 emails" }] },
      ],
      links: [{ label: "Open in Crm", url: "https://crm.example/people/ada" }, { label: "LinkedIn", url: "https://crm.example/in/ada" }],
    };
  },
};`,
);
const runner = testRunner({ dir });
let failed = false;

try {
  await runner.pluginsLoaded;
  for (const scheme of ["light", "dark"] as const) {
    console.log(scheme);
    const context = await browser.newContext({ viewport: { ...DOCK_WINDOW }, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.addInitScript(() => void ((window as Any).cleatDock = { setState: () => {}, onPlugin: (f: unknown) => void ((window as Any).__plugin = f), onChatKey: () => {} }));
    await page.goto(`${runner.url}/dock`);
    await page.locator('.tab[data-tab="crm"]').waitFor({ state: "attached" });
    await page.evaluate(() => (window as Any).__plugin("crm"));
    await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "open");
    await page.waitForTimeout(900);
    const shot = async (what: string) => {
      const path = join(shots, `${what}-${scheme}.png`);
      await page.evaluate((bg: string) => document.documentElement.style.setProperty("background", bg), scheme === "dark" ? "#2b2f38" : "#c9ccd6");
      await page.screenshot({ path, clip: { x: DOCK_WINDOW.width / 2 - 250, y: 0, width: 500, height: 560 } });
      await page.evaluate(() => document.documentElement.style.removeProperty("background"));
      console.log(`  screenshot: ${path}`);
    };

    await page.locator(".find:visible").fill("ex");
    await page.keyboard.press("Enter");
    await page.locator(".plugin-row", { hasText: "Ada Example" }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".avatar[data-loaded]").length === 3);
    await page.waitForTimeout(400);
    check((await page.locator(".plugin .avatar").count()) === 6, "every row with an avatar has one, in the dot's place");
    const badge = page.locator(".plugin-row", { hasText: "Cy Example" }).locator(".badge");
    check((await badge.getAttribute("aria-label")) === "2 on the team know them" && (await badge.textContent()) === "2" && (await badge.locator("svg").count()) === 1, "a badge is a glyph and its count, its words for a screen reader (D0070)");
    check((await page.locator(".plugin .avatar[data-loaded]").count()) === 3, "the three pictures the plugin has load");
    const cy = page.locator(".plugin-row", { hasText: "Cy Example" }).locator(".avatar");
    check((await cy.locator("img").count()) === 0 && (await cy.textContent()) === "CE", "one it hasn't leaves its initials");
    check((await page.locator(".plugin-row", { hasText: "Dee Example" }).locator(".avatar").textContent()) === "DE", "an avatar without a picture is its initials");
    check((await page.locator('.avatar[data-shape="square"]').count()) === 2, "a company's is square");
    check((await page.locator('.avatar[data-tone="accent"]').count()) === 1, "a tone is the avatar's dot");
    const srcs = await page.locator(".plugin img").evaluateAll((imgs: Any[]) => imgs.map((i) => i.getAttribute("src")));
    check(srcs.every((s: string) => s.startsWith("/api/plugins/crm/picture?key=")), "every picture comes from the runner");
    await shot("rows");

    await page.locator("button.plugin-row", { hasText: "Ada Example" }).click();
    const details = page.locator(".plugin-more[data-open] .event-details");
    await details.waitFor();
    await page.waitForTimeout(600);
    check((await details.locator(".event-group-title").allTextContents()).join() === "Contact,Relationship,About,Career", "details come in their groups");
    check((await details.locator(".event-group", { hasText: "Relationship" }).locator(".event-person").count()) === 2, "the people are in the group named for them, after its fields");
    check((await details.locator(":scope > *").first().evaluate((el: Any) => el.className)) === "event-actions", "the actions come first");
    check((await details.locator(".event-actions > *").allTextContents()).join() === "Open in Crm,LinkedIn,Ask", "its links, then Ask");
    const copy = details.locator(".event-copy").first();
    check((await copy.evaluate((el: Any) => getComputedStyle(el).opacity)) === "0", "Copy waits until its line is under the pointer");
    await details.locator(".event-fields > dd").first().hover();
    await page.waitForTimeout(300);
    check((await copy.evaluate((el: Any) => getComputedStyle(el).opacity)) === "1", "and shows on it");
    await page.mouse.move(0, 0);
    const big = (await page.locator(".plugin-more[data-open] > .plugin-row > .avatar").boundingBox())!;
    const small = (await page.locator(".plugin-row", { hasText: "Bo Example" }).locator(".avatar").boundingBox())!;
    check(big.width > small.width, "an opened row's picture is larger");
    check((await details.locator(".event-person .avatar").count()) === 2, "the people have avatars");
    check((await details.locator(".event-person").first().locator(".strength-bar[data-on]").count()) === 4 && (await details.locator(".event-person").nth(1).locator(".strength-bar[data-on]").count()) === 1, "a strength lights as many bars as its level");
    check((await details.locator(".event-person").first().locator(".badge").count()) === 3, "and a person has their badges");
    check((await details.locator('.strength[aria-label="72 of 100, peak 80"]').count()) === 1, "a field's strength says itself in words");
    check(await page.evaluate(() => { const s = document.querySelector(".plugin-scroll")!; return s.scrollWidth <= s.clientWidth; }), "nothing scrolls sideways");
    await shot("open");
    await page.locator(".plugin-scroll").evaluate((s: Any) => (s.scrollTop = s.scrollHeight));
    await page.waitForTimeout(200);
    await shot("open-end");
    check(errors.length === 0, `no errors on the page (${errors.join("; ") || "none"})`);
    await context.close();
  }
  console.log(`avatars-ui: ${passed} checks passed`);
  console.log(`avatars-ui: screenshots in ${shots}`);
} catch (e) {
  failed = true;
  console.error(String((e as Error).message ?? e));
} finally {
  await browser.close();
  await runner.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
