// The first run (docs/decisions/D0079, D0085): after the install line, setup is finished in the app.
// A new config leaves a mark in the data folder (`first-run`); the dock's page asks GET /api/welcome once
// it is up and opens its island into the first run when the config is new or the agent isn't logged in.
// Its Done (POST /api/welcome/done) takes the mark away. `cleat setup` in a terminal takes it
// away too: the person answered there.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentKind, AgentsResponse, WelcomeResponse } from "../shared/protocol";

/** The mark's file in the data folder: there while the config is new and the welcome isn't done. */
export const FIRST_RUN_FILE = "first-run";

export function markFirstRun(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, FIRST_RUN_FILE), `${new Date().toISOString()}\n`);
}

export function clearFirstRun(dataDir: string): void {
  rmSync(join(dataDir, FIRST_RUN_FILE), { force: true });
}

export function isFirstRun(dataDir: string): boolean {
  return existsSync(join(dataDir, FIRST_RUN_FILE));
}

// --- Suggested workspaces ---

/** Folders in home never looked into for workspaces: caches, OS folders and dependency trees. */
const SKIP = new Set(["node_modules", "Library", "AppData", "Applications", "snap", "go", "venv", "Downloads", "Music", "Pictures", "Movies", "Videos", "Public"]);
export const MAX_SUGGESTIONS = 12;

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** When a project folder last changed: the newest of the folder, its .git and its CLAUDE.md. Zero when it is not one. */
function projectTime(dir: string): number {
  const marks = [join(dir, ".git"), join(dir, "CLAUDE.md")].filter((p) => existsSync(p));
  return marks.length === 0 ? 0 : Math.max(mtime(dir), ...marks.map(mtime));
}

/**
 * Folders under home, one or two levels down, that hold a git repository or a CLAUDE.md, newest first. A
 * folder that is one is not looked into; hidden folders and the ones in SKIP are skipped. At most `max`.
 */
export function suggestWorkspaces(home: string = homedir(), max = MAX_SUGGESTIONS): string[] {
  const found: { path: string; time: number }[] = [];
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(".") || SKIP.has(name)) continue;
      const path = join(dir, name);
      if (!isDir(path)) continue;
      const time = projectTime(path);
      if (time > 0) found.push({ path, time });
      else if (depth < 2) walk(path, depth + 1);
    }
  };
  walk(home, 1);
  return found
    .sort((a, b) => b.time - a.time || a.path.localeCompare(b.path))
    .slice(0, max)
    .map((f) => f.path);
}

// --- GET /api/welcome ---

/**
 * What GET /api/welcome answers: whether the config is new, whether the default agent is logged in, so
 * whether the dock opens into the first run, and the folders to suggest (those not workspaces already).
 */
export function welcomeOf(firstRun: boolean, agent: AgentKind, agents: AgentsResponse | null, suggested: string[], workspacePaths: string[], home: string = homedir()): WelcomeResponse {
  const status = agents?.agents.find((a) => a.agent === agent);
  // Not asked (an older status source), it is taken as logged in: the window is not opened for nothing.
  const loggedIn = status ? status.installed && status.loggedIn : true;
  // Couldn't be checked (D0073) isn't signed out: nothing is asked of the person for it.
  const out = !loggedIn && status?.login !== "unknown";
  const taken = new Set(workspacePaths.map((p) => resolve(p)));
  return { firstRun, agent, loggedIn, open: firstRun || out, home, suggestions: suggested.filter((p) => !taken.has(resolve(p))) };
}
