// What the runner keeps on disk, under the data folder:
//   sessions.json      every session's metadata, oldest first
//   events/<id>.jsonl  one session's events, one JSON object per line, seq 1, 2, 3 with no gaps
//   state.json         the last workspace used
// Writes are synchronous, so two events can never get the same seq.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { storedSource } from "../shared/legacy";
import type { SessionEvent, SessionMeta } from "../shared/protocol";
import type { NewEvent } from "./agent";

export const RESTARTED = "Cleat restarted";

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${(e as Error).message}`);
  }
}

/** Writes through a temporary file, so a crash never leaves half a file. */
export function writeJson(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, path);
}

export class Store {
  private readonly sessions = new Map<string, SessionMeta>();
  private readonly sessionsPath: string;
  private readonly statePath: string;
  private readonly eventsDir: string;
  private state: { lastWorkspace: string | null };

  /**
   * `stillRunning`: whether a session's turn from before this runner still runs in its Claude Code
   * process (turn-processes.ts, D0124). Such a turn is adopted, not recorded as failed.
   */
  constructor(dataDir: string, stillRunning: (id: string) => boolean = () => false) {
    this.sessionsPath = join(dataDir, "sessions.json");
    this.statePath = join(dataDir, "state.json");
    this.eventsDir = join(dataDir, "events");
    mkdirSync(this.eventsDir, { recursive: true });
    // Sessions stored before `source` existed, and those stored under the runner's old name, are all its own.
    for (const s of readJson<SessionMeta[]>(this.sessionsPath, [])) this.sessions.set(s.id, { ...s, source: storedSource(s.source, "cleat") });
    this.state = { lastWorkspace: readJson<{ lastWorkspace?: string | null }>(this.statePath, {}).lastWorkspace ?? null };
    this.recover(stillRunning);
  }

  /**
   * A turn that was running when the runner stopped can't continue here: it is recorded as failed, its
   * background work as cut off. One whose Claude Code process still runs goes on there, with its agents
   * and shells (D0124): it stays running, and the sync follows its transcript until the process ends.
   * An approval either left open can't be answered any more: it is recorded as denied.
   */
  private recover(stillRunning: (id: string) => boolean): void {
    for (const s of this.sessions.values()) {
      if (s.status !== "running" && s.status !== "waiting_approval") continue;
      // The runner may have stopped between storing an event and storing the metadata.
      const events = this.events(s.id);
      s.lastSeq = events.at(-1)?.seq ?? 0;
      const open = new Set<string>();
      for (const e of events) {
        if (e.kind === "approval_request") open.add(e.approvalId);
        else if (e.kind === "approval_resolved") open.delete(e.approvalId);
      }
      for (const approvalId of open) this.append(s.id, { kind: "approval_resolved", approvalId, decision: "deny" });
      if (stillRunning(s.id)) {
        if (s.status !== "running") this.update(s.id, { status: "running" });
        continue;
      }
      // Its background agents and shells ended with it (D0122).
      for (const a of s.agents ?? []) {
        if (!a.foreground) this.append(s.id, { kind: "task_ended", taskId: a.id, description: a.description, ...(a.type ? { type: a.type } : {}), status: "cut_off" });
      }
      this.append(s.id, { kind: "error", message: RESTARTED });
      this.update(s.id, { status: "error" });
    }
    this.save();
  }

  private save(): void {
    writeJson(this.sessionsPath, [...this.sessions.values()]);
  }

  /** Newest first, by createdAt: an imported session takes its place by when it started, not when it was imported. */
  list(): SessionMeta[] {
    return [...this.sessions.values()].reverse().sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  get(id: string): SessionMeta | undefined {
    return this.sessions.get(id);
  }

  create(session: SessionMeta): SessionMeta {
    this.sessions.set(session.id, session);
    this.save();
    return session;
  }

  /**
   * Sets or clears the archived and pinned flags, and the title, without counting as activity
   * (updatedAt stays). A flag that is off is absent, not false.
   */
  mark(id: string, patch: { archived?: boolean; pinned?: boolean; title?: string }): SessionMeta {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`no session ${id}`);
    for (const flag of ["archived", "pinned"] as const) {
      if (patch[flag] === true) session[flag] = true;
      else if (patch[flag] === false) delete session[flag];
    }
    if (patch.title !== undefined) session.title = patch.title;
    this.save();
    return session;
  }

  /** Forgets the session: its metadata and its events file. */
  remove(id: string): void {
    this.sessions.delete(id);
    this.save();
    rmSync(join(this.eventsDir, `${id}.jsonl`), { force: true });
  }

  /**
   * updatedAt is now unless the patch gives one (an imported session's: when its transcript was written).
   * A patch that sets the status without terminalTurn ends it: only the sync's own update sets it.
   * A turn's end (idle, error) drops its agents and its queued replies, and an empty list of either is none.
   */
  update(id: string, patch: Partial<Pick<SessionMeta, "status" | "claudeSessionId" | "cwd" | "title" | "permissionMode" | "updatedAt" | "terminalTurn" | "agents" | "queued">>): SessionMeta {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`no session ${id}`);
    if (patch.status !== undefined && patch.terminalTurn === undefined) delete session.terminalTurn;
    if ((patch.status === "idle" || patch.status === "error") && patch.agents === undefined) delete session.agents;
    if ((patch.status === "idle" || patch.status === "error") && patch.queued === undefined) delete session.queued;
    Object.assign(session, { updatedAt: new Date().toISOString() }, patch);
    if (!session.agents?.length) delete session.agents;
    if (!session.queued?.length) delete session.queued;
    this.save();
    return session;
  }

  /** Stores an event with the session's next seq, at `ts` (now by default: an imported event keeps its transcript's time). */
  append(id: string, event: NewEvent, ts = new Date().toISOString()): SessionEvent {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`no session ${id}`);
    const stored = { seq: session.lastSeq + 1, ts, ...event } as SessionEvent;
    appendFileSync(join(this.eventsDir, `${id}.jsonl`), JSON.stringify(stored) + "\n");
    session.lastSeq = stored.seq;
    if (ts > session.updatedAt) session.updatedAt = ts;
    this.save();
    return stored;
  }

  /** Stored events with a seq higher than `after`. */
  events(id: string, after = 0): SessionEvent[] {
    const path = join(this.eventsDir, `${id}.jsonl`);
    if (!existsSync(path)) return [];
    const events: SessionEvent[] = [];
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line) continue;
      const event = JSON.parse(line) as SessionEvent;
      if (event.seq > after) events.push(event);
    }
    return events;
  }

  get lastWorkspace(): string | null {
    return this.state.lastWorkspace;
  }

  set lastWorkspace(name: string | null) {
    if (name === this.state.lastWorkspace) return;
    this.state = { lastWorkspace: name };
    writeJson(this.statePath, this.state);
  }
}
