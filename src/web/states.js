// A session's state in one place (D0093): its name, mark, line, order and
// group, for every page. No DOM and no network, so it is unit tested with bun (test/web/states.test.ts).
//
// What a page holds of a session is its SessionMeta and, when it has its events, a glance: what the
// events say that the meta doesn't (what it asks, what it is doing, what came of it). glance() folds
// events into one; glances.js keeps them for a page. Titles, commands and outcomes are untrusted text:
// they reach the page only as textContent.
import { askText } from "./ask.js";
import { changesOf } from "./changes.js";
import { byActivity, errorParts, relativeTime, toolLabelText, WORKING_WORDS } from "./chat-format.js";

export { ASK_MAX, askText, SHORT_MAX, readableText, visibleText } from "./ask.js";

/**
 * The five states. `name`: as a person reads it. `says`: the same inside a line ("tied up 11m ago").
 * `mark`: what stateMark draws (sheet.js, base.css .state-mark): "run" a fog dot or the living Ledge,
 * "ask" a hollow sand ring, "done" a filled sea dot (only until seen), "fail" a rose three-quarter pie,
 * "stop" a small thin fog ring.
 */
export const STATES = {
  running: { name: "Running", says: "working", mark: "run" },
  needs: { name: "Needs you", says: "waiting for you", mark: "ask" },
  tied: { name: "Tied up", says: "tied up", mark: "done" },
  failed: { name: "Didn’t finish", says: "didn’t finish", mark: "fail" },
  stopped: { name: "Stopped", says: "stopped", mark: "stop" },
};

const BY_STATUS = { running: "running", waiting_approval: "needs", idle: "tied", error: "failed" };

/** A session's state. Only its glance tells a turn the person stopped from one that finished. */
export function stateOf(session, glance = null) {
  const state = BY_STATUS[session?.status] ?? "tied";
  return state === "tied" && glance?.end === "stopped" ? "stopped" : state;
}

/** The mark a session's row carries: "run", "ask", "done", "fail", "stop" or "none". */
export function markOf(session, { glance = null, unseen = false } = {}) {
  const state = stateOf(session, glance);
  if (state === "tied") return unseen ? "done" : "none";
  return STATES[state].mark;
}

// ---------- the glance: what a session's events say about it now ----------

const EMPTY = { seq: 0, since: null, asks: [], allowed: [], step: null, steps: 0, outcome: "", error: "", edits: null, changed: null, end: null, endedAt: null };

/** The calls that change a file (changesOf). */
const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/**
 * One event more. A glance: { seq, since (ms: when the turn began), asks: [{ approvalId, toolName,
 * input, reason }] (open, oldest first), step: { id, name, input } | null (the call under way),
 * steps (calls in this turn), outcome (the turn's newest text), error, end: "done" | "failed" |
 * "stopped" | null, endedAt (ms), edits (the turn's edits so far, while it works; null when its
 * beginning wasn't seen), changed (how many files it changed, once it has ended; null when not known) }.
 * A new person's message begins the turn and clears the rest.
 */
