// `cleat update` and `cleat login` (D0045, D0083).
// update: a git checkout pulls and runs `bun install`; an install made by `bun install -g` (the README's line)
// installs the package again from GitHub, pinned to main's newest commit so bun's cache can't hand back an
// older copy (D0083). It says which commit and build the runner runs and which were installed, then runs
// `up`, in a new process, so the new code restarts a runner whose build is older. `--to <version>` (the app's own
// Update button, D0098) installs that release instead of main's newest commit; a checkout pulls either way.
// login: the agent's own login, run on this terminal: the Agent SDK's Claude Code (`auth login`), or Codex (`login`).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeBinary } from "../runner/agent-claude";
import { codexBinary } from "../runner/agent-codex";
import { buildId } from "../runner/build";
import { buildOf, runnerUrl } from "./runner";

/** Where `bun install -g` gets the app: the repository's default branch on GitHub. */
export const PACKAGE = "github:kaitila/cleat";
/** The repository PACKAGE names, as owner/name. */
const REPO_PATH = PACKAGE.slice("github:".length);
const SHA = /^[0-9a-f]{40}$/;
const RESOLVE_MS = 10_000;

/** The folder the app runs from: a git checkout, or the package bun installed globally. */
export const APP = join(import.meta.dir, "..", "..");

/** The app's package name (package.json's), as `bun remove --global` takes it. */
export function packageName(app = APP): string {
  try {
    return (JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as { name?: string }).name ?? "cleat";
  } catch {
    return "cleat";
  }
}

/**
 * How this copy was installed: a git checkout (it has .git), a package from `bun install -g` (it sits in bun's
 * global node_modules), or neither (a downloaded archive), which `update` does not touch.
 */
export function installKind(app = APP): "git" | "package" | "other" {
  if (existsSync(join(app, ".git"))) return "git";
  return /[\\/]install[\\/]global[\\/]node_modules[\\/]/.test(app) ? "package" : "other";
}

/** A command and the folder it runs in. */
export interface Step {
  cmd: string[];
  cwd: string;
}

/** The package spec pinned to one commit: `github:owner/name#<sha>`. */
export function pinned(sha: string): string {
  return `${PACKAGE}#${sha}`;
}

/**
 * The commands an update runs, in order, ending with `up` from the new code. A package is installed by
 * main's commit (`sha`): given only `github:owner/name`, bun may install the older copy in its cache.
 */
export function updateSteps(kind: "git" | "package", app = APP, bun = process.execPath, sha?: string): Step[] {
  const fetch: Step[] =
    kind === "git"
      ? [
          { cmd: ["git", "-C", app, "pull", "--ff-only"], cwd: app },
          { cmd: [bun, "install"], cwd: app },
        ]
      : [{ cmd: [bun, "add", "--global", sha ? pinned(sha) : PACKAGE], cwd: app }];
  return [...fetch, { cmd: [bun, join(app, "src", "cli.ts"), "up"], cwd: app }];
}

/** The words after `update`: nothing, or `--to <version>`. Null when they are something else. */
export function parseUpdateArgs(words: string[]): { to?: string } | null {
  if (words.length === 0) return {};
  return words.length === 2 && words[0] === "--to" && /^\d+\.\d+\.\d+$/.test(words[1]!) ? { to: words[1]! } : null;
}

/** The newest commit of `ref` (main's, or a release's tag) from GitHub's API, as a 40-character sha. Null when it does not answer with one. */
export async function latestFromApi(ref = "HEAD"): Promise<string | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO_PATH}/commits/${ref}`, {
      headers: { Accept: "application/vnd.github.sha", "User-Agent": "cleat-update" },
      signal: AbortSignal.timeout(RESOLVE_MS),
    });
    const body = (await res.text()).trim();
    return res.ok && SHA.test(body) ? body : null;
  } catch {
    return null;
  }
}

/** The same from `git ls-remote`, when git is on the PATH (an install by bun alone may have none). */
export async function latestFromGit(ref = "HEAD"): Promise<string | null> {
  const git = Bun.which("git");
  if (!git) return null;
  try {
    const p = Bun.spawn([git, "ls-remote", `https://github.com/${REPO_PATH}`, ref], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => p.kill(), RESOLVE_MS);
    const out = await new Response(p.stdout).text();
    const code = await p.exited;
    clearTimeout(timer);
    const sha = out.split(/\s/)[0] ?? "";
    return code === 0 && SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** Main's newest commit, or the one a release (`to`, a version) was tagged at: GitHub's API, else git. Null when neither tells. */
export async function latestCommit(to?: string): Promise<string | null> {
  return to ? ((await latestFromApi(`v${to}`)) ?? (await latestFromGit(`refs/tags/v${to}`))) : ((await latestFromApi()) ?? (await latestFromGit()));
}

/**
 * The commit this copy came from. A package: the one bun's global lockfile (else package.json's pinned spec)
 * records for it. A checkout: `git rev-parse HEAD`. Null when nothing says.
 */
