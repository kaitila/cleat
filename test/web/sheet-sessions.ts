// Stored sessions as Claude Code, Codex and a terminal really leave them, for the sheet's browser
// scripts (chat-ui.ts, sheet-ui.ts): every case a turn can end in, with the times they ended. Written
// straight into a runner's data folder before it starts. Nothing here is anyone's real work.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewEvent } from "../../src/runner/agent";
import type { SessionEvent, SessionMeta } from "../../src/shared/protocol";

const MINUTE = 60_000;
export const HOSTILE = '<img src=x onerror="window.__xss=1">';

export interface Seed {
  title: string;
  /** How long ago its newest event happened (ms). */
  ago: number;
  events: NewEvent[];
  meta?: Partial<SessionMeta>;
}

/** Writes the sessions into `dataDir` and returns their ids by title. */
export function seedSessions(dataDir: string, cwd: string, seeds: Seed[], now = Date.now()): Record<string, string> {
  mkdirSync(join(dataDir, "events"), { recursive: true });
  const ids: Record<string, string> = {};
  const metas: SessionMeta[] = seeds.map((s) => {
    const id = crypto.randomUUID();
    ids[s.title] = id;
    const end = now - s.ago;
    // Three seconds between events, the last one at the end.
    const at = (i: number) => new Date(end - (s.events.length - 1 - i) * 3000).toISOString();
    const events = s.events.map((e, i) => ({ seq: i + 1, ts: at(i), ...e }) as SessionEvent);
    writeFileSync(join(dataDir, "events", `${id}.jsonl`), events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : ""));
    return { id, claudeSessionId: `fake-${id}`, workspace: "work", cwd, title: s.title, status: "idle", createdAt: at(0), updatedAt: new Date(end).toISOString(), lastSeq: events.length, source: "cleat", ...s.meta } as SessionMeta;
  });
  writeFileSync(join(dataDir, "sessions.json"), JSON.stringify(metas));
  return ids;
}

let calls = 0;
/** A call and its result. */
export function call(name: string, input: unknown, content = "ok", isError = false): NewEvent[] {
  const toolUseId = `seed-${++calls}`;
  return [
    { kind: "tool_use", toolUseId, name, input },
    { kind: "tool_result", toolUseId, content, isError },
  ];
}
export const user = (text: string): NewEvent => ({ kind: "user", text });
export const says = (text: string): NewEvent => ({ kind: "assistant_text", text });
export const done = (durationMs = 372_000, costUsd = 0.42): NewEvent => ({ kind: "result", ok: true, durationMs, costUsd });

const lines = (n: number, word = "line") => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join("\n");

/** A session of `turns` turns with `steps` calls each: what a week of one conversation comes to. */
export function longSession(turns: number, steps: number): NewEvent[] {
  const events: NewEvent[] = [];
  for (let t = 1; t <= turns; t++) {
    events.push(user(`Part ${t}: go through the next folder and tidy what you find`));
    for (let s = 1; s <= steps; s++) {
      if (s % 7 === 1) events.push(says(`Looking at part ${t}, file ${s}.`));
      events.push(...(s % 3 === 0 ? call("Edit", { file_path: `/nowhere/src/part-${t}/file-${s}.ts`, old_string: lines(6, "old"), new_string: lines(8, "new") }) : s % 3 === 1 ? call("Read", { file_path: `/nowhere/src/part-${t}/file-${s}.ts` }, lines(60, "const value =")) : call("Bash", { command: `bun test test/part-${t}/file-${s}.test.ts`, description: "Run one test" }, lines(20, "pass"))));
    }
    events.push(says(`Part ${t} is tidy. **${steps} steps**, and the tests pass.\n\n- One\n- Two\n\n\`\`\`ts\nconst part = ${t};\n\`\`\``), done());
  }
  return events;
}

