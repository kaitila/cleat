// Types for the pages' shared layer (D0093): states.js, changes.js, turns.js, glances.js, ledge.js
// and pieces.js, so the tests typecheck (see chat-format.d.ts for why they live here).
declare module "*/web/states.js" {
  type Meta = import("../../src/shared/protocol").SessionMeta;
  type Event = import("../../src/shared/protocol").SessionEvent;
  export type State = "running" | "needs" | "tied" | "failed" | "stopped";
  export type Mark = "run" | "ask" | "done" | "fail" | "stop" | "none";
  export interface OpenAsk { approvalId: string; toolName: string; input: unknown; reason?: string }
  export interface Glance { seq: number; since: number | null; asks: OpenAsk[]; allowed: string[]; step: { id: string; name: string; input: unknown } | null; steps: number; outcome: string; error: string; edits: Event[] | null; changed: number | null; end: "done" | "failed" | "stopped" | null; endedAt: number | null }
  export interface Line { text: string; tone: "" | "sand" }
  export interface Ask { kind: "command" | "file" | "web" | "agent" | "plan" | "question" | "tool"; question: string; short: string; parts: { text: string; mono?: boolean }[]; full: string; verbatim: boolean; detail: string; removed?: string; rest: { name: string; value: string }[]; raw: string; says: string; tool: string }
  export interface Seen { since: string; seq: Record<string, number> }
  type Store = Pick<Storage, "getItem" | "setItem">;
  type About = { glance?: Glance | null; unseen?: boolean; now?: number };
  export const ASK_MAX: number;
  export const SHORT_MAX: number;
  export function why(error: unknown): string;
  export function failure(error: unknown): { line: string; more: string; raw: string };
  export function doing(text: string): string;
  export function askText(toolName: unknown, input: unknown, options?: { cwd?: string }): Ask;
  export function visibleText(text: string): string;
  export function readableText(text: string): string;
  export const STATES: Record<State, { name: string; says: string; mark: Mark }>;
  export function stateOf(session: Partial<Meta>, glance?: Glance | null): State;
  export function markOf(session: Partial<Meta>, about?: About): Mark;
  export function glance(prev: Glance | null, event: Event): Glance;
  export function glanceOf(events: Iterable<Event>, prev?: Glance | null): Glance | null;
  export function firstLine(text: string, max?: number): string;
  export function agoText(iso: string, now?: number): string;
  export function spanText(ms: number): string;
  export function stepText(name: string, input?: unknown): string;
  export function agentsText(agents: { type?: string; foreground?: boolean }[] | undefined): string;
  export function seaWord(session: Partial<Meta>, glance?: Glance | null): string;
  export function filesText(count: number | null | undefined): string;
  export function stateLine(session: Meta, about?: About): Line;
  export function metaParts(session: Meta, about?: About): { parts: string[]; ledge: boolean };
  export function tellText(session: Partial<Meta> | undefined, options?: { after?: boolean }): string;
  export const GROUPS: Record<"needs" | "pinned" | "today" | "yesterday" | "earlier", string>;
  export function groupOf(session: Partial<Meta>, now?: number): keyof typeof GROUPS;
  export function groupSessions<T extends Partial<Meta>>(sessions: Iterable<T>, now?: number): { key: keyof typeof GROUPS; name: string; sessions: T[] }[];
  export const SEEN_KEY: string;
  export function readSeen(storage: Store | undefined, now?: number): Seen;
  export function markSeen(storage: Store | undefined, session: Partial<Meta>, now?: number): Seen;
  export function isUnseen(session: Partial<Meta>, seen: Seen): boolean;
  export const VERBS: Set<string>;
  export const AFLOAT: Record<"needs" | "running" | "news" | "open" | "pinned", string>;
  export function isNews(session: Partial<Meta> | undefined, seen: Seen | null): boolean;
  export function inbox<T extends Partial<Meta>>(sessions: Iterable<T>, about: { seen: Seen; up?: Set<string> }): { groups: { key: keyof typeof AFLOAT; name: string; sessions: T[] }[]; sunk: T[] };
  export function surface<T extends Partial<Meta>>(sunk: T[], depth: number, now?: number): { shown: T[]; under: T[] };
  export function sunkText(count: number, older?: boolean): string;
  export function calmText(sessions: Iterable<Partial<Meta>>, seen: Seen): { title: string; line: string };
}
declare module "*/web/ask.js" {
  export { askText } from "*/web/states.js";
  export function shellCommands(line: string): string[][] | null;
}
declare module "*/web/changes.js" {
  type Event = import("../../src/shared/protocol").SessionEvent;
  export interface FileChange { path: string; kind: "new" | "edit" | "deleted"; added: number | null; removed: number | null }
  export interface Changes { files: FileChange[]; added: number | null; removed: number | null }
  export function lineDiff(before: string, after: string): { added: number; removed: number } | null;
  export function changesOf(events: Event[]): Changes;
  export function changeText(file: Pick<FileChange, "kind" | "added" | "removed">): string;
  export function shortPath(path: string, cwd?: string): string;
}
declare module "*/web/turns.js" {
  type Event = import("../../src/shared/protocol").SessionEvent;
  export interface Turn { user: Event | null; events: Event[]; outcome: { text: string; seq: number | null } | null; steps: Event[]; count: number; state: "running" | "done" | "failed" | "stopped"; error: string; startedAt: number | null; endedAt: number | null; durationMs: number | null; changes: import("*/web/changes.js").Changes }
  export function turnsOf(events: Event[], options?: { live?: boolean }): Turn[];
  export function stepsText(count: number): string;
  export function pullRequest(turn: Pick<Turn, "state" | "outcome">): { url: string; number: number } | null;
  export function lastCalls(turn: Turn, max?: number, options?: { agents?: boolean }): Event[];
}
declare module "*/web/glances.js" {
  type Meta = import("../../src/shared/protocol").SessionMeta;
  type Event = import("../../src/shared/protocol").SessionEvent;
  type Glance = import("*/web/states.js").Glance;
  export const TAIL: number;
  export function glances(options?: { onChange?: (id: string) => void; load?: (id: string, after: number) => Promise<Event[]>; retryMs?: number }): {
    get(id: string): Glance | null;
    event(id: string, event: Event): void;
    events(id: string, list: Event[]): void;
    want(sessions: (Pick<Meta, "id" | "lastSeq"> & Partial<Pick<Meta, "status">>)[]): void;
    drop(id: string): void;
    reset(): void;
  };
}
declare module "*/web/ledge.js" {
  export type Move = "dives" | "drop" | "buoy" | "surface" | "calm";
  export const MOVES: Move[];
  export function ledge(doc: Document, move?: Move): SVGElement;
  export function setMove(el: SVGElement, move: Move, again?: boolean): void;
  export function stillLedges(doc: Document, still: boolean): void;
  export function dressLedges(root: Document | Element): void;
  export const DIVE: { length: number; leaves: number; under: [number, number]; rests: number };
  export const SURFACE_RISES: number;
  export function edge(size: number): string;
}
declare module "*/web/ledge-motion.js" {
  export type Key = { t: number; v: number[]; s?: number | number[] | "hit" };
  export type Track = { name: string; prop: "translate" | "scale" | "opacity"; dur: number; keys: Key[] };
  export const DURATIONS: { dives: number; drop: number; buoy: number; surface: number; rise: number };
  export const JOINTS: { dives: { leaves: number; under: [number, number]; rests: number }; drop: { rests: number }; surface: { rises: number; rests: number } };
  export function speeds(track: Track): { in: number[]; out: number[] }[];
  export function timing(track: Track, i: number, sp?: { in: number[]; out: number[] }[]): [number, number, number, number] | null;
  export function keyframes(track: Track, name?: string): string;
  export function moves(): Record<"dives" | "surface" | "drop" | "buoy" | "rise", Track[]>;
  export function ledgeCss(): string;
  export function lqCss(): string;
}
declare module "*/web/pieces.js" {
  type Mark = import("*/web/states.js").Mark;
  type Line = import("*/web/states.js").Line;
  type Ask = import("*/web/states.js").Ask;
  type Glance = import("*/web/states.js").Glance;
  type Meta = import("../../src/shared/protocol").SessionMeta;
  type Event = import("../../src/shared/protocol").SessionEvent;
  export function stateMark(doc: Document, mark: Mark, options?: { living?: boolean; arrive?: boolean }): HTMLElement;
  export function setMark(el: HTMLElement, mark: Mark, options?: { living?: boolean; arrive?: boolean }): HTMLElement;
  export function entry(doc: Document, row: { mark: Mark; title: string; time?: string; line?: Line; living?: boolean; arrive?: boolean; tag?: "a" | "button" }): HTMLElement;
  export function fillMeta(el: HTMLElement, session: Meta, options?: { glance?: Glance | null; now?: number }): void;
  export function pullLink(doc: Document, turn: import("*/web/turns.js").Turn | null): HTMLAnchorElement | null;
  export function trail(doc: Document, calls: Event[], cwd?: string): HTMLElement;
  export function calmWater(doc: Document): { el: HTMLElement; say(words: { title: string; line: string }): void };
  export function askFrame(doc: Document, parts: { say?: HTMLElement | null; body?: Node[]; actions?: Node[] }): { el: HTMLElement; row: HTMLElement };
  export function askRow(doc: Document, ask: Ask, options?: { reason?: string; from?: string }): { el: HTMLElement; allow: HTMLButtonElement; deny: HTMLButtonElement; setDisabled(flag: boolean): void };
}
declare module "*/web/visible.js" {
  export function visibleText(text: string): string;
  export function readableText(text: string): string;
  export function textParts(text: string): (string | { gap: string })[];
  export function moreQuestion(part: { end: number; top: number; bottom: number }): string;
  export function moreText(counts: { lines: number; above: number; below: number }): string;
  export function sizeText(text: string): string;
  export function saysAll(source: string, drawn: string): boolean;
}
declare module "*/web/next-steps.js" {
  export const STEPS_MAX: number;
  export const STEP_CHARS: number;
  export function nextSteps(text: string | null | undefined): string[];
  export function nextRows(doc: Document, field: HTMLTextAreaElement, taken?: () => void): { el: HTMLElement; show(steps: string[]): void };
}
declare module "*/web/go-on.js" {
  type Body = { prompt: string; imagePath?: string; images?: string[]; force?: true };
  export const GO_ON: string;
  export function cutOff(session: { status?: string }, glance?: unknown): boolean;
  export function goOnBody(session: { id: string; claudeSessionId: string | null }, force?: boolean, load?: (id: string) => Promise<unknown[]>): Promise<Body>;
  export function goOnButton(doc: Document, press: () => void): HTMLButtonElement;
}
declare module "*/web/continue.js" {
  interface Session { id: string; title?: string; workspace?: string; updatedAt?: string; archived?: true; status?: string }
  export const CONTINUE_MAX: number;
  export function wordsOf(text: string): Set<string>;
  export function continuable<T extends Session>(sessions: Iterable<T>, workspace: string | null): T[];
  export function sessionFor<T extends Session>(text: string, sessions: Iterable<T>, options: { workspace: string | null; outcome?: (id: string) => string; shown?: string | null; seen?: { picture?: Set<string>; front?: Set<string> }; now?: number | null; last?: string | null }): T | null;
  export function continueBody(prompt: string, images?: string[], force?: boolean): { prompt: string; images?: string[]; force?: true };
}
