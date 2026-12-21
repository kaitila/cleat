// Smoke check of background work with real Claude Code (D0122): needs this machine's Claude Code login, so it
// is not part of the test suite or CI. Run it with `bun scripts/smoke-tasks.ts`.
//
// It starts the runner in this process on a free port, with a temp config, a temp data folder and
// throwaway workspaces, and runs three sessions at once:
// - shell: a background command that finishes after the agent has said its piece. The turn stays open while
//   it runs (the session lists it), says it finished (task_ended completed), and the agent reports its output.
// - agent: a background subagent. The session lists it while it works, says it came back, and the agent reports.
// - stop: a background command that would run for minutes; Stop while it runs. The turn ends `stopped`, and the
//   command is said to be cut off (task_ended cut_off) rather than going quietly.
// Every session must end with no agents listed. It exits 0 when all three pass; after 240 seconds it exits 1.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage, SessionEvent, SessionMeta, SessionResponse } from "../src/shared/protocol";
import { loadConfig } from "../src/runner/config";
import { startServer } from "../src/runner/server";

const TIMEOUT_MS = 240_000;
const PROMPTS = {
  shell: "Run `sleep 12 && echo smoke-shell-output` with Bash in the background (run_in_background: true). Reply 'started' and end your turn without waiting; when it finishes, say what it printed.",
  agent: "Start one background general-purpose subagent with the Agent tool (run_in_background: true) whose task is: 'Reply with exactly the word kittiwake.' Reply 'started' and end your turn; when it reports, say the word it gave.",
  stop: "Run `sleep 600` with Bash in the background (run_in_background: true). Reply 'started' and end your turn without waiting for it.",
} as const;
type Name = keyof typeof PROMPTS;

const dir = mkdtempSync(join(tmpdir(), "cleat-smoke-tasks-"));
const names = Object.keys(PROMPTS) as Name[];
for (const n of names) mkdirSync(join(dir, n));
const configFile = join(dir, "config.json");
writeFileSync(configFile, JSON.stringify({ workspaces: names.map((n) => ({ name: n, path: join(dir, n) })) }));
const runner = startServer(loadConfig({ CLEAT_CONFIG: configFile, CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0" }));
console.log(`runner on ${runner.url}`);

let ws: WebSocket | undefined;
let finished = false;
const events = new Map<string, SessionEvent[]>();
const latest = new Map<string, SessionMeta>();
/** The most agents each session listed at once. */
const listed = new Map<string, number>();
const watchers = new Set<() => void>();

async function finish(code: number, why: string): Promise<never> {
  finished = true;
  clearTimeout(timer);
  console.log(`${code === 0 ? "PASS" : "FAIL"}: ${why}`);
  ws?.close();
  await runner.stop().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}
const timer = setTimeout(() => void finish(1, `not finished after ${TIMEOUT_MS / 1000} seconds`), TIMEOUT_MS);

const post = (path: string, body: unknown) => fetch(runner.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const w = () => {
      if (!check()) return;
      watchers.delete(w);
      resolve();
    };
    watchers.add(w);
    w();
  });
}

const ended = (id: string) => ["idle", "error"].includes(latest.get(id)?.status ?? "") && (latest.get(id)?.lastSeq ?? 0) > 1;
const tasksEnded = (id: string) => (events.get(id) ?? []).filter((e): e is Extract<SessionEvent, { kind: "task_ended" }> => e.kind === "task_ended");
const said = (id: string) => (events.get(id) ?? []).flatMap((e) => (e.kind === "assistant_text" ? [e.text] : [])).join("\n");

async function start(name: Name): Promise<string> {
  const r = await post("/api/sessions", { workspace: name, prompt: PROMPTS[name] });
  if (r.status !== 201) await finish(1, `${name}: POST /api/sessions answered ${r.status}: ${await r.text()}`);
  const { id } = ((await r.json()) as SessionResponse).session;
  console.log(`${name}: session ${id}`);
  return id;
}

async function main(): Promise<void> {
  ws = new WebSocket(`ws://127.0.0.1:${runner.port}/ws`);
  ws.onmessage = (e) => {
    if (finished) return;
    const m = JSON.parse(String(e.data)) as ServerMessage;
    if (m.type === "event") {
      const list = events.get(m.sessionId) ?? [];
      list.push(m.event);
      events.set(m.sessionId, list);
      if (m.event.kind === "task_ended" || m.event.kind === "result" || m.event.kind === "stopped" || m.event.kind === "error") console.log(`${m.sessionId.slice(0, 8)} ${JSON.stringify(m.event)}`);
    } else if (m.type === "session") {
      latest.set(m.session.id, m.session);
      listed.set(m.session.id, Math.max(listed.get(m.session.id) ?? 0, m.session.agents?.length ?? 0));
      if (m.session.agents?.length) console.log(`${m.session.id.slice(0, 8)} at work: ${m.session.agents.map((a) => `${a.type ?? "?"}:${a.description}${a.lastTool ? ` (${a.lastTool})` : ""}${a.foreground ? " [foreground]" : ""}`).join(", ")}`);
    }
    for (const w of [...watchers]) w();
  };
  await new Promise<void>((resolve) => (ws!.onopen = () => resolve()));

  const ids = { shell: await start("shell"), agent: await start("agent"), stop: await start("stop") };

  const shell = until(() => ended(ids.shell)).then(() => {
    const id = ids.shell;
    if (latest.get(id)?.status !== "idle") return `ended ${latest.get(id)?.status}`;
    if (!tasksEnded(id).some((t) => t.type === "shell" && t.status === "completed")) return "no task_ended completed for the shell";
    if (!said(id).includes("smoke-shell-output")) return `the agent never reported the output: ${JSON.stringify(said(id))}`;
    return null;
  });
  const agent = until(() => ended(ids.agent)).then(() => {
    const id = ids.agent;
    if (latest.get(id)?.status !== "idle") return `ended ${latest.get(id)?.status}`;
    if (!(listed.get(id)! > 0)) return "the agent was never listed";
    if (!tasksEnded(id).some((t) => t.type !== "shell" && t.status === "completed")) return "no task_ended completed for the agent";
    if (!said(id).toLowerCase().includes("kittiwake")) return `the agent's word was never reported: ${JSON.stringify(said(id))}`;
    return null;
  });
  const stop = until(() => (latest.get(ids.stop)?.agents ?? []).some((a) => a.type === "shell") && said(ids.stop) !== "").then(async () => {
    const id = ids.stop;
    const r = await post(`/api/sessions/${id}/stop`, {});
    if (r.status !== 200) return `stop answered ${r.status}`;
    await until(() => ended(id));
    if (!(events.get(id) ?? []).some((e) => e.kind === "stopped")) return "no stopped event";
    if (!tasksEnded(id).some((t) => t.type === "shell" && t.status === "cut_off")) return "the shell wasn't said to be cut off";
    return null;
  });

  const results = { shell: await shell, agent: await agent, stop: await stop };
  for (const n of names) if (latest.get(ids[n])?.agents?.length) results[n] ??= "agents still listed after the turn ended";
  const failed = names.filter((n) => results[n]);
  if (failed.length) return void finish(1, failed.map((n) => `${n}: ${results[n]}`).join("; "));
  return void finish(0, "a background shell and agent each kept the turn open, said they ended and were reported; a stopped shell was said to be cut off");
}

main().catch((e) => void finish(1, `the script threw: ${(e as Error).stack ?? e}`));
