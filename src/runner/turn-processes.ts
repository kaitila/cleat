// The Claude Code process each running turn runs in, kept on disk (turn-processes.json in the data
// folder), so a runner started again can tell a turn whose process still runs from one that ended with
// the runner before it (D0126). The runner has no SIGTERM handler: a stop, a restart or a crash leaves
// Claude Code running, with its background agents and shells, to the end of its work. Such a turn is
// adopted: shown running and followed through its transcript (sync.ts) until its process ends.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { readJson, writeJson } from "./store";

export interface TurnProcess {
  pid: number;
  startedAt: string;
}

/** A process's command line is Claude Code's: the SDK's native binary, `claude` (or `claude.exe`). */
export const CLAUDE_COMMAND = /(^|[/\\])claude(\.exe)?(\s|$)/;

/**
 * Whether `pid` is a Claude Code process that still runs. A pid is given to another process once its
 * own has ended, so only one whose command is Claude Code's counts.
 */
export function claudeAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
  return ps.status === 0 && CLAUDE_COMMAND.test(ps.stdout.trim());
}

/** How long an adopted process gets to end after SIGTERM before it is killed. */
export const END_MS = 5000;

export class TurnProcesses {
  private readonly path: string;
  private readonly live: Record<string, TurnProcess>;
  /** Turns from before this runner whose process still ran when it started, by session id. */
  private readonly adopted = new Map<string, number>();

  constructor(
    dataDir: string,
    private readonly alive: (pid: number) => boolean = claudeAlive,
  ) {
    this.path = join(dataDir, "turn-processes.json");
    this.live = {};
    for (const [id, p] of Object.entries(readJson<Record<string, TurnProcess>>(this.path, {}))) {
      if (!Number.isInteger(p?.pid) || p.pid <= 0 || !this.alive(p.pid)) continue;
      this.adopted.set(id, p.pid);
      this.live[id] = p;
    }
    this.save();
  }

  private save(): void {
    writeJson(this.path, this.live);
  }

  /** A turn of this runner's runs in `pid`. */
  started(id: string, pid: number): void {
    this.adopted.delete(id);
    this.live[id] = { pid, startedAt: new Date().toISOString() };
    this.save();
  }

  /** A turn of this runner's ended, and its process with it. */
  ended(id: string): void {
    if (this.adopted.has(id) || !this.live[id]) return;
    delete this.live[id];
    this.save();
  }

  /** The sessions whose adopted turn was still running when last asked. */
  adoptedIds(): string[] {
    return [...this.adopted.keys()];
  }

  /** Whether the session has an adopted turn whose process still runs. One that has ended is let go here. */
  stillRunning(id: string): boolean {
    const pid = this.adopted.get(id);
    if (pid === undefined) return false;
    if (this.alive(pid)) return true;
    this.letGo(id);
    return false;
  }

  private letGo(id: string): void {
    this.adopted.delete(id);
    delete this.live[id];
    this.save();
  }

  /** Ends an adopted turn's process: SIGTERM, then SIGKILL once `ms` have passed. Resolves when it is gone. */
  async end(id: string, ms = END_MS): Promise<void> {
    const pid = this.adopted.get(id);
    if (pid === undefined) return;
    const signal = (s: NodeJS.Signals) => {
      try {
        process.kill(pid, s);
      } catch {
        // Gone already.
      }
    };
    signal("SIGTERM");
    const until = Date.now() + ms;
    while (this.alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    if (this.alive(pid)) {
      signal("SIGKILL");
      const hard = Date.now() + ms;
      while (this.alive(pid) && Date.now() < hard) await new Promise((r) => setTimeout(r, 100));
    }
    this.letGo(id);
  }
}
