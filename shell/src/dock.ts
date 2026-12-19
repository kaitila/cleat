// The dock: its window, its six states, where the island is in each, and which setState calls are
// taken. No Electron imports here: main.ts owns the window, dock-preload.ts the bridge.
import type { Area } from "./geometry";
import { sameOrigin } from "./origin";
import type { ShellOs } from "./os";

export const DOCK_STATES = ["idle", "peek", "open", "chat", "first", "settings"] as const;
export type DockState = (typeof DOCK_STATES)[number];

export interface Size { width: number; height: number }

/**
 * The most the island covers in each state, in CSS pixels, hanging from the top centre of the
 * window. The page never draws outside it (idle may be narrower, open shorter), and the shell takes
 * the mouse only inside it. Chat is the whole chat view, the notch grown large (D0042): this is its
 * size when the page is told none; the shell tells it one for the display (chatSize, `?chat=WxH`).
 * First is the first run (D0085): this is the most a step takes; the page says the size of the one it
 * shows with the state (firstSize), so nothing under the island is covered while a step is small.
 * Settings is the island grown into a panel, one section at a time (D0088): this is the most it takes,
 * never more than the window (settingsMost); the page says the size of the section it shows
 * (settingsSize), as the first run does.
 * The same numbers as the page's (src/web/dock-state.js).
 */
export const DOCK_SIZES: Record<DockState, Size> = {
  idle: { width: 164, height: 22 },
  peek: { width: 460, height: 48 },
  open: { width: 460, height: 480 },
  chat: { width: 960, height: 680 },
  first: { width: 460, height: 480 },
  settings: { width: 580, height: 640 },
};

/**
 * The window's one size for a chat size, in CSS pixels: as large as the largest state, so it is never
 * resized or moved on a change of state, growing into the chat included. The contract in
 * docs/protocol.md ("Dock").
 */
export function dockWindow(chat: Size = DOCK_SIZES.chat): Size {
  return { width: Math.max(DOCK_SIZES.open.width, chat.width), height: Math.max(DOCK_SIZES.open.height, chat.height) };
}

/** The window for the chat's default size. */
export const DOCK_WINDOW: Size = dockWindow();

/** The most Settings covers for a chat size (D0088): DOCK_SIZES.settings, inside the window, which fits the screen. */
export function settingsMost(chat: Size = DOCK_SIZES.chat): Size {
  const win = dockWindow(chat);
  return { width: Math.min(DOCK_SIZES.settings.width, win.width), height: Math.min(DOCK_SIZES.settings.height, win.height) };
}

/** The chat's size as a share of the area it hangs in, and the most it is (D0042). */
export const CHAT_SHARE = { width: 0.62, height: 0.76 } as const;
export const CHAT_MAX: Size = { width: 1180, height: 860 };
/** What the chat always leaves free of the area, each side and below. */
export const CHAT_MARGIN = 24;

/**
 * The chat's size on a display, from the area the dock hangs in (os.ts dockArea): a share of it, at
 * most CHAT_MAX, never less than the open dock, and never closer than CHAT_MARGIN to the area's sides
 * and bottom. Even numbers, so it centres on whole pixels. A 13-inch MacBook Air (1470x956) gets
 * 910x726, a 1920x1080 screen 1180x820. From the display's bounds, not its work area: a Dock or a
 * taskbar that hides and shows (a full-screen app) does not change it.
 */
export function chatSize(area: Pick<Area, "width" | "height">): Size {
  const even = (n: number) => 2 * Math.floor(n / 2);
  const fit = (share: number, most: number, least: number, room: number) => even(Math.max(least, Math.min(most, Math.round(share), room)));
  return {
    width: fit(area.width * CHAT_SHARE.width, CHAT_MAX.width, DOCK_SIZES.open.width, area.width - 2 * CHAT_MARGIN),
    height: fit(area.height * CHAT_SHARE.height, CHAT_MAX.height, DOCK_SIZES.open.height, area.height - CHAT_MARGIN),
  };
}

