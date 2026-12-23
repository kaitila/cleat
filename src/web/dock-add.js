// The dock's "+" beside New task (D0136): a workspace added in one click. Its menu lists the project
// folders the first run would suggest (GET /api/welcome's `suggestions`, those not workspaces already),
// then the OS's folder dialog for any other; in a browser, without the dialog, Settings' Workspaces.
import { tilde, withFolder } from "./welcome-model.js";

/** How many suggested folders the menu shows: more is a list to read, not a menu. */
export const MAX_SHOWN = 6;

/**
 * The menu's items: each suggested folder (`folder:<path>`, written with ~), then "Choose folder…"
 * with the dialog, else "Type a path…" (Settings). `suggestions` null: the runner gave none to show.
 */
export function addItems(suggestions, home, { pick = false } = {}) {
  const items = (suggestions ?? []).slice(0, MAX_SHOWN).map((path) => ({ action: `folder:${path}`, label: tilde(path, home) }));
  items.push(pick ? { action: "pick", label: items.length ? "Choose another folder…" : "Choose folder…" } : { action: "settings", label: "Type a path…" });
  return items;
}

/**
 * Adds a folder as a workspace through PUT /api/settings, named after itself (-2 when taken).
 * Answers { added: name }, { already: name } when it is one, or { error } with the runner's words.
 */
export async function addFolder(path, get = fetch) {
  let now;
  try {
    const res = await get("/api/settings");
    if (!res.ok) return { error: `Cleat answered ${res.status}` };
    now = await res.json();
  } catch {
    return { error: "Cleat can't be reached" };
  }
  const workspaces = now.workspaces ?? [];
  const same = workspaces.find((w) => w.path === path);
  if (same) return { already: same.name };
  const next = withFolder(workspaces, path);
  try {
    const res = await get("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...now, workspaces: next }) });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      return { error: typeof body?.error === "string" && body.error ? body.error : `Cleat answered ${res.status}` };
    }
  } catch {
    return { error: "Cleat can't be reached" };
  }
  return { added: next[next.length - 1].name };
}
