// The slash commands offered while one is typed (D0084, D0087): "/" at the start of the pop-up's task
// box or a reply field opens a list under the field, in the same surface: each command's name, what it
// does and where it comes from, the ones that start with what is typed, six at a time. Up and Down
// choose, Tab or Enter fills in "/name ", Esc closes the list; Enter on a name typed in full sends it.
// The commands are the runner's (GET /api/commands), asked for each time a "/" is typed.
// The pure part is exported for the tests; slashList() is the fields'.
import { hintLine } from "./shortcuts.js";
import { renderHint } from "./shortcuts-sheet.js";

/** How many commands the list shows at once; Up and Down go on past them. */
export const MAX_ROWS = 6;
export const NO_MATCH = "No command starts with that. Enter sends it as text.";
export const LOADING = "Looking for commands…";
export const FAILED = "Couldn’t read the commands. Enter sends it as text.";
/** The first ask for a folder takes a moment: only one that takes longer than this says so. */
const LOADING_AFTER_MS = 200;

const SOURCES = { builtin: "built in", project: "project", user: "yours", plugin: "plugin", skill: "skill" };

/** Where a command comes from, in the list's words. */
export function sourceLabel(source) {
  return SOURCES[source] ?? "";
}

/** What is typed of a command's name: the text after a "/" at the very start, while nothing but the name is there. Null otherwise. */
export function slashQuery(text) {
  return /^\/(\S*)$/.exec(String(text ?? ""))?.[1] ?? null;
}

const names = (command) => [command.name, ...(command.aliases ?? [])].map((name) => name.toLowerCase());

/** Whether the query is the command's whole name, or another name of it. */
export function isWhole(command, query) {
  return !!command && names(command).includes(query.toLowerCase());
}

/** The commands whose name, or another name of theirs, starts with the query: a whole name first, then by name, then by another name. */
export function matching(commands, query) {
  const q = query.toLowerCase();
  const rank = (c) => (c.name.toLowerCase() === q ? 0 : isWhole(c, q) ? 1 : c.name.toLowerCase().startsWith(q) ? 2 : 3);
  return commands.filter((c) => names(c).some((name) => name.startsWith(q))).sort((a, b) => rank(a) - rank(b));
}

/** The first row to show, so the chosen one is among the `max` shown; `first` is the one shown first before. */
export function firstRow(active, first, count, max = MAX_ROWS) {
  const top = active < first ? active : active >= first + max ? active - max + 1 : first;
  return Math.max(0, Math.min(top, count - max));
}

/**
 * What a key does while the list is open: "next", "previous", "fill", "close", or null for a key the
 * field keeps. `count` commands match; `whole`: the chosen one's name is typed in full, so Enter sends.
 */
export function slashKey(event, { count, whole }) {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.key === "Escape") return "close";
  if (count === 0) return null;
  if (event.key === "ArrowDown") return "next";
  if (event.key === "ArrowUp") return "previous";
  if (event.key === "Tab") return "fill";
  if (event.key === "Enter") return whole ? null : "fill";
  return null;
}

let lists = 0;

/**
 * Gives a field the list, placed right after it.
 * `field` takes the keys; `read()` is its text (null while it holds more than text); `fill(text)`
 * replaces the text as typing would; `url()` is where its commands are, or null for none.
 * `changed()` runs after anything that changes the list's size. `keys` is the page's own hint line to
 * write the keys in, `restore()` puts back what it said; without it the list ends with its own.
 * Its keydown listener has to come before the field's own: call this first.
 */
