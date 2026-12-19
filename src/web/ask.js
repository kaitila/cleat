// The plain question an approval asks, built from the real call (D0093): "Allow git push?", "Let it
// edit 3 files?". No DOM and no network; pages import askText from states.js.
//
// The rule that outranks the wording: nobody can press Allow without the page showing, or plainly
// saying it isn't showing, everything the call will do. A question never says less than the truth;
// `full` carries the exact command, path, address or input; `rest` has every other field of the input,
// worked out from what the question and `full` did use, so a field nobody knows yet is in it too.
// A command this file can't read with certainty is "this command", never a guess at what it does.
import { inputText, toolLabel } from "./chat-format.js";
import { questionsOf } from "./questions.js";
import { readableText, visibleText } from "./visible.js";

export { readableText, visibleText };

/** A command no longer than this, and simple, is the question itself: "Allow git push origin main?". */
export const ASK_MAX = 48;
/** A short question no longer than this fits on a line of its own; a longer one says it in general words. */
export const SHORT_MAX = 40;
/** At most this many programs are named in a question; more are "this command". */
const NAMED_MAX = 3;
const PATH_KEYS = ["file_path", "path", "notebook_path"];

/** Programs whose second word says what they do: "git push", not "git". */
const WITH_VERB = new Set(["git", "gh", "npm", "npx", "bunx", "pnpm", "yarn", "bun", "cargo", "docker", "kubectl", "brew", "pip", "pip3", "uv", "go", "systemctl", "launchctl", "terraform", "aws", "gcloud", "az", "fly", "vercel", "supabase", "sudo", "rails", "make", "just"]);
/** Programs that run what they are given: naming them alone would hide it. */
const LAUNCHERS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh", "eval", "exec", "env", "xargs", "ssh", "nohup", "time", "command", "builtin", "source", ".", "python", "python3", "node", "deno", "perl", "ruby", "php", "osascript", "find", "parallel", "watch", "timeout", "nice", "su", "doas", "awk", "caffeinate", "setsid", "stdbuf", "chroot", "flock", "busybox", "tsx", "ts-node", "entr", "unbuffer", "script", "strace", "ionice", "chrt", "runuser", "pkexec", "screen", "tmux"]);
/** Programs whose third word says it: "gh pr merge". All of them, or only after these verbs. */
const WITH_TWO = { gh: null, aws: null, gcloud: null, az: null, docker: ["compose", "container", "image", "volume", "network", "system"], git: ["stash", "worktree", "remote"] };
/** Verbs that run what follows them. */
const RUNS = new Set(["git submodule", "git bisect", "docker exec", "kubectl exec"]);
/** Also under a name with its version: python3.12, bash5. */
const launches = (word) => ((name) => LAUNCHERS.has(name) || LAUNCHERS.has(name.replace(/[\d.]+$/, "") || name))(word.split("/").pop());
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "in", "[[", "((", "!", "coproc", "alias", "trap"]);
/** A plain program or verb: anything else in its place (a variable, a quote, a letter that only looks Latin) is not named. */
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9._+/:@-]{0,31}$|^\.{0,2}\/[A-Za-z0-9._+/@-]{1,31}$|^~\/[A-Za-z0-9._+/@-]{1,31}$/;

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
  if (!PLAIN.test(program) || program.includes("=") || launches(program) || KEYWORDS.has(program)) return null;
  if (!WITH_VERB.has(program)) return program;
  if (verb === undefined) return program;
  // An option before the verb ("git -c … push") can change what it does.
  if (!PLAIN.test(verb) || launches(verb) || RUNS.has(`${program} ${verb}`)) return null;
  // Two levels: "sudo git", then what git does.
  if (program === "sudo") return WITH_VERB.has(verb) ? null : `sudo ${verb}`;
  if (["bun", "npm", "pnpm", "yarn"].includes(program) && verb === "run" && words[2] !== undefined) return PLAIN.test(words[2]) ? `${program} run ${words[2]}` : null;
  const third = words[2];
  if (third !== undefined && program in WITH_TWO && (WITH_TWO[program] === null || WITH_TWO[program].includes(verb))) return PLAIN.test(third) ? `${program} ${verb} ${third}` : null;
  return `${program} ${verb}`;
}

