// Pure helpers for the chat view: no DOM, no network, so they are unit tested with bun (test/web/).
// chat.js turns what these return into DOM nodes with textContent. A status in words is states.js's.

/** Tools whose one-line summary is the file they work on. */
const PATH_KEYS = ["file_path", "path", "notebook_path"];
export const SUMMARY_MAX = 80;
/** A tool result longer than this is cut until the person asks for all of it. */
export const RESULT_MAX_CHARS = 2000;
export const RESULT_MAX_LINES = 30;

function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

/** A tool's input as text: a string as it is, anything else as JSON. */
export function inputText(input, indent = 0) {
  if (typeof input === "string") return input;
  if (input === undefined) return "";
  try {
    return JSON.stringify(input, null, indent) ?? "";
  } catch {
    return String(input);
  }
}

/**
 * A tool's name as a person reads it: { source, action }. An MCP tool (`mcp__<server>__<tool>`) is
 * its server's name without the "claude.ai " prefix and its tool's words ("Gamma", "list funds");
 * ToolSearch, which only loads other tools, is "Tools" / "load"; any other tool is its own name.
 */
const TOOL_SEARCH = { source: "Tools", action: "load" };

export function toolLabel(name) {
  const text = typeof name === "string" && name ? name : "Tool";
  const mcp = /^mcp__(.+?)__(.+)$/.exec(text);
  if (mcp) {
    const source = mcp[1].replace(/^claude_ai_/, "").replace(/_/g, " ");
    const words = mcp[2].replace(/_/g, " ");
    // "Slack" and "slack search": the action doesn't say the source again.
    const prefix = `${source.toLowerCase()} `;
    return { source, action: words.toLowerCase().startsWith(prefix) && words.length > prefix.length ? words.slice(prefix.length) : words };
  }
  if (text === "ToolSearch") return { ...TOOL_SEARCH };
  return { source: text, action: "" };
}

/** A tool's label on one line: "Gamma list funds", "Bash". */
export function toolLabelText(name) {
  const { source, action } = toolLabel(name);
  return action ? `${source} ${action}` : source;
}

/** Claude Code's calls on a background task, whose input is only that task's id. */
const TASK_CALLS = new Set(["TaskOutput", "TaskStop", "BashOutput", "KillShell"]);

/** The input fields whose value says best what a call is about, before any other text field. */
const SUMMARY_KEYS = ["query", "q", "pattern", "url", "skill", "name", "description", "prompt"];

/**
 * The line shown next to a tool's name while its call is collapsed: the command for Bash, the path
 * for file tools, the tools ToolSearch loads, otherwise the input's telling text field (a query, a
 * name, else the first text it has), and the input as JSON when it has no text; at most 80 characters.
 */
export function toolSummary(name, input) {
  const fields = typeof input === "object" && input !== null && !Array.isArray(input) ? input : {};
  if (name === "Bash" && typeof fields.command === "string") return oneLine(fields.command);
  // A call on a background task names it by an id that tells a person nothing.
  if (TASK_CALLS.has(name)) return "";
  // An agent's questions: the first one's text.
  if (name === "AskUserQuestion" && Array.isArray(fields.questions) && typeof fields.questions[0]?.question === "string") return oneLine(fields.questions[0].question).slice(0, SUMMARY_MAX);
  // A search is about what it looks for; where is in its row.
  if ((name === "Grep" || name === "Glob") && typeof fields.pattern === "string" && fields.pattern.trim()) return oneLine(fields.pattern).slice(0, SUMMARY_MAX);
  for (const key of PATH_KEYS) {
    if (typeof fields[key] === "string" && fields[key]) return fields[key];
  }
  if (name === "ToolSearch" && typeof fields.query === "string" && fields.query.startsWith("select:")) {
    const names = fields.query.slice("select:".length).split(",");
    return oneLine(names.map((n) => toolLabelText(n.trim())).join(", ")).slice(0, SUMMARY_MAX);
  }
  const texts = Object.entries(fields).filter(([, v]) => typeof v === "string" && v.trim());
  const telling = SUMMARY_KEYS.map((key) => texts.find(([k]) => k === key)).find(Boolean) ?? texts[0];
  if (telling) return oneLine(String(telling[1])).slice(0, SUMMARY_MAX);
  if (input !== fields || Object.keys(fields).length > 0) return oneLine(inputText(input)).slice(0, SUMMARY_MAX);
  return "";
}

const DECIDED = { allow: "Allowed", deny: "Denied" };

