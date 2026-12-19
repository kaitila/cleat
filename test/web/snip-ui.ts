// Drives the snip overlay in headless Chromium as one display at 125% (1280x800 CSS pixels), against
// a runner with the fake agent, with a stand-in for the shell's bridge: getCapture() hands over a
// generated 1600x1000 image, crop(rect) is recorded and answers with a real PNG under the Windows
// temp folder (the runner only takes images under /mnt/<drive>; on a Mac or Linux, directly in the
// OS temp folder's cleat), close() is counted. It also turns the box to a reply (D0072).
// Run it on this machine: `bun test/web/snip-ui.ts`. It uses the playwright installed globally for
// bun, and prints "skipped" and exits 0 without one, or in CI.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { EventsResponse, SessionsResponse } from "../../src/shared/protocol";
import { loadConfig } from "../../src/runner/config";
import { startServer } from "../../src/runner/server";
import { atRest, frameStrip, pauseAll, type FramePage } from "./motion-frames";

interface Rect { x: number; y: number; width: number; height: number }
interface Route {
  abort(): Promise<void>;
  continue(): Promise<void>;
  fulfill(response: { status: number; contentType: string; body: string }): Promise<void>;
  request(): { postData(): string | null };
}
// The little of playwright's API this script uses (the package isn't a dependency, so no types).
interface Page {
  goto(url: string): Promise<unknown>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction(fn: () => unknown, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
  screenshot(options: { path?: string; clip?: Rect; fullPage?: boolean }): Promise<Uint8Array>;
  setContent(html: string): Promise<unknown>;
  close(): Promise<void>;
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  exposeFunction(name: string, fn: (...args: never[]) => unknown): Promise<void>;
  route(url: string, handler: (route: Route) => unknown): Promise<void>;
  unroute(url: string): Promise<void>;
  keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void> };
  mouse: { move(x: number, y: number, options?: { steps?: number }): Promise<void>; down(): Promise<void>; up(): Promise<void>; click(x: number, y: number): Promise<void> };
}
interface Browser {
  newContext(options: { viewport: { width: number; height: number }; colorScheme: "light" | "dark"; deviceScaleFactor?: number; reducedMotion?: "reduce" | "no-preference" }): Promise<{
    newPage(): Promise<Page>;
    on(event: "request", listener: (request: { url(): string }) => void): void;
  }>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(options: { headless: boolean }): Promise<Browser> };
}

function skip(why: string): never {
  console.log(`skipped: ${why}`);
  process.exit(0);
}

if (process.env.CI) skip("CI has no browser for this check");
const playwrightPath = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
let browser: Browser;
try {
  const mod = (await import(playwrightPath)) as Playwright & { default?: Playwright };
  browser = await (mod.chromium ?? mod.default!.chromium).launch({ headless: true });
} catch (e) {
  skip(`no browser is available (${playwrightPath}): ${(e as Error).message.split("\n")[0]}`);
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures++;
}

/** An RGB PNG: a made-up desktop, a window and a few blocks of colour, so the screenshots show what the dim and the selection do. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const v = y / height;
      // A soft blue-grey wallpaper, a light window with a title bar, and a few coloured blocks in it.
      let rgb = [60 + 40 * v, 80 + 30 * u, 120 + 40 * (1 - v)];
      if (u > 0.12 && u < 0.7 && v > 0.1 && v < 0.75) rgb = v < 0.15 ? [225, 226, 230] : [248, 248, 250];
      if (u > 0.16 && u < 0.36 && v > 0.22 && v < 0.4) rgb = [230, 120, 90];
      if (u > 0.4 && u < 0.66 && v > 0.22 && v < 0.27) rgb = [60, 60, 70];
      if (u > 0.4 && u < 0.6 && v > 0.3 && v < 0.33) rgb = [150, 150, 160];
      if (u > 0.16 && u < 0.66 && v > 0.48 && v < 0.7) rgb = [90, 150, 220];
      if (u > 0.75 && u < 0.95 && v > 0.55 && v < 0.9) rgb = [70, 170, 120];
      rows.set(rgb.map(Math.round), row + 1 + x * 3);
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A folder under a Windows user's temp folder, by its WSL path, for the PNG crop answers with. Null where there is none. */
function windowsTemp(): string | null {
  try {
    const users = "/mnt/c/Users";
    const temp = readdirSync(users).map((u) => join(users, u, "AppData", "Local", "Temp")).find((t) => existsSync(t));
    if (!temp) return null;
    mkdirSync(join(temp, "cleat"), { recursive: true });
    return mkdtempSync(join(temp, "cleat", "snip-ui-"));
  } catch {
    return null;
  }
}

const dir = mkdtempSync(join(tmpdir(), "cleat-snip-ui-"));
for (const name of ["alpha", "beta"]) mkdirSync(join(dir, name));
const env = { CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces: ["gone", "alpha", "beta"].map((name) => ({ name, path: join(dir, name), ...(name === "beta" ? { agent: "codex" } : {}) })) }));
const runner = startServer(loadConfig(env));
const shots = join(dir, "screenshots");
mkdirSync(shots);

