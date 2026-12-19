// Who else has a Claude Code conversation open (D0109). Claude Code refuses to resume one that its own
// background sessions (`claude --bg`, the agent view) hold, also when that session has long finished and
// only waits: "That session is running in the background". So before a reply the runner asks Claude Code
// (`claude agents --json`), and lets go of a background session that is at rest (`claude stop`, which
// keeps the conversation). One at work is stopped only when the person says so (force).
import { runCommand, succeeded, type Run } from "./agent-status";
import { claudeBinary } from "./agent-claude";

export interface Holder {
  /** A background session, which `claude stop <id>` ends, or a terminal somebody has open. */
  kind: "background" | "interactive";
  /** The short id `claude stop` takes; "" for a terminal. */
  id: string;
  /** It works, or waits for an answer there. False only when Claude Code says it is at rest. */
  busy: boolean;
}

export interface Holders {
  /** Who holds the conversation now, or null: nobody, or it can't be told. */
  of(claudeSessionId: string): Promise<Holder | null>;
  /** Ends a background session, keeping its conversation. False when that didn't work. */
  release(id: string): Promise<boolean>;
}

/** The holder of a conversation in what `claude agents --json` prints. An entry without a process holds nothing. */
export function holderIn(json: string, claudeSessionId: string): Holder | null {
  let list: unknown;
  try {
    list = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  for (const e of list as ({ kind?: unknown; id?: unknown; sessionId?: unknown; pid?: unknown; status?: unknown; state?: unknown } | null)[]) {
    if (e?.sessionId !== claudeSessionId || typeof e.pid !== "number") continue;
    // At rest but "working": it waits for something it started itself.
    const busy = e.status !== "idle" || e.state === "working";
    if (e.kind === "background" && typeof e.id === "string" && /^[\w-]+$/.test(e.id) && !e.id.startsWith("-")) return { kind: "background", id: e.id, busy };
    if (e.kind === "interactive") return { kind: "interactive", id: "", busy };
  }
  return null;
}

/** A reply waits for these, so they get less time than a status check. */
const TIMEOUT_MS = 5000;

export function claudeHolders(run: Run = runCommand(TIMEOUT_MS), claude: () => string | null = claudeBinary, log: (line: string) => void = (line) => console.error(line)): Holders {
  return {
    async of(claudeSessionId) {
      const bin = claude();
      if (!bin) return null;
      const said = await run([bin, "agents", "--json"]);
      return succeeded(said) ? holderIn(said.stdout, claudeSessionId) : null;
    },
    async release(id) {
      const bin = claude();
      if (!bin) return false;
      const said = await run([bin, "stop", id]);
      if (!succeeded(said)) log(`claude stop ${id} failed: ${said.stderr.trim() || said.error || `exit ${said.code}`}`);
      return succeeded(said);
    },
  };
}

/** With the fake agent nothing is held, and no `claude` is run. */
export const noHolders = (): Holders => ({ of: async () => null, release: async () => true });
