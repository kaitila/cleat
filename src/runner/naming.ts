// Names sessions by what they are for, in as few words as possible (D0103). A session starts with its
// task's first line as its title; a small model then gives it a name of two or three words. Only that
// first line is ever replaced: any other title is a name, the person's or Claude Code's own, and stays.
// The model runs as a plugin's question does (plugin-agent.ts): no tools, no settings, no transcript.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ServerMessage, SessionMeta } from "../shared/protocol";
import { namesFrom, namingPrompt, NAMES_SCHEMA, type Unnamed } from "./naming-prompt";
import type { PluginAgent } from "./plugin-agent";
import { sameCut, titleOf, type Sessions } from "./sessions";
import { readJson, writeJson, type Store } from "./store";
import { hasTranscript } from "./sync";

/** The cheapest and quickest model: a name is two words. */
export const NAMING_MODEL = "haiku";
/** At most this many sessions in one question. */
export const BATCH = 20;
export const ASK_TIMEOUT_MS = 90_000;
/** After a failure (offline, signed out) nothing is asked for this long, twice as long each time, at most an hour. */
export const RETRY_MS = 60_000;
export const RETRY_MAX_MS = 60 * 60_000;
/** An older session's transcript keeps its title: writing to it would move it to the top of `claude --resume`. */
export const WRITE_MAX_AGE_MS = 24 * 60 * 60_000;

/** What is kept of a session that was asked about (names.json). */
interface Named {
  /** The name it got; absent while its task alone said too little. It is asked about once more when there is an answer. */
  name?: string;
  /** Nothing more to ask. */
  done?: true;
  /** The name still has to go into the session's own transcript, once no turn writes there. */
  unwritten?: true;
}

export interface NamingOptions {
  dataDir: string;
  store: Store;
  sessions: Pick<Sessions, "isRunning" | "closed">;
  agent: Pick<PluginAgent, "ask">;
  send: (message: ServerMessage) => void;
  /** A terminal session's first prompt, as its transcript has it; "" when it isn't known. */
  task: (id: string) => string;
  /** Writes the session's title into its transcript (manage.ts). */
  write: (session: SessionMeta) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

/** What has to change before a session that was left is looked at again. */
function stateOf(session: SessionMeta): string {
  return `${session.lastSeq} ${session.status} ${session.title}`;
}

export class Naming {
  private readonly path: string;
  private readonly cwd: string;
  private readonly file: Record<string, Named>;
  /** Sessions looked at and left, as they were then: not read again until they change. */
  private readonly left = new Map<string, string>();
  private readonly abort = new AbortController();
  private asking: Promise<void> | null = null;
  private batch = BATCH;
  private failures = 0;
  private notBefore = 0;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly o: NamingOptions) {
    this.path = join(o.dataDir, "names.json");
    this.cwd = join(o.dataDir, "naming");
    this.file = readJson<Record<string, Named>>(this.path, {});
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((line) => console.error(line));
  }

  /** Names what has no name yet. Called whenever something may have changed; one question runs at a time. */
  look(): Promise<void> {
    if (this.asking) return this.asking;
    if (this.abort.signal.aborted) return Promise.resolve();
    this.asking = this.round()
      .catch((e) => this.log(`naming: ${(e as Error).message}`))
      .finally(() => (this.asking = null));
    return this.asking;
  }

  async stop(): Promise<void> {
    this.abort.abort();
    await this.asking;
  }

