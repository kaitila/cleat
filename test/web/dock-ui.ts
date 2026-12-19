// Drives the dock in headless Chromium: `bun test/web/dock-ui.ts`.
// This machine only: it needs the playwright that is installed globally for bun and its browser,
// and prints a "skipped" line and exits 0 where there is none (and in CI).
// The runner is real, on a free port with temp folders, with the fake agent (CLEAT_FAKE_AGENT=1),
// slowed down so a running session can be seen. The shell is a stand-in: a viewport of the window's
// one size that never changes, and a window.cleatDock that records each setState call
// (docs/protocol.md, "Dock").
// It measures the island as it is drawn (its clip, found by hit-testing), times the frames of an
// open and a close, and saves screenshots of every state and a strip of frames through the open and
// the close animation, for a person or an agent to look at.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDriver } from "../../src/runner/agent-fake";
import { Store } from "../../src/runner/store";
import { DOCK_SIZES, DOCK_WINDOW, type DockState, dockSizes } from "../../shell/src/dock";
import { testRunner } from "../runner/helpers";
import { MARKDOWN_EXPECTED, markdownProblems, seedMarkdown } from "./markdown-sample";
import { assistantEntry, MemoryTranscripts, userEntry } from "./chat-transcripts";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
/** Markup that would run if any of it reached the page as HTML. */
const HOSTILE = '<img src=x onerror="window.__xss=1">';
/** The fake agent waits this long between its steps: a turn takes a second or two. */
const STEP_MS = 250;
/** A frame of a 60 Hz screen is 16.7 ms: a worst frame under two of them dropped none in a row. */
const FRAME_LIMIT_MS = 34;
/** What stands in for the desktop behind the clear window, in the screenshots only. */
const DESKTOP = { light: "#dfe3ea", dark: "#1d1f24" };

function skip(why: string): never {
  console.log(`dock-ui: skipped (${why})`);
  process.exit(0);
}

// Playwright isn't a dependency of this project, so it has no types here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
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

const passed: string[] = [];
function check(ok: unknown, what: string): void {
  if (!ok) throw new Error(`failed: ${what}`);
  passed.push(what);
  console.log(`  ok  ${what}`);
}

/** One setState call, as the stand-in saw it. */
interface Call { state: DockState; at: number }
/** The island as drawn: its clip, measured by hit-testing, relative to the island's box (the window). */
interface Shape { left: number; top: number; width: number; height: number }
/**
 * One frame of a recording: how long after the frame before, how tall and wide the island was drawn,
 * and whether its top edge was on the screen's edge (its first row of pixels drawn), or nothing was drawn.
 */
interface Frame { ms: number; height: number; width: number; hung: boolean }

/** An older session full of text that must stay text. */
function seed(dataDir: string): string {
  const store = new Store(dataDir);
  const id = crypto.randomUUID();
  const at = new Date(Date.now() - 3 * 3_600_000).toISOString();
  store.create({ id, claudeSessionId: null, workspace: "work", cwd: "/nowhere", title: HOSTILE, status: "idle", createdAt: at, updatedAt: at, lastSeq: 0 });
  store.append(id, { kind: "user", text: `${HOSTILE}\nsecond line`, imagePath: "/mnt/c/Users/x/AppData/Local/Temp/cleat/clip-1.png" });
  store.append(id, { kind: "tool_use", toolUseId: "t1", name: "Read", input: { file_path: `/tmp/${HOSTILE}.txt` } });
  store.append(id, { kind: "tool_result", toolUseId: "t1", content: HOSTILE, isError: true });
  store.append(id, { kind: "approval_request", approvalId: "a1", toolUseId: "t2", toolName: HOSTILE, input: { command: `echo ${HOSTILE}` }, reason: `because ${HOSTILE}` });
  store.append(id, { kind: "approval_resolved", approvalId: "a1", decision: "deny" });
  store.append(id, { kind: "assistant_text", text: `Markup stays text: ${HOSTILE}\n\nRun \`bun test\`:\n\n\`\`\`ts\nconst html = '${HOSTILE}';\n\`\`\`` });
  store.append(id, { kind: "result", ok: true, durationMs: 4200, costUsd: 0.031 });
  // Appending set the time to now: put it back three hours, so the sessions started below are newer.
  store.get(id)!.updatedAt = at;
  store.create(store.get(id)!);
  markdownId = seedMarkdown(store);
  // A title and an answer wider than the panel, in another workspace: four hours old, last in the list.
  const urlAt = new Date(Date.now() - 4 * 3_600_000).toISOString();
  const urlId = crypto.randomUUID();
  store.create({ id: urlId, claudeSessionId: null, workspace: "gone", cwd: "/nowhere", title: LONG_TITLE, status: "idle", createdAt: urlAt, updatedAt: urlAt, lastSeq: 0 });
  store.append(urlId, { kind: "user", text: `look at ${LONG_URL}` });
  store.append(urlId, { kind: "tool_use", toolUseId: "u1", name: "WebFetch", input: { url: LONG_URL } });
  store.append(urlId, { kind: "assistant_text", text: `It is ${LONG_URL}, and ${"a".repeat(160)} is one word.\n\n\`\`\`\n${LONG_URL}\n\`\`\`` });
  store.append(urlId, { kind: "result", ok: true, durationMs: 1000 });
  store.get(urlId)!.updatedAt = urlAt;
  store.create(store.get(urlId)!);
  return id;
}
let markdownId = "";
/** A URL longer than the panel is wide, and a title with it. */
const LONG_URL = `https://example.com/${"very-long-path-segment/".repeat(12)}index.html?query=${"x".repeat(60)}`;
const LONG_TITLE = `Read ${LONG_URL}`;

const browser = await launch();
const dir = mkdtempSync(join(tmpdir(), "cleat-dock-ui-"));
const shots = mkdtempSync(join(tmpdir(), "cleat-dock-shots-"));
const hostileId = seed(join(dir, "data"));
const runner = testRunner({ dir, driver: fakeDriver(STEP_MS) });
let failed = false;

/** Saves the shell's part of the settings, as the Settings page does: GET, change, PUT. */
async function putShell(shell: Record<string, unknown>): Promise<void> {
  const current = await (await fetch(`${runner.url}/api/settings`)).json();
  const res = await fetch(`${runner.url}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...current, shell }) });
  if (!res.ok) throw new Error(`PUT /api/settings answered ${res.status}: ${await res.text()}`);
}
/** Every URL the pages asked for: none may be on another host. */
const requested: string[] = [];
const pageErrors: string[] = [];

/** What the page gets before its own scripts: the stand-in bridge, and the test's instruments. */
function instruments(bridge: boolean): void {
  const w = window as Any;
  w.__calls = [];
  // What is set to run later, and the frames asked for: a dock at rest has none of them (resting()).
  w.__intervals = new Set();
  w.__timeouts = new Map();
  w.__frames = 0;
  const { setInterval: every, clearInterval: stop, setTimeout: later, clearTimeout: never, requestAnimationFrame: frame } = window;
  w.setInterval = (f: Any, ...rest: Any[]) => {
    const id = (every as Any)(f, ...rest);
    w.__intervals.add(id);
    return id;
  };
  w.clearInterval = (id: number) => (w.__intervals.delete(id), stop(id));
  w.setTimeout = (f: Any, ms?: number, ...rest: Any[]) => {
    const id: number = (later as Any)((...a: Any[]) => (w.__timeouts.delete(id), f(...a)), ms, ...rest);
    w.__timeouts.set(id, `${ms} ms: ${String(f).slice(0, 80)}`);
    return id;
  };
  w.clearTimeout = (id: number) => (w.__timeouts.delete(id), never(id));
  w.requestAnimationFrame = (f: FrameRequestCallback) => ((w.__frames += 1), frame(f));
  // The runner's socket, for the test to cut: while cut, a new one finds nobody.
  const Socket = window.WebSocket;
  const sockets = new Set<WebSocket>();
  let cut = false;
  w.WebSocket = class extends Socket {
    constructor(url: string | URL) {
      super(cut ? "ws://127.0.0.1:1/" : url);
      sockets.add(this);
    }
  };
  w.__cut = (on: boolean) => {
    cut = on;
    if (on) for (const s of sockets) s.close();
  };
  // What the shell's preload gives the page: setState and nothing else. The window stays as it is.
  // And onChat, through which the shell grows the island into the chat (D0042): kept, for the test to call as the shell would.
  // And onChatKey, the chat's hotkey (D0046), kept for the test to press as the shell would.
  // And onAway, the pop-up opening (the hotkey, New task), kept for the test to send as the shell would.
  if (bridge) {
    w.cleatDock = {
      setState: (state: string) => void w.__calls.push({ state, at: Date.now() }),
      onChat: (callback: (id: string | null) => void) => void (w.__onChat = callback),
      onChatKey: (callback: () => void) => void (w.__onChatKey = callback),
      onAway: (callback: () => void) => void (w.__onAway = callback),
    };
  }

  /** The island as drawn. Its box never changes, so its clip is found by asking what is under a point. */
  w.__shape = () => {
    const island = document.getElementById("island")!;
    const box = island.getBoundingClientRect();
    const middle = box.left + box.width / 2;
    const y0 = box.top + 1;
    const on = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      return el !== null && island.contains(el);
    };
    /** The first value past `from`, towards `to`, that is off the island, to a quarter pixel. */
    const edge = (test: (v: number) => boolean, from: number, to: number) => {
      let [a, b] = [from, to];
      while (Math.abs(b - a) > 0.25) {
        const mid = (a + b) / 2;
        if (test(mid)) a = mid;
        else b = mid;
      }
      return Math.round(b * 2) / 2;
    };
    if (!on(middle, y0)) return { left: box.width / 2, top: 0, width: 0, height: 0 };
    const bottom = edge((y) => on(middle, y), y0, box.bottom + 1);
    const right = edge((x) => on(x, y0), middle, box.right + 1);
    const left = edge((x) => on(x, y0), middle, box.left - 1);
    return { left: left - box.left, top: 0, width: right - left, height: bottom - box.top };
  };

  /** Records every frame from now until __stop(): its length, and the island's size in it. */
  w.__record = () => {
    const frames: { ms: number; height: number; width: number; hung: boolean }[] = [];
    const island = document.getElementById("island")!;
    let last = 0;
    let on = true;
    const tick = (now: number) => {
      if (!on) return;
      if (last) {
        const shape = w.__shape();
        // The top edge: the island's first row of pixels, in its middle, is the island.
        const box = island.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + 0.25);
        frames.push({ ms: now - last, height: shape.height, width: shape.width, hung: shape.height === 0 || (top !== null && island.contains(top)) });
      }
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    w.__stop = () => {
      on = false;
      return frames;
    };
  };

  /** Everything that moves for a change of state: the clip's transitions and the content's fades, not the running dot's pulse. */
  w.__moving = () => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);

  /** Holds every animation of a change of state at one moment of it (ms), until __release(). */
  w.__hold = (ms: number) => {
    w.__held = ms;
    if (w.__holding) return;
    w.__holding = true;
    const pin = () => {
      if (!w.__holding) return;
      for (const a of w.__moving()) {
        a.pause();
        a.currentTime = w.__held;
      }
      requestAnimationFrame(pin);
    };
    pin();
  };
  w.__release = () => {
    w.__holding = false;
    for (const a of w.__moving()) a.play();
  };
}

interface Options { bridge?: boolean; scale?: number; reducedMotion?: "reduce" | "no-preference"; notch?: { width: number; height: number } | null }

/** A dock page in a window of the shell's one size, with the stand-in for the bridge. */
async function dock(colorScheme: "light" | "dark", { bridge = true, scale = 2, reducedMotion = "no-preference", notch = null }: Options = {}) {
  /** The most the island covers in each state: out of the notch when the page is given one. */
  const sizes = dockSizes(notch);
  const viewport = bridge ? { ...DOCK_WINDOW } : { width: 1000, height: 700 };
  const context = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: scale, reducedMotion });
  context.on("request", (r: Any) => requested.push(r.url()));
  const page = await context.newPage();
  page.on("pageerror", (e: Error) => pageErrors.push(e.message));
  page.on("console", (m: Any) => {
    if (m.type() !== "error") return;
    // theme.js asks GET /api/settings, which the runner has once T-0030 lands; until then a 404
    // there is expected, and theme.js keeps the cached theme. Only that one URL is excused.
    const at = m.location?.()?.url ?? "";
    if (/404/.test(m.text()) && at && new URL(at).pathname === "/api/settings") return;
    pageErrors.push(m.text());
  });
  await page.addInitScript(instruments, bridge);
  const calls = () => page.evaluate(() => (window as Any).__calls) as Promise<Call[]>;
  const lastCall = async () => (await calls()).at(-1)!;
  const text = (selector: string) => page.locator(selector).allTextContents() as Promise<string[]>;
  const shape = () => page.evaluate(() => (window as Any).__shape()) as Promise<Shape>;
  /** Waits until the shell has been told `state` and nothing moves any more. */
  const settle = async (state: DockState) => {
    if (bridge) await page.waitForFunction((s: string) => (window as Any).__calls.at(-1)?.state === s, state);
    await page.waitForFunction((s: string) => document.getElementById("island")!.dataset.state === s && (window as Any).__moving().length === 0, state);
    // The panel may still be growing with its content: two looks in a row at the same shape, neither an earlier call's.
    await page.evaluate(() => void ((window as Any).__lastShape = ""));
    await page.waitForFunction(() => {
      const w = window as Any;
      const now = JSON.stringify(w.__shape());
      const same = w.__lastShape === now && w.__moving().length === 0;
      w.__lastShape = now;
      return same;
    }, undefined, { polling: 60 });
  };
  /** What is wrong with the island as drawn in a state. Returns the reasons, none when all is well. */
  const wrong = (state: DockState) =>
    page.evaluate(
      ([most, rect, win, view, exact]: [{ width: number; height: number }, { x: number; y: number }, { width: number; height: number } | null, string, boolean]) => {
        const why: string[] = [];
        const root = document.documentElement;
        if (win && (window.innerWidth !== win.width || window.innerHeight !== win.height)) why.push(`the window is ${window.innerWidth}x${window.innerHeight}`);
        if (root.scrollWidth > window.innerWidth || root.scrollHeight > window.innerHeight) why.push(`the page is ${root.scrollWidth}x${root.scrollHeight} and scrolls`);
        if (getComputedStyle(document.body).overflow !== "hidden") why.push("the body may scroll");
        const bg = getComputedStyle(document.body).backgroundColor;
        if (bg !== "rgba(0, 0, 0, 0)") why.push(`the page's background is ${bg}, not transparent`);
        const island = document.getElementById("island")!;
        const box = island.getBoundingClientRect();
        if (win && (box.left !== 0 || box.top !== 0 || box.width !== win.width || box.height !== win.height)) why.push(`the island's box is at ${box.left},${box.top} ${box.width}x${box.height}, not the window`);
        for (const el of [island, island.firstElementChild!]) {
          const style = getComputedStyle(el);
          if (style.boxShadow !== "none" || style.filter !== "none" || style.backdropFilter !== "none") why.push(`<${el.tagName.toLowerCase()} class="${el.className}"> has a shadow or a filter`);
        }
        // As drawn: hanging from the top, in the middle, and nowhere outside the rectangle the shell takes the mouse in.
        const shape = (window as Any).__shape() as { left: number; top: number; width: number; height: number };
        if (shape.width <= 0 || shape.height <= 0) why.push("nothing is drawn");
        if (shape.width > most.width || shape.height > most.height) why.push(`the island is drawn ${shape.width}x${shape.height}, more than ${most.width}x${most.height}`);
        // To half a pixel: the hit test finds an edge to a quarter pixel, and at the window's own edge (the chat fills it) a half is lost.
        if (exact && (Math.abs(shape.width - most.width) > 0.5 || Math.abs(shape.height - most.height) > 0.5)) why.push(`the island is drawn ${shape.width}x${shape.height}, not ${most.width}x${most.height}`);
        if (Math.abs(shape.left + shape.width / 2 - box.width / 2) > 0.5) why.push(`the island's middle is at ${shape.left + shape.width / 2}, not ${box.width / 2}`);
        if (win && shape.left < rect.x) why.push(`the island starts at ${shape.left}, left of ${rect.x}`);
        // Everything the state shows lies inside what is drawn, except what a scrolling box holds.
        const layer = document.getElementById(view)!;
        if (layer.hidden || layer.hasAttribute("data-off") || layer.classList.contains("leaving")) why.push(`#${view} is not shown`);
        for (const el of [layer, ...layer.querySelectorAll("*")]) {
          if (el.closest(".scroller > *, .sessions > *, .sheet-body > *, .ask-slot > *") || (el as HTMLElement).offsetParent === null) continue;
          const b = el.getBoundingClientRect();
          if (b.width === 0 || b.height === 0) continue;
          const [l, t, r, bt] = [b.left - box.left - shape.left, b.top - box.top, b.right - box.left - shape.left - shape.width, b.bottom - box.top - shape.height];
          if (l < -0.5 || t < -0.5 || r > 0.5 || bt > 0.5) why.push(`<${el.tagName.toLowerCase()} class="${el.className}"> reaches outside the island by ${Math.max(-l, -t, r, bt).toFixed(1)}px`);
        }
        return why;
      },
      [sizes[state], { x: (DOCK_WINDOW.width - sizes[state].width) / 2, y: 0 }, bridge ? DOCK_WINDOW : null, state === "idle" ? "pill" : state === "peek" ? "peek" : state === "chat" ? "chat" : "panel", state === "peek" || state === "chat"] as const,
    ) as Promise<string[]>;
  const fits = async (state: DockState) => {
    const why = await wrong(state);
    const s = await shape();
    check(why.length === 0, `${colorScheme}${notch ? ", out of the notch" : ""}, ${state}: the island is drawn ${s.width}x${s.height}, inside its ${sizes[state].width}x${sizes[state].height} rectangle at the top centre, with its content inside it (${why.join("; ") || "all inside"})`);
    return s;
  };
  /** A screenshot over a stand-in for the desktop. `tall` false: only the top of the window, where the pill and the peek are. */
  const shot = async (name: string, tall = true) => {
    const path = join(shots, `dock-${name}-${colorScheme}.png`);
    // With a notch, the desktop has one: the hardware's black, at the top centre.
    const desktop = notch ? `linear-gradient(black, black) center top / ${notch.width}px ${notch.height}px no-repeat, ${DESKTOP[colorScheme]}` : DESKTOP[colorScheme];
    await page.evaluate((colour: string) => document.documentElement.style.setProperty("background", colour), desktop);
    await page.screenshot({ path, clip: { x: 0, y: 0, width: viewport.width, height: tall ? viewport.height : 72 } });
    await page.evaluate(() => document.documentElement.style.removeProperty("background"));
    console.log(`  screenshot: ${path}`);
    return path;
  };
  const middle = Math.round(viewport.width / 2);
  /** The pointer onto the island, and away from it: out of the window, as it must go from an island that fills it. */
  const hover = () => page.mouse.move(middle, 8);
  const leave = () => page.mouse.move(-40, viewport.height + 40);
  /** The markdown sample through the open dock: the stream scrolled to its top, middle and end. */
  const markdownShots = async () => {
    for (const [name, at] of [["top", 0], ["middle", 0.5], ["end", 1]] as const) {
      await page.evaluate((f: number) => {
        const s = document.getElementById("scroller")!;
        s.scrollTop = (s.scrollHeight - s.clientHeight) * f;
      }, at);
      await page.waitForTimeout(100);
      await shot(`open-markdown-${name}`);
    }
  };
  return { context, page, calls, lastCall, text, shape, settle, fits, shot, hover, leave, middle, markdownShots };
}

