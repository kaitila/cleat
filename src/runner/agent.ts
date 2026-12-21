// The agent driver: what runs one turn of a session. Three implementations: Claude Code through the
// Agent SDK (agent-claude.ts), OpenAI Codex through the Codex SDK (agent-codex.ts), and a scripted
// fake for tests and CI (agent-fake.ts). docs/agents.md says what each supports.
import type { AgentKind, ApprovalDecision, BackgroundAgent, PermissionMode, QuestionAnswers, SessionEvent, SlashCommand } from "../shared/protocol";
import type { Config } from "./config";
import { claudeDriver } from "./agent-claude";
import { codexDriver } from "./agent-codex";
import { fakeDriver } from "./agent-fake";

/** A SessionEvent before the store gives it its seq and time. */
export type NewEvent = SessionEvent extends infer E ? (E extends unknown ? Omit<E, "seq" | "ts"> : never) : never;

/** A tool call the person has to allow or deny. */
export interface ApprovalAsk {
  toolUseId?: string;
  toolName: string;
  input: unknown;
  /** Why the call needs approval, when the agent says. */
  reason?: string;
  /** An AskUserQuestion call: given the person's answers, before the call is allowed (D0039). */
  answered?: (answers: QuestionAnswers) => void;
}

export interface TurnInput {
  /** The session's agent (SessionMeta.agent): the driver for it runs the turn. */
  agent: AgentKind;
  prompt: string;
  /** The workspace folder. */
  cwd: string;
  /** The agent's conversation id to continue (Claude Code's session id, Codex's thread id), or null for a new conversation. */
  resume: string | null;
  /** The session's title, given to a new conversation so the transcript (and `claude --resume`'s picker) shows it. */
  title?: string;
  /** The permission mode to ask Claude Code for (config `permissionMode`). It may run in another: see the `permission_mode` output. */
  permissionMode: PermissionMode;
  /** Aborted when the runner stops: the driver ends the turn without more output. */
  signal: AbortSignal;
  /**
   * Aborted when the person stops the turn (POST .../stop): the driver interrupts it and returns
   * soon after. What it yields after this is not stored; the runner records a `stopped` event.
   */
  interrupt?: AbortSignal;
  /**
   * Asks the person to allow or deny a tool call, and waits for the answer: it is shown in the chat
   * view and resolves from POST /api/sessions/:id/approvals/:approvalId. Nothing else allows a call.
   * It resolves as "deny" when `signal` (the agent's own, for this call) aborts, when the turn ends
   * and when the runner stops.
   */
  approve(ask: ApprovalAsk, signal?: AbortSignal): Promise<ApprovalDecision>;
  /**
   * Given the folder's slash commands whenever the turn's agent reports them: at its start, and when
   * they change while it runs. The whole list each time. Set by commands.ts, which keeps them.
   */
  commands?(list: SlashCommand[]): void;
  /**
   * The replies the person sends while the turn runs (D0117). A driver that can give them to its agent
   * mid-turn takes them (TurnQueue.take) and says when the agent took each up (the `taken` output).
   * What a turn leaves untaken, the runner runs as the next turn.
   */
  queue?: TurnQueue;
  /** Told the pid of the process the turn runs in, once it is started (turn-processes.ts, D0126). */
  process?(pid: number): void;
}

/** A reply for the running turn: `prompt` is what the agent gets (the text with its pictures' paths). */
export interface QueuedPrompt {
  id: string;
  prompt: string;
}

/** The running turn's replies, as the driver sees them (TurnInput.queue). */
export interface TurnQueue {
  /** The replies not handed to the driver yet, now handed to it. */
  take(): QueuedPrompt[];
  /** Resolves when a reply comes. */
  wait(): Promise<void>;
}

/** Whose slash commands are asked for (AgentDriver.commands). */
export interface CommandsInput {
  agent: AgentKind;
  /** The workspace folder. */
  cwd: string;
  /** Aborted when the answer is no longer waited for. */
  signal: AbortSignal;
}

export type AgentOutput =
  /** Claude Code's session id, sent as soon as it is known. */
  | { type: "session_id"; id: string }
  /** A piece of assistant text as it streams. Not stored. */
  | { type: "delta"; text: string }
  /** The permission mode Claude Code runs the turn in, as it reports it (at the start, and whenever it changes). */
  | { type: "permission_mode"; mode: string }
  /** The background agents at work, the whole list each time it changes (SessionMeta.agents). The turn goes on until they are done. */
  | { type: "agents"; agents: BackgroundAgent[] }
  /** The agent took up a queued reply (TurnInput.queue): it is part of the conversation from here on. */
  | { type: "taken"; id: string }
  /**
   * A message of the conversation the agent wrote to its transcript, by the transcript's own key: what
   * the runner stores of the turn reaches this far, so the sync never stores it again (D0126).
   */
  | { type: "written"; key: string }
  | { type: "event"; event: NewEvent };

export interface AgentDriver {
  /**
   * Runs one turn. The turn ends with a `result` event or an `error` event, after which the driver
   * returns. A driver that throws, or returns without either, is recorded as an error.
   */
  run(input: TurnInput): AsyncIterable<AgentOutput>;
  /** The slash commands a session in the folder would have, asked without starting a turn. Without it the agent has none. */
  commands?(input: CommandsInput): Promise<SlashCommand[]>;
}

/** One driver per agent, as one: each turn goes to the driver of its session's agent. */
export function byAgent(drivers: Record<AgentKind, AgentDriver>): AgentDriver {
  return {
    run: (input) => drivers[input.agent].run(input),
    commands: async (input) => (await drivers[input.agent].commands?.(input)) ?? [],
  };
}

/** The fake agent stands in for both agents (CLEAT_FAKE_AGENT=1). */
export function driverFor(config: Config): AgentDriver {
  return config.fakeAgent ? fakeDriver() : byAgent({ claude: claudeDriver(), codex: codexDriver() });
}
