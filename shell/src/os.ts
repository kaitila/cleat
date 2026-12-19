// What differs in the shell between the OS it runs on: Windows (the runner in WSL), macOS and Linux
// (the runner on the same machine). No Electron imports here: main.ts asks these and does the rest.
import type { Notch } from "./dock";
import type { Area } from "./geometry";
import { runnerCommand, type WslSettings } from "./wsl";

/** The OS the shell itself runs on. The command line's layouts map onto it: windows-wsl is "windows". */
export type ShellOs = "windows" | "macos" | "linux";

type Env = Record<string, string | undefined>;

export function shellOs(platform: string = process.platform): ShellOs {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

/**
 * The three hotkeys' defaults: Command+Shift on a Mac where Windows and Linux use Control+Alt. The
 * chat's is J (D0046): beside ⌘K, the pages' own switch, and taken by nothing system-wide on any of
 * the three. src/web/shortcuts.js has the same for the pages, and a test holds the two together.
 */
export function defaultHotkeys(os: ShellOs): { hotkey: string; snipHotkey: string; chatHotkey: string } {
  return os === "macos"
    ? { hotkey: "Command+Shift+Space", snipHotkey: "Command+Shift+S", chatHotkey: "Command+Shift+J" }
    : { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", chatHotkey: "Control+Alt+J" };
}

// --- The runner ---

/** Where a shell on macOS or Linux finds the runner: this repo with this bun, on the same machine. `shell install` writes it. */
export interface LocalRunner {
  kind: "local";
  repo: string;
  bun: string;
}

/** An absolute path without control characters: it starts with a slash, so it is never read as an option. */
function absolute(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && value.length < 4096 && !/[\u0000-\u001f]/.test(value);
}

/** The `runner` object of the settings, or undefined unless it is whole. */
export function parseLocalRunner(value: unknown): LocalRunner | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { kind, repo, bun } = value as Record<string, unknown>;
  return kind === "local" && absolute(repo) && absolute(bun) ? { kind, repo, bun } : undefined;
}

/** How the shell starts the runner: a program, its arguments, and whether it is a detached child of its own. */
export interface RunnerSpawn {
  file: string;
  args: string[];
  /** True for a local runner: its own process group, so it outlives the shell. wsl.exe is left attached, as before. */
  detached: boolean;
}

/** The macOS login (audit) session in `/usr/bin/id -A`'s output (its `asid=` line), or null. src/runner/login-session.ts reads it the same way. */
export function parseLoginSession(idOutput: string | null): string | null {
  const m = idOutput === null ? null : /^asid=(\d+)\s*$/m.exec(idOutput);
  return m ? m[1]! : null;
}

/**
 * Whether the runner that answers was started in another macOS login session than the shell's: it
 * outlived a logout and can't reach the keychain, so no agent finds its login (D0073). The shell then
 * runs `cleat start`, which replaces it. Not knowing either session is never a reason.
 */
export function runnerFromOtherLogin(os: ShellOs, ours: string | null, health: unknown): boolean {
  if (os !== "macos" || ours === null || typeof health !== "object" || health === null) return false;
  const theirs = (health as { loginSession?: unknown }).loginSession;
  return typeof theirs === "string" && theirs !== "" && theirs !== ours;
}

/**
 * The command that starts the runner, from what the settings say: wsl.exe on Windows, or bun on the
 * repo's cli on macOS and Linux. Both pass --login-env, so the runner gets the person's login shell's
 * PATH (claude, git) even when the shell itself was started at login. Null when the settings say nothing usable.
 */
export function runnerSpawn(os: ShellOs, where: { wsl?: WslSettings; runner?: LocalRunner }, systemRoot?: string): RunnerSpawn | null {
  if (os === "windows") {
    if (!where.wsl) return null;
    const { file, args } = runnerCommand(where.wsl, systemRoot);
    return { file, args, detached: false };
  }
  if (!where.runner) return null;
  return { file: where.runner.bun, args: [`${where.runner.repo.replace(/\/+$/, "")}/src/cli.ts`, "start", "--login-env"], detached: true };
}

/** What the "Cleat isn't running" notification says to do. `tried`: the shell had a way to start it and it did not come up. */
export function runnerDownHint(os: ShellOs, tried: boolean): string {
  const where = os === "windows" ? "in WSL" : "in a terminal";
  return tried
    ? `It was started and didn't come up. Try again ${where}: cleat up. What went wrong is in: cleat logs`
    : `Start it ${where}: cleat up`;
}

// --- The dock ---

/**
 * The area the dock hangs from. Windows and Linux: the display's bounds, so the dock touches the very
 * top edge. macOS with a notch: the display's very top too, centred on the notch, so the island grows
 * out of it over the menu bar. macOS without one: from the work area's top down, so it sits below the
 * menu bar, centred on the display.
 */
export function dockArea(os: ShellOs, bounds: Area, workArea: Area, notch: Notch | null = null): Area {
  if (os !== "macos") return bounds;
  if (notch) return { x: bounds.x + notch.x + notch.width / 2 - bounds.width / 2, y: bounds.y, width: bounds.width, height: bounds.height };
  const top = Math.max(bounds.y, workArea.y);
  return { x: bounds.x, y: top, width: bounds.width, height: bounds.height - (top - bounds.y) };
}

/**
 * How the shell measures a Mac's notch: osascript runs this JavaScript for Automation, which asks
 * AppKit about every screen (D0108). Electron's Display has no notch. It prints a list: each screen's
 * top left corner as Electron counts it (AppKit's y goes up from the first screen's bottom), its width,
 * the menu bar's areas left and right of the notch (both 0 without one) and the height the notch takes from the top.
 */
export const NOTCH_PROBE: readonly string[] = [
  "-l",
  "JavaScript",
  "-e",
  'ObjC.import("AppKit"); var all = $.NSScreen.screens, list = []; ' +
    "for (var i = 0; i < all.count; i++) { var s = all.objectAtIndex(i), f = s.frame; " +
    "list.push({ x: f.origin.x, y: all.objectAtIndex(0).frame.size.height - f.origin.y - f.size.height, width: f.size.width, " +
    "left: s.auxiliaryTopLeftArea.size.width, right: s.auxiliaryTopRightArea.size.width, top: s.safeAreaInsets.top }); } JSON.stringify(list)",
];

/**
 * A display's notch from what NOTCH_PROBE printed, or null: no notch, no screen at `bounds` (the
 * display as Electron sees it), or anything that is not a sensible notch.
 */
export function parseNotch(output: string, bounds: Area): Notch | null {
  let v: unknown;
  try {
    v = JSON.parse(output.trim());
  } catch {
    return null;
  }
  const same = (a: unknown, b: number) => typeof a === "number" && Math.round(a) === Math.round(b);
  const at = Array.isArray(v) ? v.find((s) => same(s?.x, bounds.x) && same(s?.y, bounds.y) && same(s?.width, bounds.width)) : null;
  if (typeof at !== "object" || at === null) return null;
  const { width: w, left: l, right: r, top: t } = at as Record<string, unknown>;
  const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (!num(w) || !num(l) || !num(r) || !num(t)) return null;
  if (l <= 0 || r <= 0) return null;
  const notch = { x: l, width: Math.round(w - l - r), height: Math.round(t) };
  // A notch is a small bar at the top: anything else is not one.
  if (notch.width < 40 || notch.width > 400 || notch.height < 16 || notch.height > 64) return null;
  // AppKit's numbers are the menu bar's gap, a hair inside the cutout itself (on a scaled display
  // more so): the island covers a little more, so its wings meet the notch with no step (D0071).
  return { x: notch.x - NOTCH_BLEED, width: notch.width + 2 * NOTCH_BLEED, height: notch.height + NOTCH_BLEED };
}

/**
 * How far past AppKit's notch the island reaches, in points: on each side and below. Black on black,
 * so a little too much shows nothing, where a little too little shows the hardware's edge (D0071).
 */
export const NOTCH_BLEED = 2;

/** A stand-in notch's width, in points: about a MacBook's own (179 on a 14-inch, 185 on a 16-inch). */
export const STAND_IN_NOTCH_WIDTH = 180;
/**
 * Its height, in points: a menu bar's on a display without a notch. Fixed, not read from the work
 * area, which a full-screen app or a menu bar that hides itself changes: a stand-in that changed
 * with it would reload the dock's page each time (D0037).
 */
export const STAND_IN_NOTCH_HEIGHT = 30;

/**
 * The notch the dock hangs from on a Mac (D0037): the display's own, or on a display without one (an
 * external screen, or a measurement that failed) a stand-in drawn by the dock, at the
 * top centre of the display and as tall as a menu bar. The dock then looks and works the same on
 * every Mac display.
 */
export function dockNotchOf(measured: Notch | null, bounds: Area): Notch {
  if (measured) return measured;
  return { x: (bounds.width - STAND_IN_NOTCH_WIDTH) / 2, width: STAND_IN_NOTCH_WIDTH, height: STAND_IN_NOTCH_HEIGHT };
}

/** Desktops that run a compositor by default on X11: a transparent window shows what is under it. */
const COMPOSITED = /\b(GNOME|KDE|Cinnamon|Budgie|Pantheon|Unity|Deepin|COSMIC|XFCE|MATE|LXQt)\b/i;

/**
 * Whether the dock's window can be transparent. Windows and macOS: always. Linux: under Wayland (the
 * compositor is the display server; XWayland included), or on X11 with a desktop that composites. A bare
 * window manager on X11 paints a transparent window black, so the dock is then an opaque window the
 * island's size. CLEAT_DOCK_OPAQUE=1 or 0 overrides the guess.
 */
export function dockTransparent(os: ShellOs, env: Env = process.env): boolean {
  if (env.CLEAT_DOCK_OPAQUE === "1") return false;
  if (env.CLEAT_DOCK_OPAQUE === "0") return true;
  if (os !== "linux") return true;
  return Boolean(env.WAYLAND_DISPLAY) || env.XDG_SESSION_TYPE === "wayland" || COMPOSITED.test(env.XDG_CURRENT_DESKTOP ?? "");
}

/** True under a bare X11 window manager (openbox, i3), not a desktop: XDG_CURRENT_DESKTOP names none that is known. */
function bareWindowManager(env: Env): boolean {
  return !COMPOSITED.test(env.XDG_CURRENT_DESKTOP ?? "");
}

/** The snip overlay's kind of window, and the pop-up's off a Mac: an ordinary one, but under a bare window manager, where a tiling one (i3) would make it a tile. */
export function floatingWindowType(os: ShellOs, env: Env = process.env): "splash" | undefined {
  return os === "linux" && bareWindowManager(env) ? "splash" : undefined;
}

/**
 * The pop-up's kind of window (D0101). On a Mac a non-activating panel, as the dock is: it takes the
 * keyboard without making the shell the active app, which can slide the screen to another Space.
 */
export function popupWindowType(os: ShellOs, env: Env = process.env): "panel" | "splash" | undefined {
  return os === "macos" ? "panel" : floatingWindowType(os, env);
}

/** The dock window's options that differ per OS. */
export interface DockWindowOptions {
  /** A Mac's non-activating panel takes the keyboard when open without making the shell the active app; elsewhere a tool window, not in the taskbar and not in Alt+Tab. */
  type: "panel" | "toolbar" | "splash";
  /** Whether it can take the keyboard as it is made; on Windows and a Mac it is switched with the state (dockFocusable). */
  focusable: boolean;
  /** On a Mac a frameless window goes where it is put, over the menu bar too (from a notch), only with this. */
  enableLargerThanScreen: boolean;
  /** False only on Linux; elsewhere the drag is refused instead (will-resize). */
  resizable?: false;
}

/**
 * Linux differs in two. A window made unfocusable is one no X11 window manager looks after, and it can
 * never be given the keyboard later: it is made focusable, and only ever shown without activating it.
 * And a resizable window keeps the outer 5 px of its edge for resizing, also without a frame: the
 * pointer at the top of the screen, where the notch is, would never reach the page.
 * Electron can't say "not in the taskbar" there, so the kind of window has to: a desktop leaves a
 * toolbar out of Alt+Tab, and a bare window manager (openbox) doesn't, but leaves out a splash, which
 * KDE in turn would put under other windows.
 */
export function dockWindowOptions(os: ShellOs, env: Env = process.env): DockWindowOptions {
  if (os === "linux") return { type: bareWindowManager(env) ? "splash" : "toolbar", focusable: true, enableLargerThanScreen: false, resizable: false };
  return { type: os === "macos" ? "panel" : "toolbar", focusable: false, enableLargerThanScreen: os === "macos" };
}

/**
 * How the closing dock gives the keyboard back to the window the person was in. Windows: blur() does
 * it. A Mac: through a window of no size (main.ts, giveKeyboardBack). Linux: blur() leaves the
 * keyboard where it is, and only a window that goes away makes the window manager hand it on: the
 * dock's window is hidden and shown again, without being activated.
 */
export function keyboardBack(os: ShellOs): "blur" | "sink" | "remap" {
  return os === "windows" ? "blur" : os === "macos" ? "sink" : "remap";
}

/** The opaque dock's window: the island of a state, at the top centre of where the transparent window would be. */
export function opaqueDockBounds(full: Area, island: Area): Area {
  return { x: full.x + Math.round(island.x), y: full.y + island.y, width: island.width, height: island.height };
}

// --- Linux ---

/**
 * Which display server Electron talks to on Linux. With DISPLAY set the shell asks for X11 (XWayland
 * on a Wayland desktop): global shortcuts, window placement and always-on-top work there. Without it,
 * only Wayland is left.
 */
export function linuxOzone(env: Env = process.env): "x11" | "wayland" | null {
  if (env.DISPLAY) return "x11";
  if (env.WAYLAND_DISPLAY) return "wayland";
  return null;
}

/** True on a GNOME desktop: its top bar shows tray icons only with an AppIndicator extension. */
export function isGnome(env: Env = process.env): boolean {
  return /\bGNOME\b/i.test(env.XDG_CURRENT_DESKTOP ?? "");
}

/** True when `gnome-extensions list --enabled` lists an AppIndicator (or KStatusNotifierItem) extension. */
export function hasAppIndicator(enabledExtensions: string): boolean {
  return /appindicator|kstatusnotifier|ubuntu-appindicators/i.test(enabledExtensions);
}

/** What the shell says once on Linux when the tray or the hotkeys may not work, each with what to do. Empty when nothing is known to be wrong. */
export function linuxNotices(env: Env, enabledExtensions: string | null): { title: string; body: string }[] {
  const out: { title: string; body: string }[] = [];
  if (isGnome(env) && enabledExtensions !== null && !hasAppIndicator(enabledExtensions)) {
    out.push({
      title: "Cleat: GNOME shows no tray icon",
      body: "GNOME needs the AppIndicator extension for the tray: install gnome-shell-extension-appindicator and enable it (gnome-extensions enable appindicatorsupport@rgcjonas.gmail.com). The keys work without it.",
    });
  }
  if (linuxOzone(env) === "wayland") {
    out.push({
      title: "Cleat: the keys may not work here",
      body: "This desktop (Wayland) may not let a program have keys everywhere. Use the tray's New task, Snip and Chat, or start Cleat with XWayland (DISPLAY set).",
    });
  }
  return out;
}

// --- macOS ---

/** System Settings > Privacy & Security > Screen Recording. */
export const SCREEN_RECORDING_PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

/** What the shell says when macOS has not given it Screen Recording: the snip cannot see the screens. */
export const SCREEN_RECORDING_NOTICE = {
  title: "Cleat: the snip needs Screen Recording",
  body: "macOS has not allowed it (it is listed as Electron), so a snip shows nothing. Allow it in System Settings > Privacy & Security > Screen Recording, then quit Cleat and start it again. Click to open that pane.",
} as const;

/** True when the snip can capture the screens: anything but macOS, or macOS with Screen Recording granted. */
export function screenAllowed(os: ShellOs, status: string): boolean {
  return os !== "macos" || status === "granted";
}

// --- The OS's frosted material (docs/windows-shell.md "Frosted windows") ---

/** What the OS draws behind a window's transparent page: Windows 11's acrylic, macOS's vibrancy, or nothing (the page's own fill shows). */
export type WindowMaterial = "acrylic" | "vibrancy" | "none";

/** The windows the shell makes that a material could go on. */
export type MaterialWindow = "popup" | "dock" | "snip";

/**
 * The material a window gets: none, on any OS. The pages are opaque sheets (D0093), so a material
 * would only show where it should not: as a rectangle around the pop-up's sheet, whose window keeps
 * clear room for its shadow, or around the dock's island, which no material can be clipped to
 * (setShape takes rectangles only, and not on macOS). macOS's vibrancy was a second frame behind the
 * pop-up before that (D0084). The snip's overlay covers a display.
 */
export function windowMaterial(_which: MaterialWindow, _os: ShellOs, _release: string, _transparent: boolean): WindowMaterial {
  return "none";
}

/** The BrowserWindow options for a material. Plain values, so this file stays without Electron. */
export interface MaterialOptions {
  transparent?: boolean;
  backgroundColor: string;
  backgroundMaterial?: "acrylic";
  vibrancy?: "popover";
  visualEffectState?: "active";
}

/** A fully transparent colour: the page's own background is transparent too, so the material (or the desktop) shows. */
export const CLEAR = "#00000000";

/**
 * The options that give a window its material. Acrylic: a clear background and not `transparent`
 * (a transparent window on Windows is a layered one, which DWM draws no material or rounded corners
 * for). Vibrancy: active even when the window is not focused, as the pop-up is shown. No material:
 * a transparent window, so the page's translucent fill is over the desktop; `opaque` where a
 * transparent window would be painted black (Linux without a compositor).
 */
export function materialOptions(material: WindowMaterial, transparent: boolean, opaque: string): MaterialOptions {
  if (material === "acrylic") return { backgroundColor: CLEAR, backgroundMaterial: "acrylic" };
  if (material === "vibrancy") return { transparent: true, backgroundColor: CLEAR, vibrancy: "popover", visualEffectState: "active" };
  return transparent ? { transparent: true, backgroundColor: CLEAR } : { backgroundColor: opaque };
}
