// The first run's pure logic (D0079, in the island since D0085, going on from the terminal since D0093):
// which steps are still to answer and where one that was left goes on, the dots, the sign-in rows' words,
// which accounts the plugins use, the folder list (workspaces and suggestions, in a steady order), what
// still stops a first task, names as `cleat setup` gives them, and paths written with ~. No DOM here, so
// test/web/welcome.test.ts runs it in bun.
import { loginOver, loginView } from "./login-dialog.js";
import { ownLogins } from "./settings-accounts.js";

/** A folder's last part: "/home/me/code/app" is "app"; "/" is "home". */
function baseName(path) {
  const parts = String(path).split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "home";
}

/** The name a folder gets: its own name, with -2, -3 when that is taken (as `cleat setup` names it). */
export function nameFor(path, taken) {
  const used = new Set(taken);
  const base = baseName(path);
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

/** A path with the home folder written ~. */
export function tilde(path, home) {
  if (!home) return path;
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** A path as typed: ~ for home, no trailing slash. "" when there is nothing. */
export function typedPath(text, home) {
  let path = String(text ?? "").trim();
  if (path === "") return "";
  if (home && (path === "~" || path.startsWith("~/"))) path = home + path.slice(1);
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** The workspaces with one for this folder at the end (named after it), unless one has it already. */
export function withFolder(workspaces, path) {
  if (workspaces.some((w) => w.path === path)) return workspaces;
  return [...workspaces, { name: nameFor(path, workspaces.map((w) => w.name)), path }];
}

/** The workspaces without the one for this folder. */
export function withoutFolder(workspaces, path) {
  return workspaces.filter((w) => w.path !== path);
}

/**
 * The rows of the folder list: every folder the page has shown (`known`, in the order it first showed
 * them), then any workspace not among them. Each says whether it is a workspace (on), its name if so,
 * and how it is written. A row never moves when it is switched on or off.
 */
export function folderRows(known, workspaces, home) {
  const paths = [...known];
  for (const w of workspaces) if (!paths.includes(w.path)) paths.push(w.path);
  return paths.map((path) => {
    const w = workspaces.find((x) => x.path === path);
    return { path, label: tilde(path, home), on: Boolean(w), name: w?.name ?? "" };
  });
}

/** The agent's name in words. */
export function agentName(agent) {
  return agent === "codex" ? "Codex" : "Claude Code";
}

/**
 * Whether an agent can run tasks, from GET /api/agents: `state` is "in", "out" (installed, not signed
 * in), "missing" (not installed), "unknown" (the check itself failed, D0073: not the same as signed
 * out) or "asking" (no answer yet); `line` says it in words.
 */
export function agentState(agents, agent) {
  const status = agents?.agents?.find((a) => a.agent === agent) ?? null;
  const name = agentName(agent);
  if (!status) return { state: "asking", name, line: "Checking…" };
  if (!status.installed) return { state: "missing", name, line: `Not installed. ${status.fix ?? ""}`.trim() };
  if (status.loggedIn) return { state: "in", name, line: `Signed in${status.plan ? ` · ${status.plan}` : ""}` };
  if (status.login === "unknown") return { state: "unknown", name, line: `Couldn’t check the sign-in${status.reason ? `: ${status.reason}` : ""}` };
  return { state: "out", name, line: "Not signed in" };
}

// ---------- the first run in the island (D0085, D0093) ----------

/**
 * The accounts the plugins that are on use: Google when one of them reads the linked Google accounts
 * (it declares `google` scopes), and each one with a sign-in of its own (ownLogins). Nothing else.
 */
export function accountsFor(plugins) {
  const on = (Array.isArray(plugins) ? plugins : []).filter((p) => p?.enabled && !p.error);
  return { google: on.some((p) => Array.isArray(p.google) && p.google.length > 0), own: ownLogins(plugins) };
}

/**
 * The plugins the Plugins step offers (D0091): each that loaded and has a tab (a view or a search), in
 * the runner's order (built-in first), with its one line (`about`, else nothing) and whether it is on.
 */
export function pluginChoices(plugins) {
  return (Array.isArray(plugins) ? plugins : [])
    .filter((p) => p && !p.error && (p.view || p.search))
    .map((p) => ({ id: p.id, title: p.title, about: typeof p.about === "string" ? p.about : "", on: p.enabled === true }));
}

/** Every step there is, in order. "done" is the last word, and no dot. */
export const FIRST_ORDER = ["signin", "workspaces", "plugins", "task", "done"];

/**
 * The first run's steps: only what isn't answered yet. Sign in unless the agent is signed in (or its
 * check failed: the last step says so, and nobody is asked to sign in again for it); Workspaces unless
 * there is one (`cleat setup` asked); Plugins when there is one to offer, its accounts in the same
 * step; then the first task. `again`: the config isn't new, only the agent is signed out: Sign in alone.
 */
export function firstSteps({ agents = null, agent = "claude", workspaces = [], plugins = [], again = false } = {}) {
  if (again) return ["signin"];
  const { state } = agentState(agents, agent);
  return [
    ...(state === "out" || state === "missing" ? ["signin"] : []),
    ...(workspaces.length ? [] : ["workspaces"]),
    ...(pluginChoices(plugins).length ? ["plugins"] : []),
    "task",
    "done",
  ];
}

/**
 * Where a first run that was left goes on (`kept`: { steps, at } as this browser kept it): on the step
 * it was at, with the steps before it still behind it, so the dots say the same. A sign-in made
 * meanwhile is passed; one that came undone meanwhile comes first. Nothing kept (or not usable): the first step.
 */
export function resumeSteps(steps, kept) {
  const known = Array.isArray(kept?.steps) ? kept.steps.filter((s) => FIRST_ORDER.includes(s)) : [];
  const at = kept?.at;
  if (at === "done" || !known.includes(at) || (at === "plugins" && !steps.includes(at))) return { steps, at: steps[0] };
  const all = FIRST_ORDER.filter((s) => steps.includes(s) || (known.includes(s) && s !== "plugins"));
  const undone = steps.find((s) => !known.includes(s) && s !== "plugins" && FIRST_ORDER.indexOf(s) < FIRST_ORDER.indexOf(at));
  if (undone) return { steps: all, at: undone };
  return { steps: all, at: at === "signin" && !steps.includes(at) ? nextStep(all, at) : at };
}

/** The dots in the island's band: one per step but the last word, the current one wide, the ones behind it lit. None for one step alone. */
export function dotsOf(steps, step) {
  const dotted = steps.filter((s) => s !== "done");
  const at = dotted.indexOf(step);
  if (at === -1 || dotted.length === 1) return [];
  return dotted.map((s, i) => ({ step: s, current: i === at, past: i < at }));
}

/** The step after `step`, or the last one. */
export function nextStep(steps, step) {
  return FIRST_ORDER.slice(FIRST_ORDER.indexOf(step) + 1).find((s) => steps.includes(s)) ?? steps[steps.length - 1];
}

/**
 * One agent's row in Sign in: its name, its one line, its tone, and the button it offers (null for
 * none). `login` is the sign-in started from the row (a LoginState), or null. `chosen`: tasks run on
 * this one; the other one, signed in already, is offered as it is ("Use Codex").
 */
export function signInRow(agents, agent, login = null, chosen = true) {
  const { state, name, line } = agentState(agents, agent);
  const row = (over) => ({ name, line, tone: "muted", button: null, done: false, ...over });
  if (state === "in") return chosen ? row({ tone: "ok", done: true }) : row({ button: `Use ${name}`, action: "use" });
  if (login?.status === "running") return row({ line: loginView(login).status, button: "Cancel", action: "cancel" });
  // Ended well: the agent's status is asked again, and says "Signed in" in a moment.
  if (login?.status === "done") return row({ line: "Checking…" });
  if (loginOver(login)) return row({ line: loginView(login).status, tone: "bad", button: "Try again", action: "start" });
  if (state === "unknown") return row({ button: "Check again", action: "check" });
  if (state === "out") return row({ button: "Sign in", action: "start" });
  return row({ tone: state === "missing" && chosen ? "bad" : "muted" });
}

/** The agents Sign in shows: the config's own first, then the other when it is installed. Only its own when the config isn't new (`again`). */
export function signInAgents(agents, agent, again = false) {
  const other = agent === "codex" ? "claude" : "codex";
  const there = !["missing", "asking"].includes(agentState(agents, other).state);
  return again || !there ? [agent] : [agent, other];
}

/** Sign in's one sentence: what the sign-in is for, and that one is enough when two are offered. */
export function signInLine(shown, again = false) {
  if (again) return `${agentName(shown[0])} is signed out, and tasks can’t run until it’s back.`;
  if (shown.length > 1) return "Cleat runs your tasks on one of these, with your own account. One is enough.";
  return `Cleat runs your tasks on ${agentName(shown[0])}, with your own account.`;
}

/**
 * What an account's row shows under Plugins: linked or connected (`w.ready`, its `done` line), its
 * sign-in while one runs, why one didn't work, else what it is for and its button (`w.idle`, `w.verb`).
 */
export function accountState(login, w) {
  const row = (over) => ({ line: w.idle, tone: "muted", button: null, done: false, ...over });
  if (login?.status === "running") return row({ line: loginView(login).status, button: "Cancel", action: "cancel" });
  if (w.ready) return row({ line: w.done, tone: "ok", done: true });
  if (login?.status === "done") return row({ line: login.result || "Connected", tone: "ok", done: true });
  if (loginOver(login)) return row({ line: loginView(login).status, tone: "bad", button: "Try again", action: "start" });
  return row({ button: w.verb, action: "start" });
}

/**
 * The permission switch, said once where folders are chosen: what tasks may do without the person
 * (D0012). Codex never asks: working alone it edits the folder, otherwise it only reads.
 */
export function modeLine(agent, mode) {
  if (agent === "codex") return mode === "auto" ? "Codex edits files in your folders without asking." : "Codex only reads, and changes nothing.";
  return mode === "auto" ? "It edits files and runs commands by itself, and asks when it isn’t sure." : "Every step that needs permission waits for you.";
}

/**
 * What still stands between the person and the first task, each with the way to it: the agent's sign-in,
 * a folder, the keys (another program has them: `keysTaken`). `stops`: the task can't start without it.
 */
export function taskNeeds(agents, agent, workspaces, keysTaken = false) {
  const { state, name, line } = agentState(agents, agent);
  return [
    ...(state === "out" || state === "missing" ? [{ key: "signin", name: `${name} isn’t signed in`, line: "Tasks run on it.", button: "Sign in", stops: true }] : []),
    ...(state === "unknown" ? [{ key: "check", name, line, button: "Check again", stops: false }] : []),
    ...(workspaces.length ? [] : [{ key: "workspaces", name: "No folder yet", line: "A task works in one.", button: "Choose a folder", stops: true }]),
    ...(keysTaken ? [{ key: "keys", name: "Another program has these keys", line: "Choose others, or use the button here.", button: "Change keys", stops: false }] : []),
  ];
}

/**
 * The last word (D0091): "You're set" when nothing is left, else "Almost set"; and its muted line,
 * which says what was left for later and where it is: the agent's sign-in, a folder, an account a plugin
 * that is on still needs. `google`: the linked Google accounts.
 */
export function doneWords(agents, agent, plugins, google = [], workspaces = [{}]) {
  const later = [];
  const { state, name } = agentState(agents, agent);
  if (state === "out" || state === "missing") later.push(`Tasks need ${name} signed in: Settings\u00a0→\u00a0Accounts.`);
  if (!workspaces.length) later.push("Tasks need a folder: Settings\u00a0→\u00a0Workspaces.");
  const on = (Array.isArray(plugins) ? plugins : []).filter((p) => p?.enabled && !p.error);
  const needGoogle = on.filter((p) => Array.isArray(p.google) && p.google.length > 0 && !(Array.isArray(google) && google.length > 0));
  const needOwn = ownLogins(plugins).filter((p) => p.signedIn === false);
  const waiting = [...new Set([...needGoogle, ...needOwn].map((p) => p.title))];
  if (waiting.length) later.push(`${waiting.join(" and ")} ${waiting.length > 1 ? "wait" : "waits"} for an account: Settings\u00a0→\u00a0Accounts.`);
  return { title: later.length ? "Almost set" : "You’re set", line: later.length ? later.join(" ") : "Cleat waits up here, and your tasks show here.", later: later.length > 0 };
}

/** Why the runner refused a change, as a sentence: home written ~, a capital first, no stop at its end. */
export function refusedWords(error, home) {
  const text = String(error ?? "").split(home && home !== "/" ? `${home}/` : "\0").join("~/").replace(/\.$/, "");
  return text ? text[0].toUpperCase() + text.slice(1) : "That didn’t save";
}
