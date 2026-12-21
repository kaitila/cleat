// Starts sessions, continues them with replies, and runs their turns in the background: every
// output of the agent driver is stored (events) or passed on (deltas), and sent to the WebSocket clients.
import type { AgentKind, ApprovalDecision, BackgroundAgent, Notification, QuestionAnswers, PermissionMode, QueuedReply, ServerMessage, SessionMeta, SessionStatus, Workspace } from "../shared/protocol";
import type { AgentDriver, ApprovalAsk, NewEvent, QueuedPrompt, TurnQueue } from "./agent";
import { approvalBody, bodyOf, failureBody, NO_TEXT, type Notifications } from "./notifications";
import { answersRefusal, cleanAnswers, questionTexts } from "./questions";
import { DEFAULT_AGENT, DEFAULT_PERMISSION_MODE } from "./config";
import type { Store } from "./store";

export const NO_RESULT = "the turn ended without a result";
export const BUSY = "a turn is running: wait for it to finish";
export const APPROVAL_OPEN = "an approval is open: answer it first";
export const NO_APPROVAL = "no such open approval";
/** How long POST .../stop waits for the interrupted turn to end before it answers. */
export const STOP_WAIT_MS = 10_000;

/** Why a session can't take a reply now, or null. Only an idle or failed session can. */
export function busy(session: SessionMeta): string | null {
  if (session.status === "running") return BUSY;
  if (session.status === "waiting_approval") return APPROVAL_OPEN;
  return null;
}

/** A title is at most this long. */
export const TITLE_MAX = 80;

/** One line cut to `max` characters, "…" and all: after a whole word, unless that leaves less than half of it. */
export function cutTitle(line: string, max = TITLE_MAX): string {
  if (line.length <= max) return line;
  const room = line.slice(0, max - 1);
  const space = /\s/.test(line[max - 1]!) ? room.length : room.search(/\s\S*$/);
  // Never half of a character written in two (an emoji).
  const cut = (space >= max / 2 ? room.slice(0, space) : room).replace(/[\uD800-\uDBFF]$/, "");
  return `${cut.replace(/[\s,;:.–—-]+$/, "")}…`;
}

/** A session's title from its task: the first line, cut. */
export function titleOf(prompt: string): string {
  return cutTitle((prompt.trim().split("\n")[0] ?? "").trim());
}

/** Whether `old` is the title `title` as it was cut before: at the 80th character, word or not. */
export function sameCut(old: string, title: string): boolean {
  return title.endsWith("…") && old.length >= TITLE_MAX - 1 && old.length <= TITLE_MAX && old !== title && old.startsWith(title.slice(0, -1));
}

/**
 * The prompt Claude sees: the task, then the attached image's path for it to read; then the pictures
 * pasted into the task (D0056), each by the "[Image #n]" the text names it with, and its path.
 */