/** The one message the bridge sends: the state the page asks for, and whether the idle pill shows its wings beside a notch (D0064). */
export const DOCK_CHANNEL = "cleat-dock:set-state";
/** The one message the shell sends the page: grow into the chat, on a session (its id) or on the page's own pick (null). */
export const DOCK_CHAT_CHANNEL = "cleat-dock:chat";
/** The chat's hotkey was pressed: the page grows into the chat, or puts it away when it shows it (D0046). Nothing else rides on it. */
export const DOCK_CHAT_KEY_CHANNEL = "cleat-dock:chat-key";
/** A plugin's hotkey was pressed (D0057): the page opens on that plugin's tab (its id), or closes when it shows it. */
export const DOCK_PLUGIN_CHANNEL = "cleat-dock:plugin";
/** The pop-up is opening (the hotkey, New task): the page puts an open dock or chat away, so it does not cover the pop-up. Nothing else rides on it. */
export const DOCK_AWAY_CHANNEL = "cleat-dock:away";
/** Settings, in the island (D0088): the page grows into it, on a section (its key) or on the one it showed last (null). The tray's Settings, a link to /settings. */
export const DOCK_SETTINGS_CHANNEL = "cleat-dock:settings";
/** Sent once the page has loaded: it asks the runner whether the first run is due (GET /api/welcome) and opens into it when so (D0085). Nothing else rides on it. */
export const DOCK_FIRST_CHANNEL = "cleat-dock:first-run";
/** The preload's bundle, beside main.cjs in the app folder. */
export const DOCK_PRELOAD = "dock-preload.cjs";
/** How often the shell asks whether the runner is there, to hide the dock or bring it back. */
export const DOCK_CHECK_MS = 4000;
/** The runner has to miss this many checks in a row before the dock hides: one slow answer is not "gone". */
export const DOCK_MISSES = 2;
/**
 * Shown once when the runner answers /health but its /dock does not load: a runner started before
 * the update that added the dock, or one older than the shell some other way.
 */
export const dockStaleRunner = (os: ShellOs): { title: string; body: string } => ({
  title: "Cleat needs a restart",
  body: `A part of it is still the old version, so it can't show at the top of the screen. ${os === "windows" ? "In WSL" : "In a terminal"}: cleat up. It then shows by itself.`,
});

/** What the switch for the dock is called, in the tray and in Settings (settings.js): only a screen with a notch has one to show it in. */
export const showDockLabel = (notch: boolean): string => (notch ? "Show Cleat in the notch" : "Show Cleat at the top of the screen");

/**
 * A Mac's notch, in points: its size, and its left edge from the display's left. Measured by the
 * shell (os.ts, notchOf) and handed to the page as /dock?notch=WxH (docs/protocol.md, "Dock").
 */
export interface Notch { x: number; width: number; height: number }

/**
 * Beside the notch, a wing on each side shows the idle pill's mark (left) and words (right): the
 * notch itself hides whatever is drawn under it. The same number as the page's (dock-state.js).
 */
export const NOTCH_WING = 134;

/**
 * The most the island covers in each state, with a notch or without one. With one, the island
 * hangs from the notch: idle is the notch and its wings at the notch's height, peek is the peek's
 * line below the notch's band, and open is as before. The same as the page's dockSizes.
 */
export function dockSizes(notch: Pick<Notch, "width" | "height"> | null, chat: Size = DOCK_SIZES.chat): Record<DockState, Size> {
  if (!notch) return { ...DOCK_SIZES, chat, settings: settingsMost(chat) };
  const idle = { width: notch.width + 2 * NOTCH_WING, height: notch.height };
  return {
    idle,
    peek: { width: Math.max(DOCK_SIZES.peek.width, idle.width), height: notch.height + DOCK_SIZES.peek.height },
    open: DOCK_SIZES.open,
    chat,
    first: DOCK_SIZES.first,
    settings: settingsMost(chat),
  };
}