export function glance(prev, event) {
  const g = { ...(prev ?? EMPTY) };
  if (typeof event?.seq === "number") {
    if (event.seq <= g.seq) return prev ?? g;
    g.seq = event.seq;
  }
  const at = Date.parse(event?.ts ?? "");
  const when = Number.isNaN(at) ? null : at;
  const over = (end) => Object.assign(g, { end, endedAt: when, asks: [], step: null, changed: g.edits && changesOf(g.edits).files.length, edits: null });
  switch (event?.kind) {
    case "user":
      return { ...EMPTY, seq: g.seq, since: when, asks: [], edits: [] };
    case "assistant_text":
      if (event.text?.trim()) g.outcome = event.text;
      g.step = null;
      break;
    case "tool_use":
      g.step = { id: event.toolUseId, name: event.name, input: event.input };
      g.steps += 1;
      if (g.edits && EDITS.has(event.name)) g.edits = [...g.edits, event];
      break;
    case "tool_result":
      if (g.step?.id === event.toolUseId) g.step = null;
      if (g.edits?.some((e) => e.toolUseId === event.toolUseId)) g.edits = [...g.edits, event];
      break;
    case "approval_request":
      g.asks = [...g.asks.filter((a) => a.approvalId !== event.approvalId), { approvalId: event.approvalId, toolName: event.toolName, input: event.input, ...(event.reason ? { reason: event.reason } : {}) }];
      break;
    case "approval_resolved":
      g.asks = g.asks.filter((a) => a.approvalId !== event.approvalId);
      // Stopping a turn denies what it asks first, so only an Allow is surely somebody's answer.
      if (event.decision === "allow") g.allowed = [...g.allowed, event.approvalId];
      break;
    case "result":
      if (!g.outcome && event.text?.trim()) g.outcome = event.text;
      if (!event.ok) g.error = event.text ?? "";
      return over(event.ok ? "done" : "failed");
    case "error":
      g.error = event.message ?? "";
      return over("failed");
    case "stopped":
      return over("stopped");
  }
  return g;
}

/** The glance of a session's events, oldest first; a session's newest ones are enough for its row. */
export function glanceOf(events, prev = null) {
  let g = prev;
  for (const event of events) g = glance(g, event);
  return g;
}

// ---------- the line under the title ----------

/**
 * Inline markdown as plain words: the marks of emphasis and code go, and only those. A name keeps its
 * own underscores (__init__.py, snake_case), and code is kept as it is.
 */
function unmarked(text) {
  return text.replace(/`([^`]*)`|(\*\*|~~)(?=\S)(.+?)(?<=\S)\2|(?<!\w)__(?=\S)((?:(?!__).)+)(?<=\S)__(?!\w|[./-]\w)|(?<![\w*])\*(?=\S)([^*]+)(?<=\S)\*(?![\w*])|(?<![\w_])_(?=[^\s_])([^_]+)(?<=\S)_(?![\w_]|[./-]\w)/g, (_, code, __, strong, bold, star, line) => code ?? unmarked(strong ?? bold ?? star ?? line));
}

/** Markdown's first telling line as plain words: "One calm line per step, and every failure links to its own page." */
export function firstLine(text, max = 140) {
  for (const raw of String(text ?? "").split("\n")) {
    if (/^\s*(?:```|~~~|\|?\s*:?-{3,})/.test(raw)) continue;
    const line = unmarked(raw
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1"))
      .replace(/\s+/g, " ")
      .trim();
    if (line) return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
  }
  return "";
}

/** How long ago inside a sentence: "just now", "11m ago", "on 12 Dec". */
export function agoText(iso, now = Date.now()) {
  const t = relativeTime(iso, now);
  if (!t) return "";
  if (t === "now") return "just now";
  return /^\d+[mhd]$/.test(t) ? `${t} ago` : `on ${t}`;
}