type Dock = Awaited<ReturnType<typeof dock>>;

/** The titles in the list, top to bottom. */
/** Lists what has sunk too (D0100), as a press on its line does; nothing when none has, or they are listed. */
async function unfold(page: Any): Promise<void> {
  await page.locator(".session-row, #sunk").first().waitFor();
  // Today's first, then the older ones.
  for (let i = 0; i < 2 && (await page.locator("#sunk").isVisible()); i++) await page.locator("#sunk").click();
}
/** Opens a session from the list, from under the line if it is there. */
async function openRow(page: Any, hasText: string): Promise<void> {
  if ((await page.locator(".session-row", { hasText }).count()) === 0) await unfold(page);
  await page.locator(".session-row", { hasText }).click();
}
const titles = (page: Any) => page.locator(".session-item .entry-title").allTextContents() as Promise<string[]>;

/**
 * What goes on in the page while nobody touches it, for `ms`: the dock's own animations, intervals,
 * timers and frames asked for (its frame, the chat, has its own), and what the browser did for the
 * whole page, the chat's frame with it.
 */
async function resting(page: Any, ms = 3000): Promise<{ animations: number; intervals: number; timeouts: string[]; frames: number; layouts: number; styles: number; busyMs: number }> {
  // What a change leaves behind (a hidden tooltip, a fade) has its moment first.
  await page.waitForTimeout(1200);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => Object.fromEntries(((await cdp.send("Performance.getMetrics")).metrics as { name: string; value: number }[]).map((m) => [m.name, m.value])) as Record<string, number>;
  const frames = (await page.evaluate(() => (window as Any).__frames)) as number;
  const before = await read();
  await page.waitForTimeout(ms);
  const after = await read();
  const now = (await page.evaluate(() => {
    const w = window as Any;
    return { animations: document.getAnimations().length, intervals: w.__intervals.size, timeouts: [...w.__timeouts.values()] as string[], frames: w.__frames };
  })) as { animations: number; intervals: number; timeouts: string[]; frames: number };
  await cdp.detach();
  return { ...now, frames: now.frames - frames, layouts: after.LayoutCount! - before.LayoutCount!, styles: after.RecalcStyleCount! - before.RecalcStyleCount!, busyMs: (after.TaskDuration! - before.TaskDuration!) * 1000 };
}

/** Records the frames while `act` changes the state and the island settles in `state`. */
async function recorded(d: Dock, state: DockState, act: () => Promise<void>): Promise<Frame[]> {
  await d.page.evaluate(() => (window as Any).__record());
  await d.page.waitForTimeout(100);
  await act();
  await d.settle(state);
  await d.page.waitForTimeout(100);
  return d.page.evaluate(() => (window as Any).__stop()) as Promise<Frame[]>;
}

const worst = (frames: Frame[]) => Math.max(...frames.map((f) => f.ms));

/** Screenshots of one change of state held at each moment in `at` (ms), put side by side in one picture. */
async function strip(d: Dock, name: string, state: DockState, act: () => Promise<void>, at: number[]): Promise<string> {
  const { page } = d;
  await page.evaluate((colour: string) => document.documentElement.style.setProperty("background", colour), DESKTOP.dark);
  await page.evaluate(() => (window as Any).__hold(0));
  await act();
  await page.waitForFunction((s: string) => document.getElementById("island")!.dataset.state === s, state);
  // Held at its first moment while the content loads, so the frames show one move and not two.
  await page.waitForTimeout(500);
  const frames: string[] = [];
  for (const ms of at) {
    await page.evaluate((t: number) => (window as Any).__hold(t), ms);
    await page.waitForTimeout(80);
    frames.push((await page.screenshot()).toString("base64"));
  }
  await page.evaluate(() => (window as Any).__release());
  await d.settle(state);
  await page.evaluate(() => document.documentElement.style.removeProperty("background"));
  // The frames in two rows, each with its moment under it. A blank page: no network, the pictures are data URLs.
  const sheet = await d.context.newPage();
  await sheet.setViewportSize({ width: Math.ceil(at.length / 2) * (DOCK_WINDOW.width + 12) + 12, height: 2 * (DOCK_WINDOW.height + 44) + 12 });
  await sheet.setContent(`<body style="margin:12px;background:#000;color:#bbb;font:14px system-ui;display:flex;flex-wrap:wrap;gap:12px">${frames
    .map((png, i) => `<figure style="margin:0"><img width="${DOCK_WINDOW.width}" height="${DOCK_WINDOW.height}" src="data:image/png;base64,${png}"><figcaption style="height:28px;padding-top:4px">${name}, ${at[i]} ms</figcaption></figure>`)
    .join("")}</body>`);
  const path = join(shots, `dock-strip-${name}.png`);
  await sheet.screenshot({ path });
  await sheet.close();
  console.log(`  frames: ${path} (${at.join(", ")} ms)`);
  return path;
}

