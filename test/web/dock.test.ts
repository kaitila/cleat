// The dock: its files are served by the runner, its pure logic (what the pill says, the peek queue,
// when it may close) does what the page relies on, its sizes are the shell's, and its sources keep
// the rule a reader can't see on the page: untrusted text never becomes markup.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chatSize, DOCK_SIZES as SHELL_SIZES, DOCK_STATES, DOCK_WINDOW as SHELL_WINDOW, dockSizes as shellDockSizes, dockWindow as shellDockWindow, islandRect as shellIslandRect, NOTCH_WING as SHELL_WING } from "../../shell/src/dock";
import { dockUrl } from "../../shell/src/origin";
import {
  CLOSE_MS,
  DOCK_SIZES,
  DOCK_WINDOW,
  OPEN_MS,
  PEEK_MAX,
  PEEK_MS,
  QUIET_HEIGHT,
  ASK_GUARD_MS,
  RETURN_MS,
  asPeek,
  clickAction,
  dockSizes,
  dockWindow,
  parseChat,
  dockWorkspaces,
  enqueue,
  inWorkspace,
  islandRect,
  islandSize,
  mayClose,
  nextPeek,
  NOTCH_WING,
  pillRoom,
  wingFor,
  onIsland,
  showsWings,
  parseNotch,
  peekOver,
  peekWords,
  opening,
  failedUnseen,
  pillOf,
  asideMove,
  asidePill,
  preselect,
  SESSION_KEY,
  dockKey,
  dockOrder,
  othersWaiting,
  justStarted,
  STARTED_MS,
  savedSession,
  saveSession,
  stepSession,
  savedWorkspace,
  saveWorkspace,
  WORKSPACE_KEY,
  type Peek,
} from "../../src/web/dock-state.js";
import { glanceOf } from "../../src/web/states.js";
import { testRunner } from "../runner/helpers";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const source = (file: string) => readFileSync(join(WEB, file), "utf8");
const noComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const at = (minutesAgo: number) => new Date(Date.UTC(2026, 10, 13, 12, 0) - minutesAgo * 60_000).toISOString();
const session = (id: string, status: string, minutesAgo = 0) => ({ id, status, updatedAt: at(minutesAgo) });
const peek = (sessionId: string, kind: Peek["kind"] = "finished", body = "body"): Peek => ({ kind, sessionId, title: `title ${sessionId}`, body });

