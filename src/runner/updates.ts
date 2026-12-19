// New versions of Cleat (D0098). A version is a GitHub release, tagged v<version> after package.json's. The runner asks
// GitHub for the newest one a little after it starts and every few hours, and when Settings' Check for updates is pressed;
// the pages show the answer and ask the person. Nothing is installed until they press Update: then `cleat update --to
// <version>` runs as a process of its own, since its last step (`up`) replaces this runner.
import { closeSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UpdateInfo } from "../shared/protocol";

const APP = join(import.meta.dir, "..", "..");
/** The version this process runs: package.json's when it started, before an update put a newer one there. */
export const VERSION = String((JSON.parse(readFileSync(join(APP, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0");

const RELEASE = "https://api.github.com/repos/kaitila/cleat/releases/latest";
const RELEASE_PAGE = "https://github.com/kaitila/cleat/releases/tag/";
const FIRST_CHECK_MS = 10_000;
const EVERY_MS = 6 * 60 * 60 * 1000;
const ASK_MS = 10_000;
const INSTALL_MS = 15 * 60 * 1000;
export const UPDATE_LOG = "update.log";
/** The exit code of `cleat update` when it installed the code but kept a runner with work under way (cli/runner.ts's KEPT). */
const KEPT = 3;

const PARTS = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** Whether version `a` is newer than `b`. False when either isn't three numbers. */
export function isNewer(a: string, b: string): boolean {
  const x = PARTS.exec(a);
  const y = PARTS.exec(b);
  if (!x || !y) return false;
  for (const i of [1, 2, 3]) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]);
  return false;
}

/** The newest released version, without its v; null when nothing is released yet. Throws when GitHub doesn't say. */
export async function latestRelease(): Promise<string | null> {
  const res = await fetch(RELEASE, { headers: { Accept: "application/vnd.github+json", "User-Agent": "cleat-update" }, signal: AbortSignal.timeout(ASK_MS) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const tag = ((await res.json()) as { tag_name?: unknown }).tag_name;
  if (typeof tag !== "string" || !PARTS.test(tag)) throw new Error("GitHub named no version");
  return tag.replace(/^v/, "");
}

/** Runs `cleat update --to <version>` in a session of its own, its output in `log`. Resolves with its exit code, if this process is still here. */
export async function runUpdate(version: string, log: string): Promise<number> {
  const out = openSync(log, "w");
  try {
    // Not in the app's folder: the update replaces it.
    const p = Bun.spawn([process.execPath, join(APP, "src", "cli.ts"), "update", "--to", version], { cwd: homedir(), env: process.env, stdin: "ignore", stdout: out, stderr: out, detached: true });
    const timer = setTimeout(() => p.kill(), INSTALL_MS);
    const code = await p.exited;
    clearTimeout(timer);
    return code;
  } finally {
    closeSync(out);
  }
}

export interface UpdatesOptions {
  current?: string;
  dataDir: string;
  /** Whether a session is at work, which a restart would cut off. */
  busy: () => boolean;
  changed: (update: UpdateInfo) => void;
  latest?: () => Promise<string | null>;
  install?: (version: string, log: string) => Promise<number>;
}

export class Updates {
  private latest: string | null = null;
  private status: UpdateInfo["status"] = "idle";
  private error: string | null = null;
  private checkedAt: string | null = null;
  private checking: Promise<UpdateInfo> | null = null;
  private timers: Timer[] = [];

  constructor(private readonly o: UpdatesOptions) {}

  /** Checks by itself from now on. */
  start(): void {
    const quietly = () => void this.check(true);
    this.timers = [setTimeout(quietly, FIRST_CHECK_MS), setInterval(quietly, EVERY_MS)];
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  info(): UpdateInfo {
    const current = this.o.current ?? VERSION;
    const available = this.latest !== null && isNewer(this.latest, current);
    return { current, latest: this.latest, available, notesUrl: available ? `${RELEASE_PAGE}v${this.latest}` : null, status: this.status, error: this.error, checkedAt: this.checkedAt };
  }

  private set(change: { status: UpdateInfo["status"]; error?: string | null }): UpdateInfo {
    this.status = change.status;
    if (change.error !== undefined) this.error = change.error;
    const info = this.info();
    this.o.changed(info);
    return info;
  }

  /** Asks GitHub for the newest version. `quiet`: one nobody asked for, whose failure (offline, say) is not shown. */
  check(quiet = false): Promise<UpdateInfo> {
    if (this.status === "installing") return Promise.resolve(this.info());
    this.checking ??= this.ask(quiet).finally(() => (this.checking = null));
    return this.checking;
  }

  private async ask(quiet: boolean): Promise<UpdateInfo> {
    this.set({ status: "checking", ...(quiet ? {} : { error: null }) });
    try {
      this.latest = await (this.o.latest ?? latestRelease)();
      this.checkedAt = new Date().toISOString();
      return this.set({ status: "idle", ...(quiet ? {} : { error: null }) });
    } catch (e) {
      console.error(`checking for a new version failed: ${e instanceof Error ? e.message : String(e)}`);
      return this.set({ status: "idle", ...(quiet ? {} : { error: "Couldn’t reach GitHub. Try again in a moment." }) });
    }
  }

  /** Starts the update to the newest version, or says why not. When it works, this runner is replaced by the new one. */
  install(): UpdateInfo | { error: string } {
    if (this.status === "installing") return this.info();
    const { available, latest } = this.info();
    if (this.status === "checking") return { error: "Still checking. Try again in a moment." };
    if (!available || !latest) return { error: "Cleat is up to date." };
    if (this.o.busy()) return { error: "A task is running. Update when it’s done." };
    const info = this.set({ status: "installing", error: null });
    void this.run(latest);
    return info;
  }

  private async run(version: string): Promise<void> {
    const log = join(this.o.dataDir, UPDATE_LOG);
    let code = 1;
    try {
      code = await (this.o.install ?? runUpdate)(version, log);
    } catch (e) {
      console.error("the update didn't start", e);
    }
    // Still here: the new runner did not take over.
    const error = code === KEPT ? "Downloaded, but a task was running. Press Update again when it’s done." : `The update didn’t finish. In a terminal: cleat update. What happened is in ${log.replace(homedir(), "~")}`;
    this.set({ status: "idle", error });
  }
}
