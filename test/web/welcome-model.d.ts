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
  type Agents = import("../../src/shared/protocol").AgentsResponse | null;
  export function agentState(agents: Agents, agent: string): { state: "in" | "out" | "missing" | "unknown" | "asking"; name: string; line: string };
  export type FirstStep = "signin" | "workspaces" | "plugins" | "task" | "done";
  export const FIRST_ORDER: FirstStep[];
  type PluginLike = { id?: string; title?: string; about?: string | null; enabled: boolean; error?: string | null; login?: boolean; signedIn?: boolean | null; google?: string[]; view?: boolean; search?: boolean };
  type LoginLike = { status: string; target?: object; question?: unknown; code?: boolean; url?: string; lines?: string[]; result?: string | null } | null;
  type Row = { line: string; tone: string; button: string | null; action?: string; done: boolean };
  export function accountsFor(plugins: PluginLike[] | null): { google: boolean; own: PluginLike[] };
  export function pluginChoices(plugins: PluginLike[] | null): { id: string; title: string; about: string; on: boolean }[];
  export function firstSteps(o?: { agents?: Agents; agent?: string; workspaces?: unknown[]; plugins?: PluginLike[] | null; again?: boolean }): FirstStep[];
  export function resumeSteps(steps: FirstStep[], kept: unknown): { steps: FirstStep[]; at: FirstStep };
  export function dotsOf(steps: FirstStep[], step: FirstStep): { step: FirstStep; current: boolean; past: boolean }[];
  export function nextStep(steps: FirstStep[], step: FirstStep): FirstStep;
  export function signInRow(agents: Agents, agent: string, login?: LoginLike, chosen?: boolean): Row & { name: string };
  export function signInAgents(agents: Agents, agent: string, again?: boolean): string[];
  export function signInLine(shown: string[], again?: boolean): string;
  export function accountState(login: LoginLike, w: { idle: string; verb: string; ready: boolean; done: string }): Row;
  export function modeLine(agent: string, mode: string): string;
  export function taskNeeds(agents: Agents, agent: string, workspaces: unknown[], keysTaken?: boolean): { key: string; name: string; line: string; button: string; stops: boolean }[];
  export function doneWords(agents: Agents, agent: string, plugins: PluginLike[] | null, google?: { email: string }[], workspaces?: unknown[]): { title: string; line: string; later: boolean };
  export function refusedWords(error: unknown, home: string): string;
}
