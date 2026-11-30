// Drives the timeline and the notch's sides (D0060) in headless Chromium: `bun test/web/timeline-ui.ts`.
// This machine only, as dock-ui.ts: it needs the playwright that is installed globally for bun, and
// prints a "skipped" line and exits 0 where there is none (and in CI). The runner is real, on a free
// port with temp folders, with the fake agent and two plugins of made-up data; the page's clock is
// held at 11:20 on their day. It saves screenshots for a person or an agent to look at.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DOCK_WINDOW } from "../../shell/src/dock";
import { testRunner } from "../runner/helpers";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
const HOSTILE = '<img src=x onerror="window.__xss=1">';
const NOW = new Date("2026-11-30T11:20:00+02:00");
const NOTCH = { width: 180, height: 32 };

function skip(why: string): never {
  console.log(`timeline-ui: skipped (${why})`);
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

const event = (id: string, title: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  start: `2026-11-30T${from}:00+02:00`,
  end: `2026-11-30T${to}:00+02:00`,
  ...extra,
});
const DAY = {
  timeline: {
    title: "Monday 30 November",
    start: "2026-11-30T00:00:00+02:00",
    end: "2026-12-01T00:00:00+02:00",
    timeZone: "Europe/Helsinki",
    events: [
      event("trip", "Conference week", "00:00", "23:59", { allDay: true, text: "All week." }),
      event("standup", "Standup", "09:30", "10:00"),
      event("now", "Design review", "11:00", "12:00", {
        detail: "Example House · 3 others",
        fields: [{ label: "Where", text: "Example House" }],
        people: [
          { name: "Ada Example", detail: "organizer, accepted", tone: "accent" },
          { name: "Bo Example", detail: "no answer yet", tone: "muted" },
          { name: HOSTILE, detail: "declined", tone: "error" },
        ],
        text: `Agenda\n• One\n• ${HOSTILE}`,
        links: [{ label: "Join call", url: "https://meet.example/abc" }, { label: "Bad", url: "javascript:alert(1)" }],
        task: "Prepare me",
      }),
      event("check", "Weekly check with a title too long to fit on one line of its bar", "13:00", "13:30"),
      event("focus", "Focus time", "16:00", "18:00"),
      event("declined", "Declined call", "17:00", "17:30", { tone: "muted" }),
      event("evening", "Planning", "20:00", "22:00", { text: "The last one of the day.\n".repeat(12) }),
    ],
    empty: "Nothing today.",
  },
  sections: [],
};

const browser = await launch();
const dir = mkdtempSync(join(tmpdir(), "cleat-timeline-ui-"));
const shots = mkdtempSync(join(tmpdir(), "cleat-timeline-shots-"));
/** The day's view is read from a file, so the script can change what the next refresh gives. */
const viewFile = join(dir, "view.json");
writeFileSync(viewFile, JSON.stringify(DAY));
for (const [id, code] of [
  ["day", `import { readFileSync } from "node:fs";\nexport default { title: "Day", icon: "calendar", refreshMs: 1000, view: async () => JSON.parse(readFileSync(${JSON.stringify(viewFile)}, "utf8")) };`],
  ["people", `export default { title: "People", icon: "people", search: { run: async () => ({ sections: [], note: "Type a name." }) } };`],
] as const) {
  mkdirSync(join(dir, "plugins", id), { recursive: true });
  writeFileSync(join(dir, "plugins", id, "plugin.ts"), code);
}
const runner = testRunner({ dir });
let failed = false;

