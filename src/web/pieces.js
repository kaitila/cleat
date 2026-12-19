// The sheet's and the lists' pieces as elements (D0093): drawn once here, so the notch and the chat
// view show the same thing. base.css has their look, states.js and changes.js their words.
// Every text is set as textContent: titles, commands and paths are untrusted.
import { changeText, shortPath } from "./changes.js";
import { toolLabel, toolSummary } from "./chat-format.js";
import { ledge } from "./ledge.js";
import { metaParts, STATES } from "./states.js";

function h(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const SAYS = { run: STATES.running.name, ask: STATES.needs.name, done: STATES.tied.name, fail: STATES.failed.name };

/**
 * A state's mark, always the same 7px wide so titles line up: "run", "ask", "done", "fail", "none"
 * (markOf in states.js). `living`: "run" as the tiny living Ledge instead of a fog dot. `arrive`: it
 * has just changed, so it makes its one small move. Its name is there for a screen reader.
 */
export function stateMark(doc, mark, { living = false, arrive = false } = {}) {
  const el = h(doc, "span", "state-mark");
  el.dataset.mark = mark;
  if (Object.hasOwn(SAYS, mark)) {
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", SAYS[mark]);
  } else el.setAttribute("aria-hidden", "true");
  if (arrive) el.setAttribute("data-in", "");
  if (mark === "run" && living) el.append(ledge(doc, "dives"));
  return el;
}

/** Changes a mark in place; it makes its small move only when it is another mark than before. */
export function setMark(el, mark, options = {}) {
  if (el.dataset.mark === mark) return el;
  const next = stateMark(el.ownerDocument, mark, { arrive: true, ...options });
  el.replaceWith(next);
  return next;
}

/**
 * A session's row, two quiet lines: the mark, the title and the time; under the title the line
 * (stateLine's { text, tone }), left out when it says nothing. `tag`: "a" or "button". The parts are
 * .entry-head, .entry-title, .entry-time and .entry-line; aria-current="true" marks the one shown.
 */
export function entry(doc, { mark, title, time = "", line = { text: "", tone: "" }, living = false, arrive = false, tag = "a" }) {
  const el = h(doc, tag, "entry");
  if (tag === "button") el.type = "button";
  const head = h(doc, "span", "entry-head");
  head.append(stateMark(doc, mark, { living, arrive }), h(doc, "span", "entry-title", title), h(doc, "time", "entry-time", time));
  el.append(head);
  if (line.text) {
    const under = h(doc, "span", "entry-line", line.text);
    if (line.tone) under.dataset.tone = line.tone;
    el.append(under);
  }
  return el;
}

/** Fills a .lead-meta line: "cleat · Claude Code · [Ledge] tied up 11m ago" (metaParts). */
export function fillMeta(el, session, options = {}) {
  const doc = el.ownerDocument;
  const { parts, ledge: marked } = metaParts(session, options);
  el.replaceChildren();
  parts.forEach((part, i) => {
    if (i) el.append(h(doc, "span", "lead-dot", "·"));
    if (marked && i === parts.length - 1) el.append(ledge(doc));
    el.append(h(doc, "span", "", part));
  });
}

/** "Changed": the turn's files and their numbers (changesOf), or null when none is known to have changed. */
export function changedList(doc, changes, cwd = "") {
  if (!changes.files.length) return null;
  const el = h(doc, "section", "changed");
  el.append(h(doc, "h4", "label", "Changed"));
  const list = h(doc, "ul", "changed-files");
  for (const file of changes.files) {
    const row = h(doc, "li", "changed-file");
    const path = h(doc, "span", "changed-path", shortPath(file.path, cwd));
    path.title = file.path;
    row.append(path, h(doc, "span", "changed-count", changeText(file)));
    list.append(row);
  }
  el.append(list);
  return el;
}

/** The last calls of a turn at work, the newest first, fading down (lastCalls in turns.js), their paths from `cwd` down. */
export function trail(doc, calls, cwd = "") {
  const el = h(doc, "ul", "trail");
  for (const call of calls) {
    const { source, action } = toolLabel(call.name);
    const row = h(doc, "li", "trail-step");
    row.append(h(doc, "span", "trail-name", action ? `${source} ${action}` : source), h(doc, "span", "trail-line", shortPath(toolSummary(call.name, call.input), cwd)));
    el.append(row);
  }
  return el;
}

/**
 * An approval as one question with its two answers, in the answer field's place (slide 13):
 * the sand ring, "Allow git push?", why, Allow and Deny; under them, unless the question already says
 * all of it, the exact command or path, whole. `ask`: askText's answer. `reason`: the event's. `from`:
 * another session's title, for the line "Notch steps aside asks: git push".
 * Returns { el, allow, deny, setDisabled(flag) }: the page answers through its own API call.
 */
export function askRow(doc, ask, { reason = "", from = "" } = {}) {
  const el = h(doc, "div", "ask");
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", from ? `${from} asks: ${ask.question}` : ask.question);
  const words = h(doc, "p", "ask-words");
  if (from) words.append(h(doc, "span", "ask-from", from), " asks: ");
  // For another session the command alone is the question, when the question is nothing more.
  const command = from && ask.verbatim && ask.parts.find((p) => p.mono);
  for (const part of command ? [command] : ask.parts) words.append(part.mono ? h(doc, "code", "", part.text) : part.text);
  const allow = h(doc, "button", "primary", "Allow");
  const deny = h(doc, "button", "ask-deny quiet", "Deny");
  allow.type = "button";
  deny.type = "button";
  const actions = h(doc, "div", "ask-actions");
  actions.append(allow, deny);
  el.append(stateMark(doc, "ask", { arrive: true }), words);
  if (reason) el.append(h(doc, "span", "ask-why", reason));
  el.append(actions);
  if (!ask.verbatim) {
    const full = h(doc, "pre", "ask-full", ask.full);
    // A long one scrolls: the keyboard must reach its end.
    full.tabIndex = 0;
    full.setAttribute("aria-label", "All of it");
    el.append(full);
  }
  // What a file gets (and what it replaces), folded: the path above says which.
  if (ask.detail || ask.removed) {
    const more = h(doc, "details", "fold ask-text");
    more.append(h(doc, "summary", "", ask.removed ? "The change" : "The text"));
    if (ask.removed) more.append(h(doc, "pre", "ask-removed", ask.removed));
    if (ask.detail) more.append(h(doc, "pre", "ask-added", ask.detail));
    el.append(more);
  }
  return {
    el,
    allow,
    deny,
    setDisabled(flag) {
      allow.disabled = flag;
      deny.disabled = flag;
    },
  };
}