const SIZE = { width: 1280, height: 800 };
const SCALE = 1.25;
const capture = `data:image/png;base64,${png(SIZE.width * SCALE, SIZE.height * SCALE).toString("base64")}`;
const wsl = existsSync("/mnt/c");
const folder = wsl ? windowsTemp() : null;
// What crop answers: the Windows path of a real PNG, as the shell's does; off WSL, the PNG's own
// path directly in <temp>/cleat, where the macos and linux layouts' runner takes a snip.
const cropFile = folder ? join(folder, "snip-20261113-120000-000.png") : wsl ? null : join(tmpdir(), "cleat", `snip-ui-${process.pid}.png`);
if (cropFile) {
  mkdirSync(join(cropFile, ".."), { recursive: true });
  writeFileSync(cropFile, png(8, 8));
}
const cropAnswer = cropFile && folder ? Bun.spawnSync(["wslpath", "-w", cropFile]).stdout.toString().trim() : cropFile;
/** True for the snip's picture as the runner stored it: the PNG crop answered, or the runner's copy of it in its images folder. */
const isSnip = (path: unknown) => typeof path === "string" && (path === cropFile || (path.startsWith(join(env.CLEAT_DATA_DIR, "images")) && path.endsWith(".png")));

const sessions = async () => ((await (await fetch(`${runner.url}/api/sessions`)).json()) as SessionsResponse).sessions;
const userEvents = async (id: string) => ((await (await fetch(`${runner.url}/api/sessions/${id}/events`)).json()) as EventsResponse).events.flatMap((e) => (e.kind === "user" ? [e] : []));
const requested: string[] = [];

/** A page with the stand-in bridge. `crops` and `closes` record what the page asked of it. */
async function open(colorScheme: "light" | "dark", bridge = true, reducedMotion: "reduce" | "no-preference" = "no-preference") {
  const context = await browser.newContext({ viewport: SIZE, colorScheme, deviceScaleFactor: SCALE, reducedMotion });
  context.on("request", (r) => requested.push(r.url()));
  const page = await context.newPage();
  const seen = { crops: [] as Rect[], closes: 0 };
  if (bridge) {
    await page.exposeFunction("__snipCrop", ((rect: Rect) => {
      seen.crops.push(rect);
      if (!cropAnswer) throw new Error("no Windows temp folder");
      return cropAnswer;
    }) as never);
    await page.exposeFunction("__snipClose", (() => {
      seen.closes++;
    }) as never);
    await page.addInitScript((url: string) => {
      const w = window as unknown as Record<string, unknown> & { __snipCrop(r: unknown): Promise<string>; __snipClose(): void };
      w.cleatSnip = { getCapture: async () => url, crop: (r: unknown) => w.__snipCrop(r), close: () => void w.__snipClose() };
    }, capture);
  }
  await page.goto(`${runner.url}/assets/snip.html`);
  if (bridge) await page.waitForFunction(() => (window as unknown as { snipReady?: Promise<boolean> }).snipReady?.then((ok) => ok));
  await page.waitForFunction(() => !["", "No workspace"].includes(document.querySelector("#workspace-name")?.textContent ?? ""), undefined, { timeout: 3000 }).catch(() => {});
  return { page, seen };
}
/** An empty page to lay a frame strip out on. */
const blank = async () => (await (await browser.newContext({ viewport: { width: 1200, height: 400 }, colorScheme: "light" })).newPage()) as unknown as FramePage;
/** Waits up to 2s for the bridge's close(). */
async function closed(seen: { closes: number }) {
  for (let i = 0; i < 20 && seen.closes === 0; i++) await Bun.sleep(100);
  return seen.closes;
}