  private async round(): Promise<void> {
    await this.writeBack();
    if (this.now() < this.notBefore) return;
    const items: { session: SessionMeta; title: string; about: Unnamed }[] = [];
    const newest = this.o.store.list().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    for (const session of newest) {
      if (items.length >= this.batch) break;
      const about = this.unnamed(session);
      if (about) items.push({ session, title: session.title, about });
    }
    if (items.length === 0) return;
    let names: string[] | null;
    try {
      mkdirSync(this.cwd, { recursive: true });
      const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(ASK_TIMEOUT_MS)]);
      const answer = await this.o.agent.ask({ prompt: namingPrompt(items.map((i) => i.about)), schema: NAMES_SCHEMA, tools: [], model: NAMING_MODEL, cwd: this.cwd, signal });
      names = namesFrom(answer, items.length);
      if (!names) throw new Error("the answer had another number of names");
    } catch (e) {
      if (this.abort.signal.aborted) return;
      // Said once, not at every try. A smaller question next time: one task may be what it fails on.
      if (this.failures === 0) this.log(`naming: ${(e as Error).message}; sessions keep their first line until it works`);
      this.notBefore = this.now() + Math.min(RETRY_MS * 2 ** this.failures, RETRY_MAX_MS);
      this.failures += 1;
      // Alone, and it failed: the next try takes another, so one session can't keep the rest waiting.
      if (items.length === 1) this.left.set(items[0]!.session.id, stateOf(items[0]!.session));
      this.batch = Math.max(1, Math.floor(this.batch / 2));
      return;
    }
    if (this.abort.signal.aborted) return;
    this.failures = 0;
    this.batch = BATCH;
    items.forEach(({ session, title, about }, i) => this.take(session.id, title, names[i]!, about.outcome !== undefined));
    writeJson(this.path, this.file);
    await this.writeBack();
  }

  /** What to ask about a session, or null: it has a name, the person gave it one, or nothing new can be said about it. */
  private unnamed(session: SessionMeta): Unnamed | null {
    const { id } = session;
    const known = this.file[id];
    if (known?.done || known?.name !== undefined || session.archived || !hasTranscript(session)) return null;
    const busy = session.status === "running" || session.status === "waiting_approval";
    // Claude Code names a terminal session itself while its first turn runs.
    if (session.source === "terminal" && (busy || !this.o.task(id))) return null;
    const as = stateOf(session);
    if (this.left.get(id) === as) return null;
    const about = this.about(session, busy);
    // Asked about with its task alone, and nothing has come of it yet.
    if (!about || (known && !about.outcome)) {
      this.left.set(id, as);
      return null;
    }
    return about;
  }

  private about(session: SessionMeta, busy: boolean): Unnamed | null {
    const events = this.o.store.events(session.id);
    const first = events.find((e) => e.kind === "user");
    const task = (first?.kind === "user" ? first.text : "") || this.o.task(session.id);
    const line = titleOf(task);
    if (!line || (session.title !== line && !sameCut(session.title, line))) return null;
    if (busy) return { task };
    const last = events.findLast((e) => e.kind === "assistant_text");
    return last?.kind === "assistant_text" && last.text.trim() ? { task, outcome: last.text } : { task };
  }

  /** The model's name for a session that was titled `title` when it was asked about. */
  private take(id: string, title: string, name: string, final: boolean): void {
    const session = this.o.store.get(id);
    if (!session) return;
    // Renamed meanwhile: the person's name stands.
    if (session.title !== title) this.file[id] = { done: true };
    else if (!name) this.file[id] = final ? { done: true } : {};
    else {
      this.file[id] = { name, ...(session.source === "terminal" ? {} : { unwritten: true as const }) };
      this.o.send({ type: "session", session: this.o.store.mark(id, { title: name }) });
    }
  }

  /**
   * Puts the names of the runner's own sessions into their transcripts, for `claude --resume`, where
   * their first line stands as the title. A terminal session's transcript is left as it is.
   */
  private async writeBack(): Promise<void> {
    for (const [id, named] of Object.entries(this.file)) {
      if (!named.unwritten || this.abort.signal.aborted) continue;
      const session = this.o.store.get(id);
      if (session && (session.status === "running" || session.status === "waiting_approval")) continue;
      if (session?.claudeSessionId && session.title === named.name && this.now() - Date.parse(session.updatedAt) < WRITE_MAX_AGE_MS) {
        await this.o.sessions.closed(id);
        if (this.o.sessions.isRunning(id)) continue;
        await this.o.write(session);
      }
      delete named.unwritten;
      writeJson(this.path, this.file);
    }
  }
}
