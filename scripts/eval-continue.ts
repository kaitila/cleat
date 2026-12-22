// Replays every task sent through Cleat against the sessions there were at the time, in every
// workspace, and counts what the pop-up's guess (src/web/continue.js) would have offered (D0132,
// D0133). It reads this machine's own sessions and events (the data folder, through config.ts), so it
// is run by a person, never in CI. The pictures in the tasks are read once by the small model, as the
// runner reads them (pictures.ts), and kept in a file beside the data folder's own: --read reads the
// ones not read yet (a Haiku call each, on this machine's Claude Code login).
//
//   bun scripts/eval-continue.ts [--read] [--pill own|other|last] [--rows]
//
// --pill: where the pop-up's pill is for each task: on its own session's workspace, on another, or
// (the default) on the workspace of the task sent before it, as the pop-up keeps the last pick.
// --rows: every task that was offered something, or should have been.
// A reply counts as right when its own session is offered. A new task counts as false when anything is.
// Many replies were typed in the dock, where no guess is needed, so "none" is high by nature: compare
// runs with each other, not with zero.
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { dataDirOf } from "../src/runner/config";
import { Pictures } from "../src/runner/pictures";
import { claudePluginAgent } from "../src/runner/plugin-agent";
import { seenOf } from "../src/web/around.js";
import { sessionFor } from "../src/web/continue.js";

const { values } = parseArgs({ options: { read: { type: "boolean" }, pill: { type: "string", default: "last" }, rows: { type: "boolean" } } });
if (process.env.CI) {
  console.log("Reads this machine's own sessions: not run in CI.");
  process.exit(0);
}
const data = dataDirOf();
type Event = { kind: string; ts: string; seq?: number; text?: string; images?: string[]; imagePath?: string };
type Meta = { id: string; workspace: string; title?: string; source?: string; archived?: boolean };
const metas: Meta[] = JSON.parse(readFileSync(join(data, "sessions.json"), "utf8"));
const byId = new Map(metas.map((m) => [m.id, m]));
const events = new Map<string, Event[]>();
for (const f of readdirSync(join(data, "events"))) {
  events.set(f.replace(/\.jsonl$/, ""), readFileSync(join(data, "events", f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
}
const picturesOf = (e: Event) => [...(e.images ?? []), ...(e.imagePath ? [e.imagePath] : [])];

// What each picture shows, read once.
const readFile = join(data, "eval-pictures.json");
const abouts: Record<string, string> = existsSync(readFile) ? JSON.parse(readFileSync(readFile, "utf8")) : {};
if (values.read) {
  const agent = claudePluginAgent();
  for (const path of new Set([...events.values()].flat().filter((e) => e.kind === "user").flatMap(picturesOf))) {
    if (abouts[path] !== undefined || !existsSync(path)) continue;
    abouts[path] = await new Pictures(mkdtempSync(join(tmpdir(), "cleat-eval-")), agent).read(path);
    writeFileSync(readFile, JSON.stringify(abouts, null, 1));
    console.log(`read ${path}`);
  }
}

const sent = [...events]
  .flatMap(([id, list]) => {
    const meta = byId.get(id);
    if (!meta || meta.source !== "cleat") return [];
    return list.flatMap((e, i) => (e.kind === "user" ? [{ id, meta, e, isNew: !list.slice(0, i).some((x) => x.kind === "user") }] : []));
  })
  .sort((a, b) => (a.e.ts < b.e.ts ? -1 : 1));
const workspaces = [...new Set(metas.map((m) => m.workspace))];
const tally: Record<string, number> = {};
const bump = (key: string) => (tally[key] = (tally[key] ?? 0) + 1);
let last: string | null = null;
for (const { id, meta, e, isNew } of sent) {
  const at = Date.parse(e.ts);
  const workspace = values.pill === "own" ? meta.workspace : values.pill === "other" ? workspaces.find((w) => w !== meta.workspace) ?? meta.workspace : last ?? meta.workspace;
  last = meta.workspace;
  const outcome = new Map<string, string>();
  const sessions = metas
    .filter((m) => !m.archived)
    .flatMap((m) => {
      const before = (events.get(m.id) ?? []).filter((x) => Date.parse(x.ts) < at);
      if (before.length === 0) return [];
      outcome.set(m.id, before.findLast((x) => x.kind === "assistant_text")?.text ?? "");
      return [{ ...m, status: "idle", updatedAt: before.at(-1)!.ts, lastSeq: before.at(-1)!.seq }];
    });
  const pictures = picturesOf(e).flatMap((p) => (abouts[p] !== undefined ? [abouts[p]] : []));
  const got = sessionFor(e.text ?? "", sessions as unknown as Parameters<typeof sessionFor>[1], { workspace, outcome: (sid: string) => outcome.get(sid) ?? "", now: at, seen: seenOf([], pictures) });
  const verdict = isNew ? (got ? "false" : "quiet") : got?.id === id ? "right" : got ? "wrong" : "none";
  bump(`${isNew ? "new" : "reply"} ${verdict}`);
  if (pictures.length > 0) bump(`${isNew ? "new" : "reply"} with a picture ${verdict}`);
  if (values.rows && verdict !== "quiet") {
    console.log(`${verdict.padEnd(5)} ${isNew ? "new task" : `want ${meta.title}`} | got ${got ? `${got.title} (${got.workspace})` : "-"} | ${(e.text ?? "").slice(0, 70).replace(/\s+/g, " ")}`);
  }
}
for (const [key, n] of Object.entries(tally).sort()) console.log(`${key}: ${n}`);
