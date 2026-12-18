// The plain question an approval asks, built from the real call (D0093): "Allow git push?", "Let it
// edit 3 files?". No DOM and no network; pages import askText from states.js.
//
// The rule that outranks the wording: a question never says less than the truth, and `full` always
// carries the exact command, path, address or input for the page to show beside it without a click.
// A command this file can't read with certainty is "this command", never a guess at what it does.
import { inputText, toolLabel } from "./chat-format.js";

/** A command no longer than this, and simple, is the question itself: "Allow git push origin main?". */
export const ASK_MAX = 48;
/** At most this many programs are named in a question; more are "this command". */
const NAMED_MAX = 3;
const PATH_KEYS = ["file_path", "path", "notebook_path"];

/** Programs whose second word says what they do: "git push", not "git". */
const WITH_VERB = new Set(["git", "gh", "npm", "npx", "bunx", "pnpm", "yarn", "bun", "cargo", "docker", "kubectl", "brew", "pip", "pip3", "uv", "go", "systemctl", "launchctl", "terraform", "aws", "gcloud", "az", "fly", "vercel", "supabase", "sudo", "rails", "make", "just"]);
/** Programs that run what they are given: naming them alone would hide it. */
const LAUNCHERS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh", "eval", "exec", "env", "xargs", "ssh", "nohup", "time", "command", "builtin", "source", ".", "python", "python3", "node", "deno", "perl", "ruby", "php", "osascript", "find", "parallel", "watch", "timeout", "nice", "su", "doas", "awk"]);
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "in", "[[", "((", "!", "coproc", "alias", "trap"]);
/** A plain program or verb: anything else in its place (a variable, a quote, a letter that only looks Latin) is not named. */
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9._+/:@-]{0,31}$|^\.{0,2}\/[A-Za-z0-9._+/@-]{1,31}$|^~\/[A-Za-z0-9._+/@-]{1,31}$/;

// Control characters, and the ones that reorder or hide text (bidi overrides, zero widths, tags): drawn
// as they are they could make a command read as another. New lines and tabs stay.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;

/** Text with its invisible and text-reordering characters written out, "\u{202e}", so what is shown is what is there. */
export function visibleText(text) {
  return String(text).replace(/\r\n/g, "\n").replace(HIDDEN, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
}

/**
 * A shell line's commands, each as its words, or null when it holds anything this doesn't follow:
 * substitutions, groups, redirections to a file, background jobs, heredocs, an open quote.
 */
export function shellCommands(line) {
  const commands = [];
  let words = [];
  let word = null;
  let quote = "";
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  // Redirections that only fold or drop output say nothing about what runs.
  const text = line.trim().replace(/(^|\s)(?:2>&1|[12&]?>\s?\/dev\/null)(?=\s|$|[;|&])/g, "$1");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (quote === '"' && (c === "`" || (c === "$" && text[i + 1] === "("))) return null;
      else if (quote === '"' && c === "\\") word += text[++i] ?? "";
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (c === "\\") {
      const next = text[++i];
      if (next === undefined) return null;
      if (next !== "\n") word = (word ?? "") + next;
    } else if (c === "`" || c === "(" || c === ")" || c === "{" || c === "}" || c === "<" || c === ">" || (c === "#" && word === null) || (c === "$" && text[i + 1] === "'")) return null;
    else if (c === "\n" || c === ";") endCommand();
    else if (c === "|") {
      if (text[i + 1] === "|") i++;
      else if (text[i + 1] === "&") return null;
      endCommand();
    } else if (c === "&") {
      if (text[i + 1] !== "&") return null;
      i++;
      endCommand();
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? "") + c;
  }
  if (quote) return null;
  endCommand();
  return commands;
}

/** What a command is called, "git push", "curl", or null when its name alone would hide something. */
function commandName(words) {
  const [program, verb] = words;
  if (!PLAIN.test(program) || program.includes("=") || LAUNCHERS.has(program.split("/").pop()) || KEYWORDS.has(program)) return null;
  if (!WITH_VERB.has(program)) return program;
  if (verb === undefined) return program;
  // An option before the verb ("git -c … push") can change what it does.
  if (!PLAIN.test(verb) || LAUNCHERS.has(verb)) return null;
  // Two levels: "sudo git", then what git does.
  if (program === "sudo") return WITH_VERB.has(verb) ? null : `sudo ${verb}`;
  if (["bun", "npm", "pnpm", "yarn"].includes(program) && verb === "run" && words[2] !== undefined) return PLAIN.test(words[2]) ? `${program} run ${words[2]}` : null;
  return `${program} ${verb}`;
}

