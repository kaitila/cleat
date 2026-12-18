// Types for src/web/dock-plugins.js and settings-plugins.js, so the tests typecheck (see chat-format.d.ts for why they live here).
declare module "*/web/dock-plugins.js" {
  export const SESSIONS: string;
  export const LIVE_SEARCH_MS: number;
  export const RESET_AFTER_MS: number;
  export function iconFor(icon: string): string;
  export function tabsOf<T>(plugins: T[] | unknown): T[];
  export function tabLabel(plugin: { title: string; hotkey?: string | null }, mac?: boolean): string;
  export function statusLine(response: { view: unknown; at: string | null; loading: boolean; error: string | null } | null | undefined, now?: number): string;
  export function safeUrl(url: unknown): string | null;
}

declare module "*/web/avatar.js" {
  export function initialsOf(name: unknown): string;
  export function pictureUrl(plugin: unknown, key: unknown): string | null;
}

declare module "*/web/plugin-details.js" {
  export function fieldGroups<F extends { group?: string }>(fields: F[] | undefined): { group: string; fields: F[] }[];
}

declare module "*/web/plugin-rows.js" {
  export function opens(plugin: unknown, row: unknown): boolean;
  export function withRow(details: Record<string, unknown>, row: { url?: string; task?: string }): Record<string, unknown>;
}

declare module "*/web/timeline.js" {
  interface TimelineEvent { id: string; title: string; start: string; end: string; allDay?: boolean; meta?: string }
  interface Timeline { start: string; end: string; timeZone?: string; events: TimelineEvent[] }
  export const DAY_FROM: number;
  export const DAY_TO: number;
  export const LEAST: number;
  export function layoutTimeline(timeline: Timeline, now?: number): {
    from: number;
    to: number;
    bars: { event: TimelineEvent; at: number; span: number; column: number; columns: number }[];
    allDay: TimelineEvent[];
  };
  export function nowAt(timeline: Timeline, now?: number): number | null;
  export function whenIs(event: TimelineEvent, now?: number): "past" | "now" | "next";
  export function clockIn(ms: number, timeZone?: string): string;
  export function timeOf(event: TimelineEvent, timeZone?: string): string;
}

declare module "*/web/settings-plugins.js" {
  export function sideOptions(plugins: { id: string; title: string; enabled: boolean; error: string | null; view: boolean; search: boolean }[], chosen?: string): { value: string; label: string }[];
  export function toolWords(tool: string): string;
  export const FILTER_FROM: number;
  export function pluginLine(p: { error: string | null; builtIn: boolean; about?: string | null; tools: string[]; view?: boolean; search?: boolean; enabled?: boolean; login?: boolean; signedIn?: boolean | null; google?: string[] }): string;
  export function pluginNeeds(p: { error: string | null; enabled?: boolean; login?: boolean; signedIn?: boolean | null; google?: string[] }): boolean;
  export function pluginUses(p: { tools?: string[] }): string;
  export function matchesFilter(p: { id: string; title: string; tools?: string[] }, query: string): boolean;
  export function pluginCount(plugins: { enabled: boolean; error: string | null }[], shown: number): string;
  export function connectLabel(p: { login?: boolean; signedIn?: boolean | null; error: string | null }): string | null;
}

declare module "*/web/login-dialog.js" {
  export function openable(url: unknown): boolean;
  export function loginView(login: import("../../src/shared/protocol").LoginState): {
    heading: string;
    status: string;
    tone: "muted" | "ok" | "error";
    link: string | null;
    question: import("../../src/shared/protocol").LoginQuestion | null;
    code: boolean;
    lines: string[];
    close: "Cancel" | "Close";
    retry: boolean;
  };
}

declare module "*/web/settings-accounts.js" {
  export function scopeWords(scopes: unknown): string;
  export function accountLine(account: { scopes: string[]; ownClient: boolean }): string;
  export function linkNote(scopes: unknown): string;
  export function ownLogins<T extends { enabled: boolean; error: string | null; login?: boolean; google?: string[] }>(plugins: T[] | null | undefined): T[];
  interface RowView { line: string; tone: string; action?: string | null; actionLabel?: string | null }
  export function loginRow<B extends RowView | null>(login: import("../../src/shared/protocol").LoginState | null, base: B): B | RowView;
  export function pluginAccountLine(p: { signedIn?: boolean | null }): RowView;
}