/** What a decided approval card says. An approval nobody answered (its turn is over) is "Not answered". */
export function decidedLabel(decision) {
  return Object.hasOwn(DECIDED, decision) ? DECIDED[decision] : "Not answered";
}

/** How long ago, short enough for the sidebar: now, 5m, 3h, 2d, then the date. */
export function relativeTime(iso, now = Date.now()) {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, (now - then) / 1000);
  if (seconds < 45) return "now";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d`;
  return new Date(then).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** A long tool result cut for the collapsed view: { text, cut }. `cut` says there is more. */
export function cutResult(text, maxChars = RESULT_MAX_CHARS, maxLines = RESULT_MAX_LINES) {
  let shown = text;
  const lines = shown.split("\n");
  if (lines.length > maxLines) shown = lines.slice(0, maxLines).join("\n");
  if (shown.length > maxChars) shown = shown.slice(0, maxChars);
  return { text: shown, cut: shown.length < text.length };
}

/** Sessions with the newest activity first. */
export function byActivity(sessions) {
  return [...sessions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/**
 * The session to show: the one asked for if it exists; else the newest that waits for the person; else
 * the newest at work here (one in a terminal is watched there); else null, calm water (D0100).
 */
export function pickSession(sessions, wanted) {
  if (wanted && sessions.some((s) => s.id === wanted)) return wanted;
  const all = byActivity(sessions);
  return (all.find((s) => s.status === "waiting_approval") ?? all.find((s) => s.status === "running" && s.terminalTurn !== true))?.id ?? null;
}

/** A session's title in a list: without the "[Image #1]" a task that began with a picture starts with. */
export function listTitle(session) {
  const title = session?.title || "Untitled";
  return title.replace(/^(?:\[Image #\d+\]\s*)+/, "") || title;
}

/** The tooltip of the list's terminal mark. */
export const TERMINAL_MARK_TITLE = "started in the terminal";

/** Whether the list marks the session as one started in the terminal. */
export function startedInTerminal(session) {
  return session?.source === "terminal";
}

/** The start of the runner's 409 for a reply to a session another process writes to (OPEN_IN_TERMINAL in the contract). */
const OPEN_IN_TERMINAL_START = "it looks open in a terminal";

/** And for one a background session of Claude Code is working on (STILL_AT_WORK, D0109). */
const STILL_AT_WORK_START = "it is still at work in the background";

/**
 * What the page says when a reply was refused because the session is open elsewhere, beside "Send
 * anyway" (force); "" for any other refusal.
 */
export function elsewhereHint(status, error) {
  if (status !== 409 || typeof error !== "string") return "";
  if (error.startsWith(OPEN_IN_TERMINAL_START)) return "It looks open in a terminal.";
  if (error.startsWith(STILL_AT_WORK_START)) return "It’s still at work in the background. Sending stops that.";
  return "";
}

/** A word for a POSIX shell: as it is when it is plainly safe, else in single quotes. */
export function shellWord(word) {
  if (/^[A-Za-z0-9_\-./@%+=:,]+$/.test(word)) return word;
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The command that continues the session in a terminal, or null before the agent has given its id:
 * `codex resume <thread id>` for a Codex session, `claude --resume <session id>` for the rest.
 */
export function resumeCommand(session) {
  if (!session?.claudeSessionId || !session.cwd) return null;
  const command = session.agent === "codex" ? "codex resume" : "claude --resume";
  return `cd ${shellWord(session.cwd)} && ${command} ${shellWord(session.claudeSessionId)}`;
}

/** Whether a reply can be sent, and the hint under the reply box. */
export function replyState(session) {
  if (!session) return { enabled: false, hint: "" };
  // A turn in a terminal: a reply here may go in all the same (the runner asks for force).
  if (session.status === "running" && session.terminalTurn === true) return { enabled: true, hint: "A turn is arriving from the terminal." };
  // Mid-turn the box stays on, and Enter queues the reply for when the turn ends (reply-box.js, D0066).
  if (session.status === "running") return { enabled: false, queues: true, hint: "Queue a reply" };
  if (session.status === "waiting_approval") return { enabled: false, queues: true, hint: "" };
  if (session.status === "error") return { enabled: true, hint: "A reply tries again" };
  return { enabled: true, hint: "Enter to send, Shift+Enter for a new line" };
}

/** What a turn cost, in cents: "$0.03". Less than half a cent isn't nothing: it says so. */
export function costText(usd) {
  if (typeof usd !== "number" || !(usd > 0)) return "";
  return usd < 0.005 ? "under $0.01" : `$${usd.toFixed(2)}`;
}

/** The quiet line that ends a turn: "Done · 1m 05s · $0.03", its time as the running clock said it. */
export function resultLine(event) {
  return [event.ok ? "Done" : "Didn’t finish", elapsedLabel(event.durationMs), costText(event.costUsd)].filter(Boolean).join(" · ");
}

/**
 * An error in two parts: { plain, raw }. An API error comes as `API Error: 529 {"type":"error",…}`:
 * `plain` is what it says ("Overloaded (API Error: 529)"), `raw` the whole text as it came, for the
 * page to fold away. Any other error is plain as it is, and `raw` is "".
 */
export function errorParts(error) {
  const text = String(error ?? "").trim();
  const at = text.search(/\{\s*"/);
  if (at < 0) return { plain: text, raw: "" };
  const before = text.slice(0, at).trim().replace(/[\s:·-]+$/, "");
  const message = /"message"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text.slice(at))?.[1];
  let says = "";
  try {
    says = message ? JSON.parse(message).trim() : "";
  } catch {
    // Not whole JSON: what stands before it says enough.
  }
  const plain = says && before ? (before.includes(says) ? before : `${says.replace(/\.$/, "")} (${before})`) : says || before;
  return plain ? { plain, raw: text } : { plain: text, raw: "" };
}

/**
 * The line a background agent's, workflow's or shell's end gets (a task_ended event, D0122): "The agent came
 * back: Research market leaders", "The command failed: Run the tests", "The agent was cut off when the turn
 * ended: …". Every end is said, so nothing just goes quiet.
 */
export function taskEndText(event) {
  const noun = event?.type === "shell" ? "command" : event?.type === "workflow" ? "workflow" : "agent";
  const verb = {
    completed: noun === "agent" ? "came back" : "finished",
    failed: "failed",
    stopped: "was stopped",
    cut_off: "was cut off when the turn ended",
  }[event?.status] ?? "ended";
  const what = typeof event?.description === "string" ? oneLine(event.description).slice(0, 120) : "";
  return `The ${noun} ${verb}${what ? `: ${what}` : ""}`;
}

/** Whether a task_ended event is one that went wrong: it failed, or was cut off with its turn. */
export function taskWentWrong(event) {
  return event?.status === "failed" || event?.status === "cut_off";
}

/** The one-line note for an event kind this page doesn't draw (yet). */
export function unknownNote(event) {
  const kind = typeof event?.kind === "string" ? event.kind.replaceAll("_", " ") : "event";
  const tool = typeof event?.toolName === "string" ? `: ${event.toolName}` : "";
  const decision = typeof event?.decision === "string" ? `: ${event.decision}` : "";
  return oneLine(`${kind}${tool}${decision}`).slice(0, 120);
}

/**
 * Whether a hello's build id says the runner now serves other pages than the ones this page loaded
 * with (D0054): only when both are known and differ. The first hello, or a runner that sends none,
 * is never a change.
 */
export function pagesChanged(known, given) {
  return typeof known === "string" && known !== "" && typeof given === "string" && given !== "" && known !== given;
}

/** Delay before reconnect attempt number `attempt` (0, 1, 2...): 0.5 s doubling to 5 s. */
export function backoffMs(attempt) {
  return Math.min(5000, 500 * 2 ** Math.max(0, attempt));
}

/**
 * The words beside the living mark (D0053, the six of D0093): sea words, as a cleat is the fitting a
 * boat is tied to. Only while a turn works, one at a time; everything else is said in plain words.
 */
export const WORKING_WORDS = ["Reading the tides", "Casting off", "Charting the reef", "Sounding the depths", "Trimming the sails", "Tying up"];

/**
 * A working word, as "Casting off…". `random` is a number in [0, 1), Math.random's by default.
 * `not`: the word shown now, which the next one never repeats (D0055).
 */
export function workingWord(random = Math.random(), not = "") {
  let i = Math.min(WORKING_WORDS.length - 1, Math.max(0, Math.floor(random * WORKING_WORDS.length)));
  if (`${WORKING_WORDS[i]}…` === not) i = (i + 1) % WORKING_WORDS.length;
  return `${WORKING_WORDS[i]}…`;
}

/** How long a turn has run, beside the working mark: "4s", "1m 05s", "1h 02m". Nothing under a second. */
export function elapsedLabel(ms) {
  const s = Math.floor((Number.isFinite(ms) ? ms : 0) / 1000);
  if (s < 1) return "";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}