const andList = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** The question of a shell command: { parts, verbatim }. */
function commandQuestion(command, clean) {
  const generic = { parts: [{ text: "Allow this command?" }], verbatim: false };
  const line = command.trim();
  if (!line || !clean) return generic;
  const commands = shellCommands(line);
  if (!commands || commands.length === 0) return generic;
  if (commands.length === 1 && line.length <= ASK_MAX && !/[\n;|&]/.test(line) && /^[\x20-\x7e]+$/.test(line) && !/\s{2}/.test(line)) return { parts: [{ text: "Allow " }, { text: line, mono: true }, { text: "?" }], verbatim: true };
  // "cd" only says where: the rest is what happens, and the whole command stands beside the question.
  const rest = commands.filter((c) => c[0] !== "cd");
  const names = [...new Set((rest.length ? rest : commands).map(commandName))];
  if (names.includes(null) || names.length > NAMED_MAX) return generic;
  const parts = [{ text: "Allow " }];
  names.forEach((name, i) => {
    if (i) parts.push({ text: i === names.length - 1 ? " and " : ", " });
    parts.push({ text: name, mono: true });
  });
  return { parts: [...parts, { text: "?" }], verbatim: false };
}

/** A path's "." and ".." worked out, without touching a disk. */
function normal(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return `/${out.join("/")}`;
}

/** Whether an absolute path is outside the session's folder. A relative one is read from that folder. */
function outside(path, cwd) {
  if (!cwd) return false;
  const full = normal(path.startsWith("/") ? path : `${cwd}/${path}`);
  const home = normal(cwd);
  return full !== home && !full.startsWith(home === "/" ? "/" : `${home}/`);
}

/** A file's own name for the question, or null for one that isn't plain enough to say. */
function fileName(path) {
  const name = path.split(/[/\\]/).filter(Boolean).pop() ?? "";
  return name && name.length <= 40 && visibleText(name) === name && name.trim() === name ? name : null;
}

const plainPart = (text) => [{ text }];

function fileQuestion(verb, path, cwd) {
  const away = outside(path, cwd) ? ", outside its folder" : "";
  return plainPart(`Let it ${verb} ${fileName(path) ?? "this file"}${away}?`);
}

/** Codex's one Edit for several files: { changes: [{ path, kind }] } (agent-codex.ts). */
function codexChanges(fields) {
  if (!Array.isArray(fields.changes)) return null;
  const list = fields.changes.filter((c) => typeof c?.path === "string" && c.path);
  return list.length ? list.map((c) => ({ path: c.path, kind: typeof c.kind === "string" ? c.kind : "update" })) : null;
}

const CHANGE_VERB = { add: "create", delete: "delete", update: "edit" };

/** Text short enough to say inside a question, on one line, else null. */
function sayable(text, max = ASK_MAX) {
  const line = typeof text === "string" ? text.trim() : "";
  return line && line.length <= max && !line.includes("\n") && visibleText(line) === line ? line : null;
}

/**
 * What an approval asks, from the call itself:
 * - `kind`: "command", "file", "web", "agent", "plan", "question" or "tool"
 * - `question`: one plain sentence, "Allow git push?"; `parts`: the same as [{ text, mono? }]
 * - `full`: the exact command, path, address or input, its hidden characters written out. Show it
 *   beside the question, in mono, whole, without a click, unless `verbatim`
 * - `verbatim`: the question already holds all of `full`
 * - `detail`: what comes with it: the text a file gets ("" for none); `removed`: the text an edit replaces
 * - `tool`: the tool's name as the agent gave it
 * `cwd`: the session's folder, to say when a file is outside it.
 * Everything here may be written by a model or a web page: set it as textContent.
 */