export function slashList({ field, read, fill, url, changed = () => {}, keys = null, restore = () => {} }) {
  const doc = field.ownerDocument;
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const id = `slash-${++lists}`;
  const el = h("div", "slash");
  el.hidden = true;
  const options = h("div", "slash-rows");
  options.id = id;
  options.setAttribute("role", "listbox");
  options.setAttribute("aria-label", "Slash commands");
  const note = h("p", "slash-note muted small");
  note.setAttribute("role", "status");
  el.append(options, note);
  if (!keys) {
    const own = h("p", "slash-keys muted");
    own.setAttribute("aria-hidden", "true");
    renderHint(doc, own, hintLine("slash"));
    el.append(own);
  }
  // On a sheet the field stands on its own hairline (.tell): the list goes under that.
  (field.closest(".tell") ?? field).after(el);
  field.setAttribute("aria-autocomplete", "list");

  /** What is typed of a name, or null while there is none: the list is closed then. */
  let query = null;
  /** The commands, null until they are in; where they were asked; whether that failed, or takes a while. */
  let commands = null;
  let from = null;
  let failed = false;
  let slow = false;
  let timer = 0;
  let asked = 0;
  /** Closed with Esc: it stays closed until the "/" has gone. */
  let dismissed = false;
  let matches = [];
  let active = 0;
  let first = 0;

  async function load(where) {
    const turn = ++asked;
    if (where !== from) commands = null;
    from = where;
    failed = false;
    slow = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      slow = true;
      draw();
    }, LOADING_AFTER_MS);
    let got = null;
    try {
      const res = await fetch(where);
      if (res.ok) got = (await res.json()).commands;
    } catch {
      // Not reachable: said below.
    }
    if (turn !== asked) return;
    clearTimeout(timer);
    if (Array.isArray(got)) commands = got;
    else failed = commands === null;
    draw();
  }

  /** Shows or hides the list; the page follows its size. */
  function show(on) {
    if (on === el.hidden) {
      el.hidden = !on;
      if (on) field.setAttribute("aria-controls", id);
      else field.removeAttribute("aria-controls");
      if (keys && on) renderHint(doc, keys, hintLine("slash"));
      else if (keys) restore();
    }
    if (!on) field.removeAttribute("aria-activedescendant");
    changed();
  }

  function draw() {
    // An agent without commands (Codex) has no list either.
    if (query === null || dismissed || (commands === null ? !failed && !slow : commands.length === 0)) {
      matches = [];
      if (!el.hidden) show(false);
      return;
    }
    matches = matching(commands ?? [], query);
    active = Math.max(0, Math.min(active, matches.length - 1));
    first = firstRow(active, first, matches.length);
    options.replaceChildren(
      ...matches.slice(first, first + MAX_ROWS).map((command, i) => {
        const row = h("div", "row slash-row");
        row.id = `${id}-${first + i}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(first + i === active));
        row.setAttribute("aria-posinset", String(first + i + 1));
        row.setAttribute("aria-setsize", String(matches.length));
        row.title = [`/${command.name}`, command.argumentHint, command.description && `· ${command.description}`].filter(Boolean).join(" ");
        row.append(h("span", "slash-name", `/${command.name}`), h("span", "slash-what muted small", command.description), h("span", "slash-source muted", sourceLabel(command.source)));
        // The field keeps the keyboard.
        row.addEventListener("mousedown", (e) => e.preventDefault());
        row.addEventListener("click", () => choose(command));
        return row;
      }),
    );
    options.hidden = matches.length === 0;
    note.textContent = matches.length > 0 ? "" : commands !== null ? NO_MATCH : failed ? FAILED : LOADING;
    note.hidden = matches.length > 0;
    show(true);
    if (matches.length > 0) field.setAttribute("aria-activedescendant", `${id}-${active}`);
    else field.removeAttribute("aria-activedescendant");
  }

  /** Closes it, to open again with the next thing typed. */
  function reset() {
    query = null;
    dismissed = false;
    asked += 1;
    clearTimeout(timer);
    draw();
  }

  /** Follows the field's text. */
  function update() {
    const next = slashQuery(read());
    const where = next === null ? null : url();
    if (where === null) {
      reset();
      return;
    }
    const opening = query === null;
    if (next !== query) {
      active = 0;
      first = 0;
    }
    query = next;
    if (opening || where !== from) void load(where);
    draw();
  }

  function choose(command) {
    // The space after the name closes the list, through the field's input event.
    fill(`/${command.name} `);
    update();
  }

  field.addEventListener("input", update);
  field.addEventListener("focus", update);
  field.addEventListener("blur", () => {
    query = null;
    draw();
  });
  field.addEventListener("keydown", (e) => {
    const does = el.hidden ? null : slashKey(e, { count: matches.length, whole: isWhole(matches[active], query) });
    if (does === null) {
      // It is sent as it stands: the list, shown or still on its way, has nothing more to say.
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) reset();
      return;
    }
    // Taken: the page's own Enter (send) and Esc (close the window, the dock) don't see it.
    e.preventDefault();
    e.stopImmediatePropagation();
    if (does === "close") {
      dismissed = true;
      draw();
    } else if (does === "fill") choose(matches[active]);
    else {
      active = (active + (does === "next" ? 1 : matches.length - 1)) % matches.length;
      draw();
    }
  });

  return { el, update, reset };
}