export function isDockState(value: unknown): value is DockState {
  return typeof value === "string" && (DOCK_STATES as readonly string[]).includes(value);
}

/**
 * Where the dock's window is, in every state: centred on the area, touching its top edge. `area` is
 * what os.ts dockArea gives: its display's bounds (the very edge), a Mac's area below the
 * menu bar, or, with a notch, the display's bounds centred on the notch.
 */
export function dockBounds(area: Area, chat: Size = DOCK_SIZES.chat): Area {
  const { width, height } = dockWindow(chat);
  return { x: Math.round(area.x + (area.width - width) / 2), y: area.y, width, height };
}

/**
 * The island's rectangle in a state, inside the window: top centre, the state's size. It is where
 * the shell takes the mouse. With a notch, idle's is the notch and its wings while the page shows
 * them (`wings`: something going on, D0064), else the notch alone: nothing is drawn beside it, and
 * the menu bar there takes its clicks; the wings are as wide as their words, which the page tells
 * (`told`, D0093). In the first run and in Settings it is the size the page told
 * with the state (`told`: the step's, the section's), once told.
 */
export function islandRect(state: DockState, notch: Notch | null = null, chat: Size = DOCK_SIZES.chat, wings = false, told: Size | null = null): Area {
  const { width, height } = state === "idle" && notch && !wings ? notch : told && (state === "first" || state === "settings" || (state === "idle" && notch)) ? told : dockSizes(notch, chat)[state];
  return { x: (dockWindow(chat).width - width) / 2, y: 0, width, height };
}

/** A point on the screen, in the units of the window's bounds. */
export interface Spot { x: number; y: number }

/** How far the cursor is from the island, in pixels: 0 on it. `win` is the window's bounds on the screen. */
export function islandDistance(win: Area, state: DockState, cursor: Spot, notch: Notch | null = null, chat: Size = DOCK_SIZES.chat, wings = false, told: Size | null = null): number {
  const r = islandRect(state, notch, chat, wings, told);
  const left = win.x + r.x;
  const top = win.y + r.y;
  // The right and bottom edges are the first pixels outside.
  const dx = Math.max(left - cursor.x, 0, cursor.x - (left + r.width - 1));
  const dy = Math.max(top - cursor.y, 0, cursor.y - (top + r.height - 1));
  return Math.hypot(dx, dy);
}

/**
 * Whether the window takes the mouse: only while the cursor is on the island of the state the page
 * last reported. `state` is null until the page has reported one (not loaded yet, failed, crashed,
 * reloading): then the window lets every click through, so a broken page can block nothing.
 */
export function takesMouse(win: Area, state: DockState | null, cursor: Spot, notch: Notch | null = null, chat: Size = DOCK_SIZES.chat, wings = false, told: Size | null = null): boolean {
  return state !== null && islandDistance(win, state, cursor, notch, chat, wings, told) === 0;
}

/** While the cursor is within this many pixels of the island it is watched closely. */
export const DOCK_NEAR = 160;
/** How often the cursor is looked at: near the island, and anywhere else. */
export const DOCK_WATCH_NEAR_MS = 20;
export const DOCK_WATCH_FAR_MS = 120;

/** How long until the cursor is looked at again. */
export function watchMs(win: Area, state: DockState | null, cursor: Spot, notch: Notch | null = null, chat: Size = DOCK_SIZES.chat, wings = false, told: Size | null = null): number {
  return state !== null && islandDistance(win, state, cursor, notch, chat, wings, told) <= DOCK_NEAR ? DOCK_WATCH_NEAR_MS : DOCK_WATCH_FAR_MS;
}

/**
 * Whether a display's change of metrics can move the dock, from Electron's changedMetrics: its
 * bounds, scale or rotation. Not the work area alone: a menu bar or the Dock hiding and showing
 * changes it (a full-screen app on a Mac), and the dock hangs from the display's edge (D0037).
 */
