import type { SessionMeta } from "./protocol";

/**
 * Whether stopping the runner would cut the session off: its own turn runs, or a tool call waits for
 * Allow or Deny. A turn arriving from a terminal (`terminalTurn`) is another process's and goes on without it.
 */
export function cutOffByRestart(s: Pick<SessionMeta, "status" | "terminalTurn">): boolean {
  return s.status === "waiting_approval" || (s.status === "running" && s.terminalTurn !== true);
}
