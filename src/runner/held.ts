// Who else has a Claude Code conversation open (D0109). Claude Code refuses to resume one that its own
// background sessions (`claude --bg`, the agent view) hold, also when that session has long finished and
// only waits: "That session is running in the background". So before a reply the runner asks Claude Code
// (`claude agents --json`), and lets go of a background session that is at rest (`claude stop`, which
// keeps the conversation). One at work is stopped only when the person says so (force).
// The other way round (D0111), the person moves a turn the runner ran into such a background session:
// the agent view then shows it at work and opens it, which it refuses for any process but its own.
import type { PermissionMode } from "../shared/protocol";
import { failure, runCommand, succeeded, type CommandRun, type Run } from "./agent-status";
import { claudeBinary } from "./agent-claude";

export interface Holder {
  /** A background session, which `claude stop <id>` ends, or a terminal somebody has open. */
  kind: "background" | "interactive";
  /** The short id `claude stop` takes; "" for a terminal. */
  id: string;
  /** It works, or waits for an answer there. False only when Claude Code says it is at rest. */
  busy: boolean;
}

/** A conversation to go on in the background. */
export interface Handover {
  claudeSessionId: string;
  /** The session's folder. */
  cwd: string;
  title: string;
  /** The mode its workspace asks for. Never one that skips permissions. */
  permissionMode: PermissionMode;
  /** The person's last message, when the turn was stopped before it reached the conversation. */
  unheard?: string;
}

export interface Holders {
  /** Who holds the conversation now, or null: nobody, or it can't be told. */
  of(claudeSessionId: string): Promise<Holder | null>;
  /** Ends a background session, keeping its conversation. False when that didn't work. */
  release(id: string): Promise<boolean>;
  /** Goes on with a conversation nobody holds, as a background session of Claude Code. Resolves with null, or with why it didn't work. */
  handOver(conversation: Handover): Promise<string | null>;
}

/**
 * What the agent is told as its turn moves. The interrupt stands in its conversation as a tool call the
 * person rejected, and without the second half auto mode's classifier keeps it from doing that step again.
 */
const MOVED = "I moved this session from Cleat to the terminal, and the move is what interrupted you: I rejected nothing.";
export const HANDED_OVER = `${MOVED} Continue from where you left off.`;
/** The same, with the message the move kept from it. */
export const handedOver = (unheard?: string) => (unheard ? `${MOVED} My last message didn't reach you before that:\n\n${unheard}` : HANDED_OVER);

/** The permission modes as the command line names them: what the SDK calls "default" is "manual" there. */
const CLI_MODE: Record<PermissionMode, string> = { auto: "auto", default: "manual" };

/** Whether Claude Code lists the conversation among its background sessions, running or not; null when that can't be told. */
export function inAgentView(said: CommandRun, claudeSessionId: string): boolean | null {
  if (!succeeded(said)) return null;
  try {
    const list: unknown = JSON.parse(said.stdout);
    return Array.isArray(list) ? (list as ({ kind?: unknown; sessionId?: unknown } | null)[]).some((e) => e?.kind === "background" && e.sessionId === claudeSessionId) : null;
  } catch {
    return null;
  }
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
/** `claude --bg` answers once the session runs, about 4 seconds, and more when Claude Code's background service starts first. */
const START_MS = 30_000;
/** How long a turn's own process may take to let go of its conversation after it was stopped. */
const LET_GO_MS = 5000;
const OPEN_ELSEWHERE = "something else has the session open";

export function claudeHolders(
  run: Run = runCommand(TIMEOUT_MS),
  claude: () => string | null = claudeBinary,
  log: (line: string) => void = (line) => console.error(line),
  runIn: (cwd: string) => Run = (cwd) => runCommand(START_MS, cwd),
  letGoMs = LET_GO_MS,
): Holders {
  const holders: Holders = {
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
    async handOver({ claudeSessionId, cwd, title, permissionMode, unheard }) {
      const bin = claude();
      if (!bin) return "Claude Code isn't installed";
      // Still held, Claude Code would start a copy of it.
      const until = Date.now() + letGoMs;
      while (await holders.of(claudeSessionId)) {
        if (Date.now() >= until) return OPEN_ELSEWHERE;
        await Bun.sleep(200);
      }
      // One the agent view has keeps the options it was started with, and any flag would start a copy.
      const known = inAgentView(await run([bin, "agents", "--json", "--all"]), claudeSessionId);
      const flags = known === false ? ["--permission-mode", CLI_MODE[permissionMode], ...(title ? [`--name=${title}`] : [])] : [];
      const said = await runIn(cwd)([bin, "--bg", "--resume", claudeSessionId, ...flags, handedOver(unheard)]);
      if (!succeeded(said)) {
        log(`claude --bg --resume ${claudeSessionId} failed: ${said.stderr.trim() || said.stdout.trim() || said.error || `exit ${said.code}`}`);
        const why = said.error === null && !said.timedOut ? (said.stderr.trim() || said.stdout.trim()).split("\n")[0] : "";
        return why || failure({ ...said, cmd: ["claude", "--bg"] });
      }
      // A second conversation of the same work is worse than none: it goes, and the session can be continued here.
      const copy = /started a copy as ([\w-]+)/.exec(`${said.stdout}\n${said.stderr}`)?.[1];
      if (!copy) return null;
      log(`claude --bg --resume ${claudeSessionId} started a copy, ${copy}`);
      return (await holders.release(copy)) ? OPEN_ELSEWHERE : `${OPEN_ELSEWHERE}, and a copy of it runs now. In a terminal: claude stop ${copy}`;
    },
  };
  return holders;
}

/** With the fake agent nothing is held, and no `claude` is run. */
export const noHolders = (): Holders => ({ of: async () => null, release: async () => true, handOver: async () => null });