describe("served by the runner", () => {
  const runner = testRunner();
  afterAll(() => runner.stop());

  test("/dock is the dock page and loads its stylesheets and module from /assets", async () => {
    const res = await runner.get("/dock");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    for (const asset of ["/assets/base.css", "/assets/dock.css", "/assets/dock.js"]) expect(html).toContain(asset);
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]+)"/g)) expect(url).toMatch(/^\/(?!\/)/);
  });

  test("the modules and the stylesheet are served with their types", async () => {
    for (const file of ["dock.js", "dock-state.js", "chat-format.js"]) {
      const res = await runner.get(`/assets/${file}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("javascript");
    }
    const css = await runner.get("/assets/dock.css");
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
  });

  test("every module the dock imports is one the runner serves", async () => {
    const imports = (file: string) => [...source(file).matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]!);
    expect(imports("dock.js")).toEqual(["ask-place.js", "chat-format.js", "chat-manage.js", "kept-replies.js", "reply-box.js", "questions.js", "agent.js", "keys.js", "shortcuts.js", "shortcuts-sheet.js", "states.js", "go-on.js", "next-steps.js", "pieces.js", "glances.js", "dock-state.js", "dock-press.js", "dock-sheet.js", "dock-add.js", "dock-first.js", "settings.js", "update.js", "dock-plugins.js", "ledge.js", "gone.js", "follow.js"]);
    expect(imports("dock-state.js")).toEqual(["chat-format.js", "keys.js", "states.js"]);
    for (const file of [...imports("dock.js"), ...imports("dock-state.js"), ...imports("dock-sheet.js")]) expect((await runner.get(`/assets/${file}`)).status).toBe(200);
  });

  test("the page passes the port's guard like every route: another origin is refused", async () => {
    const res = await fetch(`${runner.url}/dock`, { headers: { origin: "https://example.com" } });
    expect(res.status).toBe(403);
  });
});

describe("the contract with the shell", () => {
  test("the page's window and island sizes are the shell's", () => {
    expect(Object.keys(DOCK_SIZES)).toEqual([...DOCK_STATES]);
    expect(DOCK_SIZES).toEqual(SHELL_SIZES);
    expect(DOCK_WINDOW).toEqual({ ...SHELL_WINDOW });
    expect(DOCK_WINDOW).toEqual({ width: 960, height: 680 });
    expect(DOCK_SIZES).toEqual({ idle: { width: 164, height: 22 }, peek: { width: 460, height: 48 }, open: { width: 460, height: 480 }, chat: { width: 960, height: 680 }, first: { width: 460, height: 480 }, settings: { width: 580, height: 640 } });
    // The owner's limits: a pill of at most 24, a peek of at most 52, and nothing larger than the window.
    expect(DOCK_SIZES.idle.height).toBeLessThanOrEqual(24);
    expect(QUIET_HEIGHT).toBeLessThan(DOCK_SIZES.idle.height);
    expect(DOCK_SIZES.peek.height).toBeLessThanOrEqual(52);
    for (const state of DOCK_STATES) {
      expect(DOCK_SIZES[state].width).toBeLessThanOrEqual(DOCK_WINDOW.width);
      expect(DOCK_SIZES[state].height).toBeLessThanOrEqual(DOCK_WINDOW.height);
      expect(islandRect(state)).toEqual(shellIslandRect(state));
    }
  });

  test("out of a notch, the page's sizes and rectangles are the shell's, and it reads the notch from the address the shell gives", () => {
    const notch = { width: 179, height: 38 };
    expect(NOTCH_WING).toBe(SHELL_WING);
    expect(parseNotch(new URL(dockUrl("http://127.0.0.1:4777", notch)).search)).toEqual(notch);
    expect(parseNotch("")).toBeNull();
    for (const bad of ["?notch=179", "?notch=179x", "?notch=x38", "?notch=9x38", "?notch=179x8", "?notch=179x99", "?notch=1790x38", "?notch=179.5x38", "?notch=<b>x38"]) expect(parseNotch(bad)).toBeNull();
    expect(dockSizes(null)).toEqual(DOCK_SIZES);
    expect(dockSizes(notch)).toEqual(shellDockSizes(notch));
    for (const state of DOCK_STATES) {
      expect(islandRect(state, notch)).toEqual(shellIslandRect(state, { ...notch, x: 666.5 }));
      expect(islandRect(state, notch, undefined, true)).toEqual(shellIslandRect(state, { ...notch, x: 666.5 }, undefined, true));
      expect(dockSizes(notch)[state].width).toBeLessThanOrEqual(DOCK_WINDOW.width);
      expect(dockSizes(notch)[state].height).toBeLessThanOrEqual(DOCK_WINDOW.height);
    }
  });

  test("out of a notch: idle is the notch with nothing going on and the notch with its wings otherwise; peek below the notch's band; the handle is what is drawn (D0064)", () => {
    const notch = { width: 179, height: 38 };
    expect(islandSize("idle", { pill: 30, quiet: true }, notch)).toEqual(notch);
    // Each wing is as wide as its words need, both alike, and never wider than NOTCH_WING.
    expect([wingFor(53), wingFor(52.2), wingFor(400)]).toEqual([77, 77, NOTCH_WING]);
    expect(islandSize("idle", { pill: 179 + 2 * wingFor(53) }, notch)).toEqual({ width: 333, height: 38 });
    expect(islandSize("idle", { pill: 900 }, notch)).toEqual({ width: 179 + 2 * NOTCH_WING, height: 38 });
    expect(islandSize("idle", { pill: 30 }, notch)).toEqual(notch);
    expect(pillRoom(notch)).toBe(NOTCH_WING - 24);
    expect(pillRoom(null)).toBeLessThan(DOCK_SIZES.idle.width);
    expect(islandSize("peek", {}, notch)).toEqual({ width: 460, height: 86 });
    expect(islandSize("open", { panel: 0 }, notch)).toEqual({ width: 460, height: 86 });
    const wings = { width: 179 + 2 * NOTCH_WING, height: 38 };
    expect(onIsland("idle", wings, 0, 20, notch)).toBe(true);
    // On a wing while it shows (something running): the island, as the shell takes the mouse there too.
    expect(onIsland("idle", wings, 89.5 + NOTCH_WING / 2, 20, notch)).toBe(true);
    expect(onIsland("idle", wings, -89.5 - NOTCH_WING / 2, 20, notch)).toBe(true);
    expect(onIsland("idle", wings, 89.5 + NOTCH_WING + 1, 20, notch)).toBe(false);
    // Nothing going on: the notch alone is drawn, and beside it is the menu bar's.
    expect(onIsland("idle", notch, 89.5 + NOTCH_WING / 2, 20, notch)).toBe(false);
    expect(onIsland("idle", notch, 0, 20, notch)).toBe(true);
    // The wings show in idle with something going on, and only beside a notch.
    expect(showsWings("idle", notch, false)).toBe(true);
    expect(showsWings("idle", notch, true)).toBe(false);
    expect(showsWings("peek", notch, false)).toBe(false);
    expect(showsWings("idle", null, false)).toBe(false);
    const told = islandSize("idle", { pill: 333 }, notch);
    expect(islandRect("idle", notch, undefined, true, told)).toEqual(shellIslandRect("idle", { ...notch, x: 666.5 }, undefined, true, told));
    expect(islandRect("idle", notch, undefined, true, told).width).toBe(333);
    expect(islandRect("idle", notch, undefined, false).width).toBe(islandSize("idle", { pill: 30, quiet: true }, notch).width);
    expect(onIsland("peek", { width: 460, height: 86 }, 0, 80, notch)).toBe(true);
  });

  test("the island is drawn no larger than its state's rectangle: idle as wide as its words, open as tall as its content", () => {
    expect(islandSize("idle", { pill: 90.2 })).toEqual({ width: 91, height: 22 });
    expect(islandSize("idle", { pill: 500 })).toEqual({ width: 164, height: 22 });
    // Nothing going on: shorter still, and never narrower than it is tall.
    expect(islandSize("idle", { pill: 31, quiet: true })).toEqual({ width: 31, height: QUIET_HEIGHT });
    expect(islandSize("idle", { pill: 0, quiet: true })).toEqual({ width: QUIET_HEIGHT, height: QUIET_HEIGHT });
    expect(islandSize("idle")).toEqual({ width: 22, height: 22 });
    expect(islandSize("peek", { pill: 5, panel: 5 })).toEqual({ width: 460, height: 48 });
    expect(islandSize("open", { panel: 353.4 })).toEqual({ width: 460, height: 354 });
    expect(islandSize("open", { panel: 2000 })).toEqual({ width: 460, height: 480 });
    // Before the panel has a height (or with one that is not a number) it is at least a peek tall.
    expect(islandSize("open", { panel: 0 })).toEqual({ width: 460, height: 48 });
    expect(islandSize("open", { panel: Number.NaN })).toEqual({ width: 460, height: 48 });
  });

  test("the pointer is on the island where it is drawn, and, closed, anywhere in the rectangle the shell takes the mouse in", () => {
    const dot = { width: 31, height: 16 };
    expect(onIsland("idle", dot, 0, 5)).toBe(true);
    // Beside and below the dot, still in the idle rectangle (164x22): the handle.
    expect(onIsland("idle", dot, 60, 20)).toBe(true);
    expect(onIsland("idle", dot, 83, 5)).toBe(false);
    expect(onIsland("idle", dot, 0, 22)).toBe(false);
    expect(onIsland("idle", dot, 0, -1)).toBe(false);
    expect(onIsland("peek", { width: 460, height: 48 }, -230, 47)).toBe(true);
    expect(onIsland("peek", { width: 460, height: 48 }, 0, 48)).toBe(false);
    // Open, only what is drawn: under a short panel the window is clear, and a press there puts the dock away.
    const short = { width: 460, height: 354 };
    expect(onIsland("open", short, 0, 353)).toBe(true);
    expect(onIsland("open", short, 0, 354)).toBe(false);
    expect(onIsland("open", short, 231, 10)).toBe(false);
  });

  test("opening waits for the pointer to rest: about 80 ms", () => {
    expect(OPEN_MS).toBeGreaterThanOrEqual(60);
    expect(OPEN_MS).toBeLessThanOrEqual(120);
  });

  test("a change of state animates the island's own size (its clip) and the content's opacity and transform, and nothing else; none repeats", () => {
    const css = noComments(source("dock.css"));
    // Every transition names what it moves: the island's size as drawn, which only its clip reads, the content's
    // opacity and transform (as transitions, so a change of mind turns them round), and a row's ground, a colour.
    // The first run's dots apart (D0085): a few pixels of their own, out of the flow, the current one widening into a pill.
    const transitions = [...css.replace(/(?:\.first-dot|\.reply textarea) \{[^}]*\}/g, "").matchAll(/transition:([^;}]*)/g)].map((m) => m[1]!.trim());
    expect(transitions.length).toBeGreaterThan(0);
    for (const t of transitions) for (const part of t.split(/,(?![^(]*\))/)) expect(part.trim()).toMatch(/^(--island-w|--island-h|opacity|transform|background-color) /);
    // The two sizes are registered lengths, read by the clip-path alone, and inherited by nothing.
    for (const name of ["--island-w", "--island-h"]) expect(css).toMatch(new RegExp(`@property ${name} \\{ syntax: "<length>"; inherits: false;`));
    for (const [, prop] of css.matchAll(/([\w-]+)\s*:[^;{}]*var\(--island-[wh]\)/g)) expect(prop).toBe("clip-path");
    // Every easing and duration of a transition or an animation is a motion token (docs/design.md, "Motion").
    for (const [, value] of css.matchAll(/(?:transition|animation(?:-duration|-timing-function|-delay)?):([^;}]*)/g)) {
      expect(value!.replace(/var\(--(?:ease|ease-gentle|ease-bouncy|ease-soft|ease-snappy|ease-drop|ease-fade|dur-fade-in|dur-fade-out|dur-drop|dur-gentle|dur-bouncy|dur-soft|dur-snappy|dur-fade|dur-out|motion|lag|stagger)\)/g, "")).not.toMatch(/\d(?:ms|s)\b|cubic-bezier|linear\(|\b(?:ease|ease-in|ease-out|ease-in-out|linear)\b/);
    }
    expect(css).not.toMatch(/transition-property|transition:\s*all\b/);
    // The keyframes move opacity and transform only: nothing blurs (D0093), and nothing repeats, so an idle dock draws nothing.
    const frames = [...css.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map((m) => m[1]!);
    expect(frames.length).toBeGreaterThan(0);
    for (const body of frames) for (const prop of body.matchAll(/([\w-]+)\s*:/g)) expect(["opacity", "transform"]).toContain(prop[1]!);
    expect(css).not.toMatch(/\binfinite\b|iteration-count/);
    // No shadow and no backdrop-filter on the dock: the window is the island's size (a shadow would be
    // cut off) and the frost is gone: it is opaque.
    expect(css.replace(/box-shadow: none/g, "")).not.toMatch(/box-shadow|backdrop-filter/);
    expect(css).not.toMatch(/\bfilter\b/);
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
    // The page never asks the shell for anything but the state: no size, and no call that waits for an animation.
    expect(noComments(source("dock.js"))).not.toMatch(/resizeTo|resizeBy|innerWidth|innerHeight/);
  });

  test("the bridge is used for setState, pickFolder, onSettings, onChat, onChatKey, onAway, onFirstRun and onPlugin and nothing else, and the page works without it", () => {
    const js = noComments(source("dock.js"));
    expect(js.match(/cleatDock[?.\w]*/g)).toEqual(["cleatDock?.setState", "cleatDock?.setState", "cleatDock?.setState", "cleatDock?.pickFolder", "cleatDock.pickFolder", "cleatDock?.onSettings?.", "cleatDock?.setState", "cleatDock?.onChat?.", "cleatDock?.onChatKey?.", "cleatDock?.onAway?.", "cleatDock?.onFirstRun?.", "cleatDock?.onPlugin?."]);
  });

  test("New task is a new window on /prompt; Open in chat grows the island into the chat, not a window (D0042)", () => {
    const html = source("dock.html");
    expect(html).toMatch(/<a class="[^"]*" href="\/prompt" target="_blank" rel="noopener">New task<\/a>/);
    const js = noComments(source("dock.js"));
    expect(js).toContain('if (action === "chat") goChat(id);');
    expect(js).not.toMatch(/window\.open\(/);
    // The chat is the chat view itself, in the island: one frame on /?embed=dock, never another origin.
    expect(html).toMatch(/<iframe id="chat-frame" class="chat-frame" title="Chat"><\/iframe>/);
    expect(js).toContain('els.chatFrame.src = "/?embed=dock";');
    expect(js).toContain("e.origin !== location.origin || e.source !== els.chatFrame.contentWindow");
  });
});

describe("the chat: the island grown large (D0042)", () => {
  test("the page reads the chat's size from the address the shell gives, and the window is as large as the largest state", () => {
    const chat = { width: 910, height: 726 };
    expect(parseChat(new URL(dockUrl("http://127.0.0.1:4777", { width: 179, height: 38 }, chat)).search)).toEqual(chat);
    expect(parseChat("")).toBeNull();
    for (const bad of ["?chat=910", "?chat=910x", "?chat=400x726", "?chat=910x300", "?chat=9100x726", "?chat=910.5x726", "?chat=<b>x726"]) expect(parseChat(bad)).toBeNull();
    expect(dockWindow(chat)).toEqual(shellDockWindow(chat));
    expect(dockWindow(chat)).toEqual(chat);
    // A chat no larger than the open dock still leaves the window the open dock's size.
    expect(dockWindow({ width: 460, height: 480 })).toEqual({ width: 460, height: 480 });
    for (const notch of [null, { width: 179, height: 38 }]) {
      expect(dockSizes(notch, chat)).toEqual(shellDockSizes(notch, chat));
      for (const state of DOCK_STATES) {
        expect(islandRect(state, notch, chat)).toEqual(shellIslandRect(state, notch ? { ...notch, x: 0 } : null, chat));
        expect(islandRect(state, notch, chat).x + islandRect(state, notch, chat).width / 2).toBe(chat.width / 2);
      }
    }
    expect(islandSize("chat", { panel: 10 }, null, chat)).toEqual(chat);
    expect(islandRect("chat", null, chat)).toEqual({ x: 0, y: 0, width: 910, height: 726 });
  });

  test("one click from the notch: the pill, the peek, the band or the head of the open dock; the band of the chat steps down", () => {
    const notch = { width: 179, height: 32 };
    expect(clickAction("idle", { y: 10 }, notch)).toBe("chat");
    expect(clickAction("idle", { y: 10 })).toBe("chat");
    expect(clickAction("peek", { y: 50 }, notch)).toBe("chat");
    // Open: the notch's band above the head, or the head's own empty part; not a control, not the stream.
    expect(clickAction("open", { y: 20 }, notch)).toBe("chat");
    expect(clickAction("open", { y: 50, head: true }, notch)).toBe("chat");
    expect(clickAction("open", { y: 50, head: true, control: true }, notch)).toBeNull();
    expect(clickAction("open", { y: 200 }, notch)).toBeNull();
    expect(clickAction("open", { y: 10 })).toBeNull();
    expect(clickAction("open", { y: 10, head: true })).toBe("chat");
    // The chat: the band steps back down; inside, the chat's own page has the clicks.
    expect(clickAction("chat", { y: 20 }, notch)).toBe("down");
    expect(clickAction("chat", { y: 40 }, notch)).toBeNull();
    expect(clickAction("chat", { y: 5 })).toBeNull();
  });

  test("the shell's chat size: a share of the display, between the open dock and its most, clear of the edges", () => {
    expect(chatSize({ width: 1470, height: 956 })).toEqual({ width: 910, height: 726 });
    expect(chatSize({ width: 1920, height: 1080 })).toEqual({ width: 1180, height: 820 });
    expect(chatSize({ width: 2560, height: 1440 })).toEqual({ width: 1180, height: 860 });
    expect(chatSize({ width: 1280, height: 800 })).toEqual({ width: 794, height: 608 });
    // A display smaller than the open dock: the chat is the open dock's size, never smaller.
    expect(chatSize({ width: 400, height: 300 })).toEqual({ width: 460, height: 480 });
    for (const area of [{ width: 1470, height: 956 }, { width: 1024, height: 640 }, { width: 3008, height: 1692 }]) {
      const c = chatSize(area);
      expect(c.width % 2 + c.height % 2).toBe(0);
      expect(c.width).toBeLessThanOrEqual(area.width - 48);
      expect(c.height).toBeLessThanOrEqual(area.height - 24);
    }
  });

  test("the chat is only out of sight while off, so its page is laid out and ready; inert, so nothing in it takes a key", () => {
    const html = source("dock.html");
    expect(html).toMatch(/<section id="chat" class="chat layer" aria-label="Chat" data-off inert>/);
    const css = noComments(source("dock.css"));
    expect(css).toMatch(/\.chat\.layer\[data-off\] \{ visibility: hidden; animation: none; \}/);
    expect(css).not.toMatch(/\.chat[^{]*\{[^}]*display: none/);
  });

  test("the chat view knows it is in the dock: no backdrop, links as windows, Esc steps down and the strip over it has the button, the keyboard only while shown", () => {
    const js = noComments(source("chat.js"));
    expect(js).toContain('new URLSearchParams(location.search).get("embed") === "dock"');
    expect(js).toContain('window.parent.postMessage({ cleatEmbed: "down" }, location.origin)');
    expect(js).toMatch(/if \(enabled && active\)/);
    expect(js).toContain("if (push && !EMBED) history.pushState");
    expect(source("chat.html")).not.toContain("collapse");
    expect(source("dock.html")).toMatch(/<button id="collapse" class="expand quiet small" type="button" aria-label="Back to the notch" title="Back to the notch \(Esc\)">/);
  });
});

describe("what the pill says", () => {
  const asks = (command: string) => () => glanceOf([
    { seq: 1, ts: at(1), kind: "user", text: "go" },
    { seq: 2, ts: at(1), kind: "approval_request", approvalId: "a", toolName: "Bash", input: { command } },
  ]);
  const seen = { since: at(60), seq: {} };

  test("nothing going on: nothing at all, the notch itself", () => {
    expect(pillOf([])).toEqual({ tone: "none", mark: "none", text: "", label: "Cleat" });
    expect(pillOf([session("a", "idle")])).toMatchObject({ tone: "none", text: "" });
  });

  test("running: a fog dot and one sea word, however many run; a screen reader hears how many", () => {
    const one = pillOf([session("a", "running"), session("b", "idle", 5)]);
    expect(one).toMatchObject({ tone: "running", mark: "run" });
    expect(one.text).toMatch(/^[A-Z][a-z]+ (?:the )?[a-z]+…$/);
    expect(pillOf([session("a", "running"), session("b", "running")]).label).toStartWith("2 running: ");
    // The same word while nothing changes: it doesn't flicker.
    expect(pillOf([session("a", "running")]).text).toBe(pillOf([session("a", "running")]).text);
  });

  test("a session that waits wins over running ones: the question itself when it fits, the number when several wait", () => {
    const waits = session("b", "waiting_approval");
    expect(pillOf([session("a", "running"), waits], { glance: asks("git push") })).toMatchObject({ tone: "needs", mark: "ask", text: "Allow git push?", label: "Needs you: Allow git push?" });
    expect(pillOf([waits], { glance: asks("git push origin a-long-branch-name"), fits: (t) => t.length < 20 })).toMatchObject({ text: "Allow git push?", label: "Needs you: Allow git push?" });
    expect(pillOf([waits], { glance: asks("git push origin a-long-branch-name"), fits: () => false })).toMatchObject({ text: "Needs you", label: "Needs you: Allow git push?" });
    expect(pillOf([waits])).toMatchObject({ text: "Needs you", label: "Needs you" });
    expect(pillOf([waits, session("c", "waiting_approval")], { glance: asks("ls") })).toMatchObject({ text: "2 need you" });
  });

  test("the newest one didn't finish: said until the person has looked, and only when nothing else goes on", () => {
    const failed = { ...session("a", "error", 1), title: "Draw it", lastSeq: 4 };
    expect(pillOf([failed, session("b", "idle", 9)], { seen })).toEqual({ tone: "failed", mark: "fail", text: "Didn’t finish", label: "Didn’t finish: Draw it" });
    expect(pillOf([failed], { seen: { ...seen, seq: { a: 4 } } }).tone).toBe("none");
    expect(pillOf([{ ...failed, updatedAt: at(9) }, session("b", "idle", 1)], { seen }).tone).toBe("none");
    expect(pillOf([failed, session("b", "running")], { seen }).tone).toBe("running");
    // From before the person first had the dock, or from a terminal: not news.
    expect(failedUnseen({ ...failed, updatedAt: at(90) }, seen)).toBe(false);
    expect(failedUnseen({ ...failed, source: "terminal" }, seen)).toBe(false);
    // A later failure of a session already looked at is.
    expect(failedUnseen({ ...failed, lastSeq: 9 }, { ...seen, seq: { a: 4 } })).toBe(true);
  });
});

describe("the peek queue", () => {
  test("a notification becomes a peek; anything else is dropped", () => {
    expect(asPeek({ seq: 3, ts: at(0), kind: "finished", sessionId: "a", title: "T", body: "B" })).toEqual({ kind: "finished", sessionId: "a", title: "T", body: "B" });
    expect(asPeek({ kind: "error", sessionId: "a", title: "", body: 5 })).toEqual({ kind: "error", sessionId: "a", title: "Untitled", body: "" });
    for (const bad of [null, undefined, "x", {}, { kind: "other", sessionId: "a" }, { kind: "finished" }, { kind: "finished", sessionId: "" }, { kind: "toString", sessionId: "a" }]) {
      expect(asPeek(bad)).toBeNull();
    }
  });

  test("several queue newest last, at most five: the oldest are dropped", () => {
    let queue: Peek[] = [];
    for (const id of ["a", "b", "c", "d", "e", "f", "g"]) queue = enqueue(queue, peek(id));
    expect(PEEK_MAX).toBe(5);
    expect(queue.map((p) => p.sessionId)).toEqual(["c", "d", "e", "f", "g"]);
  });

  test("a session's newer peek replaces its older one that still waits", () => {
    const queue = enqueue(enqueue(enqueue([], peek("a", "needs_approval")), peek("b")), peek("a", "finished"));
    expect(queue.map((p) => `${p.sessionId}:${p.kind}`)).toEqual(["b:finished", "a:finished"]);
  });

  test("enqueue leaves the queue it was given as it was", () => {
    const queue = [peek("a")];
    enqueue(queue, peek("b"));
    expect(queue).toHaveLength(1);
  });

  test("the next peek is the oldest waiting; an approval already answered is skipped", () => {
    const queue = [peek("a", "needs_approval"), peek("b", "needs_approval"), peek("c")];
    const sessions = [session("a", "running"), session("b", "waiting_approval"), session("c", "idle")];
    const first = nextPeek(queue, sessions);
    expect(first.peek?.sessionId).toBe("b");
    expect(first.queue.map((p) => p.sessionId)).toEqual(["c"]);
    const second = nextPeek(first.queue, sessions);
    expect(second.peek?.sessionId).toBe("c");
    expect(nextPeek(second.queue, sessions)).toEqual({ peek: null, queue: [] });
    expect(nextPeek([peek("gone", "needs_approval")], [])).toEqual({ peek: null, queue: [] });
    expect(queue).toHaveLength(3);
  });

  test("a peek is over after five seconds", () => {
    expect(PEEK_MS).toBe(5000);
    for (const kind of ["finished", "error"] as const) {
      expect(peekOver(peek("a", kind), [session("a", "idle")], 4999)).toBe(false);
      expect(peekOver(peek("a", kind), [session("a", "idle")], 5000)).toBe(true);
    }
  });

  test("one that waits for approval stays until its session no longer waits", () => {
    const waiting = peek("a", "needs_approval");
    expect(peekOver(waiting, [session("a", "waiting_approval")], 60_000)).toBe(false);
    expect(peekOver(waiting, [session("a", "running")], 0)).toBe(true);
    expect(peekOver(waiting, [session("a", "idle")], 0)).toBe(true);
    expect(peekOver(waiting, [], 0)).toBe(true);
  });

  test("a peek's one line: the question and whose it is, or the session and what came of it", () => {
    const ask = { toolName: "Bash", input: { command: "git push" } };
    expect(peekWords(peek("a", "needs_approval", "Allow git push?"), ask)).toEqual({ mark: "ask", strong: "Allow git push?", rest: "title a" });
    // Before the event has come, the notification's own words.
    expect(peekWords(peek("a", "needs_approval", "Allow this command? x"))).toMatchObject({ strong: "Allow this command? x" });
    expect(peekWords(peek("a", "needs_approval", ""))).toMatchObject({ strong: "Needs you" });
    expect(peekWords(peek("a", "finished", "All done"))).toEqual({ mark: "done", strong: "title a", rest: "All done" });
    expect(peekWords(peek("a", "error", "Didn’t finish: no display"))).toEqual({ mark: "fail", strong: "title a", rest: "Didn’t finish: no display" });
  });
});

describe("when the dock may close", () => {
  const free = { pointerInside: false, pointerDown: false, replyFocused: false, replyText: "" };

  test("with the pointer away and nothing typed", () => {
    expect(CLOSE_MS).toBe(400);
    expect(mayClose(free)).toBe(true);
    expect(mayClose({ ...free, replyText: "  \n" })).toBe(true);
    expect(mayClose({ pointerInside: false, pointerDown: false, replyFocused: false })).toBe(true);
  });

  test("not while the pointer is on it or held down", () => {
    expect(mayClose({ ...free, pointerInside: true })).toBe(false);
    expect(mayClose({ ...free, pointerDown: true })).toBe(false);
  });

  test("not while the reply box has the focus or text in it", () => {
    expect(mayClose({ ...free, replyFocused: true })).toBe(false);
    expect(mayClose({ ...free, replyText: "half a reply" })).toBe(false);
  });
});

describe("what the dock opens on (D0093)", () => {
  const calm = [session("a", "idle", 1), session("b", "idle", 5)];
  const waits = session("w", "waiting_approval", 3);
  const now = Date.parse(at(0));

  test("the list, on nothing in particular, when there is no news", () => {
    expect(opening(calm)).toEqual({ view: "list", id: null });
    expect(opening([])).toEqual({ view: "list", id: null });
    expect(opening(calm, { lastPeeked: "b" })).toEqual({ view: "list", id: "b" });
  });

  test("on a peek: a result is its sheet; the one question is in the list, where it is answered; one of several is its sheet", () => {
    expect(opening(calm, { peeking: peek("b") })).toEqual({ view: "session", id: "b" });
    expect(opening(calm, { peeking: peek("b", "error") })).toEqual({ view: "session", id: "b" });
    expect(opening([waits, ...calm], { peeking: peek("w", "needs_approval") })).toEqual({ view: "list", id: "w" });
    expect(opening([waits, session("w2", "waiting_approval"), ...calm], { peeking: peek("w2", "needs_approval") })).toEqual({ view: "session", id: "w2" });
    expect(opening(calm, { peeking: peek("gone") })).toEqual({ view: "list", id: null });
  });

  test("what waits beats the sheet it was left on; else that sheet comes back within a minute, or with words in it", () => {
    const left = { id: "b", at: now - 10_000 };
    expect(opening([waits, ...calm], { left, now })).toEqual({ view: "list", id: "w" });
    expect(opening(calm, { left, now })).toEqual({ view: "session", id: "b" });
    expect(opening(calm, { left: { id: "b", at: now - RETURN_MS }, now })).toEqual({ view: "list", id: null });
    expect(opening(calm, { left: { id: "b", at: 0, draft: true }, now })).toEqual({ view: "session", id: "b" });
    // Another session's news since: the list, on it.
    expect(opening(calm, { left, lastPeeked: "a", now })).toEqual({ view: "list", id: "a" });
    expect(opening(calm, { left: { id: "gone", at: now }, now })).toEqual({ view: "list", id: null });
  });

  test("a new question takes no press for a moment, shorter than anyone answers on purpose", () => {
    expect(ASK_GUARD_MS).toBeGreaterThanOrEqual(300);
    expect(ASK_GUARD_MS).toBeLessThanOrEqual(600);
  });
});

describe("the session the chat grows on when none is named", () => {
  const sessions = [session("old", "idle", 30), session("waits", "waiting_approval", 20), session("peeked", "idle", 10), session("new", "running", 1)];

  test("the one peeking now", () => {
    expect(preselect(sessions, "peeked", null)).toBe("peeked");
    expect(preselect(sessions, "old", "peeked")).toBe("old");
  });

  test("else the one that peeked since it was last open, else the one the chat was closed on a moment ago, unless something waits", () => {
    const now = Date.parse(at(0));
    const left = { id: "old", at: now - 10_000 };
    const calm = sessions.filter((s) => s.id !== "waits");
    expect(preselect(calm, null, null, left, now)).toBe("old");
    expect(preselect(calm, "peeked", null, left, now)).toBe("peeked");
    expect(preselect(calm, null, "peeked", left, now)).toBe("peeked");
    // Later, gone, or with a question open: the chat picks for itself.
    expect(preselect(calm, null, null, { id: "old", at: now - RETURN_MS }, now)).toBeNull();
    expect(preselect(calm, null, null, { id: "gone", at: now }, now)).toBeNull();
    expect(preselect(sessions, null, null, left, now)).toBeNull();
  });

  test("it is remembered in the dock's own storage, and a storage that fails remembers nothing", () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
    expect(savedSession(storage)).toBeNull();
    saveSession(storage, "old");
    expect(map.get(SESSION_KEY)).toBe("old");
    expect(savedSession(storage)).toBe("old");
    saveSession(storage, null);
    expect(savedSession(storage)).toBeNull();
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(savedSession(broken)).toBeNull();
    expect(() => saveSession(broken, "old")).not.toThrow();
    expect(savedSession(null)).toBeNull();
  });

  test("else none: the chat's own pick, calm water when nothing is going on (D0100)", () => {
    expect(preselect(sessions, null, null)).toBeNull();
    expect(preselect(sessions, "gone", "gone too")).toBeNull();
    expect(preselect([], null, null)).toBeNull();
  });
});

describe("the open dock's hotkeys", () => {
  test("⌘K opens the list's find, ⌘1..9 opens a row, Ctrl+Tab and Alt+arrows step; Alt+digit is the person's", () => {
    expect(dockKey({ key: "k", code: "KeyK", metaKey: true }, true)).toEqual({ find: true });
    expect(dockKey({ key: "k", code: "KeyK", ctrlKey: true }, false)).toEqual({ find: true });
    expect(dockKey({ key: "3", code: "Digit3", metaKey: true }, true)).toEqual({ nth: 3 });
    expect(dockKey({ key: "1", code: "Digit1", ctrlKey: true }, false)).toEqual({ nth: 1 });
    expect(dockKey({ key: "Tab", ctrlKey: true }, true)).toEqual({ step: 1 });
    expect(dockKey({ key: "Tab", ctrlKey: true, shiftKey: true }, true)).toEqual({ step: -1 });
    expect(dockKey({ key: "ArrowUp", altKey: true }, true)).toEqual({ step: -1 });
    expect(dockKey({ key: "ArrowDown", altKey: true }, true)).toEqual({ step: 1 });
    // Option+2 is @ on a Finnish Mac, and Option+7..9 are | [ ]: never the dock's.
    for (const e of [
      { key: "@", code: "Digit2", altKey: true },
      { key: "1", code: "Digit1", altKey: true },
      { key: "ArrowUp" },
      { key: "1", code: "Digit1" },
      { key: "1", code: "Digit1", ctrlKey: true },
      { key: "0", code: "Digit0", metaKey: true },
      { key: "ArrowUp", altKey: true, shiftKey: true },
      { key: "ArrowDown", altKey: true, metaKey: true },
      { key: "ArrowUp", altKey: true, isComposing: true },
      { key: "Tab" },
    ]) expect(dockKey(e, true)).toBeNull();
    expect(dockKey(null)).toBeNull();
  });

  test("the dock's order puts the sessions waiting for the person first, then the running ones, then the rest as they were", () => {
    const list = [session("pinned", "idle"), session("new", "idle"), session("run", "running"), session("wait", "waiting_approval"), session("run2", "running")];
    expect(dockOrder(list).map((s) => s.id)).toEqual(["wait", "run", "run2", "pinned", "new"]);
    expect(dockOrder([])).toEqual([]);
  });

  test("the line under a sheet is about the other sessions that wait, and no others", () => {
    const order = dockOrder([session("a", "waiting_approval"), session("b", "running"), session("c", "idle"), session("d", "waiting_approval"), session("g", "error")]);
    expect(othersWaiting(order, "b").map((s) => s.id)).toEqual(["a", "d"]);
    expect(othersWaiting(order, "a").map((s) => s.id)).toEqual(["d"]);
    expect(othersWaiting(order, null)).toHaveLength(2);
  });

  test("a session the person just started is one the dock hadn't seen, made here in the last 30 seconds", () => {
    const now = Date.parse(at(0));
    const made = (minutesAgo: number, source?: string) => ({ createdAt: at(minutesAgo), ...(source ? { source } : {}) });
    expect(justStarted(made(0), false, now)).toBe(true);
    expect(justStarted(made(0, "cleat"), false, now)).toBe(true);
    expect(justStarted(made(0), true, now)).toBe(false);
    expect(justStarted(made(0, "terminal"), false, now)).toBe(false);
    expect(justStarted(made(1), false, now)).toBe(false);
    expect(justStarted({ createdAt: new Date(now - STARTED_MS + 1).toISOString() }, false, now)).toBe(true);
    expect(justStarted({}, false, now)).toBe(false);
    expect(justStarted(null, false, now)).toBe(false);
  });

  test("a step stops at either end of the list; from outside it, down starts at the top and up at the bottom", () => {
    const ids = ["a", "b", "c"];
    expect(stepSession(ids, "b", 1)).toBe("c");
    expect(stepSession(ids, "b", -1)).toBe("a");
    expect(stepSession(ids, "c", 1)).toBe("c");
    expect(stepSession(ids, "a", -1)).toBe("a");
    expect(stepSession(ids, null, 1)).toBe("a");
    expect(stepSession(ids, "gone", -1)).toBe("c");
    expect(stepSession([], "a", 1)).toBeNull();
  });
});

describe("the workspace filter", () => {
  const at = (workspace: string, archived = false) => ({ workspace, archived });

  test("each workspace with a session the dock lists, by name, once", () => {
    expect(dockWorkspaces([at("work"), at("home"), at("work"), at("old", true)])).toEqual(["home", "work"]);
    expect(dockWorkspaces([])).toEqual([]);
  });

  test("and the one chosen, even with none left in it", () => {
    expect(dockWorkspaces([at("work")], "gone")).toEqual(["gone", "work"]);
    expect(dockWorkspaces([at("work")], "")).toEqual(["work"]);
  });

  test("a workspace chosen lists only its sessions; none chosen lists all", () => {
    const all = [{ id: "a", workspace: "work" }, { id: "b", workspace: "home" }, { id: "c", workspace: "work" }];
    expect(inWorkspace(all, "work").map((s) => s.id)).toEqual(["a", "c"]);
    expect(inWorkspace(all, "").map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(inWorkspace(new Map(all.map((s) => [s.id, s])).values(), "home").map((s) => s.id)).toEqual(["b"]);
  });

  test("the choice is remembered, and all of them is remembered as nothing", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    expect(savedWorkspace(storage)).toBe("");
    saveWorkspace(storage, "work");
    expect(kept.get(WORKSPACE_KEY)).toBe("work");
    expect(savedWorkspace(storage)).toBe("work");
    saveWorkspace(storage, "");
    expect(kept.has(WORKSPACE_KEY)).toBe(false);
    expect(savedWorkspace(storage)).toBe("");
  });

  test("storage that refuses, or none, forgets and throws nothing", () => {
    const refuses = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };
    expect(savedWorkspace(refuses)).toBe("");
    expect(() => saveWorkspace(refuses, "work")).not.toThrow();
    expect(savedWorkspace(null)).toBe("");
    expect(() => saveWorkspace(undefined, "work")).not.toThrow();
  });
});

describe("the sources", () => {
  test("dock-state.js touches no DOM and no network", () => {
    expect(noComments(source("dock-state.js"))).not.toMatch(/\b(?:document|window|fetch|WebSocket|localStorage|navigator|location)\b/);
  });

  test("untrusted text never becomes markup: no innerHTML, no HTML strings, no eval", () => {
    for (const file of ["dock.js", "dock-sheet.js"]) {
    const js = noComments(source(file));
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|\beval\(|new Function/);
    expect(js).not.toMatch(/["'`]\s*<[a-z]/i);
    expect(js).not.toMatch(/setAttribute\(\s*["'](?:on|href|src|style)/i);
    // Every element is made by h(), which sets its text as textContent.
    expect(js.match(/\b(?:document|doc)\.createElement\(/g)).toHaveLength(1);
    expect(js).toMatch(/\b(?:el|made)\.textContent = text/);
    }
  });

  test("the notch is dark in every theme and opens into the theme's sheet (D0099): .dark in base.css has the dark scheme's own values", () => {
    // Never on <html>: theme.js puts data-theme there, and :root[data-theme="light"] outranks .dark on
    // the same element. Not on <body> either, or Light would change nothing.
    expect(source("dock.html")).toMatch(/<body>/);
    for (const part of ["pill layer small", "peek layer"]) expect(source("dock.html")).toContain(`class="${part} dark"`);
    expect(source("dock.html").match(/class="[^"]*\bdark\b/g)).toHaveLength(2);
    expect(source("dock-plugins.js")).not.toContain('"tabs dark"');
    expect(source("chat.js")).not.toContain('classList.add("dark")');
    expect(noComments(source("dock.css"))).toMatch(/\.surface \{[^}]*background: var\(--notch\);/);
    expect(noComments(source("dock.css"))).toMatch(/\.surface::before \{[^}]*inset: 0;\s*background: var\(--island\);[^}]*opacity: 0;/);
    expect(source("dock.html")).not.toMatch(/<html[^>]*class=/);
    const base = noComments(source("base.css"));
    const tokens = (block: string) => Object.fromEntries([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
    const scheme = /@media \(prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/.exec(base);
    const scoped = /\n\.dark \{([^}]*)\}/.exec(base);
    expect(scheme).not.toBeNull();
    expect(scoped).not.toBeNull();
    expect(Object.keys(tokens(scheme![1]!)).length).toBeGreaterThan(12);
    expect(tokens(scoped![1]!)).toEqual(tokens(scheme![1]!));
    expect(scoped![1]).toMatch(/color-scheme:\s*dark;/);
  });
});

describe("a sign-in in the browser: the island steps aside (D0090)", () => {
  const login = (over: object) => ({ id: "l1", status: "running", url: null, question: null, code: false, ...over });

  test("aside while its page is open in the browser; back when it asks, works or ends", () => {
    expect(asideMove(login({}))).toBeNull();
    expect(asideMove(login({ url: "https://accounts.google.com/o/oauth2/auth" }))).toBe("browser");
    expect(asideMove(login({ url: "https://claude.ai/oauth", code: true }))).toBe("browser");
    expect(asideMove(login({ url: "https://x", question: { id: "q" } }))).toBe("ask");
    expect(asideMove(login({ status: "done" }))).toBe("done");
    expect(asideMove(login({ status: "failed" }))).toBe("ended");
    expect(asideMove(login({ status: "cancelled" }))).toBe("ended");
    expect(asideMove(null)).toBeNull();
  });

  test("the pill: Signing in, Paste code while a code is awaited, Not signed in once it ended", () => {
    expect(asidePill(login({}))).toMatchObject({ tone: "running", mark: "run", text: "Signing in" });
    expect(asidePill(login({ code: true }))).toMatchObject({ tone: "needs", mark: "ask", text: "Paste code" });
    expect(asidePill(login({}), true)).toMatchObject({ tone: "failed", mark: "fail", text: "Not signed in" });
  });

  test("the dock steps aside from its login messages, only in the shell with the dock on", async () => {
    const src = await Bun.file(new URL("../../src/web/dock.js", import.meta.url)).text();
    expect(src).toContain('if (message?.type === "login")');
    expect(src).toContain('typeof window.cleatDock?.setState !== "function") return;');
    expect(src).toContain("shellKeys?.dock === false");
  });
});
