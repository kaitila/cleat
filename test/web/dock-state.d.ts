// Types for src/web/dock-state.js, so the tests typecheck (see chat-format.d.ts for why they live here).
declare module "*/web/dock-state.js" {
  export type DockState = "idle" | "peek" | "open" | "chat" | "first" | "settings";
  export const FIRST_WIDTHS: Record<"setup" | "signin" | "workspaces" | "plugins" | "accounts" | "shortcut" | "done", number>;
  export const SETTINGS_SECTIONS: { key: string; name: string; width: number }[];
  export function settingsSection(asked: unknown, last?: string | null): string;
  interface SessionLike { id: string; status: string; updatedAt: string }
  export interface Peek { kind: "finished" | "needs_approval" | "error"; sessionId: string; title: string; body: string }
  export interface Pill { tone: "none" | "running" | "needs" | "failed"; mark: "none" | "run" | "ask" | "fail"; text: string; label: string }
  type Glance = import("*/web/states.js").Glance;
  type Seen = import("*/web/states.js").Seen;
  export interface Size { width: number; height: number }
  export const DOCK_WINDOW: Size;
  export const DOCK_SIZES: Record<DockState, Size>;
  export const QUIET_HEIGHT: number;
  export const NOTCH_WING: number;
  export function parseNotch(search: string): Size | null;
  export function parseChat(search: string): Size | null;
  export function dockWindow(chat?: Size): Size;
  export function settingsMost(chat?: Size): Size;
  export function dockSizes(notch: Size | null, chat?: Size): Record<DockState, Size>;
  export type NotchSide = "left" | "right" | "below";
  export const ENTRY_FRESH_MS: number;
  export function entrySide(from: { x: number; y: number } | null, to: { x: number; y: number }, size: Size): NotchSide;
  export function sideTab(sides: Record<NotchSide, string> | null, side: NotchSide, o: { peeking?: boolean; has: (id: string) => boolean }): string | null;
  export function clickAction(state: DockState, click: { y: number; head?: boolean; control?: boolean }, notch?: Size | null): "chat" | "down" | null;
  export const PEEK_MS: number;
  export const OPEN_MS: number;
  export const CLOSE_MS: number;
  export const PEEK_MAX: number;
  export const SHEET_EVENTS: number;
  export const RETURN_MS: number;
  export const ASK_GUARD_MS: number;
  export function islandRect(state: DockState, notch?: Size | null, chat?: Size, wings?: boolean, told?: Size | null): { x: number; y: number; width: number; height: number };
  export function wingFor(words: number): number;
  export function pillRoom(notch: Size | null): number;
  export function islandSize(state: DockState, measured?: { pill?: number; panel?: number; quiet?: boolean; first?: Size; settings?: Size }, notch?: Size | null, chat?: Size): Size;
  export function showsWings(state: DockState, notch: Size | null, quiet: boolean): boolean;
  export function onIsland(state: DockState, drawn: Size, x: number, y: number, notch?: Size | null, chat?: Size): boolean;
  export function pillOf(sessions: Iterable<SessionLike & { title?: string; cwd?: string }>, about?: { glance?: (id: string) => Glance | null; seen?: Seen | null; fits?: (text: string) => boolean }): Pill;
  export function failedUnseen(session: SessionLike & { lastSeq?: number; source?: string }, seen: Seen | null): boolean;
  export const ASIDE_DELAY_MS: number;
  export const ASIDE_MAX_MS: number;
  export function asideMove(login: unknown): "browser" | "ask" | "done" | "ended" | null;
  export function asidePill(login: { code?: boolean } | null, ended?: boolean): Pill;
  export function asPeek(notification: unknown): Peek | null;
  export function enqueue(queue: Peek[], peek: Peek, max?: number): Peek[];
  export function nextPeek(queue: Peek[], sessions: Iterable<SessionLike>): { peek: Peek | null; queue: Peek[] };
  export function peekOver(peek: Peek, sessions: Iterable<SessionLike>, shownMs: number): boolean;
  export function peekWords(peek: Peek, ask?: { toolName: string; input: unknown } | null, cwd?: string): { mark: "ask" | "fail" | "done"; strong: string; rest: string };
  export function opening(sessions: SessionLike[], about?: { peeking?: Pick<Peek, "kind" | "sessionId"> | null; lastPeeked?: string | null; left?: { id: string; at: number; draft?: boolean } | null; now?: number }): { view: "list" | "session"; id: string | null };
  export function mayClose(holds: { pointerInside: boolean; pointerDown: boolean; replyFocused: boolean; replyText?: string }): boolean;
  export function preselect(sessions: SessionLike[], peeking: string | null, lastPeeked: string | null, left?: { id: string; at: number } | null, now?: number): string | null;
  export const SESSION_KEY: string;
  export function savedSession(storage: StorageLike | null | undefined): string | null;
  export function saveSession(storage: StorageLike | null | undefined, id: string | null): void;
  export function dockKey(event: { key?: string; code?: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; isComposing?: boolean } | null | undefined, mac?: boolean): { find: true } | { nth: number } | { step: -1 | 1 } | null;
  export function dockOrder<T extends { status: string }>(list: T[]): T[];
  export function othersWaiting<T extends { id: string; status: string }>(order: T[], selected: string | null): T[];
  export function isLive(session: unknown): boolean;
  export const STARTED_MS: number;
  export function justStarted(session: { source?: string; createdAt?: string } | null, known: boolean, now: number): boolean;
  export function stepSession(ids: string[], current: string | null, step: number): string | null;
  interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
  export const WORKSPACE_KEY: string;
  export function savedWorkspace(storage: StorageLike | null | undefined): string;
  export function saveWorkspace(storage: StorageLike | null | undefined, workspace: string): void;
  export function dockWorkspaces(sessions: Iterable<{ workspace?: string; archived?: boolean }>, chosen?: string): string[];
  export function inWorkspace<T extends { workspace?: string }>(sessions: Iterable<T>, workspace: string): T[];
}