const andList = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** The question of a shell command: { parts, verbatim }. `names`: only what it runs, never the command itself. */
function commandQuestion(command, clean, { names: byName = false, cwd = "" } = {}) {
  const generic = { parts: [{ text: "Allow this command?" }], verbatim: false };
  const line = command.trim();
  if (!line || !clean) return generic;
  const commands = shellCommands(line);
  if (!commands || commands.length === 0) return generic;
  if (!byName && commands.length === 1 && line.length <= ASK_MAX && !/[\n;|&]/.test(line) && /^[\x20-\x7e]+$/.test(line) && !/\s{2}/.test(line)) return { parts: [{ text: "Allow " }, { text: line, mono: true }, { text: "?" }], verbatim: true };
  // "cd" only says where: the rest is what happens, and the whole command stands beside the question.
  const rest = commands.filter((c) => c[0] !== "cd");
  // With no command beside it, somewhere else has to be said: in general words.
  if (byName && commands.some((c) => c[0] === "cd" && (!PLAIN.test(c[1] ?? "") || c[1].startsWith("~") || outside(c[1], cwd)))) return generic;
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

/**
 * Where a search looks: "in" the session's folder, "out" of it, or "unsure" when its path or its
 * pattern may lead anywhere. A pattern is followed up to its first wildcard; one that goes up after
 * that, or begins with a choice, a home or a variable, isn't.
 */
function whereTo(path, pattern, cwd) {
  const anywhere = (text) => /^[~{$[(!\\]|^[a-z]:/i.test(text) || (!cwd && (text.startsWith("/") || /(?:^|\/)\.\.(?:\/|$)/.test(text)));
  if (anywhere(path) || anywhere(pattern)) return "unsure";
  const wild = pattern.search(/[*?[{(!]/);
  const still = wild < 0 ? pattern : pattern.slice(0, pattern.lastIndexOf("/", wild) + 1);
  const at = still.startsWith("/") || !path ? still : `${path}/${still}`;
  if (at && outside(at, cwd)) return "out";
  return /\.\./.test(pattern.slice(still.length)) ? "unsure" : "in";
}

/** A file's own name for the question, or null for one that isn't plain enough to say. */
function fileName(path) {
  const name = path.split(/[/\\]/).filter(Boolean).pop() ?? "";
  return name && name.length <= 40 && visibleText(name) === name && name.trim() === name ? name : null;
}

const plainPart = (text) => [{ text }];
const sayParts = (parts) => parts.map((p) => p.text).join("");
/** A question for one line: as it is when it fits, else in general words, so its question mark is never cut off. */
const brief = (question, general) => (question.length > SHORT_MAX ? general : question);

/** A file's question, whole and for one line: { parts, short }. */
function fileQuestion(verb, path, cwd) {
  const away = outside(path, cwd) ? ", outside its folder" : "";
  const say = (file) => `Let it ${verb} ${file}${away}?`;
  const question = say(fileName(path) ?? "this file");
  return { parts: plainPart(question), short: brief(question, say("a file")) };
}

const CHANGE_VERB = { add: "create", delete: "delete", update: "edit" };

/** Codex's one Edit for several files, { changes: [{ path, kind }] } (agent-codex.ts): the files, and what else the changes hold. */
function codexChanges(changes) {
  if (!Array.isArray(changes)) return null;
  const files = [];
  const rest = [];
  changes.forEach((c, i) => {
    const at = `changes[${i}]`;
    if (typeof c?.path !== "string" || !c.path) return void rest.push(field(at, c));
    const known = c.kind === undefined || Object.hasOwn(CHANGE_VERB, c.kind);
    files.push({ path: c.path, verb: CHANGE_VERB[c.kind ?? "update"] ?? "edit" });
    rest.push(...others(c, known ? ["path", "kind"] : ["path"], `${at}.`));
  });
  return files.length ? { files, rest } : null;
}

/** Text short enough to say inside a question, on one line, else null. */
function sayable(text, max = ASK_MAX) {
  const line = typeof text === "string" ? text.trim() : "";
  return line && line.length <= max && !line.includes("\n") && readableText(line) === line ? line : null;
}

/** A field as it is listed: its text as it is (in quotes when it is empty or padded), anything else as JSON. */
function field(name, value) {
  const text = typeof value === "string" && value.trim() === value && value ? value : JSON.stringify(value, null, 2);
  return { name: visibleText(name), value: readableText(text ?? String(value)) };
}

/** The fields of `object` that aren't among the `shown`. */
function others(object, shown, prefix = "") {
  return Object.entries(object)
    .filter(([key]) => !shown.includes(key))
    .map(([key, value]) => field(prefix + key, value));
}

/** Switches that are off: they change nothing, and Claude Code sends replace_all with every edit. */
const OFF = { Bash: ["run_in_background", "dangerouslyDisableSandbox"], Edit: ["replace_all"], MultiEdit: ["replace_all"] };
const offOf = (tool, object) => (Object.hasOwn(OFF, tool) ? OFF[tool].filter((key) => object[key] === false) : []);

/** The texts an edit takes out and puts in, and what else its `edits` say. */
function editTexts(tool, fields) {
  const several = Array.isArray(fields.edits);
  const removed = [];
  const added = [];
  const rest = [];
  (several ? fields.edits : [fields]).forEach((e, i) => {
    // Not an edit, or one of nothing into nothing: there is no text to show, so it is listed as it is.
    const readable = typeof e?.new_string === "string" && (e.old_string === undefined || typeof e.old_string === "string") && Boolean(e.old_string || e.new_string);
    if (readable) {
      removed.push(e.old_string ?? "");
      added.push(e.new_string);
    }
    if (several) rest.push(...(readable ? others(e, ["old_string", "new_string", ...offOf(tool, e)], `edits[${i}].`) : [field(`edits[${i}]`, e)]));
  });
  return { removed: removed.join("\n\n"), detail: added.join("\n\n"), shown: several ? ["edits"] : added.length ? ["old_string", "new_string"] : [], rest };
}

/** What a question's form (questions.js) doesn't draw. Its header is left out on purpose: a label for the question, which is there. */
function questionRest(questions) {
  return questions.flatMap((q, i) => [
    ...others(q, ["question", "header", "multiSelect", ...(Array.isArray(q.options) ? ["options"] : [])], `questions[${i}].`),
    ...(Array.isArray(q.options) ? q.options : []).flatMap((o, j) => {
      const at = `questions[${i}].options[${j}]`;
      if (typeof o?.label !== "string" || !o.label) return [field(at, o)];
      return others(o, typeof o.description === "string" || o.description === undefined ? ["label", "description"] : ["label"], `${at}.`);
    }),
  ]);
}

/**
 * What an approval asks, from the call itself:
 * - `kind`: "command", "file", "web", "agent", "plan", "question" or "tool"
 * - `question`: one plain sentence, "Allow git push?"; `parts`: the same as [{ text, mono? }]
 * - `short`: the question for one line where nothing can be pressed (a peek, the pill, a list, a
 *   notification): what runs, not how ("Allow git push?"). All the programs are named, or it says "this
 *   command". Never put it beside an Allow: it leaves things out
 * - `full`: the exact command, path, address or input, its hidden characters written out. Show it
 *   beside the question, in mono, whole, without a click, unless `verbatim`
 * - `verbatim`: the question already holds all of `full`
 * - `rest`: every other field of the input, as [{ name, value }]. Always show it
 * - `raw`: the tool's exact name when the question doesn't hold it ("" when it needn't be said: a
 *   built-in tool asked about in its own words). Always show it
 * - `detail`: what comes with it: the text a file gets ("" for none); `removed`: the text an edit replaces
 * - `says`: what the agent says a command does, in its own words ("" for none); it is in `rest` too
 * - `tool`: the tool's name as the agent gave it
 * `cwd`: the session's folder, to say when a file is outside it.
 * askRow in pieces.js draws all of it. Everything here may be written by a model or a web page: set it
 * as textContent.
 */
export function askText(toolName, input, { cwd = "" } = {}) {
  const tool = typeof toolName === "string" && toolName ? toolName : "Tool";
  const fields = typeof input === "object" && input !== null && !Array.isArray(input) ? input : {};
  const str = (key) => (typeof fields[key] === "string" ? fields[key] : "");
  /** `shown`: the fields the question, `full` or `detail` hold; null when `full` is all of the input. */
  const make = (kind, parts, full, shown, { rest = [], ...more } = {}) => ({
    kind,
    parts,
    question: sayParts(parts),
    short: sayParts(parts),
    full,
    verbatim: false,
    detail: "",
    rest: shown ? [...rest, ...others(fields, [...shown, ...offOf(tool, fields)])] : [],
    raw: "",
    says: "",
    tool: visibleText(tool),
    ...more,
  });
  const everything = () => (input === undefined ? "" : readableText(inputText(input, 2)));
  const all = (kind, question, more) => make(kind, plainPart(question), everything(), null, more);

  if (tool === "Bash" && str("command").trim()) {
    const command = str("command");
    const shown = visibleText(command);
    const { parts, verbatim } = commandQuestion(command, shown === command);
    const free = fields.dangerouslyDisableSandbox === true;
    const outsideIt = (text) => (free ? text.replace(/\?$/, " outside the sandbox?") : text);
    const short = brief(outsideIt(sayParts(commandQuestion(command, shown === command, { names: true, cwd }).parts)), outsideIt("Allow this command?"));
    if (free) parts.splice(-1, 1, { text: outsideIt(parts.at(-1).text) });
    return make("command", parts, shown, free ? ["command", "dangerouslyDisableSandbox"] : ["command"], { short, verbatim: verbatim && !free, says: readableText(str("description").trim()) });
  }
  if (tool === "AskUserQuestion") {
    const questions = questionsOf(tool, input);
    if (questions) {
      const texts = questions.map((q) => readableText(q.question).replace(/\s+/g, " ").trim());
      return make("question", plainPart(texts[0]), texts.join("\n"), ["questions"], { verbatim: texts.length === 1, rest: questionRest(fields.questions) });
    }
    const first = (Array.isArray(fields.questions) ? fields.questions : []).find((q) => typeof q?.question === "string" && q.question.trim());
    if (first) return all("question", sayable(first.question.replace(/\s+/g, " "), 200) ?? "Let it ask you this?");
  }
  if (tool === "ExitPlanMode") return str("plan") ? make("plan", plainPart("Go ahead with this plan?"), readableText(str("plan")), ["plan"]) : all("tool", "Go ahead with this plan?");
  if (tool === "EnterPlanMode") return all("tool", "Let it plan first?", { verbatim: input === undefined || Object.keys(fields).length === 0 });

  const changes = ["Edit", "MultiEdit", "Write"].includes(tool) ? codexChanges(fields.changes) : null;
  if (changes) {
    const { files, rest } = changes;
    const verbs = [...new Set(files.map((f) => f.verb))];
    const verb = verbs.length === 1 ? verbs[0] : "change";
    if (files.length === 1) {
      const { parts, short } = fileQuestion(verb, files[0].path, cwd);
      return make("file", parts, visibleText(files[0].path), ["changes"], { short, rest });
    }
    const away = files.some((f) => outside(f.path, cwd)) ? ", some outside its folder" : "";
    return make("file", plainPart(`Let it ${verb} ${files.length} files${away}?`), files.map((f) => `${f.verb} ${visibleText(f.path)}`).join("\n"), ["changes"], { rest });
  }
  const pathKey = PATH_KEYS.find((key) => str(key));
  if (pathKey) {
    const path = str(pathKey);
    const file = (verb, shown = [], more = {}) => {
      const { parts, short } = fileQuestion(verb, path, cwd);
      return make("file", parts, visibleText(path), [pathKey, ...shown], { short, ...more });
    };
    if (tool === "Edit" || tool === "MultiEdit") {
      const { removed, detail, shown, rest } = editTexts(tool, fields);
      return file("edit", shown, { rest, detail: readableText(detail), removed: readableText(removed) });
    }
    const key = { Write: "content", NotebookEdit: "new_source" }[tool];
    if (key) return file(tool === "Write" ? "write" : "edit", str(key) ? [key] : [], { detail: readableText(str(key)) });
    if (tool === "Read" || tool === "NotebookRead") return file("read");
  }
  if (tool === "Grep" || tool === "Glob" || tool === "LS") {
    const question = { in: "Let it search its folder?", out: "Let it search outside its folder?", unsure: "Let it search these files?" }[whereTo(str(pathKey), tool === "Glob" ? str("pattern") : "", cwd)];
    const key = str("pattern") ? "pattern" : pathKey;
    return key ? make("file", plainPart(question), visibleText(str(key)), [key]) : all("file", question);
  }
  if (tool === "WebFetch" && str("url")) {
    let host = null;
    try {
      const url = new URL(str("url"));
      if (/^https?:$/.test(url.protocol)) host = sayable(url.hostname);
    } catch {
      // Not an address: the question says so, the text stands beside it.
    }
    const question = host ? `Let it open ${host}?` : "Let it open this address?";
    return make("web", plainPart(question), visibleText(str("url")), ["url", ...(str("prompt") ? ["prompt"] : [])], { short: brief(question, "Let it open a web page?"), detail: readableText(str("prompt")) });
  }
  if (tool === "WebSearch" && str("query")) {
    const query = sayable(str("query"));
    const question = query ? `Let it search the web for “${query}”?` : "Let it search the web?";
    return make("web", plainPart(question), readableText(str("query")), ["query"], { short: brief(question, "Let it search the web?"), verbatim: query !== null && query === str("query") });
  }
  if (tool === "Agent" || tool === "Task") {
    const what = sayable(str("description"));
    const question = what ? `Let it start an agent: ${what}?` : "Let it start an agent?";
    const short = brief(question, "Let it start an agent?");
    return str("prompt") ? make("agent", plainPart(question), readableText(str("prompt")), ["prompt", ...(what ? ["description"] : [])], { short }) : all("agent", question, { short });
  }
  if (tool === "Skill") {
    const name = sayable(str("skill") || str("name"));
    const question = name ? `Let it use the ${name} skill?` : "Let it use a skill?";
    return all("tool", question, { short: brief(question, "Let it use a skill?") });
  }
  const { source, action } = toolLabel(tool);
  const from = sayable(source, 32);
  const does = sayable(action, ASK_MAX);
  const named = from && (!action || does) ? `Allow ${does ? `${from}: ${does}` : from}?` : "Allow this tool?";
  const name = visibleText(tool);
  const full = everything();
  return make("tool", plainPart(named), full && full !== "{}" ? full : name, null, { short: brief(named, from && from.length < 24 ? `Allow a ${from} tool?` : "Allow this tool?"), raw: named === `Allow ${tool}?` ? "" : name });
}
