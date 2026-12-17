// Types for src/web/welcome-model.js, so the tests typecheck (see chat-format.d.ts for why they live here).
declare module "*/web/welcome-model.js" {
  export interface WorkspaceLike { name: string; path: string }
  export function nameFor(path: string, taken: Iterable<string>): string;
  export function tilde(path: string, home: string): string;
  export function typedPath(text: string, home: string): string;
  export function withFolder<T extends WorkspaceLike>(workspaces: T[], path: string): (T | WorkspaceLike)[];
  export function withoutFolder<T extends WorkspaceLike>(workspaces: T[], path: string): T[];
  export function folderRows(known: string[], workspaces: WorkspaceLike[], home: string): { path: string; label: string; on: boolean; name: string }[];
  export function agentName(agent: string): string;
  export function loginStep(agents: import("../../src/shared/protocol").AgentsResponse | null, agent: string): { done: boolean; name: string; detail: string; action: boolean };
  export type FirstStep = "setup" | "signin" | "workspaces" | "accounts" | "shortcut" | "done";
  type PluginLike = { id?: string; title?: string; enabled: boolean; error?: string | null; login?: boolean; google?: string[] };
  export function accountsFor(plugins: PluginLike[] | null): { google: boolean; own: PluginLike[] };
  export function hasAccounts(plugins: PluginLike[] | null): boolean;
  export function firstSteps(plugins: PluginLike[] | null, again?: boolean): FirstStep[];
  export function dotsOf(steps: FirstStep[], step: FirstStep): { step: FirstStep; current: boolean; past: boolean }[];
  export function nextStep(steps: FirstStep[], step: FirstStep): FirstStep;
  export function signInRow(agents: import("../../src/shared/protocol").AgentsResponse | null, agent: string, login?: { status: string; question?: unknown; code?: boolean; result?: string | null } | null): { name: string; line: string; tone: string; button: string | null; done: boolean };
}
