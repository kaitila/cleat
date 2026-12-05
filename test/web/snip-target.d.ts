// Types for src/web/snip-target.js, so the tests typecheck (see chat-format.d.ts for why they live here).
declare module "*/web/snip-target.js" {
  interface Session { id: string; title?: string; workspace?: string; updatedAt?: string; archived?: true; agent?: string }
  type Target = { kind: "new" } | { kind: "reply"; session: Session };
  export function replyable<T extends Session>(sessions: Iterable<T>): T[];
  export function offeredSession(sessions: Iterable<Session>, remembered: string | null): string | null;
  export function pickerRows<T extends Session>(sessions: Iterable<T>, options?: { query?: string; first?: string | null }): T[];
  export function stepRow(rows: Session[], current: string | null, step: number): string | null;
  export function sessionTitle(session: Session | null | undefined): string;
  export function targetText(target: Target | null | undefined, workspace?: string | null): string;
  export function replyBody(prompt: string, imagePath: string, force?: boolean): { prompt: string; imagePath: string; force?: true };
  export function replyRefusal(status: number, text: string): { text: string; anyway: boolean };
}
