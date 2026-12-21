// Smoke check with real Claude Code of a turn that outlives its runner (D0126): needs this machine's
// Claude Code login, so it is not part of the test suite or CI. Run it with `bun scripts/smoke-adopt.ts`.
//
// It runs the runner as a process of its own (temp config, temp data folder, a throwaway workspace) and
// starts a session whose turn starts a background shell and waits for it. While the shell works it ends
// the runner with SIGTERM, as `cleat stop` and `cleat restart` do, and starts a new one on the same data
// folder. It exits 0 when the new runner kept the session running (no "Cleat restarted"), stored nothing of
// the turn twice, and the session went idle with the shell's output in its last words. After 240
// seconds it exits 1 and says what it saw.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent, SessionMeta, SessionResponse } from "../src/shared/protocol";

const TIMEOUT_MS = 240_000;
const WORD = "kingfisher";
const PROMPT = `Run \`sleep 40 && echo ${WORD}\` with Bash in the background (run_in_background: true). Then wait for it without running anything else, and when it is done, say what it printed.`;

const dir = mkdtempSync(join(tmpdir(), "cleat-smoke-adopt-"));
const workspace = join(dir, "workspace");
mkdirSync(workspace);
const configFile = join(dir, "config.json");
writeFileSync(configFile, JSON.stringify({ workspaces: [{ name: "smoke", path: workspace }] }));
const port = 20_000 + Math.floor(Math.random() * 20_000);
const url = `http://127.0.0.1:${port}`;
const env: Record<string, string | undefined> = { ...process.env, CLEAT_CONFIG: configFile, CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: String(port) };
delete env.CLEAT_FAKE_AGENT;

let runner: Bun.Subprocess | null = null;
const start = async () => {
  runner = Bun.spawn(["bun", join(import.meta.dir, "../src/runner/main.ts")], { env, stdout: "ignore", stderr: "inherit" });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/api/sessions`).then((r) => r.ok, () => false)) return;
    await Bun.sleep(100);
  }
  throw new Error("the runner didn't answer");
};
const post = (path: string, body: unknown) => fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const session = async (id: string) => (((await (await fetch(`${url}/api/sessions`)).json()) as { sessions: SessionMeta[] }).sessions.find((s) => s.id === id)!);
const events = async (id: string) => ((await (await fetch(`${url}/api/sessions/${id}/events`)).json()) as { events: SessionEvent[] }).events;

async function finish(code: number, why: string): Promise<never> {
  console.log(`${code === 0 ? "PASS" : "FAIL"}: ${why}`);
  runner?.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}
setTimeout(() => void finish(1, `not finished after ${TIMEOUT_MS / 1000} seconds`), TIMEOUT_MS);

async function until<T>(what: string, check: () => Promise<T | undefined>): Promise<T> {
  while (true) {
    const found = await check();
    if (found !== undefined) return found;
    await Bun.sleep(500);
  }
}

await start();
const res = await post("/api/sessions", { workspace: "smoke", prompt: PROMPT });
const { session: started } = (await res.json()) as SessionResponse;
const id = started.id;
console.log(`session ${id}: waiting for the background shell`);
await until("the shell", async () => ((await session(id)).agents?.some((a) => a.type === "shell") ? true : undefined));
const before = await events(id);
console.log(`the shell works; ending the runner (SIGTERM) after ${before.length} events`);
runner!.kill("SIGTERM");
await runner!.exited;
await start();
const adopted = await session(id);
console.log(`the new runner: ${adopted.status}${adopted.agents?.length ? `, ${adopted.agents.length} at work` : ""}`);
if (adopted.status !== "running") await finish(1, `the session is ${adopted.status} after the restart: ${JSON.stringify((await events(id)).at(-1))}`);
const done = await until("the end", async () => {
  const s = await session(id);
  return s.status === "running" ? undefined : s;
});
const all = await events(id);
console.log(all.map((e) => `${e.kind}${e.kind === "tool_use" || e.kind === "tool_result" ? ` ${e.toolUseId}` : ""}${e.kind === "assistant_text" ? `: ${e.text.slice(0, 80)}` : e.kind === "error" ? `: ${e.message}` : ""}`).join("\n"));
if (done.status !== "idle") await finish(1, `the session ended ${done.status}`);
if (all.some((e) => e.kind === "error")) await finish(1, "an error was recorded");
if (all.filter((e) => e.kind === "user").length !== 1) await finish(1, "the prompt was stored twice");
const calls = all.filter((e) => e.kind === "tool_use").map((e) => (e.kind === "tool_use" ? e.toolUseId : ""));
if (new Set(calls).size !== calls.length) await finish(1, "a call was stored twice");
const last = all.findLast((e) => e.kind === "assistant_text");
if (!(last?.kind === "assistant_text" && last.text.toLowerCase().includes(WORD))) await finish(1, `the last words don't have "${WORD}"`);
await finish(0, `the turn outlived its runner and ended with "${WORD}"`);
