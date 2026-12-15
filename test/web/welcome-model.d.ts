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
}
