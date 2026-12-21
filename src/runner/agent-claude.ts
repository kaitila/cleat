// The real agent: Claude Code through the Claude Agent SDK's query().
// The SDK changes often: read node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts before changing this.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { CanUseTool, McpServerStatus, Options, SDKMessage, SDKUserMessage, SlashCommand as SdkCommand, SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { ASK_USER_QUESTION, type BackgroundAgent, type CommandSource, type QuestionAnswers, type SlashCommand, type TaskEnd } from "../shared/protocol";
import type { AgentDriver, AgentOutput, CommandsInput, NewEvent, TurnInput, TurnQueue } from "./agent";
import { toolSummary } from "./notifications";

/**
 * The Claude Code the SDK runs: the native CLI its platform package brings (@anthropic-ai/claude-agent-sdk-<os>-<arch>,
 * or the -musl one on such a Linux), found as the SDK finds it. Null when it isn't installed. It is the whole
 * Claude Code, so doctor asks it for its version and login, and `cleat login` runs its `auth login` (D0045):
 * no separate Claude Code install is needed.
 */
export function claudeBinary(): string | null {
  try {
    const sdk = createRequire(createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk/package.json"));
    const name = process.platform === "win32" ? "claude.exe" : "claude";
    // A musl Linux (Alpine) has no glibc runtime in Node's report: its package first, as the SDK picks it.
    const musl = process.platform === "linux" && !(process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime;
    for (const suffix of musl ? ["-musl", ""] : ["", "-musl"]) {
      try {
        const dir = dirname(sdk.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${suffix}/package.json`));
        if (existsSync(join(dir, name))) return join(dir, name);
      } catch {
        // Not this one.
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** tool_result content is cut to this many characters before it is stored. */
export const MAX_TOOL_RESULT = 20_000;

export const DENIED = "The user denied this tool call.";
/** What Claude is told when the person skips its questions. */
export const SKIPPED = "The user skipped these questions without answering. Ask in your reply instead, or go on without the answers.";

/**
 * Every call that would prompt waits here for the person's Allow or Deny (input.approve). An allow
 * runs the call with its input unchanged, except an AskUserQuestion's, which gets the person's
 * answers as `answers`: that is how Claude Code's own prompt hands them to the tool (D0039).
 * updatedPermissions is never returned: there is no "always allow".
 */
export function canUseToolFor(input: TurnInput): CanUseTool {
  return async (toolName, toolInput, options) => {
    let answers: QuestionAnswers | undefined;
    const decision = await input.approve(
      {
        toolUseId: options.toolUseID,
        toolName,
        input: toolInput,
        ...(options.decisionReason ? { reason: options.decisionReason } : {}),
        ...(toolName === ASK_USER_QUESTION
          ? {
              answered: (given: QuestionAnswers) => {
                answers = given;
              },
            }
          : {}),
      },
      options.signal,
    );
    if (decision !== "allow") return { behavior: "deny", message: toolName === ASK_USER_QUESTION ? SKIPPED : DENIED };
    return { behavior: "allow", updatedInput: answers ? { ...toolInput, answers } : toolInput };
  };
}

/**
 * The entrypoint Claude Code records in the runner's transcripts (D0015). The SDK would record an
 * SDK one ("sdk-ts", or "sdk-cli"), and Claude Code's own resume picker (`claude --resume`, /resume)
 * hides every transcript that starts with one of those. Any other name keeps the session in the
 * picker; "cli" itself can't be used, as Claude Code turns it into "sdk-cli" when it runs headless.
 */
export const ENTRYPOINT = "cleat";

/**
 * Added to Claude Code's own system prompt (D0120). In Cleat the person isn't watching a terminal: a turn
 * that ends to ask them to sign in reads as done, and they have to come back and say so. Asked with
 * AskUserQuestion instead, the session shows it needs them, and the turn goes on when they answer.
 */
export const HAND_OFF = [
  "You are running in Cleat, which shows the person your session while they do other things.",
  "When you can't go on until the person does something themselves outside this conversation (sign in or log in, solve a captcha, approve a request on their phone, enter a code, plug in a device), don't end your turn to ask for it.",
  'Ask with the AskUserQuestion tool instead: one question that says exactly what to do and where, with the options "Done" and "Not now".',
  "When they answer Done, check that it worked and go on. When they answer Not now, stop and say where you left off.",
].join(" ");

/** The environment Claude Code runs in: the runner's, with ENTRYPOINT. */
export function claudeEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  // Claude Code says when it is idle (followTurn): its queue drained, and no background agent left at work.
  return { ...env, CLAUDE_CODE_ENTRYPOINT: ENTRYPOINT, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" };
}

/**
 * Whether Claude in Chrome is on for this person's sessions: Claude Code's own "Enabled by default"
 * setting (claudeInChromeDefaultEnabled in its global config, ~/.claude.json or $CLAUDE_CONFIG_DIR's).
 * Claude Code applies that setting by itself only in the terminal; a session started through the SDK
 * gets the Chrome tools only when its host passes --chrome, so the runner passes it when this is true
 * (D0115). Claude Code still checks the account and the extension itself.
 */
export function chromeByDefault(env: Record<string, string | undefined> = process.env, home: string = homedir()): boolean {
  try {
    const file = join(env.CLAUDE_CONFIG_DIR || home, ".claude.json");
    return (JSON.parse(readFileSync(file, "utf8")) as { claudeInChromeDefaultEnabled?: unknown }).claudeInChromeDefaultEnabled === true;
  } catch {
    return false;
  }
}

/** An auto_denied event's input summary is cut to this many characters. */
export const MAX_DENIED_INPUT = 200;

/**
 * The options every session runs with. permissionMode is the config's ("auto" or "default", the only
 * two config.ts accepts), and settingSources is left out so the workspace's own settings (user,
 * project and local) load, as in the CLI. In auto mode the SDK's classifier allows or denies a call
 * itself and asks through canUseTool only when it can't decide; a call that reaches canUseTool waits
 * for the person, in either mode. The runner itself never approves anything. env names the runner
 * as the entrypoint (ENTRYPOINT), and a new conversation gets the session's title. Claude in Chrome
 * is connected when the person turned it on by default in Claude Code (chromeByDefault).
 */
export function claudeOptions(input: TurnInput, abortController: AbortController, stderr: (data: string) => void, chrome: boolean = chromeByDefault()): Options {
  return {
    cwd: input.cwd,
    permissionMode: input.permissionMode,
    includePartialMessages: true,
    canUseTool: canUseToolFor(input),
    abortController,
    stderr,
    ...(input.process ? { spawnClaudeCodeProcess: spawnTold(input.process, stderr) } : {}),
    env: claudeEnv(),
    systemPrompt: { type: "preset", preset: "claude_code", append: HAND_OFF },
    // Claude Code echoes each prompt as it takes it up (D0117): a turn ends only once it has taken all of them.
    extraArgs: { "replay-user-messages": null, ...(chrome ? { chrome: null } : {}) },
    // A resumed conversation keeps the title it has; a new one gets the session's.
    ...(input.resume ? { resume: input.resume } : input.title ? { title: input.title } : {}),
  };
}

/**
 * Starts Claude Code as the SDK's own local spawn does (the same stdio, abort signal, environment and
 * hidden window), and tells `told` its pid (D0124). The SDK reads no stderr from a process it didn't
 * start itself, so stderr goes to `stderr` here.
 */
export function spawnTold(told: (pid: number) => void, stderr: (data: string) => void, start: typeof spawn = spawn): (options: SpawnOptions) => SpawnedProcess {
  return ({ command, args, cwd, env, signal }) => {
    const child = start(command, args, { cwd, env, signal, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stderr?.on("data", (data: Buffer | string) => stderr(String(data)));
    if (child.pid !== undefined) told(child.pid);
    return child as unknown as SpawnedProcess;
  };
}

export function cut(text: string, max = MAX_TOOL_RESULT): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** A tool_result block's content (a string, or text and other blocks) as one string. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === undefined || content === null ? "" : JSON.stringify(content);
  return content
    .map((block) => {
      const b = block as { type?: string; text?: unknown };
      return b.type === "text" && typeof b.text === "string" ? b.text : `[${b.type ?? "content"}]`;
    })
    .join("\n");
}

/**
 * Reduces one SDK message to what the runner keeps. Only the main conversation is reduced: a
 * subagent's own messages (parent_tool_use_id set) are left out, its result arrives as the
 * Agent tool's tool_result. `inputs` remembers the turn's tool calls by id, so a call denied
 * without asking (system/permission_denied, which carries no input) gets its input's summary.
 */
export function reduce(message: SDKMessage, inputs: Map<string, unknown> = new Map()): AgentOutput[] {
  const event = (e: NewEvent): AgentOutput => ({ type: "event", event: e });
  switch (message.type) {
    case "stream_event": {
      if (message.parent_tool_use_id !== null) return [];
      const e = message.event;
      if (e.type === "content_block_delta" && e.delta.type === "text_delta" && e.delta.text) {
        return [{ type: "delta", text: e.delta.text }];
      }
      return [];
    }
    case "assistant": {
      if (message.parent_tool_use_id !== null) return [];
      const out: AgentOutput[] = [];
      for (const block of message.message.content) {
        if (block.type === "text" && block.text) out.push(event({ kind: "assistant_text", text: block.text }));
        else if (block.type === "tool_use") {
          inputs.set(block.id, block.input);
          out.push(event({ kind: "tool_use", toolUseId: block.id, name: block.name, input: block.input }));
        }
      }
      return out;
    }
    case "user": {
      if (message.parent_tool_use_id !== null) return [];
      const content = message.message.content;
      if (!Array.isArray(content)) return [];
      const out: AgentOutput[] = [];
      for (const block of content) {
        if (block.type !== "tool_result") continue;
        out.push(event({ kind: "tool_result", toolUseId: block.tool_use_id, content: cut(resultText(block.content)), isError: block.is_error === true }));
      }
      return out;
    }
    case "system": {
      // init starts every turn with the mode in effect; status repeats it when it changes.
      if (message.subtype === "init" || message.subtype === "status") {
        const mode = (message as { permissionMode?: unknown }).permissionMode;
        return typeof mode === "string" && mode ? [{ type: "permission_mode", mode }] : [];
      }
      if (message.subtype === "permission_denied") {
        const m = message as { tool_name: string; tool_use_id: string; decision_reason?: string; message?: string };
        const summary = inputs.has(m.tool_use_id) ? cut(toolSummary(m.tool_name, inputs.get(m.tool_use_id)), MAX_DENIED_INPUT) : "";
        const reason = m.decision_reason || m.message || "";
        return [event({ kind: "auto_denied", toolUseId: m.tool_use_id, toolName: m.tool_name, ...(summary ? { input: summary } : {}), ...(reason ? { reason } : {}) })];
      }
      return [];
    }
    case "result": {
      const ok = message.subtype === "success" && !message.is_error;
      const text = message.subtype === "success" ? message.result : [message.subtype, ...message.errors].join(": ");
      return [event({ kind: "result", ok, text, costUsd: message.total_cost_usd, durationMs: message.duration_ms })];
    }
    default:
      return [];
  }
}

/**
 * The kinds of background task a turn waits for: agents, workflows and shells. Ending the turn ends
 * Claude Code and every task with it, so the turn stays open while any of them works (D0122): a shell
 * (a test run, a dev server) lives as long as the turn does, and Stop ends it. A watcher (Monitor) is not waited for.
 */
const WAITED_TASKS = new Set(["local_agent", "local_workflow", "remote_agent", "local_bash"]);

/** A task's kind as BackgroundAgent.type says it. */
function taskKind(taskType: string, subagentType: unknown): string | undefined {
  if (taskType === "local_bash") return "shell";
  if (taskType === "local_workflow") return "workflow";
  return typeof subagentType === "string" && subagentType ? subagentType : undefined;
}

function oneLine(text: unknown, max: number): string {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/**
 * The background agents and shells at work, from Claude Code's level signal (system/background_tasks_changed,
 * the whole set each time): null for any other message. Housekeeping tasks (`ambient`) are left out.
 */
export function backgroundAgents(message: SDKMessage): BackgroundAgent[] | null {
  if (message.type !== "system" || message.subtype !== "background_tasks_changed") return null;
  const tasks = (message as { tasks?: unknown }).tasks;
  if (!Array.isArray(tasks)) return [];
  const out: BackgroundAgent[] = [];
  for (const t of tasks as { task_id?: unknown; task_type?: unknown; subagent_type?: unknown; description?: unknown; ambient?: unknown }[]) {
    if (!t || typeof t.task_id !== "string" || t.ambient === true || typeof t.task_type !== "string" || !WAITED_TASKS.has(t.task_type)) continue;
    const description = oneLine(t.description, MAX_AGENT_DESCRIPTION);
    const type = taskKind(t.task_type, t.subagent_type);
    out.push({ id: t.task_id, description: description || (type === "shell" ? "A command" : "An agent"), ...(type ? { type } : {}) });
  }
  return out;
}

/**
 * The tool a background agent used last, from Claude Code's system/task_progress: { id, tool }, else null.
 * A name only ("Read", "mcp__<server>__<tool>"), at most MAX_TOOL_NAME characters.
 */
export function agentProgress(message: SDKMessage): { id: string; tool: string } | null {
  if (message.type !== "system" || message.subtype !== "task_progress") return null;
  const { task_id: id, last_tool_name: tool } = message as { task_id?: unknown; last_tool_name?: unknown };
  return typeof id === "string" && typeof tool === "string" && tool ? { id, tool: tool.slice(0, MAX_TOOL_NAME) } : null;
}

const MAX_TOOL_NAME = 120;

/** A background agent's description is cut to this many characters. */
export const MAX_AGENT_DESCRIPTION = 120;
/**
 * After the last background agent is done, how long the turn waits for Claude Code to take up what
 * came of it (a new result) before it ends with the result it held.
 */
export const AGENTS_SETTLE_MS = 120_000;
/**
 * The same for a Claude Code that says its state: it is idle, the last task left, and it hasn't gone back to work.
 * Its hand-back or notice usually follows within a second or two.
 */
export const IDLE_SETTLE_MS = 15_000;

/**
 * Follows Claude Code's task messages (task_started, task_progress, task_updated, task_notification and the
 * level signal) for what the person sees of them (D0122): the list of agents at work, each with the tool it
 * used last, the subagents a call runs in the foreground among them, and an end for each background one.
 */
export class TaskWatch {
  /** The level signal's tasks, as it last said them. */
  background: BackgroundAgent[] = [];
  /** Every task this turn has seen start, by id. */
  private known = new Map<string, { description: string; type?: string; toolUseId?: string; backgrounded: boolean; lastTool?: string; nested: boolean }>();
  /** Foreground subagents at work, by id. */
  private foreground = new Set<string>();
  /** Background runs whose end was said, by task id and run id: a resumed task is a new run, with an end of its own. */
  private ended = new Set<string>();
  /** The tasks the level signal lists under each task that launched them (parent_task_id). */
  private children = new Map<string, number>();

  /** The list the pages get: the background tasks, then the foreground subagents, each with the tool it used last (not a shell's). */
  list(): BackgroundAgent[] {
    const last = (a: BackgroundAgent) => (a.type === "shell" ? undefined : this.known.get(a.id)?.lastTool);
    const out: BackgroundAgent[] = this.background.map((a) => (last(a) ? { ...a, lastTool: last(a) } : a));
    for (const id of this.foreground) {
      const t = this.known.get(id);
      if (!t || out.some((a) => a.id === id)) continue;
      out.push({ id, description: t.description || "An agent", ...(t.type ? { type: t.type } : {}), ...(t.lastTool ? { lastTool: t.lastTool } : {}), foreground: true });
    }
    return out;
  }

  /** Takes one message in; returns the ends it said (a background task came back, failed or was stopped). */
  take(message: SDKMessage): { taskId: string; toolUseId?: string; description: string; type?: string; status: TaskEnd }[] {
    const level = backgroundAgents(message);
    if (level) {
      this.background = level;
      this.children.clear();
      for (const t of (message as { tasks?: { parent_task_id?: unknown }[] }).tasks ?? []) {
        if (typeof t?.parent_task_id === "string") this.children.set(t.parent_task_id, (this.children.get(t.parent_task_id) ?? 0) + 1);
      }
      for (const a of level) {
        const t = this.known.get(a.id);
        if (t) t.backgrounded = true;
        else this.known.set(a.id, { description: a.description, ...(a.type ? { type: a.type } : {}), backgrounded: true, nested: false });
        this.foreground.delete(a.id);
      }
      return [];
    }
    if (message.type !== "system") return [];
    const m = message as { subtype: string; task_id?: unknown; run_id?: unknown; tool_use_id?: unknown; description?: unknown; task_type?: unknown; subagent_type?: unknown; is_backgrounded?: unknown; parent_task_id?: unknown; ambient?: unknown; skip_transcript?: unknown; summary?: unknown; status?: unknown; patch?: { status?: unknown; is_backgrounded?: unknown } };
    if (typeof m.task_id !== "string") return [];
    const id = m.task_id;
    if (m.subtype === "task_started") {
      if (m.ambient === true || m.skip_transcript === true) return [];
      const taskType = typeof m.task_type === "string" ? m.task_type : "local_agent";
      if (!WAITED_TASKS.has(taskType)) return [];
      const type = taskKind(taskType, m.subagent_type);
      const was = this.known.get(id);
      this.known.set(id, {
        description: oneLine(m.description, MAX_AGENT_DESCRIPTION) || was?.description || "",
        ...(type ? { type } : {}),
        ...(typeof m.tool_use_id === "string" ? { toolUseId: m.tool_use_id } : {}),
        backgrounded: m.is_backgrounded === true || (was?.backgrounded ?? false),
        nested: typeof m.parent_task_id === "string",
      });
      // A subagent the main conversation's call runs: shown while it works. A nested one's work is its parent's.
      if (taskType === "local_agent" && m.is_backgrounded === false && typeof m.parent_task_id !== "string") this.foreground.add(id);
      return [];
    }
    if (m.subtype === "task_progress") {
      const progress = agentProgress(message);
      if (!progress) return [];
      const t = this.known.get(id);
      if (t) t.lastTool = progress.tool;
      return [];
    }
    const t = this.known.get(id);
    if (!t) return [];
    if (m.subtype === "task_updated") {
      if (m.patch?.is_backgrounded === true) {
        t.backgrounded = true;
        this.foreground.delete(id);
      }
      return [];
    }
    if (m.subtype === "task_notification") {
      this.foreground.delete(id);
      const run = `${id}:${typeof m.run_id === "string" ? m.run_id : ""}`;
      if (!t.backgrounded || this.ended.has(run)) return [];
      // An agent "done" while its own background work still runs hasn't reported: it is resumed once that is done.
      if (m.status === "completed" && t.type !== "shell" && this.children.has(id)) return [];
      this.ended.add(run);
      const status: TaskEnd = m.status === "failed" ? "failed" : m.status === "stopped" ? "stopped" : "completed";
      return [{ taskId: id, ...(t.toolUseId ? { toolUseId: t.toolUseId } : {}), description: t.description || (t.type === "shell" ? "A command" : "An agent"), ...(t.type ? { type: t.type } : {}), status }];
    }
    return [];
  }

  /** A call's result came: the foreground subagent it ran is done, whatever else was said. */
  resulted(toolUseId: string): void {
    for (const id of this.foreground) if (this.known.get(id)?.toolUseId === toolUseId) this.foreground.delete(id);
  }
}

/**
 * One turn's messages as what the runner keeps. A result while background agents still work doesn't
 * end the turn (D0116): Claude Code takes up their results when they are done, in a new model turn
 * with a result of its own, and the turn ends at the first result with no agent left at work. Nor does
 * a result while a prompt sent to it (`sent`, turnPrompt) is still not taken up (D0117): a queued reply
 * runs right after, and a resumed conversation may first run a turn of Claude Code's own (a notice of
 * agents cut off before) with a result of its own, before the person's prompt. Each prompt taken up is
 * echoed with its id: then it leaves `sent`, and is `taken`.
 *
 * Claude Code that says its state (system/session_state_changed, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS)
 * is followed by that instead: it is idle only once its queue is drained and no background agent works,
 * where results alone can't tell (several hand-backs and notices, each a model turn with a result, D0118).
 * A successful result is held until it is idle with every prompt sent taken up and no background agent or shell
 * at work: Claude Code says idle while a shell still runs, and ending the turn would end the shell (D0122). Without that signal, a
 * result is held while agents work or a prompt is still out. Either way, should nothing come within
 * `settleMs` of the moment it would end but for a prompt never echoed, the result held ends the turn.
 */
export async function* followTurn(
  messages: AsyncIterable<SDKMessage>,
  { settleMs = AGENTS_SETTLE_MS, idleSettleMs = IDLE_SETTLE_MS, onMessage, sent = new Set<string>() }: { settleMs?: number; idleSettleMs?: number; onMessage?: (message: SDKMessage) => void; sent?: Set<string> } = {},
): AsyncGenerator<AgentOutput> {
  const inputs = new Map<string, unknown>();
  let sessionId: string | null = null;
  const watch = new TaskWatch();
  /** The list last said (SessionMeta.agents). */
  let agents: BackgroundAgent[] = [];
  let held: AgentOutput[] | null = null;
  /** Claude Code says its state; and whether it said idle last. */
  let stateful = false;
  let idle = false;
  const it = messages[Symbol.asyncIterator]();
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Held, nothing at work in the background, and (when it says its state) Claude Code idle: what came of it may still follow.
      const waiting: boolean = held !== null && watch.background.length === 0 && (!stateful || idle);
      const wait = stateful && sent.size === 0 ? idleSettleMs : settleMs;
      const next: IteratorResult<SDKMessage> | "settled" = waiting
        ? await Promise.race([it.next(), new Promise<"settled">((r) => (timer = setTimeout(() => r("settled"), wait)))])
        : await it.next();
      clearTimeout(timer);
      if (next === "settled" || next.done) {
        if (held) yield* held;
        return;
      }
      const message: SDKMessage = next.value;
      onMessage?.(message);
      const id = (message as { session_id?: unknown }).session_id;
      if (typeof id === "string" && id && id !== sessionId) {
        sessionId = id;
        yield { type: "session_id", id };
      }
      const echo = message.type === "user" && (message as { isReplay?: unknown }).isReplay === true ? message.uuid : undefined;
      if (echo && sent.delete(echo)) {
        yield { type: "taken", id: echo };
        yield { type: "written", key: echo };
      }
      const ends = watch.take(message);
      if (message.type === "user" && message.parent_tool_use_id === null && Array.isArray(message.message.content)) {
        for (const block of message.message.content) if (block.type === "tool_result") watch.resulted(block.tool_use_id);
      }
      const list = watch.list();
      if (JSON.stringify(list) !== JSON.stringify(agents)) {
        agents = list;
        yield { type: "agents", agents };
      }
      for (const end of ends) yield { type: "event", event: { kind: "task_ended", ...end } };
      if (message.type === "system" && message.subtype === "session_state_changed") {
        stateful = true;
        idle = (message as { state?: unknown }).state === "idle";
        // Idle with a background shell or agent still at work is not the end: ending the turn would end them (D0122).
        if (idle && held && sent.size === 0 && watch.background.length === 0) {
          yield* held;
          return;
        }
        continue;
      }
      const outputs = reduce(message, inputs);
      if (message.type === "result") {
        const ok = message.subtype === "success" && !message.is_error;
        if (ok && (stateful || watch.background.length || sent.size)) {
          held = outputs;
          continue;
        }
        yield* outputs;
        return;
      }
      yield* outputs;
      // What the runner stores of the turn now reaches this message of the transcript (D0124).
      if (outputs.some((o) => o.type === "event") && (message.type === "assistant" || message.type === "user") && message.parent_tool_use_id === null && message.uuid) {
        yield { type: "written", key: message.uuid };
      }
    }
  } finally {
    void it.return?.();
  }
}

/**
 * The commands that only make sense in a terminal, hidden until a turn's init message names this
 * Claude Code's own (`terminal_slash_commands`): an ask without a turn gets no init message.
 */
export const TERMINAL_COMMANDS: readonly string[] = ["color", "doctor", "exit", "focus", "reload-plugins", "statusline"];
/** A command's description is cut to this many characters. */
export const MAX_COMMAND_DESCRIPTION = 200;

/**
 * The SDK's commands as the pages get them: without the terminal's own and Claude Code's internal ones
 * ("__..."), each name once (Claude Code's own wins, as `/name` runs that one), and where each comes
 * from. The SDK says that only for its own (`builtin`); for the rest Claude Code writes it into the
 * description, "... (project)" or "(plugin) ...", which is taken out again.
 */
export function commandsOf(list: SdkCommand[], terminal: readonly string[] = TERMINAL_COMMANDS): SlashCommand[] {
  const out = new Map<string, SlashCommand>();
  for (const c of list) {
    if (!c.name || c.name.startsWith("_")) continue;
    // A person's own /focus is no terminal command, whatever Claude Code's is.
    if (c.builtin && terminal.includes(c.name)) continue;
    if (out.has(c.name) && !c.builtin) continue;
    let description = (c.description ?? "").replace(/\s+/g, " ").trim();
    let source: CommandSource = c.builtin ? "builtin" : "skill";
    if (!c.builtin) {
      const scope = / ?\((project|user)\)$/.exec(description);
      const plugin = c.name.includes(":") ? `(${c.name.slice(0, c.name.indexOf(":"))})` : null;
      if (scope) {
        source = scope[1] as CommandSource;
        description = description.slice(0, scope.index);
      } else if (plugin && description.startsWith(plugin)) {
        source = "plugin";
        description = description.slice(plugin.length).trim();
      }
    }
    out.set(c.name, {
      name: c.name,
      description: description.length > MAX_COMMAND_DESCRIPTION ? `${description.slice(0, MAX_COMMAND_DESCRIPTION - 1)}…` : description,
      source,
      ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}),
      ...(c.aliases?.length ? { aliases: c.aliases } : {}),
    });
  }
  return [...out.values()];
}

/**
 * Follows one turn's messages for its commands: at the init message the whole list is asked for
 * (`supported`), and a commands_changed message carries the new one. Both go to `report`.
 */
export function commandsWatch(supported: () => Promise<SdkCommand[]>, report: (list: SlashCommand[]) => void): (message: SDKMessage) => void {
  let terminal: readonly string[] = TERMINAL_COMMANDS;
  /** The lists pushed so far: one that came while the init's was asked for is newer than it. */
  let pushed = 0;
  return (message) => {
    if (message.type !== "system") return;
    if (message.subtype === "commands_changed") {
      pushed += 1;
      report(commandsOf(message.commands, terminal));
    } else if (message.subtype === "init") {
      terminal = message.terminal_slash_commands ?? TERMINAL_COMMANDS;
      const before = pushed;
      supported().then(
        (list) => {
          if (pushed === before) report(commandsOf(list, terminal));
        },
        // The turn ended first, or this Claude Code can't say: the list kept so far stays.
        () => {},
      );
    }
  };
}

/**
 * The options Claude Code is asked for a folder's commands with: the folder's and the person's
 * settings, for their commands, skills and plugins, but no hooks, no MCP servers and no transcript.
 * No prompt is sent, so no turn runs and nothing is spent.
 */
export function commandsOptions(cwd: string, abortController: AbortController): Options {
  return { cwd, abortController, env: claudeEnv(), strictMcpConfig: true, persistSession: false, settings: { disableAllHooks: true } };
}

async function listCommands({ cwd, signal }: CommandsInput): Promise<SlashCommand[]> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  let end = () => {};
  const ended = new Promise<void>((r) => (end = r));
  // An input that never says anything, open until the commands are in.
  const silent = (async function* (): AsyncGenerator<SDKUserMessage> {
    await ended;
  })();
  const q = query({ prompt: silent, options: commandsOptions(cwd, abortController) });
  try {
    return commandsOf(await q.supportedCommands());
  } finally {
    signal.removeEventListener("abort", abort);
    end();
    q.close();
  }
}

/** After the person's Stop, how long an interrupted turn may take to end before it is aborted outright. */
export const STOP_GRACE_MS = 5000;

/** How long a turn's prompt waits for MCP servers that are still connecting (D0050). */
export const MCP_WAIT_MS = 10_000;
/** How often the MCP servers' status is asked while some are still connecting. */
export const MCP_POLL_MS = 250;
/**
 * How long after the first status answer the server list is taken as not complete yet (D0058, D0075):
 * empty, or holding only the workspace's own servers, before the claude.ai connectors are listed.
 */
export const MCP_LIST_MS = 1500;

/**
 * Resolves once no MCP server is still connecting (status "pending"), or after `capMs`, or when
 * `signal` aborts (D0050). Every turn is a new Claude Code process, and the claude.ai connectors
 * take seconds to connect in one: a prompt sent at once reaches the model without their tools, and
 * the agent tells the person the connector "disconnected". A server that failed or needs a sign-in
 * is settled too: waiting would not bring it. A status call that fails ends the wait.
 *
 * The list fills in steps (D0058, D0075): it is empty before Claude Code has read its MCP config,
 * then holds the workspace's and the user's own servers (one that connects fast is already
 * `connected`), and the claude.ai connectors are listed, `pending`, only ~0.3 s after that. So no
 * list is settled until `listMs` after the first answer; after that, an empty list is a machine with
 * no MCP servers at all (`system/init` only comes after the prompt, so it can't be waited for).
 */
export async function mcpSettled(
  status: () => Promise<McpServerStatus[]>,
  {
    capMs = MCP_WAIT_MS,
    pollMs = MCP_POLL_MS,
    listMs = MCP_LIST_MS,
    signal,
  }: { capMs?: number; pollMs?: number; listMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const until = Date.now() + capMs;
  let firstAnswer: number | null = null;
  while (!signal?.aborted && Date.now() < until) {
    let servers: McpServerStatus[];
    try {
      servers = await status();
    } catch {
      return;
    }
    firstAnswer ??= Date.now();
    if (Date.now() - firstAnswer >= listMs && !servers.some((s) => s.status === "pending")) return;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, until - Date.now()))));
  }
}

/**
 * The turn's prompt as streaming input: the person's text once `ready` resolves, then the replies
 * queued while it runs (D0117), each as it comes, as Claude Code's own prompt sends what is typed
 * meanwhile: Claude Code takes each up after the step under way, or as a turn of its own right after
 * the one under way. The input stays open until `done` (the turn has ended), so approvals and Stop keep
 * their channel to Claude Code. Each message carries an id, added to `sent` as it goes, which Claude
 * Code echoes once it took the message up (followTurn). The person's prompt is in `sent` from the
 * start, before `ready`: a resumed conversation may run Claude Code's own notice turn (a background
 * shell stopped) while the MCP servers still connect, and its result must not end the turn.
 */
export function turnPrompt(
  prompt: string,
  ready: Promise<void>,
  done: Promise<void>,
  { id = crypto.randomUUID(), queue, sent = new Set<string>() }: { id?: string; queue?: TurnQueue; sent?: Set<string> } = {},
): AsyncGenerator<SDKUserMessage> {
  sent.add(id);
  return promptMessages(prompt, id, ready, done, queue, sent);
}

async function* promptMessages(prompt: string, id: string, ready: Promise<void>, done: Promise<void>, queue: TurnQueue | undefined, sent: Set<string>): AsyncGenerator<SDKUserMessage> {
  await ready;
  const message = (uuid: string, content: string): SDKUserMessage => ({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid: uuid as SDKUserMessage["uuid"] });
  yield message(id, prompt);
  let over = false;
  void done.then(() => (over = true));
  while (!over) {
    for (const reply of queue?.take() ?? []) {
      sent.add(reply.id);
      yield message(reply.id, reply.prompt);
    }
    await Promise.race([queue ? queue.wait() : done, done]);
  }
}

/**
 * Why a turn's process failed, said once. The SDK's own message may already hold what was written to
 * stderr, and "Claude Code process exited with code 1" before Claude Code's own "Error: ..." tells nobody anything.
 */
export function turnError(message: string, stderr: string): string {
  const detail = stderr.trim();
  if (/^Claude Code process exited with code \d+/.test(message)) {
    const own = /^Error: ([\s\S]+)$/m.exec(detail)?.[1]?.trim();
    if (own) return own;
  }
  return detail && !message.includes(detail) ? `${message}\n${detail}` : message;
}

export function claudeDriver(): AgentDriver {
  return {
    commands: listCommands,
    async *run(input: TurnInput): AsyncIterable<AgentOutput> {
      const abortController = new AbortController();
      const abort = () => abortController.abort();
      if (input.signal.aborted) return;
      input.signal.addEventListener("abort", abort, { once: true });
      let stderr = "";
      let hard: ReturnType<typeof setTimeout> | undefined;
      let onStop: (() => void) | undefined;
      let end = () => {};
      const ended = new Promise<void>((r) => (end = r));
      try {
        const { query } = await import("@anthropic-ai/claude-agent-sdk");
        const options = claudeOptions(input, abortController, (data) => {
          stderr = (stderr + data).slice(-2000);
        });
        // The prompt waits for the MCP servers still connecting (D0050); `q` is set before the generator runs.
        const ready = Promise.resolve().then(() => mcpSettled(() => q.mcpServerStatus(), { signal: abortController.signal }));
        const sent = new Set<string>();
        const q = query({ prompt: turnPrompt(input.prompt, ready, ended, { queue: input.queue, sent }), options });
        // Stop: the SDK's interrupt ends the turn as Claude Code's Esc does; one that doesn't end soon is aborted.
        onStop = () => {
          void q.interrupt().catch(() => abortController.abort());
          hard = setTimeout(() => abortController.abort(), STOP_GRACE_MS);
        };
        if (input.interrupt?.aborted) onStop();
        else input.interrupt?.addEventListener("abort", onStop, { once: true });
        const watchCommands = commandsWatch(() => q.supportedCommands(), (list) => input.commands?.(list));
        for await (const out of followTurn(q, { onMessage: watchCommands, sent })) {
          if (input.signal.aborted) return;
          yield out;
        }
      } catch (e) {
        if (input.signal.aborted || input.interrupt?.aborted) return;
        yield { type: "event", event: { kind: "error", message: turnError((e as Error).message, stderr) } };
      } finally {
        end();
        input.signal.removeEventListener("abort", abort);
        if (onStop) input.interrupt?.removeEventListener("abort", onStop);
        clearTimeout(hard);
      }
    },
  };
}
