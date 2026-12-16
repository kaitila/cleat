// The welcome page's pure logic (D0079): the folder list (workspaces and suggestions, in a steady
// order), a workspace added or taken away by its folder, names as `cleat setup` gives them, and paths
// written with ~. No DOM here, so test/web/welcome.test.ts runs it in bun.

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
  if (status.loggedIn) return { done: true, name, detail: `Signed in${status.version ? ` · ${status.version}` : ""}`, action: false };
  return { done: false, name, detail: "Sessions run on it: sign in to start.", action: true };
}