export function askText(toolName, input, { cwd = "" } = {}) {
  const tool = typeof toolName === "string" && toolName ? toolName : "Tool";
  const fields = typeof input === "object" && input !== null && !Array.isArray(input) ? input : {};
  const str = (key) => (typeof fields[key] === "string" ? fields[key] : "");
  const make = (kind, parts, full, rest = {}) => ({
    kind,
    parts,
    question: parts.map((p) => p.text).join(""),
    full: visibleText(full),
    verbatim: false,
    detail: "",
    tool: visibleText(tool),
    ...rest,
  });
  const everything = () => (input === undefined ? "" : inputText(input, 2));

  if (tool === "Bash" && str("command").trim()) {
    const command = str("command");
    const shown = visibleText(command);
    const { parts, verbatim } = commandQuestion(command, shown === command);
    return make("command", parts, command, { verbatim });
  }
  if (tool === "AskUserQuestion") {
    const questions = Array.isArray(fields.questions) ? fields.questions.filter((q) => typeof q?.question === "string" && q.question.trim()) : [];
    if (questions.length) {
      const texts = questions.map((q) => visibleText(q.question).replace(/\s+/g, " ").trim());
      return make("question", plainPart(texts[0]), texts.join("\n"), { verbatim: texts.length === 1 });
    }
  }
  if (tool === "ExitPlanMode") return make("plan", plainPart("Go ahead with this plan?"), str("plan") || everything());
  if (tool === "EnterPlanMode") return make("plan", plainPart("Let it plan first?"), everything());

  const changes = ["Edit", "MultiEdit", "Write"].includes(tool) ? codexChanges(fields) : null;
  if (changes) {
    const kinds = [...new Set(changes.map((c) => CHANGE_VERB[c.kind] ?? "edit"))];
    const verb = kinds.length === 1 ? kinds[0] : "change";
    const full = changes.map((c) => `${CHANGE_VERB[c.kind] ?? "edit"} ${c.path}`).join("\n");
    if (changes.length === 1) return make("file", fileQuestion(verb, changes[0].path, cwd), changes[0].path);
    const away = changes.some((c) => outside(c.path, cwd)) ? ", some outside its folder" : "";
    return make("file", plainPart(`Let it ${verb} ${changes.length} files${away}?`), full);
  }
  const path = PATH_KEYS.map(str).find(Boolean) ?? "";
  if (path) {
    const edits = Array.isArray(fields.edits) ? fields.edits : [fields];
    const oldNew = edits.map((e) => (typeof e?.new_string === "string" ? { old: typeof e.old_string === "string" ? e.old_string : "", text: e.new_string } : null)).filter(Boolean);
    const detail = visibleText(str("content") || str("new_source") || oldNew.map((e) => e.text).join("\n\n"));
    const removed = visibleText(oldNew.map((e) => e.old).join("\n\n"));
    if (["Edit", "MultiEdit", "NotebookEdit"].includes(tool)) return make("file", fileQuestion("edit", path, cwd), path, { detail, removed });
    if (tool === "Write") return make("file", fileQuestion("write", path, cwd), path, { detail });
    if (tool === "Read" || tool === "NotebookRead") return make("file", fileQuestion("read", path, cwd), path);
  }
  if (tool === "Grep" || tool === "Glob" || tool === "LS") return make("file", plainPart(`Let it search ${path && outside(path, cwd) ? "outside its folder" : "its folder"}?`), [str("pattern"), path].filter(Boolean).join("\n") || everything());
  if (tool === "WebFetch" && str("url")) {
    let host = null;
    try {
      const url = new URL(str("url"));
      if (/^https?:$/.test(url.protocol)) host = sayable(url.hostname);
    } catch {
      // Not an address: the question says so, the text stands beside it.
    }
    return make("web", plainPart(host ? `Let it open ${host}?` : "Let it open this address?"), str("url"), { detail: visibleText(str("prompt")) });
  }
  if (tool === "WebSearch" && str("query")) {
    const query = sayable(str("query"));
    return make("web", plainPart(query ? `Let it search the web for “${query}”?` : "Let it search the web?"), str("query"), { verbatim: query !== null && query === str("query") });
  }
  if (tool === "Agent" || tool === "Task") {
    const what = sayable(str("description"));
    return make("agent", plainPart(what ? `Let it start an agent: ${what}?` : "Let it start an agent?"), str("prompt") || everything());
  }
  if (tool === "Skill") {
    const name = sayable(str("skill") || str("name"));
    return make("tool", plainPart(name ? `Let it use the ${name} skill?` : "Let it use a skill?"), everything());
  }
  const { source, action } = toolLabel(tool);
  const from = sayable(source, 32);
  const does = sayable(action, ASK_MAX);
  const named = from && (!action || does) ? `Allow ${does ? `${from}: ${does}` : from}?` : "Allow this tool?";
  const full = everything();
  return make("tool", plainPart(named), full && full !== "{}" ? full : tool);
}