/** The deck's own sessions (slides 12 and 13) and the cases a sheet must read well in. */
export function deckSeeds(cwd: string): Seed[] {
  const installer: NewEvent[] = [
    user("Make the installer calm: one line per step, and every failure links to its own page"),
    says("I'll read the installer first."),
    ...call("Read", { file_path: `${cwd}/src/cli/setup.ts` }, lines(80, "export const step =")),
    ...call("Read", { file_path: `${cwd}/src/cli/ui.ts` }, lines(40, "const mark =")),
    ...call("Grep", { pattern: "console\\.log", path: `${cwd}/src/cli` }, "src/cli/setup.ts:14\nsrc/cli/ui.ts:88"),
    says("Every failure prints a paragraph. I'll give each a code and a page."),
    ...call("Write", { file_path: `${cwd}/src/cli/errors.ts`, content: lines(212, "code") }, `File created successfully at: ${cwd}/src/cli/errors.ts`),
    ...call("Write", { file_path: `${cwd}/site/error/index.html`, content: lines(148, "<p>") }, `File created successfully at: ${cwd}/site/error/index.html`),
    ...call("Edit", { file_path: `${cwd}/src/cli/ui.ts`, old_string: lines(40, "old"), new_string: lines(31, "new") }, "The file has been updated."),
    ...call("Bash", { command: "bun run check", description: "Run the type check and the tests" }, "1284 pass\n0 fail"),
    ...call("Bash", { command: "git push -u origin calm-install", description: "Push the branch" }, "branch set up to track"),
    ...call("Bash", { command: 'gh pr create --title "Calm install" --body-file /tmp/body.md', description: "Open the pull request" }, "https://example.com/pull/117"),
    ...call("Bash", { command: "gh pr checks 117 --watch", description: "Wait for the checks" }, "All checks were successful"),
    ...call("Bash", { command: "gh pr merge 117 --merge", description: "Merge it" }, "Merged"),
    ...call("Read", { file_path: `${cwd}/docs/decisions/README.md` }, lines(90, "- D00")),
    ...call("Edit", { file_path: `${cwd}/docs/decisions/README.md`, old_string: "a", new_string: "a" }, "nothing to do", true),
    ...call("Bash", { command: "git status --short" }, ""),
    says("One calm line per step, and every failure links to its own page. [PR #117](https://example.com/pull/117) is merged."),
    done(),
  ];
  return [
    { title: "Installer: calm output", ago: 11 * MINUTE, events: installer },
    { title: "Self-test on the linux layout", ago: 64 * MINUTE, meta: { status: "error" }, events: [user("Run the self-test on the linux layout"), ...call("Bash", { command: "bun src/shell/selftest-run.ts", description: "Run the self-test" }, "Error: no display\n    at open (selftest.ts:12)", true), { kind: "error", message: "No display.\nThe self-test needs a desktop to open its window on." }] },
    { title: "Calendar: week view", ago: 4 * MINUTE, events: [user("Show the week in the calendar plugin"), ...call("Edit", { file_path: `${cwd}/plugins/calendar/plugin.ts`, old_string: "day", new_string: "week\nrow" }), says("A row per day, meetings as plain text."), done(95_000, 0.11)] },
    { title: "Why is the dock slow to open?", ago: 3 * 60 * MINUTE, events: [user("Why is the dock slow to open?"), ...call("Read", { file_path: `${cwd}/src/web/dock.js` }, lines(30)), says("It waits for the plugins' first answer before it draws.\n\nMove the first draw before `loadPlugins()`: the tabs then fill in as they come, and it opens in one frame."), done(31_000, 0.06), user("Do it, and measure before and after"), ...call("Edit", { file_path: `${cwd}/src/web/dock.js`, old_string: "await loadPlugins();\ndraw();", new_string: "draw();\nvoid loadPlugins();" }), ...call("Bash", { command: "bun test/web/dock-ui.ts --only open" }, "before 412 ms, after 18 ms"), says("It opens in 18 ms, down from 412."), done(64_000, 0.09), user("Good. Add a test that holds it there"), ...call("Edit", { file_path: `${cwd}/test/web/dock.test.ts`, old_string: "});", new_string: `${lines(9, "expect")}\n});` }), says("`dock.test.ts` now fails when the first draw waits for a plugin."), done(40_000, 0.05)] },
    { title: "Tidy the release notes", ago: 26 * 60 * MINUTE, events: [user("Tidy the release notes for July"), says("Reading them now."), ...call("Read", { file_path: `${cwd}/CHANGES.md` }, lines(30)), { kind: "stopped" }] },
    { title: "Rename the settings keys", ago: 27 * 60 * MINUTE, events: [user("Rename the settings keys"), says("I'll rename them in one pass."), ...call("Edit", { file_path: `${cwd}/src/settings.ts`, old_string: "a", new_string: "b" }), { kind: "result", ok: true, durationMs: 12_000 }] },
    { title: "Bump the fonts", ago: 5 * 24 * 60 * MINUTE, events: [user("Bump the fonts"), ...call("Bash", { command: "bun scripts/fonts.ts" }, "4 files"), { kind: "result", ok: true, durationMs: 8000 }] },
    { title: "Moved from the terminal", ago: 6 * 24 * 60 * MINUTE, meta: { source: "terminal", claudeSessionId: "term-1" }, events: [user("what changed in this folder since friday"), ...call("Bash", { command: "git log --since=friday --oneline" }, "62055fd Merge\n7483a45 Slides"), says("Two merges: the landing page and the brand page."), user("thanks, and who wrote them"), says("Both are from the same author.")] },
    { title: "Port the parser", ago: 8 * 24 * 60 * MINUTE, meta: { agent: "codex" }, events: [user("Port the parser to TypeScript"), ...call("Bash", { command: "bash -lc 'ls src'" }, "parser.py"), ...call("Edit", { changes: [{ path: "src/parser.ts", kind: "add" }, { path: "src/parser.py", kind: "delete" }] }, "completed"), says("The parser is TypeScript now, and the Python file is gone."), { kind: "result", ok: true, durationMs: 81_000 }] },
  ];
}