/** How long a turn has run, for a list: whole minutes, so a row changes once a minute. Nothing in the first. */
export function spanText(ms) {
  const minutes = Math.floor((Number.isFinite(ms) ? ms : 0) / 60_000);
  if (minutes < 1) return "";
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const base = (path) => path.split(/[/\\]/).filter(Boolean).pop() ?? path;
/** What git commands a person would name are called while they run. */
const GIT_STEPS = { push: "Pushing", commit: "Committing", pull: "Pulling", fetch: "Fetching", merge: "Merging", rebase: "Rebasing", clone: "Cloning" };

/** What an agent's own words for a step begin with. Any other first word is left as it is. */
export const VERBS = new Set("add analyze apply build capture change check clean clone close collect commit compare compile compute confirm convert copy count create debug delete deploy describe diff display download drop dump edit ensure examine execute explore extract fetch filter find fix format generate get grep inspect install investigate kill launch lint list load locate look make measure merge move open parse plan poll preview print probe profile publish pull push query read rebase record regenerate remove rename render replace reproduce rerun research reset resolve restart restore resume review rewrite run save scan search see send serve set ship show simulate stage start stop summarize switch sync tag take test time trace trim try typecheck uninstall unpack update upgrade upload use validate verify view wait watch write zip".split(" "));
const DOUBLED = /^(?:commit|debug|drop|get|grep|plan|reset|rerun|run|scan|set|ship|stop|tag|trim|zip)$/;
const ing = (verb) => (DOUBLED.test(verb) ? `${verb}${verb.at(-1)}ing` : `${/[^e]e$/.test(verb) ? verb.slice(0, -1) : verb}ing`);

/**
 * An agent's words for a step, as what is being done: "Run the type check" is "Running the type
 * check", like the steps this page names itself. A second verb follows where it is plainly one
 * ("Commit and push"). Words that begin otherwise are left as they are.
 */
export function doing(text) {
  const first = /^[A-Za-z]+(?=\s|$)/.exec(text)?.[0] ?? "";
  if (!VERBS.has(first.toLowerCase())) return text;
  const verb = ing(first.toLowerCase());
  return `${verb[0].toUpperCase()}${verb.slice(1)}${text.slice(first.length)}`.replace(/(,? (?:and|then|and then) )([a-z]+)(?=$| (?:the|a|an|all|its|it|them|to|in|with|for)\b)/g, (whole, and, next) => (VERBS.has(next) ? and + ing(next) : whole));
}

const firstWords = (text, max = 40) => {
  const line = text.replace(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/**
 * The step under way in plain words: "Pushing", "Editing notch.ts", "Reading design.md", "Searching
 * for “seaWord”", "Running the type check", "Acme list deals". From the call only, so it is never a guess at why.
 */
/**
 * What a turn does while it only waits on its background agents and shells (SessionMeta.agents): "Waiting on
 * 2 agents and a shell". The subagents a call runs in the foreground aren't waited on (that call is the step under
 * way): "" when there are only those.
 */
export function agentsText(agents) {
  const waited = (agents ?? []).filter((a) => !a.foreground);
  if (!waited.length) return "";
  const shells = waited.filter((a) => a.type === "shell").length;
  const others = waited.length - shells;
  const say = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
  const parts = [others ? say(others, "an agent", "agents") : "", shells ? say(shells, "a shell", "shells") : ""].filter(Boolean);
  return `Waiting on ${parts.join(" and ")}`;
}

export function stepText(name, input) {
  const fields = typeof input === "object" && input !== null && !Array.isArray(input) ? input : {};
  const str = (key) => (typeof fields[key] === "string" ? fields[key].trim() : "");
  const file = base(str("file_path") || str("notebook_path") || str("path"));
  switch (name) {
    case "Bash": {
      const git = /^git (\w+)(?:\s|$)/.exec(str("command"));
      if (git && Object.hasOwn(GIT_STEPS, git[1])) return GIT_STEPS[git[1]];
      // Claude Code describes its commands itself, as an order: "Run the type check".
      return doing(firstLine(str("description"), 60)) || "Running a command";
    }
    case "Read":
    case "NotebookRead":
      return file ? `Reading ${file}` : "Reading";
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      if (Array.isArray(fields.changes) && fields.changes.length) return fields.changes.length === 1 ? `Editing ${base(String(fields.changes[0]?.path ?? ""))}` : `Editing ${fields.changes.length} files`;
      return file ? `Editing ${file}` : "Editing";
    case "Write":
      return file ? `Writing ${file}` : "Writing";
    case "Grep":
    case "Glob":
      return str("pattern") ? `Searching for “${firstWords(str("pattern"))}”` : "Searching";
    case "LS":
      return file ? `Looking in ${file}` : "Looking around";
    case "WebSearch":
      return "Searching the web";
    case "WebFetch":
      return "Reading a page";
    case "Agent":
    case "Task":
      return doing(firstLine(str("description"), 60)) || "An agent is working";
    case "TaskOutput":
    case "BashOutput":
      return "Checking on a background task";
    case "TaskStop":
    case "KillShell":
      return "Stopping a background task";
    case "SubagentHandback":
      return "Reporting back";
    case "Skill":
      return str("skill") ? `Using the ${str("skill").slice(0, 40)} skill` : "Using a skill";
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
    case "TaskList":
      return "Keeping its list";
    case "ToolSearch":
      return "Finding its tools";
    case "AskUserQuestion":
      return "Asking you";
    default:
      return toolLabelText(name);
  }
}

/** The sea word of a session's turn: one, the same on every page and for the whole turn, "Reading the tides…". */
export function seaWord(session, g = null) {
  const key = `${session?.id ?? ""}${g?.since ?? ""}`;
  let hash = 7;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return `${WORKING_WORDS[hash % WORKING_WORDS.length]}…`;
}

/** A first word that keeps its capital inside a line: a name, or one with a capital in it ("GitHub"). */
const NAME = /^(?:Anthropic|Bash|Claude|Cleat|Codex|Docker|Electron|Git|Google|Linux|Node|Notion|Python|Slack|Windows)\b|^[A-Z][a-z]+[A-Z]/;

/** Why a turn didn't finish, inside a line: one line, its capital and full stop dropped. "" when nothing says. */
export function why(error) {
  const line = firstLine(errorParts(error).plain, 100).replace(/\.$/, "");
  return /^[A-Z][a-z]/.test(line) && !NAME.test(line) ? line[0].toLowerCase() + line.slice(1) : line;
}

/**
 * A turn that didn't finish, the same on every page: `line` is "Didn’t finish: no display"; `more` what
 * the line leaves out of the reason, else ""; `raw` an API error as it came, else "".
 */
export function failure(error) {
  const reason = why(error);
  const { plain, raw } = errorParts(error);
  const same = (text) => text.replace(/\s+/g, " ").trim().replace(/\.$/, "").toLowerCase();
  const [first, ...rest] = plain.split("\n");
  const more = same(first) === same(reason) ? rest.join("\n").trim() : plain;
  return { line: reason ? `${STATES.failed.name}: ${reason}` : STATES.failed.name, more, raw };
}

/** "3 files changed"; "" for none, or when it isn't known. */
export function filesText(count) {
  return count ? `${count} ${count === 1 ? "file" : "files"} changed` : "";
}

/**
 * The line under a session's title: { text, tone } with tone "sand" for what needs the person and ""
 * else. A finished session says what came of it until it is seen, then how many files it changed.
 * `text` is "" when there is nothing worth a line: one that changed none, or it isn't known.
 * `cwd` is the session's own, for askText.
 */
export function stateLine(session, { glance: g = null, unseen = false, now = Date.now() } = {}) {
  const plain = (text) => ({ text, tone: "" });
  switch (stateOf(session, g)) {
    case "needs": {
      const ask = g?.asks[0];
      return { text: ask ? askText(ask.toolName, ask.input, { cwd: session.cwd }).short : "Waiting for you", tone: "sand" };
    }
    case "running": {
      if (session.terminalTurn === true && !g?.step) return plain("Working in the terminal");
      const what = g?.step ? stepText(g.step.name, g.step.input) : agentsText(session.agents) || seaWord(session, g);
      const time = g?.since ? spanText(now - g.since) : "";
      return plain(time ? `${what} · ${time}` : what);
    }
    case "failed":
      return plain(failure(g?.error).line);
    case "stopped":
      return plain(`You stopped it ${agoText(new Date(g.endedAt ?? session.updatedAt).toISOString(), now)}`);
    default:
      // A line in a list, not a sentence: its full stop goes.
      return plain((unseen && firstLine(g?.outcome).replace(/(?<!\.)\.$/, "")) || filesText(g?.changed));
  }
}

const AGENT_NAMES = { claude: "Claude Code", codex: "Codex" };

/**
 * The meta line under a sheet's title: { parts, ledge }: "cleat", "Claude Code", "tied up 11m ago".
 * The page puts " · " between them, and the small still Ledge before the last one when `ledge`.
 */
export function metaParts(session, { glance: g = null, now = Date.now() } = {}) {
  const state = stateOf(session, g);
  const ago = agoText(state === "stopped" && g?.endedAt ? new Date(g.endedAt).toISOString() : session.updatedAt, now);
  const parts = [session.workspace, AGENT_NAMES[session.agent ?? "claude"] ?? session.agent].filter(Boolean);
  if (state === "running") {
    parts.push(session.terminalTurn === true ? "working in the terminal" : STATES.running.says);
    const time = g?.since ? spanText(now - g.since) : "";
    if (time) parts.push(time);
  } else if (state === "needs") parts.push(STATES.needs.says);
  else if (state === "stopped") parts.push(`you stopped it ${ago}`);
  else parts.push(`${STATES[state].says} ${ago}`.trim());
  return { parts, ledge: state === "tied" };
}

/** The answer field's words: "Tell Claude something", and during a turn (`after`) "Tell Claude something for after this". */
export function tellText(session, { after = false } = {}) {
  return `Tell ${session?.agent === "codex" ? "Codex" : "Claude"} something${after ? " for after this" : ""}`;
}

// ---------- the order and the groups ----------

const RANK = { needs: 0, running: 1 };
/** Running ones by when they started, so two at work don't keep changing places; the rest by activity. */
function inOrder(sessions) {
  const all = byActivity(sessions);
  const rank = (s) => RANK[stateOf(s)] ?? 2;
  const running = all.filter((s) => rank(s) === 1).sort((a, b) => ((a.createdAt ?? "") < (b.createdAt ?? "") ? 1 : -1));
  return [...all.filter((s) => rank(s) === 0), ...running, ...all.filter((s) => rank(s) === 2)];
}

export const GROUPS = { needs: "Needs you", pinned: "Pinned", today: "Today", yesterday: "Yesterday", earlier: "Earlier" };

/** Where a session sits in the list: needs you, pinned, or the day it was last active (the person's own days). */
export function groupOf(session, now = Date.now()) {
  if (stateOf(session) === "needs") return "needs";
  if (session.pinned === true) return "pinned";
  if (stateOf(session) === "running") return "today";
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const at = Date.parse(session.updatedAt);
  if (!(at < day.getTime())) return "today";
  day.setDate(day.getDate() - 1);
  return at >= day.getTime() ? "yesterday" : "earlier";
}

/** The list in its groups: [{ key, name, sessions }], empty ones left out, each in inOrder's order. */
export function groupSessions(sessions, now = Date.now()) {
  const groups = new Map(Object.keys(GROUPS).map((key) => [key, []]));
  for (const s of inOrder(sessions)) groups.get(groupOf(s, now)).push(s);
  return [...groups].filter(([, list]) => list.length).map(([key, list]) => ({ key, name: GROUPS[key], sessions: list }));
}

// ---------- afloat: what the person is shown before they ask for more (D0100) ----------

/** The groups of what is afloat, in their order. "Open" is a page's own: the one it shows, when that has sunk. */
export const AFLOAT = { needs: "Needs you", running: "At work", news: "New", open: "Open", pinned: "Pinned" };

/** Whether a session that ended, well or not, did so after the person last looked at it. One from the terminal was seen there, until it is opened here. */
export function isNews(session, seen) {
  if (session?.status !== "idle" && session?.status !== "error") return false;
  const at = seen?.seq?.[session.id];
  if (typeof at === "number") return session.lastSeq > at;
  return session.source !== "terminal" && session.updatedAt > (seen?.since ?? "");
}

/**
 * The sessions as an inbox: { groups, sunk }. Afloat are those that need the person, are at work, or
 * ended and weren't looked at yet, and the pinned ones: `groups`, [{ key, name, sessions }]. All the
 * others have sunk: they are there when asked for, and are otherwise one line.
 * `up`: the ids that were afloat since the page was opened. They stay until it is opened again, so
 * nothing sinks while it is read; this adds to it.
 */
export function inbox(sessions, { seen, up = new Set() }) {
  const groups = new Map(Object.keys(AFLOAT).map((key) => [key, []]));
  const sunk = [];
  for (const s of inOrder(sessions)) {
    const state = stateOf(s);
    const now = state === "needs" ? "needs" : state === "running" ? "running" : isNews(s, seen) ? "news" : null;
    if (now) up.add(s.id);
    const key = now === "needs" ? "needs" : s.pinned === true ? "pinned" : (now ?? (up.has(s.id) ? "news" : null));
    if (key) groups.get(key).push(s);
    else sunk.push(s);
  }
  return { groups: [...groups].filter(([, list]) => list.length).map(([key, list]) => ({ key, name: AFLOAT[key], sessions: list })), sunk };
}

/**
 * How much of what has sunk is listed: { shown, under }. `depth` is how often it was asked for: 0 none,
 * 1 today's, 2 all. On a day with none yet, the last day that has some stands in for today.
 * `sunk` is inbox's, the newest first.
 */
export function surface(sunk, depth, now = Date.now()) {
  if (depth <= 0 || sunk.length === 0) return { shown: [], under: sunk };
  if (depth >= 2) return { shown: sunk, under: [] };
  const day = new Date(Math.min(now, Date.parse(sunk[0].updatedAt)));
  day.setHours(0, 0, 0, 0);
  const shown = sunk.filter((s) => !(Date.parse(s.updatedAt) < day.getTime()));
  return { shown, under: sunk.filter((s) => !shown.includes(s)) };
}

/** The one line that stands for what has sunk; `older`: for what is left of it under the ones listed. */
export const sunkText = (count, older = false) => `${count} ${older ? "older" : "earlier"} ${count === 1 ? "session" : "sessions"}`;

/** What calm water says: { title, line }. The line is what goes on without the person, "" when nothing does. */
export function calmText(sessions, seen) {
  const all = [...sessions].filter((s) => s.archived !== true);
  const count = (test) => all.filter(test).length;
  const needs = count((s) => s.status === "waiting_approval");
  const running = count((s) => s.status === "running");
  const news = count((s) => isNews(s, seen));
  return {
    title: needs === 0 ? "Nothing needs you" : needs === 1 ? "One session needs you" : `${needs} sessions need you`,
    line: [running ? `${running} at work` : "", news ? `${news} new` : ""].filter(Boolean).join(" · "),
  };
}

// ---------- seen: a finished session keeps its dot until the person has looked ----------

/** Where every page keeps what was seen (localStorage): { since, seq: { id: lastSeq } }. Another page's change comes as a `storage` event. */
export const SEEN_KEY = "cleat.seen";
const SEEN_MAX = 400;

/** What was seen so far. The first time there is nothing: everything finished before now counts as seen. */
export function readSeen(storage, now = Date.now()) {
  try {
    const kept = JSON.parse(storage?.getItem(SEEN_KEY) ?? "null");
    if (typeof kept?.since === "string" && kept.seq && typeof kept.seq === "object") return { since: kept.since, seq: { ...kept.seq } };
    const first = { since: new Date(now).toISOString(), seq: {} };
    storage?.setItem(SEEN_KEY, JSON.stringify(first));
    return first;
  } catch {
    return { since: new Date(now).toISOString(), seq: {} };
  }
}

/** The person is looking at this session now (its sheet is shown and the page has the focus). Returns what is seen after. */
export function markSeen(storage, session, now = Date.now()) {
  const seen = readSeen(storage, now);
  if (!session?.id || seen.seq[session.id] === session.lastSeq) return seen;
  delete seen.seq[session.id];
  seen.seq = Object.fromEntries([...Object.entries(seen.seq), [session.id, session.lastSeq]].slice(-SEEN_MAX));
  try {
    storage?.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // Not remembered: the dot comes back when the page is loaded again.
  }
  return seen;
}

/** Whether a finished session is news: it ended after the person last looked at it. One from the terminal was seen there, until it is opened here. */
export function isUnseen(session, seen) {
  return stateOf(session) === "tied" && isNews(session, seen);
}