try {
  for (let i = 0; i < 50; i++) {
    const { plugins } = (await (await runner.get("/api/plugins")).json()) as { plugins: { id: string }[] };
    if (plugins.some((p) => p.id === "day")) break;
    await Bun.sleep(50);
  }
  const putSides = async (notchSides: Record<string, string>) => {
    const current = await (await runner.get("/api/settings")).json();
    const res = await fetch(`${runner.url}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...current, notchSides }) });
    if (!res.ok) throw new Error(`PUT /api/settings answered ${res.status}: ${await res.text()}`);
  };

  for (const notch of [NOTCH, null]) {
    const name = notch ? "notch" : "pill";
    console.log(notch ? "out of a notch" : "without a notch");
    await putSides({ left: "day", right: "people", below: "sessions" });
    const context = await browser.newContext({ viewport: { ...DOCK_WINDOW }, colorScheme: "dark", deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.clock.setFixedTime(NOW);
    await page.addInitScript(() => void ((window as Any).cleatDock = { setState: () => {} }));
    await page.goto(`${runner.url}/dock${notch ? `?notch=${notch.width}x${notch.height}` : ""}`);
    await page.locator('.tab[data-tab="day"]').waitFor({ state: "attached" });
    await page.waitForTimeout(300);
    const middle = DOCK_WINDOW.width / 2;
    const tab = () => page.evaluate(() => document.querySelector('.tab[aria-selected="true"]')?.getAttribute("data-tab"));
    const state = () => page.evaluate(() => document.getElementById("island")!.dataset.state);
    const away = async () => {
      await page.mouse.move(middle + 400, 600);
      await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "idle");
      await page.waitForTimeout(700);
    };
    const enter = async (from: [number, number], to: [number, number], steps = 4) => {
      await page.mouse.move(middle + from[0], from[1]);
      await page.mouse.move(middle + to[0], to[1], { steps });
      await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "open");
      await page.waitForTimeout(900);
    };
    const shot = async (what: string) => {
      const path = join(shots, `${what}-${name}.png`);
      await page.evaluate(() => document.documentElement.style.setProperty("background", "#59606e"));
      await page.screenshot({ path, clip: { x: middle - 250, y: 0, width: 500, height: 500 } });
      await page.evaluate(() => document.documentElement.style.removeProperty("background"));
      console.log(`  screenshot: ${path}`);
    };

    // ---- the sides ----
    await enter([-300, 12], [-20, 12]);
    check((await tab()) === "day", "from the left it opens the plugin the left is given");
    await away();
    await enter([300, 12], [20, 12]);
    check((await tab()) === "people", "from the right, the right's");
    check((await page.evaluate(() => document.activeElement?.classList.contains("find"))) === true, "with the keyboard in its find field");
    await away();
    await enter([0, 300], [0, 10]);
    check((await tab()) === "sessions", "from below, the sessions");
    await away();
    await enter([-300, 8], [40, 14], 1);
    check((await tab()) === "day", "a fast pointer from the left, its first point right of the middle, is still from the left");
    await away();
    await putSides({ left: "sessions", right: "gone", below: "day" });
    await page.waitForTimeout(200);
    await enter([-300, 12], [-20, 12]);
    check((await tab()) === "sessions", "a change in Settings applies at once");
    await away();
    await enter([300, 12], [20, 12]);
    check((await tab()) === "sessions", "a side whose plugin is gone opens the sessions");
    await away();

    // ---- the day ----
    await enter([0, 300], [0, 10]);
    check((await tab()) === "day", "from below, the day");
    await page.locator(".timeline-grid").waitFor();
    const box = async (title: string) => (await page.locator(".event", { hasText: title }).first().boundingBox())!;
    const hour = await page.evaluate(() => document.querySelector<HTMLElement>(".timeline-grid")!.offsetHeight / Number(getComputedStyle(document.querySelector(".timeline-grid")!).getPropertyValue("--hours")));
    const [standup, review, focus, declined] = [await box("Standup"), await box("Design review"), await box("Focus time"), await box("Declined call")];
    const near = (a: number, b: number) => Math.abs(a - b) <= 1;
    check(near(review.height, hour) && near(standup.height, hour / 2) && near(focus.height, 2 * hour), `a bar is as long as its event: an hour is ${hour}px`);
    check(near(review.y - standup.y, 1.5 * hour) && near(declined.y - focus.y, hour), "and starts at its time");
    check(near(focus.width, declined.width) && near(focus.x + focus.width, declined.x) && near(review.width, 2 * focus.width), "two that overlap are side by side, half as wide each");
    const line = (await page.locator(".timeline-now").boundingBox())!;
    check(near(line.y + line.height / 2, review.y + hour / 3), "the line at now is a third into the 11:00 event at 11:20");
    const view = (await page.locator(".plugin-scroll").boundingBox())!;
    check(line.y > view.y && line.y < view.y + view.height, "and it is in sight");
    check(await page.evaluate(() => {
      const bar = [...document.querySelectorAll(".event-bar")].find((b) => b.textContent!.includes("Design review"))!;
      // pointer-events are off on the line, so what is painted over what is read from the order it is drawn in.
      const line = document.querySelector(".timeline-now")!;
      return Boolean(line.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING) && getComputedStyle(line).zIndex === "auto";
    }), "behind the bars, so it crosses no title");
    check(await page.evaluate(() => [...document.querySelectorAll(".event-bar")].every((b) => {
      const box = b.getBoundingClientRect();
      return [...b.children].every((c) => c.getClientRects().length === 0 || c.getBoundingClientRect().bottom <= box.bottom + 0.5);
    })), "and no bar cuts off a line of its text");
    const when = (title: string) => page.locator(".event", { hasText: title }).first().getAttribute("data-when");
    check((await when("Standup")) === "past" && (await when("Design review")) === "now" && (await when("Focus time")) === "next", "what is over, on and to come is told apart");
    check((await page.locator(".timeline-all-day .event-title").textContent()) === "Conference week", "the all-day event is above the hours");
    check(await page.evaluate(() => { const s = document.querySelector(".plugin-scroll")!; return s.scrollWidth <= s.clientWidth; }), "nothing scrolls sideways");
    await shot("day");

    // ---- an event opens in place ----
    const bar = page.locator(".event-bar", { hasText: "Design review" });
    await bar.click();
    const details = page.locator(".event[data-open] .event-details");
    await details.waitFor();
    await page.waitForTimeout(400);
    check((await bar.getAttribute("aria-expanded")) === "true", "a click expands an event");
    const open = (await page.locator(".event[data-open]").boundingBox())!;
    check(near(open.y - (await box("Standup")).y, 1.5 * hour) && open.height > review.height, "in its own place, grown to its details");
    const text = (await details.textContent()) as string;
    check(text.includes("Example House") && text.includes("3 participants") && text.includes("organizer, accepted") && text.includes("• One"), "with where, its participants and their answers, and its description");
    check((await details.locator("a").allTextContents()).join() === "Join call" && (await details.locator("a").getAttribute("href")) === "https://meet.example/abc", "its http(s) link, and not the javascript: one");
    check(text.includes(HOSTILE) && (await page.locator(".timeline img").count()) === 0 && !(await page.evaluate(() => (window as Any).__xss)), "and markup in it stays text");
    const covered = await page.evaluate(() => {
      const card = document.querySelector(".event[data-open]")!.getBoundingClientRect();
      const s = document.querySelector(".plugin-scroll")!.getBoundingClientRect();
      const y = Math.min(card.bottom, s.bottom) - 4;
      return document.elementFromPoint(card.left + card.width / 2, y)?.closest(".event")?.hasAttribute("data-open") ?? false;
    });
    check(covered, "over the events under it");
    await shot("event");

    // ---- it stays open, with the focus and the scroll, when the view is worked out again ----
    const top = () => page.evaluate(() => document.querySelector(".plugin-scroll")!.scrollTop);
    await bar.focus();
    const before = await top();
    writeFileSync(viewFile, JSON.stringify({ ...DAY, timeline: { ...DAY.timeline, events: [...DAY.timeline.events, event("new", "Just added", "14:00", "15:00")] } }));
    await runner.get("/api/plugins/day/view?fresh=1");
    await page.locator(".event", { hasText: "Just added" }).waitFor();
    check((await bar.getAttribute("aria-expanded")) === "true" && (await page.evaluate(() => document.activeElement?.textContent?.includes("Design review"))) === true && Math.abs((await top()) - before) <= 1,
      "a new view keeps the event open, the keyboard on it and the scroll where it was");
    writeFileSync(viewFile, JSON.stringify(DAY));

    // ---- one at a time, and Esc ----
    await page.locator(".event-bar", { hasText: "Conference week" }).focus();
    await page.keyboard.press("Enter");
    check((await page.locator(".event[data-open] .event-title").allTextContents()).join() === "Conference week", "Enter opens the one with the focus, and the other closes");
    await page.keyboard.press("Escape");
    check((await page.locator(".event[data-open]").count()) === 0 && (await state()) === "open", "Esc closes the event and not the dock");
    check((await page.evaluate(() => document.activeElement?.textContent?.includes("Conference week"))) === true, "and its bar keeps the keyboard");
    await page.locator(".event-bar", { hasText: "Planning" }).click();
    await page.waitForTimeout(500);
    const last = await page.evaluate(() => {
      const s = document.querySelector(".plugin-scroll")!;
      s.scrollTop = s.scrollHeight;
      const card = document.querySelector(".event[data-open]")!.getBoundingClientRect();
      return card.bottom <= s.getBoundingClientRect().bottom + 1;
    });
    check(last, "the day's last event can be read to its end");
    await shot("last");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "idle");
    check(true, "a second Esc closes the dock");

    // ---- closed with an event open, it starts afresh ----
    await away();
    await enter([0, 300], [0, 10]);
    await page.locator(".event-bar", { hasText: "Planning" }).click();
    await page.waitForTimeout(400);
    await away();
    await enter([0, 300], [0, 10]);
    check((await page.locator(".event[data-open]").count()) === 0, "closed with an event open, the next opening has none open");
    const [again, seen] = [(await page.locator(".timeline-now").boundingBox())!, (await page.locator(".plugin-scroll").boundingBox())!];
    check(again.y > seen.y && again.y < seen.y + seen.height, "and is at now again");
    // The view loses its timeline while an event is open: there is nothing for Esc to close but the dock.
    await page.locator(".event-bar", { hasText: "Design review" }).click();
    writeFileSync(viewFile, JSON.stringify({ sections: [], note: "No day." }));
    await runner.get("/api/plugins/day/view?fresh=1");
    await page.locator(".plugin-note", { hasText: "No day." }).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("island")!.dataset.state === "idle", undefined, { timeout: 2000 });
    check(true, "with its timeline gone, one Esc closes the dock");
    writeFileSync(viewFile, JSON.stringify(DAY));
    await runner.get("/api/plugins/day/view?fresh=1");
    check(errors.length === 0, `no errors on the page (${errors.join("; ") || "none"})`);
    await context.close();
  }

  // ---- Settings ----
  console.log("settings");
  const context = await browser.newContext({ viewport: { width: 760, height: 900 }, colorScheme: "dark" });
  const page = await context.newPage();
  await page.goto(`${runner.url}/assets/settings.html`);
  const left = page.locator('[data-side="left"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-side="left"] option').length === 3);
  check((await left.locator("option").allTextContents()).join() === "Sessions,Day,People" && (await left.inputValue()) === "sessions", "each side offers the sessions and the plugins that are on");
  check((await page.locator('[data-side="right"] option').allTextContents()).at(-1) === "gone (off)", "one given a plugin that is gone says so");
  await left.selectOption("day");
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "Saved");
  check((await (await runner.get("/api/settings")).json() as { notchSides: { left: string } }).notchSides.left === "day", "a choice is saved at once");
  await page.locator("#h-sides").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, "settings.png") });
  console.log(`  screenshot: ${join(shots, "settings.png")}`);
  await context.close();
  console.log(`timeline-ui: ${passed} checks passed`);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await runner.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
