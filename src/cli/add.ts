// `cleat add [[name=]<folder>]`: one more workspace, from the command line (D0136). The folder defaults
// to the one the command runs in, so `cd ~/code/web && cleat add` is the whole of it. A running runner
// takes it through PUT /api/settings (checked, stored and sent to every open page at once); a stopped one
// finds it in the config file when it starts.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Settings } from "../shared/protocol";
import { configPath, expandHome, loadConfig, type StoredSettings } from "../runner/config";
import { validateSettings, writeSettings } from "../runner/settings";
import { nameFor, parseWorkspaceFlag } from "./setup";

type Env = Record<string, string | undefined>;
/** A workspace as the settings hold it. */
type Workspace = Settings["workspaces"][number];

/** What adding came to: added under a name, there already under a name, or why it can't be. */
export type Added = { added: Workspace; via: "runner" | "config" } | { already: Workspace } | { error: string };

/** The settings with this folder as a workspace: unchanged (`already`) when one has that folder. */
export function withWorkspace(workspaces: Workspace[], entry: { path: string; name?: string }): { workspaces: Workspace[]; added: Workspace } | { already: Workspace } {
  const same = workspaces.find((w) => resolve(expandHome(w.path)) === entry.path);
  if (same) return { already: same };
  const taken = workspaces.map((w) => w.name);
  const name = entry.name && !taken.includes(entry.name) ? entry.name : nameFor(entry.name ?? entry.path, taken);
  const added: Workspace = { name, path: entry.path };
  return { workspaces: [...workspaces, added], added };
}

export interface AddDeps {
  /** The running runner's URL, or null when none answers (src/cli/runner.ts). */
  runnerUrl: () => Promise<string | null>;
  fetch?: typeof fetch;
}

/** Adds the folder (`[name=]<folder>`, default the working folder) as a workspace. */
export async function addWorkspace(word: string | undefined, deps: AddDeps, env: Env = process.env, cwd = process.cwd()): Promise<Added> {
  const parsed = parseWorkspaceFlag(word ?? cwd, cwd);
  if (!parsed.ok) return { error: parsed.error.replace(/^--workspace /, "") };
  const { entry } = parsed;
  const url = await deps.runnerUrl();
  if (url) return viaRunner(url, entry, deps.fetch ?? fetch);
  return viaConfig(entry, env);
}

async function viaRunner(url: string, entry: { path: string; name?: string }, get: typeof fetch): Promise<Added> {
  const at = new URL("/api/settings", url);
  const now = await get(at).then((r) => (r.ok ? (r.json() as Promise<Settings>) : null), () => null);
  if (!now) return { error: `the runner at ${url} did not give its settings` };
  const next = withWorkspace(now.workspaces, entry);
  if ("already" in next) return next;
  const put = await get(at, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...now, workspaces: next.workspaces }) }).catch(() => null);
  if (!put) return { error: `the runner at ${url} did not answer` };
  if (!put.ok) {
    const why = (await put.json().catch(() => null)) as { error?: string } | null;
    return { error: why?.error ?? `the runner refused it (${put.status})` };
  }
  return { added: next.added, via: "runner" };
}

function viaConfig(entry: { path: string; name?: string }, env: Env): Added {
  const path = configPath(env);
  // No config yet: setup writes the first one (and a config written here would make `cleat` skip setup).
  if (!existsSync(path)) return { error: "Cleat isn't set up yet: run cleat setup, which asks for workspaces too" };
  let current: StoredSettings;
  try {
    current = loadConfig(env).settings;
  } catch (e) {
    return { error: `${path} can't be read: ${e instanceof Error ? e.message : String(e)}` };
  }
  const next = withWorkspace(current.workspaces, entry);
  if ("already" in next) return next;
  // The runner's own check (an absolute path to a folder, no name twice), before anything is written.
  const checked = validateSettings({ ...current, workspaces: next.workspaces }, current);
  if ("field" in checked) return { error: checked.error };
  writeSettings(path, checked);
  return { added: next.added, via: "config" };
}