const state = () => {
  const box = document.querySelector<HTMLElement>("#box")!;
  const rect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  return {
    focus: document.activeElement?.id ?? "",
    boxShown: !box.hidden,
    agent: document.querySelector<HTMLElement>("#agent")!.dataset.agent ?? null,
    placeholder: document.querySelector<HTMLTextAreaElement>("#task")!.placeholder,
    footFits: (() => {
      const foot = document.querySelector(".foot")!;
      return foot.scrollWidth <= foot.clientWidth;
    })(),
    // Where the box is laid out: its spring (a transform) doesn't move this.
    box: { x: box.offsetLeft, y: box.offsetTop, width: box.offsetWidth, height: box.offsetHeight },
    drawn: rect(box),
    placement: box.dataset.placement ?? "",
    selection: document.querySelector<HTMLElement>("#selection")!.hidden ? null : rect(document.querySelector("#selection")!),
    size: document.querySelector<HTMLElement>("#size")!.hidden ? null : document.querySelector("#size")!.textContent,
    sizeAt: rect(document.querySelector("#size")!),
    hint: document.querySelector<HTMLElement>("#hint")!.hidden ? null : document.querySelector("#hint")!.textContent,
    clip: document.querySelector<HTMLElement>("#shade")!.style.clipPath,
    task: document.querySelector<HTMLTextAreaElement>("#task")!.value,
    workspace: document.querySelector("#workspace-name")!.textContent,
    status: document.querySelector("#status")!.textContent ?? "",
    statusKind: document.querySelector<HTMLElement>("#status")!.dataset.kind ?? "",
    image: document.querySelector<HTMLImageElement>("#frozen")!.naturalWidth,
    overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
    cursor: getComputedStyle(document.body).cursor,
  };
};
/** How the selection, its marks, its label and the dim are drawn, and what is animating. */
const look = () => {
  const css = (sel: string) => getComputedStyle(document.querySelector(sel)!);
  const rgba = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
  const box = document.querySelector<HTMLElement>("#box")!;
  return {
    // The edge is the first shadow: a ring with no offset or blur, spread one device pixel.
    edge: rgba(css("#selection").boxShadow.split(/,(?![^(]*\))/)[0]!.match(/rgba?\([^)]*\)/)?.[0] ?? ""),
    edgeSpread: parseFloat(css("#selection").boxShadow.split(/,(?![^(]*\))/)[0]!.replace(/rgba?\([^)]*\)/, "").trim().split(/\s+/)[3] ?? "NaN"),
    outlineStyle: css("#selection").outlineStyle,
    corner: rgba(css(".corner").borderTopColor),
    label: rgba(css("#size").color),
    labelBg: rgba(css("#size").backgroundColor),
    glow: css("#selection").boxShadow,
    dim: Number(css("#shade").opacity),
    boxAnimations: box.getAnimations().map((a) => ({ name: (a as CSSAnimation).animationName, easing: String((a.effect as KeyframeEffect).getKeyframes()[0]?.easing ?? ""), duration: Number((a.effect as KeyframeEffect).getTiming().duration) })),
    cornerAnimations: document.querySelector("#selection")!.getAnimations({ subtree: true }).map((a) => (a as CSSAnimation).animationName),
    selectionMoves: document.querySelector("#selection")!.getAnimations().length + getComputedStyle(document.querySelector("#selection")!).transitionDuration.split(",").filter((d) => parseFloat(d) > 0).length,
    boxTransform: getComputedStyle(box).transform,
    dpr: devicePixelRatio,
  };
};
/** A colour with no hue: its red, green and blue within 2 of each other. */
const neutral = (c: number[]) => c.length >= 3 && Math.max(c[0]!, c[1]!, c[2]!) - Math.min(c[0]!, c[1]!, c[2]!) <= 2;
async function shot(page: Page, name: string): Promise<void> {
  await atRest(page as unknown as FramePage);
  const path = join(shots, `${name}.png`);
  await page.screenshot({ path });
  console.log(`screenshot: ${path}`);
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}
const near = (a: number, b: number) => Math.abs(a - b) <= 1;

