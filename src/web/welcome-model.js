// The first run's pure logic (D0079, in the island since D0085): its steps and the dots that say where
// the person is, the sign-in row's words, which accounts the plugins use, the folder list (workspaces
// and suggestions, in a steady order), a workspace added or taken away by its folder, names as `cleat
// setup` gives them, and paths written with ~. No DOM here, so test/web/welcome.test.ts runs it in bun.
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
 * The login step for the default agent, from GET /api/agents: done when it is installed and logged in;
 * else what to do, and whether Log in can help (it can't while the agent isn't installed).
 */
export function loginStep(agents, agent) {
  const status = agents?.agents?.find((a) => a.agent === agent) ?? null;
  const name = agentName(agent);
  if (!status) return { done: false, name, detail: "Checking…", action: false };
  if (!status.installed) return { done: false, name, detail: `Not installed. ${status.fix}`.trim(), action: false };
  if (status.loggedIn) return { done: true, name, detail: `Signed in${status.plan ? ` · ${status.plan}` : ""}`, action: false };
  // Not the same as signed out (D0073); signing in may fix it.
  if (status.login === "unknown") return { done: false, name, detail: `Couldn't check the sign-in${status.reason ? `: ${status.reason}` : ""}.`, action: true };
  return { done: false, name, detail: "Sessions run on it.", action: true };
}

// ---------- the first run in the island (D0085) ----------

/**
 * The accounts the plugins that are on use: Google when one of them reads the linked Google accounts
 * (it declares `google` scopes), and each one with a sign-in of its own (ownLogins). Nothing else.
 */
export function accountsFor(plugins) {
  const on = (Array.isArray(plugins) ? plugins : []).filter((p) => p?.enabled && !p.error);
  return { google: on.some((p) => Array.isArray(p.google) && p.google.length > 0), own: ownLogins(plugins) };
}

/** Whether the Accounts step has anything to show. */
export function hasAccounts(plugins) {
  const a = accountsFor(plugins);
  return a.google || a.own.length > 0;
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

/**
 * The first run's steps, in order: Set up, Sign in, Workspaces, Plugins (when there is one to offer,
 * D0091), Accounts (only when a plugin that is on uses one: it comes after the switches, so one Google
 * consent covers every plugin turned on), Shortcut, Done. `again`: the config isn't new, only the agent
 * is signed out: Sign in alone.
 */
export function firstSteps(plugins, again = false) {
  if (again) return ["signin"];
  return ["setup", "signin", "workspaces", ...(pluginChoices(plugins).length ? ["plugins"] : []), ...(hasAccounts(plugins) ? ["accounts"] : []), "shortcut", "done"];
}

/** The steps the dots stand for: all but Set up and Done. */
export function dottedSteps(steps) {
  return steps.filter((s) => s !== "setup" && s !== "done");
}

/** The dots in the island's band: one per dotted step, the current one wide, the ones behind it lit. None on Set up or Done, nor for one step alone. */
export function dotsOf(steps, step) {
  const dotted = dottedSteps(steps);
  const at = dotted.indexOf(step);
  if (at === -1 || steps.length === 1) return [];
  return dotted.map((s, i) => ({ step: s, current: i === at, past: i < at }));
}

/** The step after `step`, or the last one. A step that is gone (Accounts, its plugin turned off) goes on from where it was. */
export function nextStep(steps, step, order = ["setup", "signin", "workspaces", "plugins", "accounts", "shortcut", "done"]) {
  const at = order.indexOf(step);
  return order.slice(at + 1).find((s) => steps.includes(s)) ?? steps[steps.length - 1];
}

/**
 * The Sign in row: the agent's name, its one line, its tone, and the button it offers ("Sign in",
 * "Try again" or none). `login` is the sign-in started from the row (a LoginState), or null. Signed in
 * (`done`), the island goes on by itself.
 */
export function signInRow(agents, agent, login = null) {
  const step = loginStep(agents, agent);
  const running = login?.status === "running";
  if (step.done) return { name: step.name, line: step.detail, tone: "ok", button: null, done: true };
  if (running) {
    const line = login.question ? "" : login.code ? "Sign in on the page that opened, then paste the code it shows." : "Finish in your browser. The sign-in page opened there.";
    return { name: step.name, line, tone: "muted", button: null, done: false };
  }
  // Ended well: the agent's status is asked again, and says "Signed in" in a moment.
  if (login?.status === "done") return { name: step.name, line: "Checking…", tone: "muted", button: null, done: false };
  if (login?.status === "failed") return { name: step.name, line: login.result ? `It didn't work: ${login.result}` : "It didn't work.", tone: "bad", button: "Try again", done: false };
  return { name: step.name, line: step.detail, tone: step.action ? "muted" : agents ? "bad" : "muted", button: step.action ? "Sign in" : null, done: false };
}

/**
 * The Done step's words (D0091): "You're set." when nothing is left, else "Almost set."; and its muted
 * line, which says what was left for later and where it is: the agent's sign-in, an account a plugin
 * that is on still needs, and where plugins are found later. `google`: the linked Google accounts.
 */
export function doneWords(agents, agent, plugins, google = []) {
  const later = [];
  if (!loginStep(agents, agent).done) later.push(`Sign in to ${agentName(agent)} in Settings → Accounts: sessions need it.`);
  const on = (Array.isArray(plugins) ? plugins : []).filter((p) => p?.enabled && !p.error);
  const needGoogle = on.filter((p) => Array.isArray(p.google) && p.google.length > 0 && !(Array.isArray(google) && google.length > 0));
  const needOwn = ownLogins(plugins).filter((p) => p.signedIn === false);
  const waiting = [...needGoogle, ...needOwn].map((p) => p.title);
  if (waiting.length) later.push(`${waiting.join(" and ")} ${waiting.length > 1 ? "wait" : "waits"} for an account: Settings → Accounts.`);
  const line = later.length ? later.join(" ") : "Cleat waits up here. Sessions show in the notch.";
  return { title: later.length ? "Almost set." : "You're set.", line, plugins: "More tabs for the notch: Settings → Plugins.", later: later.length > 0 };
}
