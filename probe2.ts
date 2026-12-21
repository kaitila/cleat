import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { claudeOptions, turnPrompt } from "./src/runner/agent-claude";
const OUT = process.env.OUT!;
const prompts: Record<string,string> = {
  shell: "Run `sleep 12 && echo shell-finished && exit 4` with Bash in the background (run_in_background: true). Then reply 'started' and end your turn without waiting for it.",
  handback: "Start a background general-purpose subagent (run_in_background: true) told: 'Reply with the two words: purple heron.' Then say 'waiting'.",
};
const cwd = mkdtempSync(join(tmpdir(), "cleat-probe-"));
const log = (o: unknown) => appendFileSync(OUT, JSON.stringify(o) + "\n");
const t0 = Date.now(); const ac = new AbortController(); let end = () => {}; const ended = new Promise<void>((r) => (end = r));
const input: any = { prompt: prompts[process.argv[2]!], cwd, permissionMode: "auto", approve: async () => "allow", signal: ac.signal };
const q = query({ prompt: turnPrompt(input.prompt, Promise.resolve(), ended, {}), options: claudeOptions(input, ac, () => {}, false) });
setTimeout(() => { end(); ac.abort(); }, 45_000);
try { for await (const m of q as any) {
  const t = ((Date.now() - t0) / 1000).toFixed(1);
  if (m.type === "stream_event" || m.type === "rate_limit_event") continue;
  if (m.type === "system") { const { uuid, session_id, ...r } = m; if (r.subtype !== "init" && r.subtype !== "commands_changed") log({ t, ...r }); }
  else if (m.type === "user" || m.type === "assistant") log({ t, type: m.type, parent: m.parent_tool_use_id, replay: m.isReplay, uuid: m.uuid, content: m.message.content });
  else log({ t, type: m.type, subtype: m.subtype, result: m.result });
} log({ loopEnded: ((Date.now() - t0) / 1000).toFixed(1) }); } catch (e) { log({ error: String(e) }); }
process.exit(0);
