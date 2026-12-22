// The pop-up's window (D0056, D0093): its sheet opens small, one line of task and the line under it,
// and grows with what is typed or pasted into it up to POPUP_MAX_HEIGHT, past which the task scrolls.
// The page measures what it needs and asks through its preload (popup-preload.ts); the main process
// takes an ask only from the pop-up's own main frame on the runner's origin, and keeps the sheet's
// top edge where it opened. The window is see-through and larger than the sheet by POPUP_ROOM, so
// the sheet's shadow shows; where a window can't be see-through (Linux without a compositor) it is
// the sheet's own size. Once the task has started the sheet lets go: the page draws it together, and
// the window is carried up to the notch meanwhile.
import type { Area } from "./geometry";
import { sameOrigin } from "./origin";

/** The sheet's width. The page has these numbers too: --popup, --popup-max and --float-* in src/web/base.css. */
export const POPUP_WIDTH = 640;
/** The sheet as it opens: one line of task, and the line under it. */
export const POPUP_MIN_HEIGHT = 122;
/** The most it grows to; the task scrolls past this. */
export const POPUP_MAX_HEIGHT = 520;
/** The clear room a see-through window keeps around the sheet, for its shadow. */
export const POPUP_ROOM = { top: 32, side: 52, bottom: 72 } as const;
export const POPUP_FIT = "cleat:popup-fit";
/** The page: the task has started, and the sheet is letting go. */
export const POPUP_LEAVE = "cleat:popup-leave";
/** The page: whether Esc is its own for now (a list is open over the task). */
export const POPUP_ESCAPE = "cleat:popup-escape";
/** The page: whether it holds a task not yet started, which must be there the next time it opens. */
export const POPUP_KEEP = "cleat:popup-keep";
/** The page: put the pop-up away, as Esc does. */
export const POPUP_HIDE = "cleat:popup-hide";
/** The page asks: the titles of the windows on screen as it opened, the front one first (D0131). */
export const POPUP_SEEN = "cleat:popup-seen";
/** The preload's bundle, beside main.cjs. */
export const POPUP_PRELOAD = "popup-preload.cjs";
/** At most this many windows' titles, and this much of each. */
export const SEEN_MAX = 12;
export const SEEN_TITLE_MAX = 300;

/**
 * The titles the page gets from desktopCapturer's windows (D0131), which come front first: the
 * shell's own windows (by media source id) and untitled ones left out, each title cut short.
 */
export function seenTitles(sources: readonly { id: string; name: string }[], own: ReadonlySet<string>): string[] {
  return sources
    .filter((s) => !own.has(s.id) && typeof s.name === "string" && s.name.trim() !== "")
    .slice(0, SEEN_MAX)
    .map((s) => s.name.trim().slice(0, SEEN_TITLE_MAX));
}

/** The height a fit asks for, clamped to the window's range and to whole pixels; null when it isn't a number. */
export function fittedHeight(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(POPUP_MAX_HEIGHT, Math.max(POPUP_MIN_HEIGHT, Math.ceil(value)));
}

/** Whether a fit comes from the pop-up's own main frame, on the runner's origin. */
export function acceptedFit(from: { fromPopup: boolean; mainFrame: boolean; url: string | null }, runnerUrl: string): boolean {
  return from.fromPopup && from.mainFrame && from.url !== null && sameOrigin(from.url, runnerUrl);
}

/** The window that holds a sheet `height` tall at `sheet`'s top left: the room around it, when the window is see-through. */
export function popupBounds(sheet: { x: number; y: number }, height: number, seeThrough: boolean): Area {
  const room = seeThrough ? POPUP_ROOM : { top: 0, side: 0, bottom: 0 };
  return { x: sheet.x - room.side, y: sheet.y - room.top, width: POPUP_WIDTH + room.side * 2, height: height + room.top + room.bottom };
}

/** How long the sheet takes to let go: --dur-let-go in src/web/base.css. */
export const LET_GO_MS = 320;
/** A window still here this long after its sheet let go is taken away: its page should have closed it. */
export const GONE_MS = 1500;

/** Where the window's top is `ms` into letting go, from `from` to `to`: slowly at first, as the sheet draws together, and fast at the end. */
export function letGoY(from: number, to: number, ms: number): number {
  const t = Math.min(1, Math.max(0, ms / LET_GO_MS));
  return Math.round(from + (to - from) * t * t);
}
