// Smoke check of the slash commands with real Claude Code (D0087): not part of the test suite or CI.
// Run it with `bun scripts/smoke-commands.ts`; it takes a few seconds. No turn runs and nothing is
// spent, unless it is given `--turn`: then it also sends `/context`, a local command, as a session.
//
// It starts the runner in this process on a free port, with a temp config, a temp data folder and a
// throwaway workspace that has a command, a skill and a SessionStart hook of its own. It exits 0 when
// GET /api/commands lists that command and that skill as the project's, Claude Code's own /compact as
// built in, and none of the terminal's own, and the hook has not run. With --turn, the answer to
// `/context` has to be the command's own (it names tokens) and the list still there after it.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandsResponse, EventsResponse, SessionResponse } from "../src/shared/protocol";
import { TERMINAL_COMMANDS } from "../src/runner/agent-claude";
import { loadConfig } from "../src/runner/config";
import { startServer } from "../src/runner/server";

const dir = mkdtempSync(join(tmpdir(), "cleat-smoke-"));
const workspace = join(dir, "workspace");
mkdirSync(join(workspace, ".claude", "commands"), { recursive: true });
mkdirSync(join(workspace, ".claude", "skills", "smoke-tidy"), { recursive: true });
writeFileSync(join(workspace, ".claude", "commands", "smoke-hello.md"), "---\ndescription: Say hello\nargument-hint: <name>\n---\nSay hello to $ARGUMENTS");
writeFileSync(join(workspace, ".claude", "skills", "smoke-tidy", "SKILL.md"), "---\nname: smoke-tidy\ndescription: Tidies up\n---\nTidy up");
writeFileSync(join(workspace, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `touch '${join(dir, "hooked")}'` }] }] } }));
const configFile = join(dir, "config.json");
writeFileSync(configFile, JSON.stringify({ workspaces: [{ name: "smoke", path: workspace }] }));
// Its own environment, so a CLEAT_FAKE_AGENT left in the shell can't turn this into a fake run.
const runner = startServer(loadConfig({ CLEAT_CONFIG: configFile, CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0" }));

let failures = 0;
function check(what: string, ok: boolean, detail: unknown = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}
const list = async () => {
  const res = await fetch(`${runner.url}/api/commands?workspace=smoke&agent=claude`);
  if (!res.ok) throw new Error(`GET /api/commands answered ${res.status}: ${await res.text()}`);
  return ((await res.json()) as CommandsResponse).commands;
};

try {
  let started = Date.now();
  const commands = await list();
  console.log(`${commands.length} commands in ${Date.now() - started} ms`);
  const named = (name: string) => commands.find((c) => c.name === name);
  check("the workspace's command, with its description, hint and source", Bun.deepEquals(named("smoke-hello"), { name: "smoke-hello", description: "Say hello", source: "project", argumentHint: "<name>" }), named("smoke-hello"));
  check("the workspace's skill", named("smoke-tidy")?.source === "project" && named("smoke-tidy")?.description === "Tidies up", named("smoke-tidy"));
  check("Claude Code's own", named("compact")?.source === "builtin", named("compact"));
  check("none of the terminal's own", !commands.some((c) => c.source === "builtin" && TERMINAL_COMMANDS.includes(c.name)));
  check("the workspace's SessionStart hook did not run", !existsSync(join(dir, "hooked")));
  started = Date.now();
  await list();
  check("the second ask is answered from memory", Date.now() - started < 100, Date.now() - started);

  if (process.argv.includes("--turn")) {
    const res = await fetch(`${runner.url}/api/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace: "smoke", prompt: "/context", agent: "claude" }) });
    const { session } = (await res.json()) as SessionResponse;
    let events: EventsResponse["events"] = [];
    for (let i = 0; i < 240 && !events.some((e) => e.kind === "result" || e.kind === "error"); i++) {
      await Bun.sleep(250);
      events = ((await (await fetch(`${runner.url}/api/sessions/${session.id}/events`)).json()) as EventsResponse).events;
    }
    const text = events.flatMap((e) => (e.kind === "assistant_text" ? [e.text] : [])).join("\n");
    check("/context sent as a prompt runs the command", /tokens/i.test(text), events);
    const after = await list();
    check("the turn's own list has the same commands", ["smoke-hello", "smoke-tidy", "compact"].every((name) => after.some((c) => c.name === name)), after.map((c) => c.name));
  }
} catch (e) {
  check("the run finished", false, String(e));
} finally {
  await runner.stop().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `FAIL: ${failures}` : "PASS");
process.exit(failures ? 1 : 0);
