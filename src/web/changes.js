// What a turn changed (D0093): its files with the lines added and removed, worked out from the turn's
// own edit events, for the sheet's "Changed". No DOM and no network (test/web/changes.test.ts).
//
// The numbers are counted or they are null, never estimated. Claude Code's Edit carries the text
// before and after, so its lines are counted; a Write over a file that was already there, a
// replace-all and a notebook's cell don't say what was there, and Codex names its files without their
// text, so those files are listed with no numbers. Files a command changed are not known, and not listed.

/** Past this many line pairs a diff is not worth a page's time: the file is listed without numbers. */
const DIFF_MAX = 4_000_000;

/** A text's lines, its last line end not counted as a line. */
function linesOf(text) {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The lines added and removed between two texts: { added, removed }, or null when they are too long to compare. */
export function lineDiff(before, after) {
  let a = linesOf(before);
  let b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  a = a.slice(start, a.length - end);
  b = b.slice(start, b.length - end);
  if (a.length * b.length > DIFF_MAX) return null;
  // The longest run of lines both keep, in order; the rest of each is removed or added.
  let row = new Uint32Array(b.length + 1);
  for (const line of a) {
    const next = new Uint32Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) next[j] = line === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  const kept = row[b.length];
  return { added: b.length - kept, removed: a.length - kept };
}

/** `text` with the one place `from` stands replaced, or null when it isn't there exactly once. */
function replaceOnce(text, from, to) {
  const at = from ? text.indexOf(from) : -1;
  if (at < 0 || text.indexOf(from, at + 1) >= 0) return null;
  return text.slice(0, at) + to + text.slice(at + from.length);
}

/** A file being followed through the turn. `text`: its whole text once known (it was created here). `hunks`: [before, after] pairs. */
const fileOf = (path) => ({ path, kind: "edit", text: null, hunks: [], unknown: false });

/** One replacement in a file. A later edit of the same lines folds into the earlier one, so they count once. */
function applyEdit(file, edit) {
  const from = typeof edit?.old_string === "string" ? edit.old_string : null;
  const to = typeof edit?.new_string === "string" ? edit.new_string : null;
  if (from === null || to === null) return void (file.unknown = true);
  if (file.text !== null) {
    file.text = edit.replace_all === true && from ? file.text.replaceAll(from, () => to) : (replaceOnce(file.text, from, to) ?? null);
    if (file.text === null) file.unknown = true;
    return;
  }
  // How many places a replace-all changed isn't said.
  if (edit.replace_all === true) return void (file.unknown = true);
  for (const hunk of file.hunks) {
    const inside = replaceOnce(hunk[1], from, to);
    if (inside !== null) return void (hunk[1] = inside);
    const around = replaceOnce(from, hunk[1], hunk[0]);
    if (around !== null) {
      hunk[0] = around;
      hunk[1] = to;
      return;
    }
  }
  file.hunks.push([from, to]);
}

/** Claude Code says whether a Write made the file or went over one ("File created successfully at: …"). */
const created = (result) => /^File created\b/.test(result.trim());

/**
 * The files a turn changed, in the order they were first changed:
 * { files: [{ path, kind: "new" | "edit" | "deleted", added, removed }], added, removed }, the
 * numbers null when they can't be known. `events`: the turn's events (any kinds; only the edits that
 * went through count: one denied, failed or not yet answered has changed nothing).
 */
export function changesOf(events) {
  const results = new Map();
  for (const e of events) if (e.kind === "tool_result") results.set(e.toolUseId, e);
  const files = new Map();
  const at = (path) => {
    if (!files.has(path)) files.set(path, fileOf(path));
    return files.get(path);
  };
  for (const e of events) {
    if (e.kind !== "tool_use" || typeof e.input !== "object" || e.input === null) continue;
    const result = results.get(e.toolUseId);
    if (!result || result.isError) continue;
    const input = e.input;
    if (e.name === "Edit" && Array.isArray(input.changes)) {
      // Codex: the files and what happened to each, without their text.
      for (const c of input.changes) {
        if (typeof c?.path !== "string" || !c.path) continue;
        const file = at(c.path);
        file.kind = c.kind === "delete" ? "deleted" : c.kind === "add" || file.kind === "new" ? "new" : "edit";
        file.unknown = true;
      }
      continue;
    }
    const path = [input.file_path, input.notebook_path].find((p) => typeof p === "string" && p);
    if (!path) continue;
    if (e.name === "Edit") applyEdit(at(path), input);
    else if (e.name === "MultiEdit" && Array.isArray(input.edits)) for (const edit of input.edits) applyEdit(at(path), edit);
    else if (e.name === "Write" && typeof input.content === "string") {
      const file = at(path);
      if (file.kind !== "new" && file.hunks.length === 0 && !file.unknown && created(result.content ?? "")) {
        file.kind = "new";
        file.text = input.content;
      } else if (file.text !== null) file.text = input.content;
      else file.unknown = true;
    } else if (e.name === "NotebookEdit") at(path).unknown = true;
  }
  const list = [...files.values()].map((file) => {
    const none = { path: file.path, kind: file.kind, added: null, removed: null };
    if (file.unknown) return none;
    const diffs = file.text !== null ? [lineDiff("", file.text)] : file.hunks.map(([a, b]) => lineDiff(a, b));
    if (diffs.includes(null)) return none;
    return { ...none, added: diffs.reduce((n, d) => n + d.added, 0), removed: diffs.reduce((n, d) => n + d.removed, 0) };
  });
  // An edit undone within the turn has changed nothing.
  const left = list.filter((f) => f.kind !== "edit" || f.added !== 0 || f.removed !== 0);
  const sum = (key) => (left.some((f) => f[key] === null) ? null : left.reduce((n, f) => n + f[key], 0));
  return { files: left, added: sum("added"), removed: sum("removed") };
}

/** A changed file's numbers as its row shows them: "+64 −12", "+212", "−8"; without numbers "new", "deleted" or "". */
export function changeText({ kind, added, removed }) {
  if (added === null || removed === null) return kind === "edit" ? "" : kind;
  const parts = [added ? `+${added}` : "", removed ? `−${removed}` : ""].filter(Boolean);
  return parts.join(" ") || (kind === "new" ? "new" : "");
}

/** A path as its row shows it: from the session's folder down when it is inside it, else as it is. */
export function shortPath(path, cwd = "") {
  const home = cwd.replace(/[\\/]+$/, "");
  return home && path.startsWith(home) && /^[\\/]./.test(path.slice(home.length)) ? path.slice(home.length + 1) : path;
}