try {
  // ================= light: the whole story =================
  const d = await dock("light");
  const { page } = d;
  await page.goto(`${runner.url}/dock`);
  await page.locator("#pill").waitFor();
  await d.settle("idle");
  check((await d.calls()).map((c) => c.state).join(",") === "idle", "on load the page tells the shell 'idle', once");
  check((await page.locator("#pill").getAttribute("data-tone")) === "none" && (await page.locator("#pill-text").isHidden()) && (await page.locator("#pill .state-mark").getAttribute("data-mark")) === "none",
    "with nothing going on the pill has no mark and no words");
  check((await page.locator("#pill").getAttribute("aria-label")) === "Cleat", "and is named 'Cleat' for a screen reader");
  check((await page.locator("#peek").isHidden()) && (await page.locator("#panel").isHidden()), "nothing replays on load: no peek for the session that finished before the page connected");
  await page.evaluate(() => document.fonts.ready);
  const quiet = await d.fits("idle");
  check(quiet.height <= 16 && quiet.width <= 40, `with nothing going on it is a sliver, ${quiet.width}x${quiet.height}`);
  await d.shot("idle-nothing", false);

  // ---- nothing happens: nothing runs ----
  {
    const still = await resting(page);
    check(still.animations === 0 && still.intervals === 0 && still.frames === 0 && still.timeouts.length === 0, `idle, the dock has no animation, no interval and no timer, and asks for no frame (${JSON.stringify(still)})`);
    check(still.layouts <= 1 && still.styles <= 1 && still.busyMs < 30, `and in three seconds the browser lays out ${still.layouts} times, styles ${still.styles} and works ${still.busyMs.toFixed(1)} ms, the chat's frame with it`);
  }

  // ---- a session runs, finishes and peeks ----
  const prompt = "Tell me about docks";
  const first = await runner.startSession(prompt);
  await page.locator('#pill[data-tone="running"] #pill-text').waitFor();
  const word = (await page.locator("#pill-text").textContent()) as string;
  check(/^[A-Z][a-z]+ .*…$/.test(word) && (await page.locator("#pill .state-mark").getAttribute("data-mark")) === "run", `while a session runs the pill is a fog dot and one sea word ('${word}')`);
  check((await page.locator("#pill").getAttribute("aria-label")) === `1 running: ${word}`, "a screen reader hears how many run");
  check((await d.lastCall()).state === "idle", "a running session changes the pill, not the state");
  await d.settle("idle");
  const busy = await d.fits("idle");
  check(busy.width > quiet.width && busy.height === DOCK_SIZES.idle.height, `the pill is as wide as its words, ${busy.width}px, and ${busy.height}px tall`);
  check((await page.evaluate(() => document.getElementById("pill")!.getAnimations({ subtree: true }).length)) === 0, "and it is still: nothing on it moves while the session works");
  await d.shot("idle-running", false);

  await page.locator("#peek-strong", { hasText: prompt }).waitFor();
  await d.settle("peek");
  const peekCall = await d.lastCall();
  check(peekCall.state === "peek", "when it finishes the island peeks, and the shell is told 'peek'");
  check((await page.locator("#peek-rest").textContent()) === `You said: ${prompt}` && (await page.locator("#pill").isHidden()), "the peek is the session's title and the start of what came of it, in place of the pill");
  check((await page.locator("#peek > .state-mark").getAttribute("data-mark")) === "done" && (await page.locator("#peek .ledge").count()) === 0, "its mark has surfaced once and rests as the sea dot");
  const peeked = await d.fits("peek");
  check(peeked.height <= 52, `the peek is ${peeked.height}px tall: at most 52`);
  check(await page.evaluate(() => {
    const tops = [...document.querySelectorAll("#peek > *")].map((el) => el.getBoundingClientRect()).map((r) => Math.round(r.top + r.height / 2));
    return tops.length === 3 && Math.max(...tops) - Math.min(...tops) <= 1;
  }), "its mark, title and words are one line");
  await d.shot("peek-finished", false);
  await page.locator("#pill").waitFor({ timeout: 8000 });
  await d.settle("idle");
  const backCall = await d.lastCall();
  check(backCall.state === "idle" && backCall.at - peekCall.at >= 4800 && backCall.at - peekCall.at < 7000, `it returns to idle after about five seconds (${backCall.at - peekCall.at} ms)`);
  check((await page.locator("#pill-text").isHidden()) && (await page.locator("#peek").isHidden()), "and there is nothing but the sliver again");

  // ---- a session that needs approval peeks and stays ----
  const needs = "this one needs approval";
  const waiting = await runner.startSession(needs);
  await page.locator("#peek-rest", { hasText: needs }).waitFor();
  check((await page.locator("#peek .ledge").getAttribute("data-move")) === "buoy", "a session that needs the person comes up as the Buoy");
  await d.shot("peek-buoy", false);
  await d.settle("peek");
  check((await page.locator("#peek .ledge").count()) === 0 && (await page.locator("#peek > .state-mark").getAttribute("data-mark")) === "ask", "once: then it is a still sand ring");
  check((await page.locator("#peek-strong").textContent()) === "Let it write fake.txt?" && (await page.locator("#peek").getAttribute("data-kind")) === "needs_approval", "with the question itself, and whose it is beside it");
  check((await page.locator("#pill-text").textContent()) === "Let it write fake.txt?" && (await page.locator("#pill").getAttribute("data-tone")) === "needs", "and the pill behind it asks the same, as it fits");
  await d.fits("peek");
  await d.shot("peek-approval", false);
  await page.waitForTimeout(6000);
  check((await page.locator("#peek").isVisible()) && (await d.lastCall()).state === "peek", "six seconds later the peek is still there: it stays until answered or opened");
  check((await resting(page, 1000)).animations === 0, "and nothing on it moves: it waits without pulsing");

  // ---- hovering opens the list, where the one that waits is answered ----
  const hoveredAt = Date.now();
  await d.hover();
  await page.locator("#panel").waitFor();
  await d.settle("open");
  const openCall = await d.lastCall();
  check(openCall.state === "open" && openCall.at - hoveredAt >= 80, `hovering opens, after a moment's rest on the island (${openCall.at - hoveredAt} ms; the wait is 80)`);
  check((await page.locator("#panel").getAttribute("data-view")) === "list" && (await page.locator("#session").isHidden()), "the list comes first");
  check((await titles(page)).join("|") === [needs, prompt].join("|"), "what waits is first, then what is new, and nothing else (D0100)");
  check((await d.text(".entry-time")).join(",") === "now,now", "each with a short relative time");
  check((await page.locator("#sunk").textContent()) === "3 earlier sessions" && (await page.locator("#list .calm").count()) === 0, "the ones seen before are one line under them, and the water isn't there while something waits");
  check((await page.locator(".session-row").first().getAttribute("aria-description")) === "work · Claude Code" && (await page.locator(".session-row").first().getAttribute("href")) === `/?session=${waiting.id}`, "a row says its workspace and agent to who asks, and is a link to the chat on it");
  const ask = page.locator(".session-item .ask");
  check((await ask.count()) === 1 && (await ask.locator(".ask-words").textContent()) === "Let it write fake.txt?" && (await ask.locator(".ask-full").textContent()) === `${runner.dir}/work/fake.txt` && (await ask.locator(".ask-why").textContent()) === "the fake agent asks before it writes",
    "the one that waits asks in its row: the question, why, and the whole path, without a press");
  check((await ask.locator(".ask-actions button").allTextContents()).join(",") === "Allow,Deny", "with Allow and Deny beside it");
  const colours = await page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--sand)";
    document.body.append(probe);
    const sand = getComputedStyle(probe).color;
    probe.remove();
    return [sand, getComputedStyle(document.querySelector(".session-item .ask-words")!).color];
  });
  check(colours[0] === colours[1], "in sand");
  check((await page.locator(".panel-head a", { hasText: "New task" }).getAttribute("href")) === "/prompt" && (await page.locator(".panel-head a").getAttribute("target")) === "_blank", "'New task' is a new window on /prompt");
  const opened = await d.fits("open");
  const panelHeight = await page.locator("#panel").evaluate((el: Element) => el.getBoundingClientRect().height);
  check(opened.height <= DOCK_SIZES.open.height && Math.abs(opened.height - panelHeight) <= 1, `the island is as tall as its content: ${opened.height}px (at most ${DOCK_SIZES.open.height})`);
  await d.shot("open-list");

  // ---- "…", the guide and the tooltips ----
  {
    const heads = await page.locator(".panel-head > :not([hidden])").evaluateAll((els: Element[]) => els.map((el) => el.id || el.className));
    check(heads.join(",") === "more,button quiet small new-task,expand", `along the top: "…", New task and the chat (${heads.join(", ")})`);
    await page.locator("#more").click();
    check((await d.text(".menu:not([hidden]) .menu-item")).join(",") === "Find a session,Keys,Settings" && (await page.locator("#more").getAttribute("aria-expanded")) === "true", "\"…\" on the list: Find a session, Keyboard shortcuts, Settings");
    await d.shot("open-more");
    await page.locator("#more").click();
    check((await page.locator(".menu:not([hidden])").count()) === 0, "a second press on '…' puts its menu away");
    await putShell({ hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", chatHotkey: "Control+Alt+K", dock: true, startOnLogin: false });
    await page.waitForFunction(() => document.getElementById("expand")?.title === "Open in the chat (⌃⌥K)" || document.getElementById("expand")?.dataset.tip === "Open in the chat (⌃⌥K)");
    check(true, "a new chat hotkey saved in Settings reaches the dock's tooltips at once: Open in the chat (⌃⌥K)");
    await page.locator("#more").click();
    await page.locator(".menu-item", { hasText: "Keys" }).click();
    await page.locator(".sheet:not([hidden])").waitFor();
    check((await d.text(".sheet .guide-title")).join(",") === "Anywhere,In the notch,Chat,New task and snip,Slash commands", "Keys opens the guide");
    const caps = async (key: string) => (await page.locator(`.sheet .guide-row[data-key="${key}"] .combo`).first().locator("kbd").allTextContents()).join("");
    check((await caps("chatHotkey")) === "⌃⌥K" && (await caps("dock.switch")) === "⌘K" && (await caps("dock.next")) === "⌃Tab", "it lists the recorded global keys and the dock's");
    await d.settle("open");
    await d.fits("open");
    await d.shot("open-shortcuts");
    await page.keyboard.press("Escape");
    check((await page.locator(".sheet:not([hidden])").count()) === 0 && (await d.lastCall()).state === "open", "Esc puts the guide away, and only the guide");
    await page.locator("#back, .session-row").first().focus().catch(() => {});
    await page.locator(".session-row").first().focus();
    await page.keyboard.press("Shift+Slash");
    check((await page.locator(".sheet:not([hidden])").count()) === 1 && (await page.locator("#panel").getAttribute("data-view")) === "list", "? opens it from the list, and types nothing");
    await page.keyboard.press("Escape");
    await page.locator("#expand").hover();
    await page.locator(".tip:not([hidden])").waitFor({ timeout: 2000 });
    const tipBox = await page.locator("#tip").boundingBox();
    const island = await page.locator("#panel").boundingBox();
    check((await page.locator("#tip").textContent()) === "Open in the chat (⌃⌥K)" && tipBox.x >= island.x && tipBox.x + tipBox.width <= island.x + island.width && tipBox.y + tipBox.height <= island.y + island.height, "the chat's button has its tooltip, inside the island");
  }

  // ---- one step in: the sheet that asks, its "…", the chat, and back ----
  {
    await openRow(page, needs);
    await page.locator("#session").waitFor();
    check((await page.locator("#title").textContent()) === needs && /^work·Claude Code·waiting for you/i.test((await page.locator("#meta").textContent()) as string), "a press on a row is its sheet: the title and one quiet line");
    check((await page.locator("#ask .ask").count()) === 1 && (await page.locator(".session-item .ask").count()) === 0, "the question is there too: the same one, moved, not a second");
    check((await page.locator("#reply-text").isEnabled()) && (await page.locator("#reply-text").getAttribute("placeholder")) === "Tell Claude something for after this" && (await page.evaluate(() => document.activeElement?.id)) === "reply-text", "the one answer field under it takes words for after this, and has the keyboard");
    check((await page.locator("#stop").textContent()) === "Stop" && (await page.locator("#stop").isVisible()), "with Stop, while the turn is not over");
    await d.settle("open");
    await d.fits("open");
    await d.shot("sheet-approval");
    await page.keyboard.press("Shift+Slash");
    check((await page.locator(".sheet:not([hidden])").count()) === 0 && (await page.locator("#reply-text").inputValue()) === "?", "in the answer field ? is a question mark");
    await page.locator("#reply-text").fill("");
    await page.locator("#more").click();
    const items = (await d.text(".menu:not([hidden]) .menu-item")) as string[];
    check(items[0] === "Open in chat" && items.slice(-5).join(",") === "Rename,Pin,Archive,Keys,Settings", `"…" on a sheet is what may be done with its session: ${items.join(", ")}`);
    const pagesBefore = d.context.pages().length;
    await page.locator(".menu-item", { hasText: "Open in chat" }).click();
    await d.settle("chat");
    check((await d.lastCall()).state === "chat" && d.context.pages().length === pagesBefore, "'Open in chat' grows the island into the chat, and the shell is told 'chat': no new window (D0042)");
    const inChat = page.frameLocator("#chat-frame");
    await inChat.locator("#title", { hasText: needs }).waitFor();
    await inChat.locator(".ask button", { hasText: "Allow" }).waitFor();
    check(true, "the chat shows the same session, with its approval waiting to be answered there");
    check((await page.locator(".menu:not([hidden])").count()) === 0 && (await page.locator("#more").getAttribute("aria-expanded")) === "false", "and the menu is gone");
    // Esc in the chat steps back down to the small dock, on the same session.
    await page.keyboard.press("Escape");
    await d.settle("open");
    check((await page.locator("#session").isVisible()) && (await page.locator("#title").textContent()) === needs, "Esc in the chat steps back down to that session's sheet");
    await d.hover();
    await page.keyboard.press("Escape");
    check((await page.locator("#list").isVisible()) && (await d.lastCall()).state === "open" && (await page.evaluate(() => document.activeElement?.textContent?.includes("this one needs approval"))), "Esc steps back to the list, the keyboard on the row it came from");
    check((await page.locator(".session-item .ask").count()) === 1, "and the question is back in its row");
    await openRow(page, needs);
    await page.locator("#back").click();
    check(await page.locator("#list").isVisible(), "so does the arrow beside the title");
  }

  // ---- leaving closes; unanswered, the pill says so ----
  const leftAt = Date.now();
  await d.leave();
  await page.locator("#pill").waitFor();
  await d.settle("idle");
  const closedCall = await d.lastCall();
  check(closedCall.state === "idle" && closedCall.at - leftAt >= 380, `the pointer leaves and the dock closes, not sooner than 400 ms after (${closedCall.at - leftAt} ms)`);
  check((await page.locator("#pill-text").evaluate((e: HTMLElement) => e.scrollWidth <= e.clientWidth && e.textContent === "Let it write fake.txt?")) && (await page.locator("#pill .state-mark").getAttribute("data-mark")) === "ask", "opened but not answered: no peek again, and the pill has the sand ring");
  check((await page.locator("#pill-text").evaluate((el: Element) => getComputedStyle(el).color)) === "rgb(200, 162, 127)", "in the dark sand, on the notch's black");
  await d.fits("idle");
  await d.shot("idle-needs-you", false);
  {
    const still = await resting(page);
    check(still.animations === 0 && still.intervals === 0 && still.frames === 0 && still.timeouts.length === 0, `waiting for the person, closed, nothing runs either (${JSON.stringify(still)})`);
  }

  // ---- Allow from the list, without opening anything ----
  await d.hover();
  await page.locator("#panel").waitFor();
  await d.settle("open");
  await page.locator(".session-row").first().focus();
  await page.keyboard.press("Tab");
  check(await page.evaluate(() => document.activeElement?.closest(".session-item > .ask") !== null), "Tab goes from the row into its question");
  const decided = page.waitForRequest((r: Any) => r.url().includes(`/approvals/`) && r.method() === "POST");
  await ask.locator("button", { hasText: "Allow" }).click();
  check((await decided).postDataJSON().decision === "allow", "Allow in the list answers it");
  await ask.waitFor({ state: "detached" });
  await page.locator(".session-item", { hasText: "The tool call was allowed" }).waitFor();
  check((await page.locator(".session-item .state-mark").first().getAttribute("data-mark")) === "done", "the question goes, the turn goes on, and its row ends with a sea dot and what came of it");
  check((await d.lastCall()).state === "open" && (await page.locator("#peek").isHidden()) && (await page.locator("#pill-text").textContent()) === "", "no peek while the dock is open, and nothing left on the pill");
  await d.settle("open");
  await d.shot("open-allowed");

  // ---- the sheet of a finished session, and continuing it ----
  const box = page.locator("#reply-text");
  await openRow(page, needs);
  await page.locator(".outcome", { hasText: "The tool call was allowed." }).waitFor();
  check((await page.locator("#back").isVisible()) && (await page.locator("#stop").isHidden()) && (await page.locator("#ask").isHidden()), "the sheet of a finished one: what came of it, no Stop, nothing asked");
  check((await d.text(".fold-link")).join(",") === "The one step", "its steps are behind one quiet link");
  await page.locator(".fold-link").click();
  check((await d.text(".tool-row .tool-name"))[0] === "Write" && (await d.text(".tool-row .tool-line"))[0] === "fake.txt" && (await page.locator(".fold-link").getAttribute("aria-expanded")) === "true", "which shows each on a line");
  check((await d.text(".sheet-part[data-part=steps] .tool-row .tool-name")).join(",") === "Write,Allowed", "with what the person allowed");
  check((await box.getAttribute("placeholder")) === "Tell Claude something" && (await page.locator("#reply-hint").isHidden()), "the field says what it is for");
  await box.click();
  await box.fill("first line");
  await box.press("Shift+Enter");
  check((await box.inputValue()) === "first line\n", "Shift+Enter is a new line and sends nothing");
  const reply = "and what then?";
  await box.fill(reply);
  await box.press("Enter");
  await page.locator(".asked", { hasText: reply }).waitFor();
  check(true, "Enter sends it: the sheet is the new turn's, what was asked on top");
  await page.locator(".working").waitFor();
  check(!(await box.isDisabled()) && (await box.getAttribute("placeholder")) === "Tell Claude something for after this", "while it works, the living mark says so and the field takes words for after it");
  await box.fill("queued while it works");
  await box.press("Enter");
  await page.locator(".queued").waitFor();
  check((await page.locator(".queued-text").textContent()) === "queued while it works", "what is sent then waits in a row over the field");
  await d.settle("open");
  await d.fits("open");
  await d.shot("sheet-queued");
  await page.locator(".queued-remove").click();
  await page.locator(".queued").waitFor({ state: "detached" });
  await page.locator(".outcome", { hasText: `You said: ${reply}` }).waitFor();
  await page.locator(".working").waitFor({ state: "detached" });
  await page.locator("#reply-text:not([disabled])").waitFor();
  check((await box.inputValue()) === "" && (await page.evaluate(() => document.activeElement?.id)) === "reply-text", "then the field is empty, on, and has the focus");
  check((await page.locator(".outcome").count()) === 1 && (await d.text(".fold-link")).join(",") === "1 earlier turn", "one outcome is on the sheet, the turn before it behind a link");
  await page.locator(".fold-link").click();
  check((await page.locator(".earlier-turn").count()) === 1 && ((await page.locator(".earlier-turn").textContent()) as string).includes("The tool call was allowed."), "which opens it");
  await d.settle("open");
  await d.fits("open");
  await d.shot("sheet-replied");

  // ---- an agent's questions: answered in the dock and handed back (D0039) ----
  {
    await box.fill("now ask me something");
    await box.press("Enter");
    const q = page.locator(".ask-questions");
    await q.locator(".questions").waitFor();
    check((await q.locator(".ask-actions button").allTextContents()).join(",") === "Back,Next,Skip all", "an agent's questions come one at a time: Next, and Skip all");
    const send = q.locator("button.primary");
    check((await send.isDisabled()) && (await q.locator(".question:visible").count()) === 1, "one is shown, and Next is off until it is answered");
    await q.locator(".option", { hasText: "Green" }).click();
    await q.locator(".question-at", { hasText: "2 of 2" }).waitFor();
    check((await send.textContent()) === "Answer" && (await send.isDisabled()), "a click on an option goes on to the next; the last one has Answer, off until it is answered");
    await page.keyboard.press("Escape");
    await page.locator("#list").waitFor();
    check((await page.locator(".session-item .ask-questions").count()) === 1 && (await page.locator(".ask-questions input:checked").count()) === 1 && (await send.isDisabled()), "in the list they are the same form, with what was picked so far");
    await q.locator(".option", { hasText: "Chat" }).click();
    await q.locator(".option", { hasText: "Dock" }).click();
    check(!(await send.isDisabled()), "with both answered, Answer is on");
    await d.settle("open");
    await d.fits("open");
    await d.shot("open-question");
    await page.waitForTimeout(700);
    await send.click();
    await page.locator(".session-item", { hasText: "You answered: Which colour should the button be? Green; Which pages should get it? Chat, Dock" }).waitFor();
    check((await q.count()) === 0, "and the agent got the answers");
  }

  // ---- Stop, and a row's menu (Rename, Pin, Archive) ----
  {
    const slowTitle = "count slowly in the dock";
    const slow = await runner.startSession(slowTitle);
    const slowRow = page.locator(".session-row", { hasText: slowTitle });
    await slowRow.waitFor();
    check((await page.locator(".session-item[data-active] .entry-title").textContent()) === slowTitle, "a task just started is the list's active row at once");
    await page.keyboard.press("Enter");
    await page.locator("#stop").waitFor();
    check((await page.locator("#title").textContent()) === slowTitle, "Enter opens it");
    await page.locator(".outcome", { hasText: "3" }).waitFor();
    check(await page.locator(".working").isVisible(), "its answer comes in under the living mark");
    await d.settle("open");
    await d.fits("open");
    await d.shot("sheet-running");
    await page.locator("#stop").click();
    await page.locator("#stop").waitFor({ state: "hidden" });
    await page.waitForFunction(() => /stopped/i.test(document.getElementById("meta")!.textContent ?? ""));
    check((await page.locator(".working").count()) === 0 || (await page.locator(".working.leaving").count()) === 1, "Stop ends the turn: the sheet says it was stopped");
    await page.keyboard.press("Escape");
    check(((await slowRow.textContent()) as string).includes("You stopped it"), "and so does its row");
    await slowRow.click({ button: "right" });
    check((await d.text(".menu:not([hidden]) .menu-item")).join(",") === "Rename,Pin,Archive", "right-click on a row: Rename, Pin, Archive");
    await d.settle("open");
    await d.fits("open");
    await d.shot("open-menu");
    await page.locator(".menu-item", { hasText: "Pin" }).click();
    await page.locator(".session-item", { hasText: slowTitle }).locator(".row-pin:not([hidden])").waitFor();
    check((await titles(page)).at(-1) === slowTitle, "Pin keeps it afloat, under what is new, and says so (D0100)");
    await slowRow.click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Rename" }).click();
    const input = page.locator(".session-row input.rename");
    check((await input.inputValue()) === slowTitle, "Rename edits the title in its row");
    await d.leave();
    await page.waitForTimeout(900);
    check((await d.lastCall()).state === "open", "and the dock stays open while it is edited, the pointer away");
    await d.hover();
    await input.fill("renamed in the dock");
    await input.press("Enter");
    const renamed = page.locator(".session-row", { hasText: "renamed in the dock" });
    await renamed.waitFor();
    const all = async (q = "") => ((await (await runner.get(`/api/sessions${q}`)).json()) as { sessions: { id: string; title: string }[] }).sessions;
    check((await all()).some((x) => x.id === slow.id && x.title === "renamed in the dock") && (await page.locator("#panel").getAttribute("data-view")) === "list", "Enter saves it in the runner, and opens nothing");
    await renamed.click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Unpin" }).click();
    await page.locator(".row-pin:not([hidden])").waitFor({ state: "detached" });
    await renamed.click();
    await page.locator("#more").click();
    await page.locator(".menu-item", { hasText: "Rename" }).click();
    await page.locator("#title input.rename, .lead input.rename").fill("renamed on its sheet");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("title")?.textContent === "renamed on its sheet");
    check(true, "Rename on a sheet edits its title where it stands");
    await page.locator("#more").click();
    await page.locator(".menu-item", { hasText: "Archive" }).click();
    await page.locator("#list").waitFor();
    check((await all("?archived=1")).some((x) => x.id === slow.id) && !(await titles(page)).includes("renamed on its sheet"), "Archive takes it away and steps back to the list");
    check((await d.lastCall()).state === "open", "and the dock stayed open throughout");
  }

  // ---- what keeps it open ----
  await openRow(page, needs);
  await box.click();
  await d.leave();
  await page.waitForTimeout(900);
  check((await page.locator("#panel").isVisible()) && (await d.lastCall()).state === "open", "the pointer away, the dock stays open while the answer field has the person's focus");
  await box.fill("half a reply");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.waitForTimeout(900);
  check((await page.locator("#panel").isVisible()) && (await d.lastCall()).state === "open", "and, the focus gone, while it has text in it");
  await d.hover();
  await box.fill("");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.waitForTimeout(900);
  check(await page.locator("#panel").isVisible(), "cleared, it stays open while the pointer is on it");
  await d.leave();
  await page.locator("#pill").waitFor();
  await d.settle("idle");
  check(true, "and closes once the field is cleared and the pointer leaves");
  await d.hover();
  await page.locator("#panel").waitFor();
  await d.settle("open");
  check((await page.locator("#title").textContent()) === needs && (await page.locator("#session").isVisible()), "opened again within a minute, it is on the sheet it was left on");
  await page.keyboard.press("Escape");
  check((await page.locator("#list").isVisible()) && (await d.lastCall()).state === "open", "Esc is a step back first");

  // ---- the pointer held down, Esc, and a pointer that only passes ----
  await page.mouse.move(d.middle, 12);
  await page.mouse.down();
  await d.leave();
  await page.waitForTimeout(900);
  check(await page.locator("#panel").isVisible(), "it stays open while the pointer is held down, even outside");
  await page.mouse.up();
  await page.locator("#pill").waitFor();
  await d.settle("idle");
  check(true, "and closes when it is let go there");
  await d.hover();
  await page.locator("#panel").waitFor();
  await d.settle("open");
  check(await page.locator("#list").isVisible(), "closed on the list, it opens on the list");
  await page.keyboard.press("Escape");
  await page.locator("#pill").waitFor();
  await d.settle("idle");
  check(true, "Esc closes it from the list, with the pointer still on it");
  await page.mouse.move(d.middle + 3, 9);
  await page.waitForTimeout(400);
  check((await page.locator("#pill").isVisible()) && (await d.lastCall()).state === "idle", "and it stays closed while the pointer has not left the island");
  await d.leave();
  const before = (await d.calls()).length;
  await d.hover();
  await page.waitForTimeout(30);
  await d.leave();
  await page.waitForTimeout(500);
  check((await d.calls()).length === before && (await page.locator("#pill").isVisible()), "a pointer that only brushes past opens nothing");
  await page.mouse.move(d.middle + DOCK_SIZES.idle.width / 2 - 4, 10);
  await page.locator("#panel").waitFor();
  await d.settle("open");
  check(true, "resting anywhere in the idle rectangle opens it, also beside the sliver");
  await d.leave();
  await page.locator("#pill").waitFor();
  await d.settle("idle");

  // ---- the motion: the frames of an open and a close ----
  const opening = await recorded(d, "open", d.hover);
  const closing = await recorded(d, "idle", d.leave);
  const heights = opening.map((f) => f.height);
  const final = heights.at(-1)!;
  check(opening.length > 15 && worst(opening) < FRAME_LIMIT_MS, `opening: ${opening.length} frames, the worst ${worst(opening).toFixed(1)} ms (under ${FRAME_LIMIT_MS})`);
  check(closing.length > 15 && worst(closing) < FRAME_LIMIT_MS, `closing: ${closing.length} frames, the worst ${worst(closing).toFixed(1)} ms (under ${FRAME_LIMIT_MS})`);
  const between = heights.filter((h) => h > DOCK_SIZES.idle.height + 1 && h < final - 1).length;
  check(between >= 5, `the island grows through ${between} frames between the pill and its full height: one shape, not a jump`);
  check(Math.max(...heights) <= Math.min(final * 1.04, DOCK_WINDOW.height) + 0.5 && final <= DOCK_SIZES.open.height + 0.5, `opening, it springs to its size (${final}px) and at most a little past it (the most ${Math.max(...heights)}px), within the window`);
  check(opening.every((f) => f.hung) && closing.every((f) => f.hung), `the top edge stays on the screen's edge in all ${opening.length + closing.length} frames of the open and the close`);
  const closingHeights = closing.map((f) => f.height);
  check(closingHeights.every((h, i) => i === 0 || h <= closingHeights[i - 1]! + 0.5 || h <= DOCK_SIZES.idle.height) && closingHeights.at(-1)! <= DOCK_SIZES.idle.height, "closing, it gathers back on the soft spring: it only shrinks");
  const reach = (frames: Frame[], from: number, to: number) => {
    const moving = frames.findIndex((f) => Math.abs(f.height - from) > 1);
    const there = frames.findIndex((f, i) => i >= moving && (to > from ? f.height >= to - 1 : f.height <= to + 1));
    return frames.slice(moving, there + 1).reduce((sum, f) => sum + f.ms, 0);
  };
  const [openMs, closeMs] = [reach(opening, DOCK_SIZES.idle.height, final), reach(closing, final, closingHeights.at(-1)!)];
  check(openMs >= 50 && openMs <= 520 && closeMs >= 100 && closeMs <= 400, `the shape reaches its height in ${Math.round(openMs)} ms opening and ${Math.round(closeMs)} ms closing: neither slow`);
  // One step in: the shape follows its content on the soft spring, without the drop's overshoot.
  await d.hover();
  await d.settle("open");
  await page.waitForTimeout(600);
  const stepping = await recorded(d, "open", () => openRow(page, "Markdown sample"));
  const steppedTo = stepping.at(-1)!.height;
  check(Math.max(...stepping.map((f) => f.height)) <= Math.max(stepping[0]!.height, steppedTo) * 1.01 + 0.5 && stepping.every((f) => f.hung), `stepping into a sheet, the island goes from ${stepping[0]!.height}px to ${steppedTo}px without bouncing (worst frame ${worst(stepping).toFixed(1)} ms)`);

  // ---- every markdown construct ----
  await page.locator(".outcome.md", { hasText: "SPRING MEETUP" }).waitFor();
  const mdWrong = (await page.evaluate(markdownProblems, [MARKDOWN_EXPECTED])) as string[];
  check(mdWrong.length === 0, `every markdown construct is drawn on a sheet, links only to http(s) and mailto, nothing wider than it (${mdWrong.join("; ") || "all there"})`);
  check((await page.evaluate(() => (window as Any).__xss)) === undefined && (await page.evaluate(() => document.getElementById("scroller")!.scrollTop)) === 0, "nothing in it ran, and it starts at its top");
  await d.markdownShots();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await d.settle("idle");
  await d.leave();

  // ---- a session that doesn't finish ----
  const peeking = await recorded(d, "peek", async () => {
    await runner.startSession("please fail");
    await page.locator("#peek-strong", { hasText: "please fail" }).waitFor();
  });
  {
    const widths = peeking.map((f) => f.width);
    const most = Math.max(...widths);
    check(worst(peeking) < FRAME_LIMIT_MS && peeking.every((f) => f.hung), `peeking: the worst of ${peeking.length} frames ${worst(peeking).toFixed(1)} ms, the top edge on the screen's edge in every one`);
    check(most <= DOCK_SIZES.peek.width * 1.04 && Math.abs(widths.at(-1)! - DOCK_SIZES.peek.width) <= 1, `the peek drops in, at most a little past its width (the most ${most}px) and settles`);
  }
  check((await page.locator("#peek-rest").textContent()) === "Didn’t finish: the fake agent failed" && (await page.locator("#peek > .state-mark").getAttribute("data-mark")) === "fail", "one that doesn't finish peeks and says why");
  await d.shot("peek-error", false);
  await page.locator("#pill").waitFor({ timeout: 8000 });
  await d.settle("idle");
  check((await page.locator("#pill-text").textContent()) === "Didn’t finish" && (await page.locator("#pill .state-mark").getAttribute("data-mark")) === "fail", "the pill then says it, until the person has looked");
  await d.fits("idle");
  await d.shot("idle-failed", false);
  await d.hover();
  await page.locator("#panel").waitFor();
  await d.settle("open");
  check((await page.locator(".session-item[data-active] .entry-title").textContent()) === "please fail" && ((await page.locator(".session-item[data-active] .entry-line").textContent()) as string) === "Didn’t finish: the fake agent failed", "opened after a peek, its row is the active one, with why");
  await page.keyboard.press("Enter");
  await page.locator(".didnt", { hasText: "Didn’t finish: the fake agent failed" }).waitFor();
  check(await page.locator("#reply-text").isEnabled(), "its sheet says why in full, and can be answered");
  await d.settle("open");
  await d.shot("sheet-failed");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await d.settle("idle");
  check((await page.locator("#pill").getAttribute("data-tone")) === "none", "looked at, the pill is quiet again");
  await d.leave();

  // ---- untrusted text ----
  await d.hover();
  await d.settle("open");
  await openRow(page, "<img");
  await page.locator(".outcome", { hasText: "Markup stays text" }).waitFor();
  check((await page.locator("#title").textContent()) === HOSTILE, "a title of markup is its text");
  for (const link of await page.locator(".fold-link").all()) await link.click();
  check((await page.locator("#panel img, #panel script").count()) === 0 && (await page.evaluate(() => (window as Any).__xss)) === undefined, "markup in a title, a prompt, an answer, a tool call and an approval made no element and ran nothing");
  check((await page.locator(".asked").textContent()) === `${HOSTILE}\nsecond line` && (await d.text(".outcome p"))[0] === `Markup stays text: ${HOSTILE}`, "what was asked and what came of it are shown as text");
  check(((await page.locator(".sheet-part[data-part=asked]").textContent()) as string).includes("clip-1.png"), "a picture the runner does not keep is shown as its path");
  check((await d.text(".tool-row .tool-line"))[0] === `/tmp/${HOSTILE}.txt` && (await d.text(".tool-row .tool-mark"))[0] === "didn’t work", "a tool call that didn't work is marked on its line");
  check((await d.text(".outcome p code"))[0] === "bun test" && (await d.text(".outcome pre.code-block"))[0] === `const html = '${HOSTILE}';`, "inline code and a code block are rendered");
  check(((await page.locator("#meta").getAttribute("title")) ?? (await page.locator("#meta").getAttribute("data-tip")))?.startsWith("Done · 4s · $0.03"), "how long it took and what it cost is on the quiet line's tooltip");
  await d.settle("open");
  await d.fits("open");
  await d.shot("sheet-hostile");
  await page.keyboard.press("Escape");

  // ---- nothing scrolls sideways: a title and an answer wider than the panel ----
  const sideways = async () => (await page.evaluate(() => {
    const why: string[] = [];
    for (const el of document.querySelectorAll("#panel *")) {
      const x = getComputedStyle(el).overflowX;
      if ((x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1) why.push(`<${el.tagName.toLowerCase()} class="${el.className}"> scrolls sideways`);
    }
    for (const el of document.querySelectorAll(".session-item .entry-title")) if (el.getBoundingClientRect().height > 24) why.push("a row's title is more than one line");
    return why;
  })) as string[];
  const inList = await sideways();
  await openRow(page, "very-long-path-segment");
  await page.locator(".outcome", { hasText: "is one word" }).waitFor();
  const inSheet = await sideways();
  check(inList.length + inSheet.length === 0, `a title and a URL wider than the panel: neither the list nor the sheet scrolls sideways (${[...inList, ...inSheet].join("; ") || "none does"})`);
  check(await page.locator("#title").evaluate((el: Element) => el.getBoundingClientRect().height <= 44), "on its sheet a very long title is two lines at most");
  await d.settle("open");
  await d.fits("open");
  await d.shot("sheet-long-url");
  await page.keyboard.press("Escape");

  // ---- the find and the workspace filter ----
  const workspace = page.locator("#workspace");
  check(await page.locator("#sessions-top").isHidden(), "the find and the workspaces are out of the way until asked for");
  await page.locator("#more").click();
  await page.locator(".menu-item", { hasText: "Find a session" }).click();
  check((await page.evaluate(() => document.activeElement?.id)) === "find" && (await d.text("#workspace option")).join(",") === "All workspaces,gone,work", "Find a session opens them, the keyboard in the field: All workspaces, then each with sessions");
  const allTitles = await titles(page);
  const workTitles = allTitles.filter((t) => t !== LONG_TITLE).join("|");
  /** All that is listed, the sunk ones too, in the find's order. */
  const everyTitle = async () => {
    await unfold(page);
    return allTitles.filter(((shown) => (t) => shown.includes(t))(await titles(page))).join("|");
  };
  await workspace.selectOption("work");
  await page.locator(".session-row", { hasText: "very-long-path-segment" }).waitFor({ state: "detached" });
  check((await titles(page)).join("|") === workTitles, "choosing 'work' lists only its sessions");
  await d.settle("open");
  await d.fits("open");
  await d.shot("open-workspace");
  await page.keyboard.press("Escape");
  check((await page.locator("#find").isHidden()) && (await workspace.isVisible()), "with the find put away, the filter stays in sight while it is on");
  await page.reload();
  await page.locator("#pill").waitFor();
  await d.settle("idle");
  await d.leave();
  await d.hover();
  await page.locator("#panel").waitFor();
  await d.settle("open");
  check((await workspace.inputValue()) === "work" && (await everyTitle()) === workTitles, "the choice is remembered over a reload");
  await workspace.selectOption("");
  await page.locator(".session-row", { hasText: "very-long-path-segment" }).waitFor();
  check((await everyTitle()) === allTitles.join("|") && (await page.evaluate(() => localStorage.getItem("cleat.dock.workspace"))) === null && (await workspace.isHidden()), "All workspaces lists them all again, and the filter goes");

  // ---- the agent ----
  const codexTitle = "answer this on codex in the dock";
  await runner.post("/api/sessions", { workspace: "work", prompt: codexTitle, agent: "codex" });
  await openRow(page, codexTitle);
  await page.locator(".outcome", { hasText: `You said: ${codexTitle}` }).waitFor();
  check(((await page.locator("#meta").textContent()) as string).startsWith("work·Codex·") && (await page.locator("#reply-text").getAttribute("placeholder")) === "Tell Codex something", "a Codex session's sheet says so, and its field speaks to Codex");
  await page.keyboard.press("Escape");
  check((await page.locator(".session-row", { hasText: codexTitle }).getAttribute("aria-description")) === "work · Codex", "and its row to who asks");

  // ---- two wait: the list says each question, and each is answered on its sheet ----
  {
    const [one, two] = ["first one needs approval", "second one needs approval"];
    // The first is drawn with its buttons before the second waits too, and the pointer isn't on them: then they go.
    await d.hover();
    await runner.startSession(one);
    await page.locator("#sessions .ask").waitFor();
    await runner.startSession(two);
    await page.waitForFunction(() => document.querySelectorAll('.session-item .state-mark[data-mark="ask"]').length === 2);
    await page.waitForFunction(() => document.querySelectorAll(".session-item .ask").length === 0);
    check((await page.locator('.entry-line[data-tone="sand"]').allTextContents()).join("|") === "Let it write fake.txt?|Let it write fake.txt?", "two wait: each row has its question in sand, and no buttons to mix up");
    await d.settle("open");
    await d.shot("open-two-wait");
    await openRow(page, two);
    await page.locator("#others").waitFor();
    check((await page.locator("#others").textContent()) === `${one} asks: Let it write fake.txt?`, "on the sheet of one, one line at its foot says the other asks");
    await d.settle("open");
    await d.fits("open");
    await d.shot("sheet-others");
    await page.locator("#ask button", { hasText: "Deny" }).click();
    await page.locator(".outcome", { hasText: "The tool call was denied." }).waitFor();
    await page.locator("#others").click();
    await page.waitForFunction((t: string) => document.getElementById("title")?.textContent === t, one);
    check(await page.locator("#others").isHidden(), "a press on it is the other's sheet");
    await page.locator("#ask button", { hasText: "Deny" }).click();
    await page.locator(".outcome", { hasText: "The tool call was denied." }).waitFor();
    // A peek of one of two opens on its sheet, where it is answered.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await d.settle("idle");
    await d.leave();
  }

  // ---- the connection goes and comes back ----
  {
    await d.hover();
    await d.settle("open");
    const listed = await titles(page);
    await page.route("**/api/**", (r: Any) => r.abort());
    await page.evaluate(() => (window as Any).__cut(true));
    await page.locator("#note", { hasText: "Reconnecting…" }).waitFor();
    check((await titles(page)).join("|") === listed.join("|"), "the runner away: the list stays, and one quiet line says Reconnecting…");
    await d.settle("open");
    await d.fits("open");
    await d.shot("open-reconnecting");
    await page.unroute("**/api/**");
    await page.evaluate(() => (window as Any).__cut(false));
    await page.locator("#note").waitFor({ state: "hidden", timeout: 20000 });
    check((await titles(page)).join("|") === listed.join("|"), "back again, the line goes and the list is as it was");
    for (let i = pageErrors.length - 1; i >= 0; i--) if (/ERR_FAILED|WebSocket/.test(pageErrors[i]!)) pageErrors.splice(i, 1);
  }

  await d.leave();
  await page.locator("#pill").waitFor();
  await d.settle("idle");
  check((await d.calls()).every((c, i, all) => i === 0 || c.state !== all[i - 1]!.state), "the shell was told each change of state once, as it happened");
  {
    const still = await resting(page);
    check(still.animations === 0 && still.intervals === 0 && still.frames === 0 && still.timeouts.length === 0, `after all of that, closed, nothing is left running (${JSON.stringify(still)})`);
  }
  await d.context.close();

  // ================= dark: the same island in every scheme and theme =================
  const k = await dock("dark");
  await k.page.goto(`${runner.url}/dock`);
  await k.page.locator("#pill").waitFor();
  await k.page.evaluate(() => document.fonts.ready);
  const darkPrompt = "A second look, in the dark";
  await runner.startSession(darkPrompt);
  await k.page.locator('#pill[data-tone="running"]').waitFor();
  await k.settle("idle");
  await k.fits("idle");
  await k.shot("idle-running", false);
  await k.page.locator("#peek-strong", { hasText: darkPrompt }).waitFor();
  await k.settle("peek");
  await k.fits("peek");
  await k.shot("peek-finished", false);
  await k.hover();
  await k.page.locator("#panel").waitFor();
  await k.settle("open");
  check((await k.page.locator("#session").isVisible()) && (await k.page.locator("#title").textContent()) === darkPrompt, "dark: opened on a result's peek, it is that result's sheet");
  await k.page.locator(".outcome").waitFor();
  await k.settle("open");
  await k.fits("open");
  await k.shot("sheet");
  await k.page.keyboard.press("Escape");
  await k.settle("open");
  check((await k.page.locator(".session-item", { hasText: darkPrompt }).locator(".state-mark").getAttribute("data-mark")) === "none", "and, seen, its row has no sea dot");
  await k.shot("open-list");
  // The notch is black in every theme; open, all of it is the theme's sheet, its top too (D0099).
  const ground = (p: Any) => p.evaluate(() => {
    const of = (s: string, pseudo?: string) => getComputedStyle(document.querySelector(s)!, pseudo);
    return { notch: of(".surface").backgroundColor, strip: of(".panel-head").color, pill: of("#pill").color, sheet: of(".surface", "::before").backgroundColor, text: of("#list").color };
  }) as Promise<Record<string, string>>;
  const DARK = { notch: "rgb(0, 0, 0)", strip: "rgb(217, 222, 224)", pill: "rgb(217, 222, 224)", sheet: "rgb(21, 24, 26)", text: "rgb(217, 222, 224)" };
  const LIGHT = { ...DARK, strip: "rgb(18, 21, 23)", sheet: "rgb(250, 249, 247)", text: "rgb(18, 21, 23)" };
  const isGround = async (want: object, what: string) => {
    const got = await ground(k.page);
    check(JSON.stringify(got) === JSON.stringify(want), `${what} (${JSON.stringify(got)})`);
  };
  await isGround(DARK, "dark: the sheet is the dark one");
  await k.page.emulateMedia({ colorScheme: "light" });
  await isGround(LIGHT, "a light desktop: the notch stays black, the sheet and its top line are light");
  for (const [forced, want] of [["dark", DARK], ["light", LIGHT], ["system", LIGHT]] as const) {
    await k.page.evaluate((t: string) => (window as Any).cleatTheme.apply(t), forced);
    await isGround(want, `the theme set to ${forced}`);
  }
  await k.leave();
  await k.settle("idle");
  await k.context.close();

  // ================= no sessions, and hundreds =================
  {
    const empty = testRunner({ driver: fakeDriver(5) });
    const e = await dock("dark");
    try {
      await e.page.goto(`${empty.url}/dock`);
      await e.page.locator("#pill").waitFor();
      await e.settle("idle");
      await e.hover();
      await e.page.locator("#panel").waitFor();
      await e.settle("open");
      check((await e.page.locator("#sessions-empty").textContent()) === "No sessions yet. Start one with New task.", "no sessions: one line says how to start one");
      await e.fits("open");
      await e.shot("open-empty");
    } finally {
      await e.context.close();
      await empty.stop();
    }
    const manyDir = mkdtempSync(join(tmpdir(), "cleat-dock-many-"));
    const store = new Store(join(manyDir, "data"));
    for (let i = 0; i < 400; i++) {
      const id = crypto.randomUUID();
      const at = new Date(Date.now() - (i + 1) * 600_000).toISOString();
      store.create({ id, claudeSessionId: null, workspace: i % 3 ? "work" : "gone", cwd: "/nowhere", title: `Session number ${i + 1}`, status: "idle", createdAt: at, updatedAt: at, lastSeq: 0 });
      store.append(id, { kind: "user", text: "go" });
      store.append(id, { kind: "assistant_text", text: `Answer ${i + 1}` });
      store.append(id, { kind: "result", ok: true, durationMs: 10 });
      store.get(id)!.updatedAt = at;
      store.create(store.get(id)!);
    }
    const many = testRunner({ dir: manyDir, driver: fakeDriver(5) });
    const m = await dock("dark");
    try {
      let asked = 0;
      m.page.on("request", (r: Any) => r.url().includes("/events") && r.frame() === m.page.mainFrame() && (asked += 1));
      await m.page.goto(`${many.url}/dock`);
      await m.page.locator("#pill").waitFor();
      await m.settle("idle");
      const frames = await recorded(m, "open", m.hover);
      check((await m.page.locator(".session-item").count()) === 0 && (await m.page.locator("#sunk").textContent()) === "400 earlier sessions", "none of them new: calm water, and one line for all 400 (D0100)");
      check((await m.page.locator(".calm-title").textContent()) === "Nothing needs you", "which says nothing needs the person");
      await m.shot("open-calm");
      await m.page.locator("#sunk").click();
      await m.page.locator(".session-item").first().waitFor();
      // Rows are drawn 60 at a time, so today's are counted from when they were made, ten minutes apart.
      const midnight = new Date().setHours(0, 0, 0, 0);
      const older = Number(/^(\d+) older sessions$/.exec((await m.page.locator("#sunk").textContent()) as string)?.[1]);
      const today = Math.floor((Date.now() - midnight) / 600_000);
      check(Math.abs(400 - older - today) <= 1, `a press lists today's (${today}), and one line has the ${older} older ones`);
      await m.shot("open-today");
      await unfold(m.page);
      check(worst(frames) < FRAME_LIMIT_MS, `400 sessions: it opens in ${frames.length} frames, the worst ${worst(frames).toFixed(1)} ms`);
      const drawn = await m.page.locator(".session-item").count();
      check(drawn < 200 && asked < 60, `${drawn} rows are drawn, and ${asked} sessions' events asked for`);
      await m.page.locator("#sessions-scroll").evaluate(async (el: Element) => {
        for (let i = 0; i < 60; i++) {
          el.scrollTop = el.scrollHeight;
          await new Promise((r) => setTimeout(r, 30));
        }
      });
      check((await m.page.locator(".session-item").count()) === 400, "scrolled to the end, all 400 are there");
      await m.page.keyboard.press("ControlOrMeta+K");
      await m.page.keyboard.type("number 399");
      await m.page.waitForFunction(() => document.querySelectorAll(".session-item").length === 1);
      check((await titles(m.page)).join() === "Session number 399", "and the find narrows them to one");
      await m.page.keyboard.press("Enter");
      await m.page.locator(".outcome", { hasText: "Answer 399" }).waitFor();
      check(true, "which Enter opens");
    } finally {
      await m.context.close();
      await many.stop();
    }
  }

  // ================= the frames: held at moments along the way =================
  const f = await dock("dark", { scale: 1 });
  await f.page.goto(`${runner.url}/dock`);
  await f.page.locator("#pill").waitFor();
  await f.settle("idle");
  await f.page.evaluate(() => document.fonts.ready);
  const openStrip = await strip(f, "open", "open", f.hover, [0, 40, 80, 120, 160, 200, 240, 280, 320, 360]);
  const stepStrip = await strip(f, "step-in", "open", () => openRow(f.page, "Markdown sample"), [0, 30, 60, 90, 120, 160, 200, 240, 290, 340]);
  const closeStrip = await strip(f, "close", "idle", async () => {
    await f.leave();
    await f.page.waitForTimeout(450);
  }, [0, 30, 60, 90, 120, 160, 200, 240, 290, 340]);
  const peekPrompt = "A peek, needs approval, frame by frame";
  let framed: { id: string } | null = null;
  const peekStrip = await strip(f, "peek", "peek", async () => {
    framed = await runner.startSession(peekPrompt);
    await f.page.locator("#peek-rest", { hasText: peekPrompt }).waitFor();
  }, [0, 80, 160, 300, 500, 800, 1200, 1800, 2400, 2990]);
  check([openStrip, stepStrip, closeStrip, peekStrip].every((path) => readFileSync(path).length > 10_000), "a strip of ten frames through the open, a step in, the close and a peek is saved, to be looked at");
  await runner.post(`/api/sessions/${framed!.id}/stop`, {});
  await f.page.locator("#pill").waitFor({ timeout: 8000 });
  await f.settle("idle");
  await f.context.close();

  // ================= reduced motion: a plain fade =================
  const q = await dock("dark", { reducedMotion: "reduce" });
  await q.page.goto(`${runner.url}/dock`);
  await q.page.locator("#pill").waitFor();
  await q.settle("idle");
  await q.page.evaluate(() => (window as Any).__record());
  await q.hover();
  await q.page.locator("#panel").waitFor();
  const fade = await q.page.locator("#panel").evaluate((el: Element) => el.getAnimations().map((a) => (a as CSSAnimation).animationName).join());
  await q.settle("open");
  const still = (await q.page.evaluate(() => (window as Any).__stop())) as Frame[];
  const steps = new Set(still.map((frame) => frame.height));
  const moves = await q.page.locator("#island").evaluate((el: Element) => [el, el.firstElementChild!].map((e) => getComputedStyle(e).transitionProperty + " " + getComputedStyle(e).transitionDuration).join());
  check(fade === "layer-fade" && moves === "none 0s,none 0s" && steps.size <= 5, `prefers-reduced-motion: no transition on the shape, which changes in steps (${[...steps].join(" then ")}px), and the content fades in plainly (${fade})`);
  await openRow(q.page, "Markdown sample");
  check((await q.page.evaluate(() => document.getElementById("session")!.getAnimations().length)) === 0, "and a step in is simply there");
  await q.page.keyboard.press("Escape");
  await q.page.keyboard.press("Escape");
  await q.leave();
  const quietAsk = await runner.startSession("reduced, needs approval");
  await q.page.locator("#peek-rest", { hasText: "reduced" }).waitFor();
  check((await q.page.locator("#peek .ledge").count()) === 0 && (await q.page.locator("#peek > .state-mark").getAttribute("data-mark")) === "ask", "a question peeks with the still ring");
  await q.shot("peek-reduced", false);
  await runner.post(`/api/sessions/${quietAsk.id}/stop`, {});
  await q.context.close();

  // ================= a session from the terminal: a turn from it, Send anyway, Continue in terminal =================
  {
    const transcripts = new MemoryTranscripts();
    const term = testRunner({ driver: fakeDriver(5), sync: { transcripts, pollMs: 50, idleMs: 400 } });
    const t = await dock("dark");
    try {
      const work = term.config.workspaces.find((w) => w.name === "work")!.path;
      const first = "started in a terminal";
      transcripts.write("term-1", work, [userEntry(first), assistantEntry("hello from the terminal")], Date.now() - 5 * 60_000);
      await term.startSession("one of the runner's own");
      await t.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: term.url });
      await t.page.goto(`${term.url}/dock`);
      await t.page.locator("#pill").waitFor();
      await t.settle("idle");
      await t.hover();
      await t.page.locator("#panel").waitFor();
      await t.settle("open");
      if (await t.page.locator("#session").isVisible()) await t.page.keyboard.press("Escape");
      const termRow = t.page.locator(".session-row", { hasText: first });
      await t.page.locator("#sunk").waitFor();
      await unfold(t.page);
      await termRow.waitFor();
      check((await termRow.getAttribute("aria-description")) === "work · Claude Code · started in the terminal", "a session from the terminal says so on its row to a screen reader");
      await termRow.click();
      await t.page.locator(".outcome", { hasText: "hello from the terminal" }).waitFor();
      await t.page.locator("#more").click();
      await t.page.locator(".menu:not([hidden]) .menu-item", { hasText: "Continue in terminal" }).click();
      await t.page.locator("#note", { hasText: "Copied" }).waitFor();
      const copied = await t.page.evaluate(() => navigator.clipboard.readText());
      check(copied === `cd ${work} && claude --resume term-1`, `Continue in terminal copies the command, and says Copied (${copied})`);
      const typedThere = "typed in the terminal";
      transcripts.write("term-1", work, [userEntry(typedThere)]);
      await t.page.waitForFunction(() => document.getElementById("meta")!.textContent?.includes("working in the terminal"));
      await t.page.locator(".asked", { hasText: typedThere }).waitFor();
      check(!(await t.page.locator("#reply-text").isDisabled()), "a turn arriving from the terminal: the quiet line says so, and the field stays on");
      await t.settle("open");
      await t.fits("open");
      await t.shot("sheet-terminal");
      const field = t.page.locator("#reply-text");
      const here = "and this from the dock";
      await field.click();
      await field.fill(here);
      await field.press("Enter");
      const anyway = t.page.locator("#reply-hint button", { hasText: "Send anyway" });
      await anyway.waitFor();
      check((await t.page.locator("#reply-hint").textContent())?.startsWith("It looks open in a terminal.") && (await field.inputValue()) === here, "a reply refused as open in a terminal says so inline, and the typed text is kept");
      await t.settle("open");
      await t.fits("open");
      await t.shot("sheet-send-anyway");
      const bodies: unknown[] = [];
      t.page.on("request", (req: Any) => {
        if (req.method() === "POST" && req.url().endsWith("/messages")) bodies.push(req.postDataJSON());
      });
      await anyway.click();
      await t.page.locator(".outcome", { hasText: `You said: ${here}` }).waitFor();
      check(JSON.stringify(bodies) === JSON.stringify([{ prompt: here, force: true }]), "'Send anyway' repeats the request with force: true, and it goes through");
      // ---- cut off: one button continues it (D0109) ----
      await t.page.waitForFunction(() => !(document.getElementById("reply-text") as HTMLTextAreaElement).disabled);
      check(await t.page.locator(".go-on").isHidden(), "a session that finished has no Continue");
      await field.fill("please fail");
      await field.press("Enter");
      await t.page.locator(".go-on").waitFor();
      check((await t.page.locator(".go-on:visible").count()) === 1 && (await t.page.locator(".didnt").isVisible()), "one that didn’t finish has one button, Continue");
      await t.settle("open");
      await t.fits("open");
      await t.shot("sheet-continue");
      await t.page.locator(".go-on").click();
      await t.page.locator(".outcome", { hasText: "You said: Continue from where you left off." }).waitFor();
      await t.page.locator(".go-on").waitFor({ state: "hidden" });
      check(true, "a press and it goes on, with the button gone");
    } finally {
      await t.context.close();
      await term.stop();
    }
    for (let i = pageErrors.length - 1; i >= 0; i--) if (/409 \(Conflict\)/.test(pageErrors[i]!)) pageErrors.splice(i, 1);
  }

  // ================= the keyboard: typing at once, hotkeys, the sheet remembered (D0036, D0093) =================
  {
    const kb = await dock("dark");
    const { page: p } = kb;
    await p.goto(`${runner.url}/dock`);
    await p.locator("#pill").waitFor();
    await p.waitForFunction(() => document.getElementById("pill")?.dataset.tone !== "running" && document.getElementById("peek")!.hidden, undefined, { timeout: 30000 });
    await kb.settle("idle");
    const title = () => p.locator("#title").textContent() as Promise<string>;
    const active = () => p.locator(".session-item[data-active] .entry-title").textContent() as Promise<string>;
    const view = () => p.locator("#panel").getAttribute("data-view") as Promise<string>;
    const focused = () => p.evaluate(() => document.activeElement?.id || document.activeElement?.closest("li")?.querySelector(".entry-title")?.textContent);
    await kb.hover();
    await p.locator("#panel").waitFor();
    await kb.settle("open");
    await unfold(p);
    const order = await titles(p);
    check((await view()) === "list" && (await focused()) === order[0] && (await p.locator("#panel").getAttribute("data-keys")) === null, "opening puts the keyboard on the list's active row, without a ring round it");
    await p.keyboard.press("ArrowDown");
    check((await active()) === order[1] && (await focused()) === order[1] && (await p.locator("#panel").getAttribute("data-keys")) === "", "Down moves it, with its ring");
    await p.keyboard.press("Alt+ArrowDown");
    check((await active()) === order[2], "so do Alt+Down");
    await p.keyboard.press("Alt+ArrowUp");
    await p.keyboard.press("ArrowUp");
    check((await active()) === order[0], "and Up goes back");
    await p.keyboard.type("typed at once");
    check((await view()) === "session" && (await title()) === order[0] && (await p.locator("#reply-text").inputValue()) === "typed at once", "what is typed on the list opens that session and lands in its answer field, the first letter too");
    await p.locator("#reply-text").fill("");
    await p.keyboard.press("Escape");
    await p.keyboard.press("Enter");
    check((await view()) === "session" && (await focused()) === "reply-text", "Enter on a row opens it, the keyboard in its field");
    await kb.leave();
    await p.locator("#pill").waitFor({ timeout: 3000 });
    await kb.settle("idle");
    check(true, "a field focused by the dock, with nothing typed, does not keep it open when the pointer leaves");

    await kb.hover();
    await p.locator("#panel").waitFor();
    await kb.settle("open");
    check((await view()) === "session" && (await title()) === order[0] && (await focused()) === "reply-text", "opened again at once, it is on that sheet, the keyboard in its field");
    await p.keyboard.press("Alt+ArrowDown");
    check((await title()) === order[1] && (await focused()) === "reply-text", "on a sheet Alt+Down shows the next session's, and the keyboard stays in the field");
    await p.keyboard.press("Alt+ArrowUp");
    check((await title()) === order[0], "Alt+Up goes back up");
    await p.keyboard.press("ControlOrMeta+K");
    check((await view()) === "list" && (await focused()) === "find", "⌘K is the list with the keyboard in its find field");
    await kb.settle("open");
    await kb.shot("open-find");
    const target = order.find((t) => t !== order[0] && t.length > 3)!;
    await p.keyboard.type(target.slice(0, 12));
    await p.waitForFunction((n: number) => document.querySelectorAll(".session-item").length < n, order.length);
    const narrowed = await titles(p);
    check(narrowed.includes(target) && (await active()) === narrowed[0], `typing narrows the list ('${target}' among ${narrowed.length})`);
    await p.keyboard.press("Enter");
    check((await view()) === "session" && (await title()) === narrowed[0] && (await focused()) === "reply-text", "Enter opens the first");
    await p.keyboard.press("ControlOrMeta+2");
    check((await title()) === order[1], `⌘2 opens the second row of the list ('${order[1]}')`);
    await p.keyboard.press("ControlOrMeta+K");
    await p.keyboard.press("ControlOrMeta+K");
    check((await view()) === "list" && (await p.locator("#find").isHidden()), "⌘K again puts the find away");
    await p.keyboard.press("ControlOrMeta+K");
    await p.keyboard.press("Escape");
    check((await p.locator("#find").isHidden()) && !(await p.locator("#panel").isHidden()), "so does Esc, and the dock stays open");
    await unfold(p);
    await p.keyboard.down("Meta");
    check((await p.locator(".row-key:visible").allTextContents()).slice(0, 2).join(",") === "⌘1,⌘2", "while ⌘ is held the rows show the digit that opens them");
    await kb.shot("open-digits");
    await p.keyboard.up("Meta");
    // A task the person starts while a sheet is open is shown at once, with nobody in its answer field.
    await p.keyboard.press("ControlOrMeta+2");
    await p.locator("#back").focus();
    const askTitle = "please ask me which colour";
    await runner.startSession(askTitle);
    await p.waitForFunction((t: string) => document.getElementById("title")?.textContent === t, askTitle);
    check(true, "a task just started is shown on an open sheet at once, while nobody writes there");
    await p.locator("#ask button", { hasText: "Skip" }).click();
    await p.locator("#ask").waitFor({ state: "hidden" });
    await p.locator("#stop").waitFor({ state: "hidden" });
    // A draft holds the dock open while it has the keyboard; once another window has it, it closes, the draft kept.
    await p.locator("#reply-text").fill("a draft");
    await kb.leave();
    await p.waitForTimeout(800);
    check((await p.locator("#island").getAttribute("data-state")) === "open", "with a draft and the keyboard, the dock stays open when the pointer leaves");
    await p.evaluate(() => {
      document.hasFocus = () => false;
      window.dispatchEvent(new Event("blur"));
    });
    await p.locator("#pill").waitFor({ timeout: 3000 });
    await kb.settle("idle");
    check(true, "once another window has the keyboard, the dock with a draft closes");
    await p.evaluate(() => {
      // @ts-expect-error: back to the document's own hasFocus.
      delete document.hasFocus;
    });
    await kb.hover();
    await p.locator("#panel").waitFor();
    await kb.settle("open");
    check((await view()) === "session" && (await p.locator("#reply-text").inputValue()) === "a draft", "and the draft is there when it opens again");
    await p.locator("#reply-text").fill("");
    await kb.leave();
    await p.locator("#pill").waitFor({ timeout: 3000 });
    await kb.context.close();
  }

  // ================= out of a Mac's notch (D0035) =================
  for (const scheme of ["dark", "light"] as const) {
    const notch = { width: 179, height: 32 };
    const n = await dock(scheme, { notch });
    await n.page.goto(`${runner.url}/dock?notch=${notch.width}x${notch.height}`);
    await n.page.locator("#pill").waitFor();
    await n.page.evaluate(() => document.fonts.ready);
    await n.settle("idle");
    const black = await n.page.evaluate(() => [getComputedStyle(document.getElementById("island")!).backgroundColor, getComputedStyle(document.querySelector("#island > .surface")!).backgroundColor]);
    check(black.every((c: string) => c === "rgb(0, 0, 0)"), `${scheme}, out of the notch: the island is the notch's opaque black (${black.join(", ")})`);
    const quietNotch = await n.shape();
    check((await n.page.locator("#pill").getAttribute("data-tone")) === "none" && quietNotch.width === notch.width && quietNotch.height === notch.height, `${scheme}, out of the notch, nothing going on: the island is the notch itself, ${quietNotch.width}x${quietNotch.height}`);
    await n.shot("notch-idle-nothing", false);
    if (scheme === "dark") {
      await strip(n, "notch-open", "open", n.hover, [0, 40, 80, 120, 160, 200, 240, 280, 320, 360]);
      await strip(n, "notch-close", "idle", async () => {
        await n.leave();
        await n.page.waitForTimeout(450);
      }, [0, 30, 60, 90, 120, 160, 200, 240, 290, 340]);
    }
    const title = `Out of the notch, ${scheme}`;
    await runner.startSession(title);
    await n.page.locator('#pill[data-tone="running"]').waitFor();
    await n.settle("idle");
    await n.fits("idle");
    const wings = await n.page.evaluate((w: number) => {
      const mid = window.innerWidth / 2;
      const mark = document.querySelector("#pill .state-mark")!.getBoundingClientRect();
      const words = document.getElementById("pill-text")!.getBoundingClientRect();
      const el = document.getElementById("pill-size")!;
      // Every sea word fits the widest wing whole, whose end is 12 pixels of air.
      const was = el.textContent;
      const cut = ["Reading the tides…", "Casting off…", "Charting the reef…", "Sounding the depths…", "Trimming the sails…", "Didn’t finish", "Allow git push?"].filter((t) => ((el.textContent = t), el.getBoundingClientRect().width > 134 - 12));
      el.textContent = was;
      return { left: mark.right <= mid - w / 2, right: words.left >= mid + w / 2, cut };
    }, notch.width);
    check(wings.left && wings.right && wings.cut.length === 0, `${scheme}, out of the notch, something running: the mark is left of the notch, the words right of it, and every sea word fits (${JSON.stringify(wings)})`);
    await n.shot("notch-idle-running", false);
    await n.page.locator("#peek-strong", { hasText: title }).waitFor();
    await n.settle("peek");
    await n.fits("peek");
    const peekTop = await n.page.evaluate(() => document.getElementById("peek")!.getBoundingClientRect().top);
    check(peekTop >= notch.height, `${scheme}, out of the notch: the peek's line starts below the notch's band, at ${peekTop}px`);
    await n.shot("notch-peek", false);
    await n.hover();
    await n.page.locator("#panel").waitFor();
    await n.settle("open");
    await n.page.keyboard.press("Escape");
    await n.settle("open");
    await n.fits("open");
    const places = await n.page.evaluate((w: number) => {
      const mid = window.innerWidth / 2;
      return { list: document.getElementById("list")!.getBoundingClientRect().top, controls: Math.min(...[...document.querySelectorAll(".panel-head > *")].map((e) => e.getBoundingClientRect().left)) - (mid + w / 2) };
    }, notch.width);
    check(places.list >= notch.height && places.controls >= 0, `${scheme}, out of the notch: the list starts right under the notch, at ${places.list}px, the controls beside it`);
    await n.shot("notch-open");
    await n.leave();
    await n.page.locator("#pill").waitFor();
    await n.settle("idle");
    await n.context.close();
  }

  // ================= the chat: the notch grown large, one click away (D0042) =================
  {
    // A session of more turns than a sheet shows: the chat has all of it.
    const TURNS = 8;
    const longTitle = "turn 1 of a long one";
    const long = await runner.startSession(longTitle);
    const api = async (path: string, body?: unknown) => (await fetch(`${runner.url}${path}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})).json() as Promise<Any>;
    const status = async () => ((await api("/api/sessions")).sessions as { id: string; status: string }[]).find((s) => s.id === long.id)?.status;
    const turnEnds = async () => {
      for (let i = 0; i < 100 && (await status()) !== "idle"; i++) await new Promise((r) => setTimeout(r, 100));
    };
    await turnEnds();
    for (let turn = 2; turn <= TURNS; turn++) {
      await api(`/api/sessions/${long.id}/messages`, { prompt: `turn ${turn} of a long one` });
      await turnEnds();
    }
    const total = ((await api(`/api/sessions/${long.id}/events`)).events as { kind: string }[]);
    const users = total.filter((e) => e.kind === "user").length;
    check(users === TURNS, `a session of ${total.length} events, ${users} of them the person's`);

    for (const [scheme, notch] of [["dark", { width: 179, height: 32 }], ["light", { width: 179, height: 32 }], ["dark", null]] as const) {
      const where = `${scheme}, ${notch ? "out of the notch" : "without a notch"}`;
      const c = await dock(scheme, { notch });
      const { page: p } = c;
      await p.goto(`${runner.url}/dock${notch ? `?notch=${notch.width}x${notch.height}` : ""}`);
      await p.locator("#pill").waitFor();
      await p.evaluate(() => document.fonts.ready);
      await c.settle("idle");
      // The chat's page is loaded and laid out from the start, out of sight: nothing of it is seen or reached.
      await p.waitForFunction(() => ((document.getElementById("chat-frame") as HTMLIFrameElement).contentWindow as Any)?.cleatEmbed !== undefined);
      check(await p.evaluate(() => {
        const chat = document.getElementById("chat")!;
        return chat.inert && getComputedStyle(chat).visibility === "hidden" && chat.getBoundingClientRect().height > 400;
      }), `${where}: the chat's page is loaded from the start, laid out at its size, out of sight and inert`);

      // ---- one click: on the idle notch, before the hover has opened anything ----
      const top = Math.max(4, Math.floor((notch?.height ?? DOCK_SIZES.idle.height) / 2));
      const clickedAt = Date.now();
      await p.mouse.click(c.middle, top);
      await c.settle("chat");
      const states = (await c.calls()).map((x) => x.state);
      check(states.at(-1) === "chat" && Date.now() - clickedAt < 2000, `${where}: one click on the notch grows it into the chat (${states.slice(-3).join(" → ")})`);
      const grown = await c.fits("chat");
      check(Math.abs(grown.width - DOCK_SIZES.chat.width) <= 0.5 && Math.abs(grown.height - DOCK_SIZES.chat.height) <= 0.5, `${where}: the chat is the island grown to ${grown.width}x${grown.height}, the window's whole size`);
      const frame = p.frameLocator("#chat-frame");
      check(await p.evaluate(() => document.activeElement?.id === "chat-frame"), `${where}: the keyboard is in the chat`);
      // The strip over it (D0097): whose it is and its controls, neither under the notch.
      const over = await p.evaluate(() => {
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        const bar = r("#chat > .strip");
        return { mid: innerWidth / 2, brand: r("#chat .strip-brand").left, text: document.querySelector("#chat .strip-brand")!.textContent!.trim(), end: document.querySelector("#chat .strip-brand > .mark")!.getBoundingClientRect().right + 60, start: r("#chat-new").left, bottom: bar.bottom, frame: r("#chat-frame").top, move: document.querySelector<SVGElement>("#chat-mark > .ledge")!.dataset.move };
      });
      const half = (notch?.width ?? 0) / 2;
      check(over.text === "Cleat" && over.end < over.mid - half && over.start > over.mid + half && over.bottom <= over.frame + 0.5 && over.move === "calm", `${where}: the strip has the mark, at rest, and the name left of the notch, New task and the way back right of it (${JSON.stringify(over)})`);
      // The colour: the island's sheet shows through the chat's page, in the same theme.
      const through = await p.evaluate(() => {
        const doc = (document.getElementById("chat-frame") as HTMLIFrameElement).contentDocument!;
        return [getComputedStyle(doc.body).backgroundColor, getComputedStyle(doc.querySelector(".sidebar")!).backgroundColor, getComputedStyle(doc.documentElement).colorScheme, getComputedStyle(doc.body).color];
      });
      check(through[0] === "rgba(0, 0, 0, 0)" && through[1] === "rgba(0, 0, 0, 0)" && through[2] === "light dark" && through[3] === (scheme === "dark" ? "rgb(217, 222, 224)" : "rgb(18, 21, 23)"), `${where}: the chat's page draws no ground of its own (${through.join(", ")})`);
      if (notch) {
        const frameTop = await p.evaluate(() => document.getElementById("chat-frame")!.getBoundingClientRect().top);
        check(frameTop >= notch.height, `${where}: the chat starts below the notch's band, at ${frameTop}px`);
      }

      // ---- what the chat view gives: the sessions, grouped and searchable, the whole conversation ----
      await frame.locator("#sessions .session, button.sunk").first().waitFor();
      if ((await frame.locator(".entry-title", { hasText: longTitle }).count()) === 0) await frame.locator("button.sunk").click();
      await frame.locator(".entry-title", { hasText: longTitle }).click();
      await frame.locator("#title", { hasText: longTitle }).waitFor();
      await frame.locator(".turn").first().waitFor();
      if (await frame.locator(".earlier").isVisible()) await frame.locator(".earlier").click();
      await frame.locator(".turn", { hasText: "turn 1 of a long one" }).first().waitFor();
      const shownUsers = await frame.locator(".turn").count();
      check(shownUsers === users, `${where}: the chat shows the whole conversation, all ${shownUsers} of the person's messages, from the first`);
      check((await frame.locator(".entry-group").count()) >= 1 && (await frame.locator("#search").isVisible()) && (await frame.locator("#reply-text").isVisible()),
        `${where}: with the sessions in their groups, the search, and the reply box`);
      await frame.locator("#scroller").evaluate((el: Element) => (el.scrollTop = el.scrollHeight));
      await p.waitForTimeout(150);
      await c.shot(notch ? "chat-notch" : "chat");
      await frame.locator("#search").fill("turn");
      check((await frame.locator(".entry-title").allTextContents()).join("|") === longTitle, `${where}: the search finds a session by a word of its title (${(await frame.locator(".entry-title").allTextContents()).join(" | ")})`);
      await frame.locator("#search").fill("");
      // A link that would leave the page opens a window of the shell, never inside the island.
      check((await frame.locator("a.new-task").getAttribute("target")) === "_blank" && (await frame.locator("a.settings-link").getAttribute("target")) !== "_blank", `${where}: New task opens as a window; Settings is no window (D0088)`);

      // ---- Esc steps down, one step at a time ----
      await frame.locator("#reply-text").focus();
      await p.keyboard.press("Escape");
      await c.settle("open");
      check((await c.lastCall()).state === "open" && (await p.locator("#title").textContent()) === longTitle, `${where}: Esc steps back down to the open dock, on the session the chat showed`);
      check((await p.locator(".fold-link").allTextContents()).includes(`${users - 1} earlier turns`), `${where}: whose sheet is its newest turn, with ${users - 1} earlier ones behind a link`);
      await c.fits("open");
      // Stepped down, the pointer is where the chat was, off the small dock: it stays until Esc, not closing under the person's eyes.
      await p.mouse.move(c.middle, DOCK_SIZES.open.height + 120);
      await p.waitForTimeout(700);
      check((await c.lastCall()).state === "open", `${where}: the open dock stays after stepping down, with the pointer below it`);
      await p.keyboard.press("Escape");
      check((await c.lastCall()).state === "open" && (await p.locator("#list").isVisible()), `${where}: a second Esc is the list`);
      await p.keyboard.press("Escape");
      await c.settle("idle");
      check((await c.lastCall()).state === "idle", `${where}: and a third closes it`);

      // ---- the chat's gear grows the island into Settings, and Esc gathers it into the notch (D0088) ----
      await p.evaluate(() => (window as Any).__onChatKey());
      await c.settle("chat");
      await frame.locator("a.settings-link").click();
      await c.settle("settings");
      check((await c.lastCall()).state === "settings" && (await p.locator("#settings").isVisible()) && (await p.locator('[data-tab="accounts"]').getAttribute("aria-selected")) === "true", `${where}: the chat's gear grows the island into Settings, on Accounts`);
      await c.shot(notch ? "settings-notch" : "settings");
      await p.keyboard.press("Escape");
      await c.settle("idle");
      check((await c.lastCall()).state === "idle", `${where}: Esc gathers Settings back into the notch`);

      // ---- the chat's hotkey (D0046): from the pill into the chat, the keyboard in it, and out again ----
      await p.evaluate(() => (window as Any).__onChatKey());
      await c.settle("chat");
      check((await c.lastCall()).state === "chat" && (await p.evaluate(() => document.activeElement?.id)) === "chat-frame", `${where}: the chat's hotkey grows the pill into the chat, and the keyboard is in it`);
      // The guide in the chat: its ? button, or ? itself.
      await frame.locator("#keys-button").click();
      await frame.locator(".sheet:not([hidden])").waitFor();
      const chatGuide = (await frame.locator(".sheet .guide-title").allTextContents()).join(",");
      check(chatGuide === "Anywhere,In the notch,Chat,New task and snip,Slash commands", `${where}: the chat's ? button opens the same guide (${chatGuide})`);
      await c.shot(`chat-shortcuts${notch ? "-notch" : ""}`);
      await p.keyboard.press("Escape");
      check((await frame.locator(".sheet:not([hidden])").count()) === 0 && (await c.lastCall()).state === "chat", `${where}: Esc puts the guide away and the chat stays`);
      await frame.locator("#keys-button").hover();
      await frame.locator(".tip:not([hidden])").waitFor({ timeout: 2000 });
      check((await frame.locator(".tip").textContent()) === "Keys (?)", `${where}: the chat's ? button says what it is in a tooltip`);
      await p.evaluate(() => (window as Any).__onChatKey());
      await c.settle("idle");
      check((await c.lastCall()).state === "idle", `${where}: pressed again, the chat's hotkey puts it away`);

      // ---- clicking elsewhere: the chat goes, or stays when Settings says so (D0110) ----
      const keys = { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", chatHotkey: "Control+Alt+K", dock: true, startOnLogin: false };
      for (const stays of [false, true]) {
        const said = p.waitForResponse((r: Any) => r.url().endsWith("/api/settings"));
        await putShell({ ...keys, chatStaysOpen: stays });
        await p.reload();
        await said;
        await p.locator("#pill").waitFor();
        await p.waitForFunction(() => ((document.getElementById("chat-frame") as HTMLIFrameElement).contentWindow as Any)?.cleatEmbed !== undefined);
        await p.evaluate(() => (window as Any).__onChatKey());
        await c.settle("chat");
        await p.evaluate(() => {
          document.hasFocus = () => false;
          window.dispatchEvent(new Event("blur"));
        });
        await p.waitForTimeout(900);
        const now = (await c.lastCall()).state;
        check(now === (stays ? "chat" : "idle"), `${where}: another app has the keyboard, and the chat ${stays ? "kept open stays" : "is put away"} (${now})`);
        if (!stays) continue;
        await p.evaluate(() => (window as Any).__onChatKey());
        await c.settle("idle");
        check((await c.lastCall()).state === "idle", `${where}: its hotkey still puts away a chat kept open`);
      }
      await putShell({ ...keys, chatStaysOpen: false });
      await p.reload();
      await p.locator("#pill").waitFor();
      await c.settle("idle");
      // The guide in the small dock, out of this notch or without one.
      await c.hover();
      await p.locator("#panel").waitFor();
      await c.settle("open");
      await p.locator("#more").click();
      await p.locator(".menu-item", { hasText: "Keys" }).click();
      await p.locator(".sheet:not([hidden])").waitFor();
      await c.settle("open");
      await c.shot(`open-shortcuts${notch ? "-notch" : ""}`);
      await p.keyboard.press("Escape");
      await p.keyboard.press("Escape");
      await c.settle("idle");
      // Closed under the pointer, the dock opens again only once the pointer has left.
      await c.leave();

      // ---- the pop-up opening (onAway): the open dock and the chat go back to the pill, not covering it ----
      await c.hover();
      await p.locator("#panel").waitFor();
      await c.settle("open");
      await p.evaluate(() => (window as Any).__onAway());
      await c.settle("idle");
      await p.waitForTimeout(700);
      check((await c.lastCall()).state === "idle", `${where}: the pop-up opening puts the open dock away, with the pointer still on it`);
      await c.leave();
      await p.evaluate(() => (window as Any).__onChatKey());
      await c.settle("chat");
      await p.evaluate(() => (window as Any).__onAway());
      await c.settle("idle");
      check((await c.lastCall()).state === "idle", `${where}: and the chat too`);
      await p.evaluate(() => (window as Any).__onAway());
      await p.waitForTimeout(300);
      check((await c.lastCall()).state === "idle", `${where}: on the pill it changes nothing`);

      // ---- from the open dock: its head, or the notch's band over it ----
      await c.hover();
      await p.locator("#panel").waitFor();
      await c.settle("open");
      await p.mouse.click(c.middle, notch ? Math.floor(notch.height / 2) : 4);
      await c.settle("chat");
      check((await c.lastCall()).state === "chat", `${where}: a click on the ${notch ? "notch's band" : "top line"} of the open dock grows it into the chat`);
      if (notch) {
        const move = (m: string) => p.locator(`#chat-mark > .ledge[data-move="${m}"]`).waitFor();
        const busy = await runner.startSession("count slowly under the strip");
        await move("dives");
        await p.waitForTimeout(600);
        await c.shot("chat-strip-running");
        const waits = await runner.startSession("this needs approval under the strip");
        await move("buoy");
        await p.waitForTimeout(3300);
        await c.shot("chat-strip-waiting");
        for (const s of [busy, waits]) await fetch(`${runner.url}/api/sessions/${s.id}/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        await move("calm");
        // Out of the list again: the next round opens on its newest.
        for (const s of [busy, waits]) await fetch(`${runner.url}/api/sessions/${s.id}/archive`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ archived: true }) });
        check(true, `${where}: the strip's mark dives while a session runs, is the ring while one waits, and then is still`);
      }
      // The button in the strip over the chat steps down too, and the head's button grows it again.
      await p.locator("#collapse").click();
      await c.settle("open");
      check((await c.lastCall()).state === "open", `${where}: the chat's own button steps back down`);
      await p.locator("#expand").click();
      await c.settle("chat");
      check((await c.lastCall()).state === "chat", `${where}: the head's button grows it into the chat again`);

      // ---- the motion, both ways: never outside the chat's rectangle, always hanging from the top, no blank frame ----
      await p.keyboard.press("Escape");
      await c.settle("open");
      const up = await recorded(c, "chat", () => p.locator("#expand").click());
      const down = await recorded(c, "open", () => p.keyboard.press("Escape"));
      for (const [name, frames] of [["growing into the chat", up], ["stepping back down", down]] as const) {
        const outside = frames.filter((f) => f.width > DOCK_SIZES.chat.width + 0.5 || f.height > DOCK_SIZES.chat.height + 0.5);
        const blank = frames.filter((f) => f.height === 0 || f.width === 0);
        const loose = frames.filter((f) => !f.hung);
        check(outside.length === 0 && blank.length === 0 && loose.length === 0, `${where}, ${name}: ${frames.length} frames, every one inside the chat's rectangle, drawn, and hanging from the top edge (worst frame ${worst(frames).toFixed(1)} ms)`);
      }
      const heights = up.map((f) => f.height);
      const widths = up.map((f) => f.width);
      const firstTall = heights.findIndex((h) => h >= DOCK_SIZES.chat.height * 0.9);
      const firstWide = widths.findIndex((w) => w >= DOCK_SIZES.chat.width * 0.9);
      check(firstTall >= 0 && firstWide >= 0 && firstTall <= firstWide, `${where}: growing, it reaches its height before its width: down first, then out (frame ${firstTall} and ${firstWide})`);

      // ---- the shell's Open chat (tray, links): straight from idle, on a session ----
      await p.keyboard.press("Escape");
      await p.keyboard.press("Escape");
      await c.settle("idle");
      await p.evaluate((id: string) => (window as Any).__onChat(id), first.id);
      await c.settle("chat");
      await frame.locator("#title", { hasText: prompt }).waitFor();
      check((await c.lastCall()).state === "chat", `${where}: the shell's Open chat grows it from idle, on the session it names`);
      await p.keyboard.press("Escape");
      await c.settle("open");
      await p.keyboard.press("Escape");
      await p.keyboard.press("Escape");
      await c.settle("idle");
      if (scheme === "dark" && notch) {
        // Frame by frame, to be looked at: the open dock growing into the chat, and back down.
        await c.hover();
        await c.settle("open");
        await strip(c, "chat-open", "chat", () => p.locator("#expand").click(), [0, 40, 80, 120, 160, 200, 260, 320, 400, 520]);
        await strip(c, "chat-close", "open", () => p.keyboard.press("Escape"), [0, 40, 80, 120, 160, 200, 260, 320, 400, 520]);
        await p.keyboard.press("Escape");
        await p.keyboard.press("Escape");
        await c.settle("idle");
      }
      await c.context.close();
    }
  }

  // ================= a normal browser: no bridge =================
  const b = await dock("light", { bridge: false, scale: 1 });
  await b.page.goto(`${runner.url}/dock`);
  await b.page.locator("#pill").waitFor();
  await b.settle("idle");
  const islandBox = () => b.page.locator("#island").evaluate((el: Element) => {
    const r = el.getBoundingClientRect();
    return [r.left, r.top, r.width, r.height];
  }) as Promise<number[]>;
  check((await islandBox()).join() === [(1000 - DOCK_WINDOW.width) / 2, 0, DOCK_WINDOW.width, DOCK_WINDOW.height].join(), "without the bridge the island's box hangs from the top of the page, in the middle");
  await b.fits("idle");
  await b.page.mouse.move(500, 10);
  await b.page.locator("#panel").waitFor();
  await b.settle("open");
  await b.fits("open");
  check(true, "and opens on hover just the same");
  // A press beside the open dock: here the page around the island; in the shell, the clear part of the window under a short panel.
  const draft = b.page.locator("#reply-text");
  if (await b.page.locator("#list").isVisible()) {
    await unfold(b.page);
    await b.page.locator(".session-row").first().click();
  }
  await b.page.locator("#reply-text:not([disabled])").waitFor();
  await draft.fill("a draft that stays");
  await b.page.waitForTimeout(600);
  const pressedAt = Date.now();
  await b.page.mouse.click(900, 650);
  await b.page.locator('#island[data-state="idle"]').waitFor();
  check(Date.now() - pressedAt < 380, "a press beside the open dock closes it at once, even with text in the box");
  await b.settle("idle");
  await b.page.mouse.move(500, 10);
  await b.page.locator("#panel").waitFor();
  await b.settle("open");
  check((await draft.inputValue()) === "a draft that stays", "and the draft is still there when it opens again");
  await draft.fill("");
  await b.page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await b.page.mouse.move(900, 650);
  await b.page.locator("#pill").waitFor();
  await b.settle("idle");
  check(true, "and closes when the pointer leaves the island");
  await b.shot("browser", false);
  await b.context.close();

  const elsewhere = requested.filter((u) => !/^(?:data|blob|about):/.test(u) && new URL(u).hostname !== "127.0.0.1");
  check(requested.length > 0 && elsewhere.length === 0, `no request left 127.0.0.1 (${elsewhere.join(" ") || "none did"})`);
  check(pageErrors.length === 0, `the page logged no errors (${pageErrors.join(" | ") || "none"})`);
  console.log(`dock-ui: passed (${passed.length} checks)`);
} catch (e) {
  failed = true;
  console.error(`dock-ui: FAILED. ${(e as Error).message}`);
} finally {
  await browser.close();
  await runner.stop();
}
console.log(`screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