try {
  if (!cropAnswer) console.log("note: no Windows temp folder under /mnt/c: the sessions can't carry an image, and those checks fail");

  // Light: the frozen screen, then a drag.
  const { page, seen } = await open("light");
  let s = await page.evaluate(state);
  check("the frozen image is the capture, at the display's device pixels", s.image === SIZE.width * SCALE, String(s.image));
  check("before a press: the hint, the whole screen dimmed, no box, a crosshair", s.hint !== null && s.clip === "" && !s.boxShown && s.selection === null && s.cursor === "crosshair", JSON.stringify(s));
  check("nothing scrolls", !s.overflow);
  await shot(page, "light-start");

  // Mid-drag: the selection is where the pointer is, with nothing easing it there.
  await page.mouse.move(200, 150);
  await page.mouse.down();
  await page.mouse.move(450, 330, { steps: 5 });
  s = await page.evaluate(state);
  let l = await page.evaluate(look);
  check("while dragging, the selection follows the pointer exactly, with no animation or transition on it", s.selection !== null && near(s.selection.x + s.selection.width, 450) && near(s.selection.y + s.selection.height, 330) && l.selectionMoves === 0 && !s.boxShown, JSON.stringify({ sel: s.selection, moves: l.selectionMoves }));
  await page.mouse.move(600, 400, { steps: 3 });
  await page.mouse.up();
  s = await page.evaluate(state);
  l = await page.evaluate(look);
  check("the drag draws the selection where the pointer went", s.selection !== null && near(s.selection.x, 200) && near(s.selection.y, 150) && near(s.selection.width, 400) && near(s.selection.height, 250), JSON.stringify(s.selection));
  // On the device pixels the crop takes: 150 CSS px is 187.5 device px, so the edge is at 187 (149.6).
  check("the selection is cut out of the dim, on whole device pixels", s.clip.includes("evenodd") && /M\s*200\s+149\.6\s*H\s*600\s*V\s*400\s*H\s*200\s*Z/.test(s.clip), s.clip);
  check("the edge is a light neutral hairline of one device pixel, no accent", l.outlineStyle === "none" && neutral(l.edge) && l.edge[0]! >= 230 && Math.abs(l.edgeSpread - 1 / SCALE) < 0.01, JSON.stringify({ edge: l.edge, spread: l.edgeSpread }));
  check("the corner marks are the same neutral light", neutral(l.corner) && l.corner[0]! >= 230, JSON.stringify(l.corner));
  check("the size label is neutral too", neutral(l.label) && neutral(l.labelBg), JSON.stringify({ label: l.label, bg: l.labelBg }));
  check("the rest is dimmed by about half, and nothing glows inside the edge", l.dim >= 0.45 && l.dim <= 0.6 && !/inset/.test(l.glow), JSON.stringify({ dim: l.dim, glow: l.glow }));
  const pop = l.boxAnimations.find((a) => a.name === "box-pop");
  check("on release the box springs in: a linear() curve, about 530ms, with a fade", pop !== undefined && pop.easing.startsWith("linear(") && pop.duration >= 480 && pop.duration <= 580 && l.boxAnimations.some((a) => a.name === "fade-in"), JSON.stringify(l.boxAnimations));
  check("and the selection's corners settle on a spring", l.cornerAnimations.filter((n) => n.startsWith("corner-")).length === 4, JSON.stringify(l.cornerAnimations));
  check("its size is shown in device pixels", s.size === "500 × 313", String(s.size));
  check("the size label sits just above its top left corner", near(s.sizeAt.x, 200) && s.sizeAt.y + s.sizeAt.height <= 150 && s.sizeAt.y > 120, JSON.stringify(s.sizeAt));
  const centre = (r: Rect) => r.x + r.width / 2;
  check("on release the box appears below the selection, centred on it", s.boxShown && s.placement === "below" && s.selection !== null && near(centre(s.box), centre(s.selection)) && near(s.box.y, 408), JSON.stringify({ placement: s.placement, box: s.box, selection: s.selection }));
  check("the box has the focus at once", s.focus === "task", s.focus);
  check("the hint is gone", s.hint === null);
  check("the workspace chip shows the first that exists (none used yet)", s.workspace === "alpha", String(s.workspace));
  // The frames of what release started, while it is still running: the box and the corners.
  const times = [0, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350];
  const pad = 24;
  await pauseAll(page as unknown as FramePage);
  const boxClip = { x: s.box.x - pad, y: s.box.y - pad, width: s.box.width + pad * 2, height: s.box.height + pad * 2 };
  const boxFrames = await frameStrip(page as unknown as FramePage, await blank(), { selector: "#box", clip: boxClip, times, path: join(shots, "strip-prompt-appearing.png"), title: "The snip's prompt box springing in (box-pop on --ease-bouncy)" });
  console.log(`screenshot: ${join(shots, "strip-prompt-appearing.png")}`);
  const cornerClip = { x: 200 - pad, y: 150 - pad, width: 64, height: 48 };
  const cornerFrames = await frameStrip(page as unknown as FramePage, await blank(), { selector: ".corner", clip: cornerClip, times, path: join(shots, "strip-selection-settling.png"), title: "The selection's top left corner settling (corner-tl on --ease-bouncy), at 4x", zoom: 4 });
  console.log(`screenshot: ${join(shots, "strip-selection-settling.png")}`);
  check("the frame strips stepped the running springs", boxFrames >= 2 && cornerFrames === 4, `${boxFrames} ${cornerFrames}`);
  s = await page.evaluate(state);
  check("once settled, the box is drawn where it is laid out", near(s.drawn.x, s.box.x) && near(s.drawn.y, s.box.y) && near(s.drawn.width, s.box.width), JSON.stringify({ drawn: s.drawn, box: s.box }));
  check("and the focus is still in the task box", s.focus === "task", s.focus);
  await shot(page, "light-selected");

  await page.keyboard.type("What is in this area?");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Be brief.");
  s = await page.evaluate(state);
  check("typing goes into the box, Shift+Enter is a new line, and the box grows", s.task === "What is in this area?\nBe brief." && s.box.height > 80 && seen.crops.length === 0, JSON.stringify({ task: s.task, h: s.box.height }));
  await page.keyboard.press("Tab");
  s = await page.evaluate(state);
  check("Tab switches the workspace, and the focus stays in the box", s.workspace === "beta" && s.focus === "task", `${s.workspace} ${s.focus}`);
  check("the agent switch follows the workspace: beta runs on Codex", s.agent === "codex" && s.placeholder === "What should Codex do with this?", JSON.stringify([s.agent, s.placeholder]));
  check("the box's foot holds the workspace, the agent and the hints without overflowing", s.footFits);
  await shot(page, "light-codex");
  await page.keyboard.press("Alt+A");
  s = await page.evaluate(state);
  check("Alt+A flips it to Claude Code, and nothing is typed", s.agent === "claude" && s.task === "What is in this area?\nBe brief.", JSON.stringify([s.agent, s.task]));
  await page.keyboard.press("Alt+A");
  check("Alt+A again turns it back to Codex", (await page.evaluate(state)).agent === "codex");
  await page.keyboard.press("ControlOrMeta+1");
  check("⌘1 can't pick the missing workspace", (await page.evaluate(state)).workspace === "beta");
  await page.keyboard.press("ControlOrMeta+2");
  check("⌘2 picks the second", (await page.evaluate(state)).workspace === "alpha");
  await page.keyboard.press("Shift+Tab");
  check("Shift+Tab goes back round", (await page.evaluate(state)).workspace === "beta");
  await shot(page, "light-typed");

  // Dragging again replaces the selection and keeps the text.
  await drag(page, { x: 700, y: 300 }, { x: 300, y: 100 });
  s = await page.evaluate(state);
  check("a second drag replaces the selection, and the text is kept", s.selection !== null && near(s.selection.x, 300) && near(s.selection.y, 100) && near(s.selection.width, 400) && near(s.selection.height, 200) && s.task.startsWith("What is in this area?") && s.focus === "task", JSON.stringify(s.selection));

  // An error: the runner can't be reached. Shown in the box, the text kept, nothing closed.
  await page.route("**/api/sessions", (route) => route.abort());
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#status")!.dataset.kind === "error", undefined, { timeout: 3000 }).catch(() => {});
  s = await page.evaluate(state);
  check("an unreachable runner shows in the box, the text is kept and nothing closes", s.status === "Couldn't start: the runner is not reachable" && s.task.startsWith("What is in this area?") && seen.closes === 0, JSON.stringify({ status: s.status, closes: seen.closes }));
  await shot(page, "light-error");
  await page.unroute("**/api/sessions");

  // Enter: crop with the selection, one session with imagePath, then close.
  const before = (await sessions()).length;
  await page.keyboard.press("Enter");
  for (let i = 0; i < 30 && seen.closes === 0; i++) await Bun.sleep(100);
  const list = await sessions();
  check("Enter crops the selection once, in CSS pixels of the display (the shell turns them into device pixels)", seen.crops.length === 1 && JSON.stringify(seen.crops[0]) === JSON.stringify({ x: 300, y: 100, width: 400, height: 200 }), JSON.stringify(seen.crops));
  check("Enter starts one session", list.length === before + 1, `${list.length - before} started`);
  const started = list.find((x) => x.title === "What is in this area?");
  const user = started ? await userEvents(started.id) : [];
  check("in the chosen workspace", started?.workspace === "beta", String(started?.workspace));
  check("on the agent the switch showed, Codex", started?.agent === "codex", String(started?.agent));
  check("with the snip as its imagePath, apart from the text", user[0]?.text === "What is in this area?\nBe brief." && isSnip(user[0]?.imagePath), JSON.stringify(user));
  check("then the overlays close", seen.closes === 1, String(seen.closes));
  await page.close();

  // Dark: a click without dragging takes the whole image; the box goes inside it.
  const whole = await open("dark");
  await shot(whole.page, "dark-start");
  await whole.page.mouse.click(640, 400);
  s = await whole.page.evaluate(state);
  check("a click without dragging selects the whole display", s.selection !== null && s.selection.x === 0 && s.selection.y === 0 && s.selection.width === SIZE.width && s.selection.height === SIZE.height, JSON.stringify(s.selection));
  check("its size is the whole image's", s.size === "1600 × 1000", String(s.size));
  check("the box goes inside it, at the bottom, centred, focused", s.placement === "inside" && near(s.box.x + s.box.width / 2, 640) && near(s.box.y + s.box.height, SIZE.height - 8) && s.focus === "task", JSON.stringify({ placement: s.placement, box: s.box }));
  check("a second visit preselects the workspace last used", s.workspace === "beta", String(s.workspace));
  await whole.page.keyboard.type("Describe the whole screen");
  await shot(whole.page, "dark-whole");
  await whole.page.keyboard.press("Enter");
  for (let i = 0; i < 30 && whole.seen.closes === 0; i++) await Bun.sleep(100);
  check("Enter crops the whole image", JSON.stringify(whole.seen.crops) === JSON.stringify([{ x: 0, y: 0, width: SIZE.width, height: SIZE.height }]), JSON.stringify(whole.seen.crops));
  check("and starts a session", (await sessions()).some((x) => x.title === "Describe the whole screen") && whole.seen.closes === 1);
  await whole.page.close();

  // A reply (D0072): ⌘K turns the target to the session the dock was left on, a picker finds the
  // others, and Enter sends the task and the snip to it. The older session is the dock's, so it is
  // offered before the newest.
  const left = (await sessions()).find((x) => x.title === "What is in this area?")!;
  const newest = (await sessions()).find((x) => x.title === "Describe the whole screen")!;
  for (let i = 0; i < 30 && (await sessions()).some((x) => x.status === "running"); i++) await Bun.sleep(100);
  const answer = await open("light");
  const rp = answer.page;
  await rp.evaluate((id: string) => localStorage.setItem("cleat.dock.session", id), left.id);
  await drag(rp, { x: 300, y: 200 }, { x: 700, y: 450 });
  const reply = () => ({
    picker: !document.querySelector<HTMLElement>("#picker")!.hidden,
    focus: document.activeElement?.id ?? "",
    rows: [...document.querySelectorAll<HTMLElement>("#targets [role=option]")].map((r) => r.dataset.id),
    highlighted: document.querySelector<HTMLElement>('#targets [aria-selected="true"]')?.dataset.id ?? null,
    chip: document.querySelector("#workspace-name")!.textContent,
    glyph: !document.querySelector<HTMLElement>("#target-agent")!.hidden,
    agentSwitch: !document.querySelector<HTMLElement>("#agent")!.hidden,
    keys: document.querySelector("#keys")!.textContent,
    status: document.querySelector("#status")!.textContent ?? "",
    anyway: (() => {
      // Shown whole: inside the status line, not cut off by it.
      const button = document.querySelector("#status .send-anyway");
      const line = document.querySelector("#status")!.getBoundingClientRect();
      const at = button?.getBoundingClientRect();
      return Boolean(at && at.width > 0 && at.right <= line.right + 0.5);
    })(),
    task: document.querySelector<HTMLTextAreaElement>("#task")!.value,
    footFits: (() => {
      const foot = document.querySelector(".foot")!;
      return foot.scrollWidth <= foot.clientWidth;
    })(),
  });
  let r = await rp.evaluate(reply);
  check("the target is a new task at first, the reply key in the hint line", r.chip === "beta" && !r.glyph && r.agentSwitch && /K\s*reply/.test(r.keys ?? ""), JSON.stringify(r));
  await rp.keyboard.press("ControlOrMeta+K");
  await rp.waitForFunction(() => !document.querySelector<HTMLElement>("#picker")!.hidden, undefined, { timeout: 3000 }).catch(() => {});
  r = await rp.evaluate(reply);
  check("⌘K opens the picker on the session the dock was left on, first and highlighted, the newest next", r.picker && r.focus === "find" && r.rows[0] === left.id && r.rows[1] === newest.id && r.highlighted === left.id, JSON.stringify(r));
  check("and the chip already replies to it, with its agent's glyph and no agent switch", r.chip === left.title && r.glyph && !r.agentSwitch, JSON.stringify(r));
  await shot(rp, "light-reply-picker");
  await rp.keyboard.type("whole");
  r = await rp.evaluate(reply);
  check("the find narrows the rows", JSON.stringify(r.rows) === JSON.stringify([newest.id]) && r.highlighted === newest.id, JSON.stringify(r.rows));
  await rp.keyboard.press("Escape");
  r = await rp.evaluate(reply);
  check("Esc in the picker goes back to the box, the offered session kept, nothing closed", !r.picker && r.focus === "task" && r.chip === left.title && answer.seen.closes === 0, JSON.stringify(r));
  await rp.keyboard.press("ControlOrMeta+K");
  r = await rp.evaluate(reply);
  check("⌘K again goes back to a new task", !r.picker && r.chip === "beta" && !r.glyph && r.agentSwitch && r.focus === "task", JSON.stringify(r));
  await rp.keyboard.press("ControlOrMeta+K");
  await rp.waitForFunction(() => !document.querySelector<HTMLElement>("#picker")!.hidden, undefined, { timeout: 3000 }).catch(() => {});
  await rp.keyboard.press("ArrowDown");
  await rp.keyboard.press("Enter");
  r = await rp.evaluate(reply);
  check("Down and Enter in the picker take the next session", !r.picker && r.chip === newest.title && r.focus === "task" && answer.seen.closes === 0, JSON.stringify(r));
  await rp.evaluate(() => document.querySelector<HTMLElement>("#workspace")!.click());
  r = await rp.evaluate(reply);
  check("a click on the chip goes back to a new task", r.chip === "beta" && !r.glyph, JSON.stringify(r));
  await rp.keyboard.press("ControlOrMeta+K");
  await rp.waitForFunction(() => !document.querySelector<HTMLElement>("#picker")!.hidden, undefined, { timeout: 3000 }).catch(() => {});
  await rp.keyboard.press("Enter");
  await rp.keyboard.type("This button is misaligned");
  await rp.keyboard.press("Tab");
  await rp.keyboard.press("Alt+A");
  r = await rp.evaluate(reply);
  check("in reply mode Tab and Alt+A change nothing", r.chip === left.title && !r.agentSwitch && r.task === "This button is misaligned", JSON.stringify(r));
  check("the reply's foot fits", r.footFits && /K\s*new task/.test(r.keys ?? ""), JSON.stringify(r));
  await shot(rp, "light-reply");

  // Refused while a turn runs, then as open in a terminal (each answered by a stand-in), then sent anyway.
  const bodies: unknown[] = [];
  let refusals = [{ error: "a turn is running: wait for it to finish" }, { error: "it looks open in a terminal: reply with force to continue it here anyway" }];
  await rp.route("**/messages", (route) => {
    bodies.push(JSON.parse(route.request().postData() ?? "null"));
    const next = refusals.shift();
    return next ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify(next) }) : route.continue();
  });
  await rp.keyboard.press("Enter");
  await rp.waitForFunction(() => document.querySelector<HTMLElement>("#status")!.dataset.kind === "error", undefined, { timeout: 3000 }).catch(() => {});
  r = await rp.evaluate(reply);
  check("a 409 while a turn runs says so in the runner's words, the task kept, nothing closed", r.status === "Couldn't send: a turn is running: wait for it to finish" && !r.anyway && r.task === "This button is misaligned" && answer.seen.closes === 0, JSON.stringify(r));
  await rp.evaluate(() => {
    document.querySelector<HTMLElement>("#status")!.dataset.kind = "";
  });
  await rp.keyboard.press("Enter");
  await rp.waitForFunction(() => Boolean(document.querySelector("#status .send-anyway")), undefined, { timeout: 3000 }).catch(() => {});
  r = await rp.evaluate(reply);
  check("a 409 as open in a terminal offers Send anyway, the task kept", r.anyway && r.status.startsWith("It looks open in a terminal.") && r.task === "This button is misaligned" && answer.seen.closes === 0, JSON.stringify(r));
  await shot(rp, "light-reply-anyway");
  await rp.evaluate(() => document.querySelector<HTMLElement>("#status .send-anyway")!.click());
  await closed(answer.seen);
  check("Send anyway sends it again with force", bodies.length === 3 && (bodies[2] as { force?: boolean }).force === true && (bodies[0] as { force?: boolean }).force === undefined, JSON.stringify(bodies));
  check("each with the task and the snip's path, cropped once", (bodies as { prompt: string; imagePath: string }[]).every((b) => b.prompt === "This button is misaligned" && b.imagePath === cropAnswer) && answer.seen.crops.length === 1, JSON.stringify({ bodies, crops: answer.seen.crops }));
  const replied = await userEvents(left.id);
  check("the reply reached the session, with the snip", replied.some((e) => e.text === "This button is misaligned" && isSnip(e.imagePath)), JSON.stringify(replied));
  check("then the overlays close, and the dock opens on that session next", answer.seen.closes === 1 && (await rp.evaluate(() => localStorage.getItem("cleat.dock.session"))) === left.id);
  check("no new session was started", !(await sessions()).some((x) => x.title === "This button is misaligned"));
  await rp.close();
  refusals = [];

  // Dark: a selection in the bottom right corner puts the box above it; Esc closes without a crop.
  const corner = await open("dark");
  await drag(corner.page, { x: 1250, y: 780 }, { x: 900, y: 560 });
  s = await corner.page.evaluate(state);
  check("at the bottom right corner the box goes above the selection, on screen", s.placement === "above" && near(s.box.y + s.box.height, 552) && s.box.x + s.box.width <= SIZE.width - 8 + 1, JSON.stringify({ placement: s.placement, box: s.box }));
  check("with the box above, the size label is inside the selection's corner", s.sizeAt.x >= 900 && s.sizeAt.y >= 560, JSON.stringify(s.sizeAt));
  await corner.page.keyboard.type("This button");
  await shot(corner.page, "dark-corner");
  await corner.page.keyboard.press("Escape");
  await closed(corner.seen);
  check("Esc closes, and nothing was cropped or started", corner.seen.closes === 1 && corner.seen.crops.length === 0 && !(await sessions()).some((x) => x.title === "This button"), JSON.stringify(corner.seen));
  await corner.page.close();

  // Esc before any selection closes too.
  const early = await open("light");
  await early.page.keyboard.press("Escape");
  await closed(early.seen);
  check("Esc before any press closes", early.seen.closes === 1);
  await early.page.close();

  // Light, top edge: the box goes below a selection at the top.
  const top = await open("light");
  await drag(top.page, { x: 900, y: 0 }, { x: 1280, y: 120 });
  s = await top.page.evaluate(state);
  check("at the top right the box goes below, kept on screen", s.placement === "below" && s.box.x + s.box.width <= SIZE.width - 8 + 1 && near(s.box.y, 128), JSON.stringify({ placement: s.placement, box: s.box }));
  check("at the top edge the size label is inside the selection", s.sizeAt.y >= 0 && s.sizeAt.y < 20, JSON.stringify(s.sizeAt));
  await shot(top.page, "light-top-right");
  await top.page.close();

  // Esc fades the marks out before the window goes: soft, and quick.
  const soft = await open("light");
  await drag(soft.page, { x: 300, y: 200 }, { x: 700, y: 450 });
  await Bun.sleep(450);
  const t0 = Date.now();
  await soft.page.keyboard.press("Escape");
  const fading = await soft.page.evaluate(() => document.querySelector("#shade")!.getAnimations().map((a) => (a as CSSAnimation).animationName));
  check("Esc first fades the dim, the edge and the box out", soft.seen.closes === 0 && fading.includes("fade-out"), JSON.stringify({ closes: soft.seen.closes, fading }));
  await closed(soft.seen);
  check("then closes, within a quarter second", soft.seen.closes === 1 && Date.now() - t0 < 250 + 100, `${Date.now() - t0}ms`);
  await soft.page.close();

  // The line under the task holds whatever the names are: the longest agent, a workspace's name that goes on and on.
  const long = await open("light");
  await drag(long.page, { x: 300, y: 200 }, { x: 700, y: 450 });
  await long.page.keyboard.press("ControlOrMeta+2");
  const fits = () => {
    const foot = document.querySelector(".foot")!.getBoundingClientRect();
    const keys = document.querySelector("#keys")!.getBoundingClientRect();
    const agent = document.querySelector("#agent")!.getBoundingClientRect();
    return document.querySelector(".foot")!.scrollWidth <= document.querySelector(".foot")!.clientWidth && agent.right <= keys.left && keys.right <= foot.right;
  };
  check("the foot holds Claude Code and its keys", (await long.page.evaluate(state)).agent === "claude" && (await long.page.evaluate(fits)));
  await long.page.evaluate(() => {
    document.querySelector("#workspace-name")!.textContent = "a-workspace-with-a-name-that-goes-on-and-on-well-past-the-box";
  });
  check("and a very long name is cut short, never the keys", await long.page.evaluate(fits));
  await shot(long.page, "light-long-name");

  // Sent, the box lets go: it draws together up to the middle of the screen's top, where the notch is.
  await long.page.keyboard.type("Let go");
  await long.page.evaluate(() => {
    const w = window as unknown as { __frames: { x: number; y: number; width: number; opacity: number }[] };
    w.__frames = [];
    const box = document.querySelector<HTMLElement>("#box")!;
    const look = () => {
      if (box.dataset.leaving !== undefined) {
        const r = box.getBoundingClientRect();
        w.__frames.push({ x: r.x + r.width / 2, y: r.y, width: r.width, opacity: Number(getComputedStyle(box).opacity) });
      }
      requestAnimationFrame(look);
    };
    look();
  });
  const pressed = Date.now();
  await long.page.keyboard.press("Enter");
  await closed(long.seen);
  const took = Date.now() - pressed;
  const path = await long.page.evaluate(() => (window as unknown as { __frames: { x: number; y: number; width: number; opacity: number }[] }).__frames);
  const end = path.at(-1);
  check("sent, the box draws together and goes up to the middle of the top, then the overlays close", long.seen.closes === 1 && path.length > 5 && end !== undefined && Math.abs(end.x - SIZE.width / 2) < 40 && end.y < 80 && end.width < 160 && path.every((f, i) => i === 0 || f.y <= path[i - 1]!.y + 0.5), JSON.stringify({ n: path.length, first: path[0], end }));
  check(`and nothing waits for it (${took} ms from Enter)`, took < 900, `${took}ms`);
  const strip: string[] = [];
  for (const t of [0, 80, 160, 220, 260, 300]) {
    await (long.page as unknown as FramePage).evaluate((at) => {
      for (const a of document.getAnimations()) {
        a.pause();
        a.currentTime = at;
      }
    }, t);
    strip.push(Buffer.from(await long.page.screenshot({})).toString("base64"));
  }
  const laid = await blank();
  await laid.setContent(`<body style="margin:0;background:#777;display:grid;grid-template-columns:repeat(2,590px);gap:8px">${strip.map((f) => `<img style="width:590px" src="data:image/png;base64,${f}">`).join("")}</body>`);
  await laid.screenshot({ path: join(shots, "strip-let-go.png"), fullPage: true });
  console.log(`screenshot: ${join(shots, "strip-let-go.png")}`);
  await laid.close();
  await long.page.close();

  // What is sent is fixed at Enter; what is typed while the runner thinks is the next task's, about the same snip.
  for (const fails of [false, true]) {
    const on = await open(fails ? "dark" : "light");
    await drag(on.page, { x: 300, y: 200 }, { x: 700, y: 450 });
    const sent: { prompt: string }[] = [];
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    await on.page.route("**/api/sessions", (route) => {
      if (route.request().postData() === null) return route.continue();
      sent.push(JSON.parse(route.request().postData()!));
      void gate.then(() => (fails && sent.length === 1 ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "the disk is full" }) }) : route.continue()));
    });
    await on.page.keyboard.type("first task");
    const height = () => on.page.evaluate(() => document.querySelector("#box")!.getBoundingClientRect().height);
    const was = await height();
    await on.page.keyboard.press("Enter");
    await Bun.sleep(80);
    check("while it starts the task shows where it was, the box its size", (await on.page.evaluate(() => document.querySelector(".sent")?.textContent)) === "first task" && near(await height(), was), `${await height()} / ${was}`);
    await on.page.keyboard.type("second");
    go();
    await Bun.sleep(300);
    await on.page.keyboard.type(" task");
    const now = await on.page.evaluate(() => ({ task: document.querySelector<HTMLTextAreaElement>("#task")!.value, status: document.querySelector("#status")!.textContent }));
    check("only the first was sent, and the box stays", sent.length === 1 && sent[0]!.prompt === "first task" && on.seen.closes === 0, JSON.stringify(sent));
    if (fails) check("failed, the first is back above the second", now.task === "first task\n\nsecond task" && now.status === "Couldn't start: the disk is full. That task is back, above the new one", JSON.stringify(now));
    else {
      check("started, the second is there to send", now.task === "second task" && now.status === "Started. Enter sends this one, with the same snip", JSON.stringify(now));
      await shot(on.page, "light-typed-on");
      await on.page.keyboard.press("Enter");
      await closed(on.seen);
      check("and goes as a task of its own, then the snip closes", sent.length === 2 && sent[1]!.prompt === "second task" && on.seen.closes === 1 && on.seen.crops.length === 1, JSON.stringify(sent));
    }
    await on.page.close();
  }

  // Reduced motion: the box only fades in; nothing grows, rises or bounces.
  const still = await open("dark", true, "reduce");
  await drag(still.page, { x: 300, y: 200 }, { x: 700, y: 450 });
  l = await still.page.evaluate(look);
  check("with prefers-reduced-motion the box fades in, short and linear, and doesn't move", l.boxAnimations.length === 1 && l.boxAnimations[0]!.name === "fade-in" && l.boxAnimations[0]!.easing === "linear" && l.boxAnimations[0]!.duration <= 150 && l.boxTransform === "none" && l.cornerAnimations.length === 0, JSON.stringify(l));
  s = await still.page.evaluate(state);
  check("and the box is still centred and focused", s.selection !== null && near(centre(s.box), centre(s.selection)) && s.focus === "task", JSON.stringify({ box: s.box, sel: s.selection }));
  await still.page.close();

  // No bridge (a plain browser): the page says it opens from the shell, and does nothing.
  const plain = await open("light", false);
  s = await plain.page.evaluate(state);
  check("without the shell's bridge the page says where it opens from", (s.hint ?? "").includes("its own hotkey"), String(s.hint));
  await plain.page.close();

  const elsewhere = requested.filter((u) => !/^(?:data|blob|about):/.test(u) && new URL(u).hostname !== "127.0.0.1");
  check("no request left 127.0.0.1", requested.length > 0 && elsewhere.length === 0, elsewhere.join(" "));
} catch (e) {
  check("the run finished", false, (e as Error).stack ?? String(e));
} finally {
  await browser.close();
  await runner.stop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  else if (cropFile) rmSync(cropFile, { force: true });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
