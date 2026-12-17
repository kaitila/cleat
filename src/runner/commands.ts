// The slash commands the pages offer when "/" is typed (D0087): one list per folder and agent, kept in
// memory. The first ask for a folder has the agent list them without starting a turn; after that every
// turn in the folder replaces the list, at its start and whenever its commands change.
import type { AgentKind, SlashCommand } from "../shared/protocol";
import type { AgentDriver } from "./agent";

/** How long the agent may take to list its commands before the ask fails. */
export const COMMANDS_TIMEOUT_MS = 20_000;

export class Commands {
  private readonly lists = new Map<string, SlashCommand[]>();
  /** The asks under way, so a folder is asked about once at a time. */
  private readonly asking = new Map<string, Promise<SlashCommand[]>>();
  private readonly stopped = new AbortController();

  constructor(
    private readonly driver: AgentDriver,
    private readonly timeoutMs = COMMANDS_TIMEOUT_MS,
  ) {}

  /** The driver to run turns with: the same one, its turns' commands kept here. */
  watched(): AgentDriver {
    return {
      run: (input) =>
        this.driver.run({
          ...input,
          commands: (list) => {
            this.lists.set(keyOf(input.agent, input.cwd), list);
            input.commands?.(list);
          },
        }),
    };
  }

  /** The folder's commands: the kept ones, else asked for now. Rejects when the agent can't say; the next ask tries again. */
  get(agent: AgentKind, cwd: string): Promise<SlashCommand[]> {
    const key = keyOf(agent, cwd);
    const kept = this.lists.get(key);
    if (kept) return Promise.resolve(kept);
    const open = this.asking.get(key);
    if (open) return open;
    const asked = this.ask(agent, cwd)
      .then((list) => {
        // A turn that started meanwhile has the newer list.
        const newer = this.lists.get(key);
        if (newer) return newer;
        this.lists.set(key, list);
        return list;
      })
      .finally(() => this.asking.delete(key));
    this.asking.set(key, asked);
    return asked;
  }

  private async ask(agent: AgentKind, cwd: string): Promise<SlashCommand[]> {
    if (!this.driver.commands) return [];
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error("the agent didn't list its commands in time")), this.timeoutMs);
    const onStop = () => abort.abort(new Error("stopped"));
    if (this.stopped.signal.aborted) onStop();
    else this.stopped.signal.addEventListener("abort", onStop, { once: true });
    const gaveUp = new Promise<never>((_, reject) => {
      if (abort.signal.aborted) reject(abort.signal.reason);
      else abort.signal.addEventListener("abort", () => reject(abort.signal.reason), { once: true });
    });
    try {
      return await Promise.race([this.driver.commands({ agent, cwd, signal: abort.signal }), gaveUp]);
    } finally {
      clearTimeout(timer);
      this.stopped.signal.removeEventListener("abort", onStop);
    }
  }

  /** The runner stops: the asks under way end. */
  stop(): void {
    this.stopped.abort();
  }
}

function keyOf(agent: AgentKind, cwd: string): string {
  return `${agent}\n${cwd}`;
}