export function promptWithImage(prompt: string, imagePath?: string, images: string[] = []): string {
  let out = imagePath ? `${prompt}\n\nAttached image (read this file): ${imagePath}` : prompt;
  if (images.length > 0) out += `\n\nAttached images (read these files):\n${images.map((path, i) => `[Image #${i + 1}]: ${path}`).join("\n")}`;
  return out;
}

/** A reply sent while a turn runs (D0117): as the person sent it, and as the agent gets it. */
interface Queued extends QueuedPrompt {
  text: string;
  imagePath?: string;
  images?: string[];
}

/**
 * A running turn's queued replies (D0117): those not taken up yet, oldest first. The driver takes them
 * as they come (TurnInput.queue); what it never takes up stays here for the runner when the turn ends.
 */
class ReplyQueue implements TurnQueue {
  readonly items: Queued[] = [];
  /** No more replies go in: the turn is ending. */
  closed = false;
  private readonly handed = new Set<string>();
  private wake: (() => void) | null = null;

  push(item: Queued): void {
    this.items.push(item);
    this.wake?.();
  }
  take(): QueuedPrompt[] {
    const fresh = this.items.filter((i) => !this.handed.has(i.id));
    for (const i of fresh) this.handed.add(i.id);
    return fresh.map(({ id, prompt }) => ({ id, prompt }));
  }
  wait(): Promise<void> {
    return new Promise((resolve) => {
      const before = this.wake;
      this.wake = () => {
        this.wake = null;
        before?.();
        resolve();
      };
    });
  }
  /** Takes the reply out once the agent took it up. */
  remove(id: string): Queued | null {
    const at = this.items.findIndex((i) => i.id === id);
    return at < 0 ? null : this.items.splice(at, 1)[0]!;
  }
  /** As SessionMeta.queued has them. */
  shown(): QueuedReply[] {
    return this.items.map((i) => ({ id: i.id, text: i.text, ...(pictures(i) ? { pictures: pictures(i) } : {}) }));
  }
}

const pictures = (i: { imagePath?: string; images?: string[] }) => (i.imagePath ? 1 : 0) + (i.images?.length ?? 0);

/** Told when a runner turn starts and ends, while the turn is still counted as running (the transcript sync, sync.ts). */
export interface TurnWatcher {
  turnStarted(id: string): void;
  turnEnded(id: string): void;
  /** The turn wrote this message to its transcript, and what it gave is stored (D0124). */
  turnWrote?(id: string, key: string): void;
}

/** Where the runner keeps the pid of each turn's process (turn-processes.ts, D0124). */
export interface ProcessLog {
  started(id: string, pid: number): void;
  ended(id: string): void;
}

export class Sessions {
  /** Set by the server once the sync exists. */
  watcher: TurnWatcher | null = null;
  /** Set by the server: each turn's process, so the next runner can adopt one still at work. */
  processes: ProcessLog | null = null;
  private readonly turns = new Map<string, { abort: AbortController; interrupt: AbortController; queue: ReplyQueue; done: Promise<void> }>();
  /** The open approvals, by approvalId: the call asked about, and `settle`, which gives it its answer. */
  private readonly approvals = new Map<string, { sessionId: string; toolName: string; input: unknown; settle: (decision: ApprovalDecision, answers?: QuestionAnswers) => void }>();

  constructor(
    private readonly store: Store,
    private readonly driver: AgentDriver,
    private readonly send: (message: ServerMessage) => void,
    /** Where the turns' notifications go (the dock's peeks). Without it none are recorded. */
    private readonly notifications?: Notifications,
    /** The permission mode a session in this workspace asks for (config.ts permissionModeFor). Read at the start of every turn. */
    private readonly modeFor: (workspace: string) => PermissionMode = () => DEFAULT_PERMISSION_MODE,
    private readonly log: (line: string) => void = (line) => console.log(line),
  ) {}

  /** Records a notification, titled as the session is. The sync records those of turns that aren't the runner's. */
  notify(id: string, kind: Notification["kind"], body: string): void {
    this.notifications?.add({ kind, sessionId: id, title: this.store.get(id)?.title ?? "", body });
  }

  /**
   * Creates the session on `agent`, stores the prompt as its first event and starts the turn in the
   * background. The agent is the session's for good: every reply goes to it.
   */
  start(workspace: Workspace, prompt: string, imagePath?: string, agent: AgentKind = DEFAULT_AGENT, images?: string[]): SessionMeta {
    const now = new Date().toISOString();
    const session = this.store.create({
      id: crypto.randomUUID(),
      claudeSessionId: null,
      workspace: workspace.name,
      cwd: workspace.path,
      title: titleOf(prompt),
      source: "cleat",
      agent,
      status: "running",
      createdAt: now,
      updatedAt: now,
      lastSeq: 0,
    });
    this.store.lastWorkspace = workspace.name;
    this.begin(session.id, prompt, imagePath, images);
    return session;
  }

  /**
   * Continues a session that is idle or in error (the caller checks with busy()): stores the reply
   * as a user event, sets the session running and starts a turn in the background. The turn resumes
   * Claude Code's conversation when the session has a claudeSessionId, also after a restart of the
   * runner, since that id is on disk. A session that failed before Claude Code reported an id has
   * no conversation to resume: its turn starts a new one in the same workspace.
   */
  reply(id: string, prompt: string, imagePath?: string, images?: string[]): SessionMeta {
    this.begin(id, prompt, imagePath, images);
    return this.store.get(id)!;
  }

  /**
   * Stores the prompt as a user event, with the session running, and starts its turn. The event
   * keeps the text and the images' paths apart; the agent gets them as one prompt.
   */
  private begin(id: string, text: string, imagePath?: string, images?: string[], queued: Queued[] = []): void {
    this.record(id, { kind: "user", text, ...(imagePath ? { imagePath } : {}), ...(images?.length ? { images } : {}) }, "running");
    const prompt = promptWithImage(text, imagePath, images);
    const abort = new AbortController();
    const interrupt = new AbortController();
    const queue = new ReplyQueue();
    const entry = {
      abort,
      interrupt,
      queue,
      // A turn's last event sets the status before this runs, so a quick reply may already have
      // put the next turn in the map: only the turn's own entry is removed.
      done: this.turn(id, prompt, abort.signal, interrupt.signal, queue).then((rest) => {
        if (this.turns.get(id) === entry) this.turns.delete(id);
        // What the turn never took up goes on (D0117): into a turn begun meanwhile, else as the next one.
        if (!rest.length || abort.signal.aborted || !this.store.get(id)) return;
        const now = this.turns.get(id);
        if (now && !now.queue.closed) for (const item of rest) this.enqueue(id, now.queue, item);
        else if (!now) this.begin(id, rest[0]!.text, rest[0]!.imagePath, rest[0]!.images, rest.slice(1));
      }),
    };
    this.turns.set(id, entry);
    this.watcher?.turnStarted(id);
    for (const item of queued) this.enqueue(id, queue, item);
  }

  /**
   * A reply while the runner runs the session's turn (D0117): queued for the turn, which gives it to
   * the agent mid-turn, and the session's `queued` shows it until the agent takes it up. Null when no
   * turn takes it: none runs, or it is being stopped or is ending.
   */
  queue(id: string, text: string, imagePath?: string, images?: string[]): SessionMeta | null {
    const entry = this.turns.get(id);
    if (!entry || entry.queue.closed || entry.interrupt.signal.aborted || entry.abort.signal.aborted) return null;
    const item: Queued = { id: crypto.randomUUID(), text, prompt: promptWithImage(text, imagePath, images), ...(imagePath ? { imagePath } : {}), ...(images?.length ? { images } : {}) };
    return this.enqueue(id, entry.queue, item);
  }

  private enqueue(id: string, queue: ReplyQueue, item: Queued): SessionMeta {
    queue.push(item);
    const session = this.store.update(id, { queued: queue.shown() });
    this.send({ type: "session", session });
    return session;
  }

  /**
   * Waits (at most `ms`) for a turn that has already ended, idle or failed, to finish closing: the
   * SDK's query still shuts Claude Code down after the result. Then nothing writes to the transcript.
   */
  async closed(id: string, ms = 5000): Promise<void> {
    const entry = this.turns.get(id);
    if (!entry) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([entry.done, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
    clearTimeout(timer);
  }

  /** True while the runner runs a turn of this session. */
  isRunning(id: string): boolean {
    return this.turns.has(id);
  }

  /**
   * The person stops the session's turn: its open approvals are denied, the driver is interrupted,
   * and once the turn has ended the session is idle with a `stopped` event. Resolves with the
   * session when the turn has ended (or after STOP_WAIT_MS), null when the runner runs no turn of it.
   */
  async interrupt(id: string, waitMs = STOP_WAIT_MS): Promise<SessionMeta | null> {
    const entry = this.turns.get(id);
    if (!entry) return null;
    if (!entry.interrupt.signal.aborted) {
      entry.interrupt.abort();
      for (const [approvalId, open] of [...this.approvals]) if (open.sessionId === id) this.close(approvalId, "deny");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([entry.done, new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
    return this.store.get(id) ?? null;
  }

  /** Stores an event and tells the clients: the event, then the session with its new lastSeq. `ts` is the event's time (now by default). */
  record(id: string, event: NewEvent, status?: SessionStatus, ts?: string): void {
    const stored = this.store.append(id, event, ts);
    this.send({ type: "event", sessionId: id, event: stored });
    this.send({ type: "session", session: status ? this.store.update(id, { status }) : this.store.get(id)! });
  }

  /**
   * The person's answer to an open approval: stores approval_resolved, lets the tool call go on, and
   * the session is running again once no approval of its is open. Null when the session has no open
   * approval with that id (unknown, or already answered); `{ refused }` when the answers don't fit
   * the call (questions.ts): an AskUserQuestion is allowed only with an answer to each question.
   */
  answer(id: string, approvalId: string, decision: ApprovalDecision, answers?: unknown): SessionMeta | null | { refused: string } {
    const open = this.approvals.get(approvalId);
    if (open?.sessionId !== id) return null;
    const refused = answersRefusal(open.toolName, open.input, decision, answers);
    if (refused) return { refused };
    const texts = questionTexts(open.toolName, open.input);
    this.close(approvalId, decision, false, texts && answers ? cleanAnswers(texts, answers as QuestionAnswers) : undefined);
    return this.store.get(id)!;
  }

  /** Ends an open approval: recorded (unless `quiet`: the runner is stopping), then the tool call gets its answer. */
  private close(approvalId: string, decision: ApprovalDecision, quiet = false, answers?: QuestionAnswers): void {
    const open = this.approvals.get(approvalId);
    if (!open) return;
    this.approvals.delete(approvalId);
    if (!quiet) {
      const more = [...this.approvals.values()].some((a) => a.sessionId === open.sessionId);
      this.record(open.sessionId, { kind: "approval_resolved", approvalId, decision, ...(answers ? { answers } : {}) }, more ? undefined : "running");
    }
    open.settle(decision, answers);
  }

  /**
   * The mode Claude Code reports for the turn: stored on the session, and logged when it changes.
   * A session that asked for auto and runs in another mode gets one `permission_mode` event, the
   * first time, so the person knows why calls come to them.
   */
  private modeInEffect(id: string, requested: PermissionMode, mode: string): void {
    const before = this.store.get(id)!.permissionMode;
    if (before !== mode) {
      this.log(`session ${id}: asked for permissionMode ${requested}, runs in ${mode}`);
      this.send({ type: "session", session: this.store.update(id, { permissionMode: mode }) });
    }
    if (requested === "auto" && mode !== "auto" && !this.store.events(id).some((e) => e.kind === "permission_mode")) {
      this.record(id, { kind: "permission_mode", requested, mode });
    }
  }

  /** Runs one turn. Resolves with the queued replies it never took up that should run next: none when it failed or was stopped (those are given back, `unsent`). */
  private async turn(id: string, prompt: string, signal: AbortSignal, interrupt: AbortSignal, queue: ReplyQueue): Promise<Queued[]> {
    const session = this.store.get(id)!;
    const permissionMode = this.modeFor(session.workspace);
    /** This turn's open approvals. */
    const mine = new Set<string>();
    let ended = false;
    /** The turn's newest assistant text: the body of its notification when the result carries none. */
    let lastText = "";
    /**
     * The text streamed since the last stored message: the deltas of one not stored yet. A turn stopped
     * or failed before that message is stored keeps it as an assistant_text, so what the person was
     * reading stays on the page instead of going with the deltas.
     */
    let streaming = "";
    const keepStreamed = () => {
      if (streaming.trim()) this.record(id, { kind: "assistant_text", text: streaming });
      streaming = "";
    };
    const approve = (ask: ApprovalAsk, callSignal?: AbortSignal): Promise<ApprovalDecision> => {
      // Nobody can be asked any more: the call is denied, never allowed.
      if (ended || signal.aborted || interrupt.aborted || callSignal?.aborted) return Promise.resolve("deny");
      const approvalId = crypto.randomUUID();
      return new Promise((resolve) => {
        // The agent gave up on the call. While the runner stops, nothing more is recorded.
        const onAbort = () => this.close(approvalId, "deny", signal.aborted);
        this.approvals.set(approvalId, {
          sessionId: id,
          toolName: ask.toolName,
          input: ask.input,
          settle: (decision, answers) => {
            callSignal?.removeEventListener("abort", onAbort);
            mine.delete(approvalId);
            if (answers) ask.answered?.(answers);
            resolve(decision);
          },
        });
        mine.add(approvalId);
        callSignal?.addEventListener("abort", onAbort, { once: true });
        const { toolUseId, toolName, input, reason } = ask;
        this.record(id, { kind: "approval_request", approvalId, ...(toolUseId ? { toolUseId } : {}), toolName, input, ...(reason ? { reason } : {}) }, "waiting_approval");
        this.notify(id, "needs_approval", approvalBody(toolName, input, this.store.get(id)?.cwd));
      });
    };
    /** The background agents and shells at work, as the driver last listed them. */
    let atWork: BackgroundAgent[] = [];
    /**
     * The turn ends with them still at work: Claude Code's process ends and they with it (D0122). Each is
     * said, so nothing just goes quiet. A foreground subagent isn't: its call's row says it didn't finish.
     */
    const cutOff = () => {
      for (const a of atWork) {
        if (a.foreground) continue;
        this.record(id, { kind: "task_ended", taskId: a.id, description: a.description, ...(a.type ? { type: a.type } : {}), status: "cut_off" });
      }
      atWork = [];
    };
    /** Replies the turn never took up, given back on a failed or stopped turn's last event. */
    const unsent = () => {
      queue.closed = true;
      const texts = queue.items.splice(0).map((i) => i.text);
      return texts.length ? { unsent: texts } : {};
    };
    /** Replies the turn never took up, to run next. */
    let rest: Queued[] = [];
    /** The turn's last event. An approval still open then is denied first: its call will never run. */
    const end = (event: NewEvent, status: SessionStatus) => {
      ended = true;
      for (const approvalId of [...mine]) this.close(approvalId, "deny");
      const ok = event.kind === "result" && event.ok;
      if (ok) {
        queue.closed = true;
        rest = queue.items.splice(0);
      }
      if (!ok) keepStreamed();
      cutOff();
      this.record(id, ok ? event : event.kind === "error" ? { ...event, ...unsent() } : event, status);
      // More is on its way: the next turn's end says so.
      if (ok && rest.length) return;
      if (ok) this.notify(id, "finished", bodyOf((event.kind === "result" && event.text) || lastText) || NO_TEXT);
      else this.notify(id, "error", failureBody(event.kind === "error" ? event.message : (event.kind === "result" && event.text) || lastText));
    };
    /** The end of a turn the person stopped: whatever the driver said last, the session is idle. No notification: they know. */
    const stopped = () => {
      ended = true;
      for (const approvalId of [...mine]) this.close(approvalId, "deny");
      keepStreamed();
      cutOff();
      this.record(id, { kind: "stopped", ...unsent() }, "idle");
    };
    try {
      for await (const out of this.driver.run({ agent: session.agent ?? DEFAULT_AGENT, prompt, cwd: session.cwd, resume: session.claudeSessionId, title: session.title, permissionMode, signal, interrupt, approve, queue, process: (pid) => this.processes?.started(id, pid) })) {
        // A turn cut off by the runner stopping stays "running" on disk, and the next start records it as failed.
        if (signal.aborted) return [];
        // Stopped: only the conversation's id is still worth keeping; the rest (an aborted result) is not stored.
        if (interrupt.aborted && out.type !== "session_id") continue;
        if (out.type === "delta") {
          streaming += out.text;
          this.send({ type: "delta", sessionId: id, text: out.text });
        } else if (out.type === "taken") {
          // The reply is the conversation's from here: stored where it went in.
          const item = queue.remove(out.id);
          if (item) {
            this.store.update(id, { queued: queue.shown() });
            this.record(id, { kind: "user", text: item.text, ...(item.imagePath ? { imagePath: item.imagePath } : {}), ...(item.images?.length ? { images: item.images } : {}) });
          }
        } else if (out.type === "written") {
          this.watcher?.turnWrote?.(id, out.key);
        } else if (out.type === "agents") {
          atWork = out.agents;
          this.send({ type: "session", session: this.store.update(id, { agents: out.agents }) });
        } else if (out.type === "permission_mode") {
          this.modeInEffect(id, permissionMode, out.mode);
        } else if (out.type === "session_id") {
          if (session.claudeSessionId !== out.id) this.send({ type: "session", session: this.store.update(id, { claudeSessionId: out.id }) });
        } else if (out.event.kind === "result") {
          end(out.event, out.event.ok ? "idle" : "error");
          return rest;
        } else if (out.event.kind === "error") {
          end(out.event, "error");
          return [];
        } else {
          if (out.event.kind === "assistant_text") lastText = out.event.text;
          if (out.event.kind === "task_ended") {
            const done = out.event.taskId;
            atWork = atWork.filter((a) => a.id !== done);
          }
          // A message stored whole: what streamed before it is in it.
          streaming = "";
          this.record(id, out.event);
        }
      }
      if (signal.aborted) return [];
      if (interrupt.aborted) stopped();
      else end({ kind: "error", message: NO_RESULT }, "error");
      return [];
    } catch (e) {
      if (signal.aborted) return [];
      if (interrupt.aborted) stopped();
      else end({ kind: "error", message: (e as Error).message || String(e) }, "error");
      return [];
    } finally {
      ended = true;
      // The runner stopping leaves the process to end by itself: it is still the one the next runner adopts.
      if (!signal.aborted) this.processes?.ended(id);
      // Still in `turns` here, so the sync can't take the turn's own transcript entries for another process's.
      if (!signal.aborted) this.watcher?.turnEnded(id);
    }
  }

  /**
   * Ends every running turn without recording anything more. A tool call that waits for approval
   * is denied, so its agent isn't left waiting; the next start records the approval as denied.
   */
  async stop(): Promise<void> {
    const running = [...this.turns.values()];
    for (const t of running) t.abort.abort();
    for (const approvalId of [...this.approvals.keys()]) this.close(approvalId, "deny", true);
    await Promise.all(running.map((t) => t.done));
  }
}
