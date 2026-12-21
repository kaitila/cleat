// A session's events as its sheet reads them (D0093): turn by turn, what was asked, what came of it,
// and the steps between. No DOM and no network (test/web/turns.test.ts). Every event is in exactly
// one turn, so nothing is lost: what isn't the question or the outcome is among the steps.
import { changesOf } from "./changes.js";

/**
 * The turns, oldest first. Each: {
 *   user: the person's event, or null (a session read from its middle),
 *   events: all of the turn's events, in order,
 *   outcome: the newest assistant text as { text, seq }, or the result's text when nothing was said
 *     (seq null), or null,
 *   steps: the turn's events without the user, the outcome and the end: what the fold holds,
 *   count: how many calls it made ("The 14 steps"),
 *   state: "running" | "done" | "failed" | "stopped",
 *   error: why it failed ("" else), startedAt and endedAt (ms, null when not known), durationMs,
 *   changes: changesOf(events)
 * }
 * A turn whose end never came (the next one began) is "done". `live`: whether the session is at work.
 */
export function turnsOf(events, { live = false } = {}) {
  const groups = [];
  for (const e of events) {
    if (e.kind === "user" || groups.length === 0) groups.push([]);
    groups.at(-1).push(e);
  }
  return groups.map((list, i) => turnOf(list, live && i === groups.length - 1));
}

const time = (e) => {
  const at = Date.parse(e?.ts ?? "");
  return Number.isNaN(at) ? null : at;
};

function turnOf(events, live) {
  const user = events[0]?.kind === "user" ? events[0] : null;
  const end = events.findLast((e) => e.kind === "result" || e.kind === "error" || e.kind === "stopped") ?? null;
  const said = events.findLast((e) => e.kind === "assistant_text" && e.text?.trim()) ?? null;
  const resultText = end?.kind === "result" && end.ok && end.text?.trim() ? end.text : "";
  const failed = end?.kind === "error" || (end?.kind === "result" && !end.ok);
  const startedAt = time(user);
  const endedAt = time(end);
  // Worked out when it is first read, then kept: a live page folds the events again at every one of them.
  let changes = null;
  return {
    user,
    events,
    outcome: said ? { text: said.text, seq: said.seq } : resultText ? { text: resultText, seq: null } : null,
    steps: events.filter((e) => e !== user && e !== said && e !== end),
    count: events.filter((e) => e.kind === "tool_use").length,
    state: end ? (failed ? "failed" : end.kind === "stopped" ? "stopped" : "done") : live ? "running" : "done",
    error: end?.kind === "error" ? (end.message ?? "") : failed ? (end.text ?? "") : "",
    startedAt,
    endedAt,
    durationMs: typeof end?.durationMs === "number" ? end.durationMs : startedAt !== null && endedAt !== null ? endedAt - startedAt : null,
    get changes() {
      return (changes ??= changesOf(events));
    },
  };
}

/** The fold's words: "The 14 steps", "The one step". "What it did" for a turn that made no call but said more. */
export function stepsText(count) {
  return count === 0 ? "What it said" : count === 1 ? "The one step" : `The ${count} steps`;
}

/**
 * The one pull request a finished turn's outcome links to: { url, number }, or null when it links to
 * none or to several, as then which one is meant would be a guess. GitHub's own address only: the
 * text is an agent's, and the words on the link must be true of where it goes.
 */
export function pullRequest(turn) {
  if (turn.state !== "done" || !turn.outcome) return null;
  const found = new Map();
  for (const [url, number] of turn.outcome.text.matchAll(/(?<![\w./@:=-])https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)(?![\w-])/g)) {
    found.set(url.toLowerCase(), { url, number: Number(number) });
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

/** Claude Code's calls on a background agent or shell it started: wait for its output, stop it. */
const CHECKS = new Set(["TaskOutput", "TaskStop", "BashOutput", "KillShell"]);

/** The last few calls of a turn at work, the newest first, for the lines that fade down under the mark. */
export function lastCalls(turn, max = 3, { agents = false } = {}) {
  // While the turn's background agents and shells are listed on their own, the calls that started them aren't steps too.
  // Nor are the calls that only check on them or stop them: their input is a task's id.
  const started = (e) => e.name === "Agent" || e.name === "Task" || CHECKS.has(e.name) || (e.name === "Bash" && e.input?.run_in_background === true);
  return turn.events.filter((e) => e.kind === "tool_use" && !(agents && started(e))).slice(-max).reverse();
}