export function currentCommit(kind: "git" | "package", app = APP): string | null {
  if (kind === "git") {
    try {
      const p = Bun.spawnSync(["git", "-C", app, "rev-parse", "HEAD"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      const out = p.stdout.toString().trim();
      return p.exitCode === 0 && SHA.test(out) ? out : null;
    } catch {
      return null;
    }
  }
  const global = join(app, "..", "..");
  const name = packageName(app).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // bun.lock: `"cleat@github:owner/name#abc1234"`; package.json: `"cleat": "github:owner/name#<sha>"`.
  const spec = new RegExp(`"(?:${name}@|${name}"\\s*:\\s*")github:[^"#]+#([0-9a-f]{7,40})"`);
  for (const file of ["bun.lock", "package.json"]) {
    const path = join(global, file);
    if (!existsSync(path)) continue;
    const found = spec.exec(readFileSync(path, "utf8"));
    if (found?.[1]) return found[1];
  }
  return null;
}

/** A commit as people read it: its first seven characters, or "unknown". */
export function short(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "unknown";
}

type Run = (step: Step) => Promise<number>;

/** Runs a step on this terminal and returns its exit code. */
export const runInherit: Run = async ({ cmd, cwd }) => {
  const p = Bun.spawn(cmd, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  return p.exited;
};

/** What update asks of the world, so the tests can stand in for each. */
export interface UpdateDeps {
  run: Run;
  kind: "git" | "package" | "other";
  app: string;
  bun: string;
  /** The release to install, such as 0.3.0; left out, main's newest commit. */
  to?: string;
  /** The commit to install (latestCommit). */
  latest: (to?: string) => Promise<string | null>;
  /** The commit this copy came from, asked before the install and again after it (currentCommit). */
  current: (kind: "git" | "package", app: string) => string | null;
  /** The build id the running runner reports: null when none answers, "" for one from before build ids. */
  runningBuild: () => Promise<string | null>;
  /** The build id of the code in `app` as it is now (buildId). */
  build: (app: string) => string;
}

async function runningBuild(): Promise<string | null> {
  const url = await runnerUrl();
  return url ? buildOf(url) : null;
}

function defaults(): UpdateDeps {
  return {
    run: runInherit,
    kind: installKind(),
    app: APP,
    bun: process.execPath,
    latest: latestCommit,
    current: currentCommit,
    runningBuild,
    build: (app) => buildId(null, app),
  };
}

/**
 * Updates this copy and runs `up` from the new code, until a step fails. Returns the exit code of the last one
 * run. Before `up` it says which commit was installed and which build the runner runs: `up` restarts a runner
 * whose build differs from the new code's (runner.ts's start), so an older runner is restarted on it.
 */
export async function update(log: (line: string) => void = console.log, deps: Partial<UpdateDeps> = {}): Promise<number> {
  const d: UpdateDeps = { ...defaults(), ...deps };
  const { kind, app } = d;
  if (kind === "other") {
    log(`${app} is neither a git checkout nor bun's global package: install it with \`bun install -g ${PACKAGE}\`, or update this copy by hand`);
    return 1;
  }
  const before = d.current(kind, app);
  const running = await d.runningBuild();
  let sha: string | undefined;
  if (kind === "git") {
    log(`updating the git checkout in ${app} (at ${short(before)})`);
  } else {
    const latest = await d.latest(d.to);
    if (!latest) {
      log(
        `could not learn ${d.to ? `the commit of version ${d.to}` : "main's newest commit"} from GitHub (nor with git), so nothing was installed: try again, ` +
          `or run \`bun add --global ${PACKAGE}#<commit>\` with main's commit (without one, bun may install the older copy in its cache)`,
      );
      return 1;
    }
    sha = latest;
    log(`${d.to ? `version ${d.to}` : "main"} is at ${short(sha)}, this copy at ${short(before)}: installing ${pinned(sha)} with bun`);
  }
  const steps = updateSteps(kind, app, d.bun, sha);
  const up = steps.at(-1);
  for (const step of steps) {
    if (step === up) {
      const after = d.current(kind, app) ?? sha ?? null;
      const built = d.build(app);
      log(`installed ${short(after)} (build ${built})`);
      if (running === null) log("no runner answers: up starts one");
      else if (running === built) log(`the runner already runs this build (${built})`);
      else log(`the runner runs build ${running || "from before build ids"}, from ${short(before)}: up restarts it on ${short(after)}`);
    }
    const code = await d.run(step);
    if (code !== 0) {
      log(`\`${step.cmd.join(" ")}\` failed (exit ${code})`);
      return code;
    }
  }
  return 0;
}

export type Agent = "claude" | "codex";

/** The words after `login`: nothing or claude, or codex. Null when they are something else. */
export function parseLoginAgent(words: string[]): Agent | null {
  if (words.length === 0) return "claude";
  if (words.length === 1 && (words[0] === "claude" || words[0] === "codex")) return words[0];
  return null;
}

/** The agent's own login command: the binaries the runner runs, else the one on the PATH. */
export function loginCommand(agent: Agent, claude = claudeBinary(), codex = codexBinary()): string[] {
  return agent === "claude" ? [claude ?? "claude", "auth", "login"] : [codex ?? "codex", "login"];
}

/** Runs the agent's login on this terminal. Returns its exit code. */
export async function agentLogin(agent: Agent, run: Run = runInherit): Promise<number> {
  return run({ cmd: loginCommand(agent), cwd: process.cwd() });
}
