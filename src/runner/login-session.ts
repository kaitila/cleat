// The macOS login session a process runs in (D0073): its audit session id, as `id -A` prints it.
// A process and its children keep the session they were started in. A runner that outlives a
// logout stays in the old one, whose keychain is gone: every `security` call there fails with
// errSecParam, so Claude Code and Codex find no login. `cleat start`, which the shell runs at each
// login, compares the runner's session (on /health) with its own and replaces a runner from another.
import { parseLoginSession } from "../../shell/src/os";

/** What `id -A` prints, or null when it can't be run or fails. */
export type IdOutput = () => string | null;

const machineId: IdOutput = () => {
  try {
    const p = Bun.spawnSync(["/usr/bin/id", "-A"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2000 });
    return p.exitCode === 0 ? p.stdout.toString() : null;
  } catch {
    return null;
  }
};

/** The `asid=` line of `id -A`'s output, or null: the shell's own reader, so the two never differ. */
export const parseAsid = parseLoginSession;

/** This process's login session on macOS; null elsewhere, or when `id -A` doesn't say. */
export function loginSession(platform: NodeJS.Platform = process.platform, id: IdOutput = machineId): string | null {
  return platform === "darwin" ? parseAsid(id()) : null;
}

/**
 * Whether a runner that reports `theirs` is from another login session than `ours`. Unknown on
 * either side (another OS, an older runner, `id -A` failed) is never a reason to replace it.
 */
export function otherSession(ours: string | null, theirs: string | null | undefined): boolean {
  return ours !== null && typeof theirs === "string" && theirs !== "" && theirs !== ours;
}