export function movesDock(changed: readonly string[]): boolean {
  return changed.some((metric) => metric !== "workArea");
}

/**
 * The size of the first run's step, as the page says it with the state: whole pixels, at most the
 * state's rectangle. Null for anything else: the whole rectangle is taken.
 */
export function firstSize(value: unknown): Size | null {
  const { width, height } = (typeof value === "object" && value !== null ? value : {}) as { width?: unknown; height?: unknown };
  const fits = (v: unknown, most: number): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= most;
  return fits(width, DOCK_SIZES.first.width) && fits(height, DOCK_SIZES.first.height) ? { width, height } : null;
}

/**
 * The size of the Settings section the page shows (D0088), as it says it with the state: whole pixels,
 * at most settingsMost for the chat's size. Null for anything else: the whole rectangle is taken.
 */
export function settingsSize(value: unknown, chat: Size = DOCK_SIZES.chat): Size | null {
  const { width, height } = (typeof value === "object" && value !== null ? value : {}) as { width?: unknown; height?: unknown };
  const most = settingsMost(chat);
  const fits = (v: unknown, limit: number): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= limit;
  return fits(width, most.width) && fits(height, most.height) ? { width, height } : null;
}

/**
 * The size of the notch with its wings, as the page says it: they are as wide as their words (D0093).
 * A whole width from the notch's own to the most the wings take; as tall as the notch, whatever is
 * said. Null for anything else: then the most is taken.
 */
export function wingsSize(value: unknown, notch: Size | null): Size | null {
  if (!notch) return null;
  const width = typeof value === "object" && value !== null ? (value as { width?: unknown }).width : null;
  return Number.isInteger(width) && (width as number) >= notch.width && (width as number) <= dockSizes(notch).idle.width ? { width: width as number, height: notch.height } : null;
}

/** The size told with a state: the pill's with its wings out of a notch, the first run's step or the Settings section; null for the other states. */
export function toldSize(state: DockState, value: unknown, chat: Size = DOCK_SIZES.chat, notch: Size | null = null): Size | null {
  if (state === "idle") return wingsSize(value, notch);
  if (state === "first") return firstSize(value);
  if (state === "settings") return settingsSize(value, chat);
  return null;
}

/**
 * Which of the docks (one per display, D0107) a hotkey or the tray means, as its index: one already in
 * the state asked for, the one with the keyboard first, then the one on the display under the cursor
 * (`here`), then any; else the dock on that display. -1 when there is none.
 */
export function pickDock(docks: readonly { display: number | null; state: DockState | null; focused: boolean }[], state: DockState, here: number): number {
  const find = (test: (d: (typeof docks)[number]) => boolean): number | null => {
    const at = docks.findIndex(test);
    return at < 0 ? null : at;
  };
  return find((d) => d.state === state && d.focused) ?? find((d) => d.state === state && d.display === here) ?? find((d) => d.state === state) ?? find((d) => d.display === here) ?? -1;
}

/** Only open, grown into the chat, in the first run and in Settings can the window take the keyboard. */
export function dockFocusable(state: DockState): boolean {
  return state === "open" || state === "chat" || state === "first" || state === "settings";
}

/** Who sent a setState message, as the main process sees it. */
export interface DockSender {
  /** The message came from the dock window's own web contents. */
  fromDock: boolean;
  /** It came from that window's main frame, not a frame inside the page. */
  mainFrame: boolean;
  /** The sending frame's URL. Null when the frame is gone. */
  url: string | null;
}

/**
 * The state a setState message asks for, or null when the message is refused: it must come from
 * the dock window's main frame, on the runner's origin, and name one of the six states.
 */
export function acceptedState(sender: DockSender, runnerUrl: string, value: unknown): DockState | null {
  if (!sender.fromDock || !sender.mainFrame || sender.url === null || !sameOrigin(sender.url, runnerUrl)) return null;
  return isDockState(value) ? value : null;
}
