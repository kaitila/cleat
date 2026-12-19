// The one place to answer what an agent asks (D0093, slides 12 and 13): above the answer field, one
// request at a time. It is the shown session's oldest, else one line for another session that waits.
// A wrong Allow can't be taken back, so the place holds still: what a person is pointing at (or has
// the keyboard in) is never swapped for another request, and its buttons take no press until they have
// stood still for a moment (dock-press.js, the same guard as the notch's). Each request keeps its own buttons, tied to its own session and id when made.
// Every text is set as textContent: what is asked may be written by a model or a web page.
import { askText } from "./ask.js";
import { pressGuard } from "./dock-press.js";
import { askFrame, askRest, askRow } from "./pieces.js";
import { questionForm, questionsOf } from "./questions.js";
import { readableText } from "./visible.js";

/** Its buttons take no press until they have stood still for this long (ms): the one before got what was under them. */
export const ARM_MS = 600;
/** Another session's title in its line is at most this long. */
const FROM_MAX = 60;
/** Another session's question in its line is at most this long: all of it is on its own sheet, where it is answered. */
const ASKS_MAX = 200;
/** What a request that is over says, while somebody still points at it. */
export const OVER_TEXT = { answered: "Already answered.", stopped: "Stopped, so it no longer waits.", over: "It no longer waits." };

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Another session's name as its line says it: one line, its hidden characters written out. */
export function fromText(title, max = FROM_MAX) {
  return cut(readableText(String(title ?? "").replace(/\s+/g, " ").trim()) || "Untitled", max);
}

/**
 * Which request the place shows next: { hold } to keep the one there (`over` when it needs no answer
 * any more), or { show: the wanted one's key or null }. `stillOpen`: null while it isn't known, as after
 * a reconnect until its session has been read again: not known is never over. `busy`: somebody points at it or types in it;
 * `pointed`: points at it; `answered`: the person has just answered it here.
 */
export function nextAsk({ current, wanted, stillOpen, pointed, busy, answered }) {
  if (current === wanted) return { hold: true, over: false };
  if (current === null) return { show: wanted };
  if (stillOpen === null) return busy || wanted === null ? { hold: true, over: false } : { show: wanted };
  if (!stillOpen) return pointed && !answered ? { hold: true, over: true } : { show: wanted };
  return busy ? { hold: true, over: false } : { show: wanted };
}

/**
 * `el` goes above the answer field. `answer(sessionId, approvalId, body)` sends one and rejects with
 * the words to show; `open(sessionId)` shows another session, where its question or plan is read.
 * show(request, isOpen): request is null or { sessionId, approvalId, toolName, input, reason, cwd,
 * from (another session's title, "" for the shown one's), more (how many wait behind it) };
 * isOpen(sessionId, approvalId) says whether one still waits: true, null (not known yet), or that it
 * doesn't: false (it was answered) or a key of OVER_TEXT.
 * `panel`: what the place lies in, a positioned element; `shown()`: whether it is in front of the
 * person. look(): call it after anything that may have moved the place in it.
 * `live`: an unseen line for a screen reader, put beside `el`: it says each request once, as it comes.
 */
export function askPlace(doc, { answer, panel, shown = () => true, open = () => {}, resized = () => {} }) {
  const guard = pressGuard(panel, { wait: ARM_MS, shown });
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const el = h("div", "ask-place");
  el.hidden = true;
  const live = h("div", "heard");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  /** The requests said so far. */
  const heard = new Set();
  /** key -> what was built for it: a half-filled answer is there when its session is shown again. */
  const built = new Map();
  let current = null;
  let wanted = null;
  let isOpen = () => false;
  let pointed = false;
  /** The page has moved on to another session: what the place holds is kept for nobody. */
  let released = false;

  const keyOf = (r) => (r ? `${r.sessionId} ${r.approvalId}${r.from ? " from" : ""}` : null);

  function make(request) {
    const { sessionId, approvalId, from } = request;
    const questions = questionsOf(request.toolName, request.input);
    const ask = askText(request.toolName, request.input, { cwd: request.cwd ?? "" });
    const error = h("p", "ask-error small");
    error.setAttribute("role", "status");
    error.hidden = true;
    const item = { request, answered: false, buttons: [], setDisabled: () => {}, el: null, error, over: null };
    /** Not the press that was meant for what lay there before. Enter in a form's field is no click: it has the same wait. */
    const counts = (e = { detail: 0 }) => current === item && guard.takes(item.el, e);
    const send = async (decision, answers) => {
      if (item.answered || current !== item) return;
      item.answered = true;
      item.setDisabled(true);
      error.hidden = true;
      try {
        await answer(sessionId, approvalId, answers ? { decision, answers } : { decision });
        // It stays, its buttons off, until the runner says it was answered.
      } catch (e) {
        item.answered = false;
        item.setDisabled(false);
        error.textContent = `Couldn’t send it: ${e.message}`;
        error.hidden = false;
        resized();
      }
    };
    if (from && (questions || ask.kind === "plan")) {
      // Read where it belongs: its options or its plan are more than a line.
      const words = h("p", "ask-words");
      words.append(h("span", "ask-from", fromText(from)), " asks: ", cut(ask.question, ASKS_MAX));
      const say = h("div", "ask-say");
      say.append(words);
      const go = h("button", "", questions ? "Answer" : "Read it");
      go.type = "button";
      go.addEventListener("click", (e) => counts(e) && open(sessionId));
      item.el = askFrame(doc, { say, actions: [go] }).el;
      item.setDisabled = (flag) => (go.disabled = flag);
    } else if (questions) {
      const allow = h("button", "primary", "Answer");
      const deny = h("button", "ask-deny quiet", "Skip");
      allow.type = deny.type = "button";
      const submit = (e) => {
        if (!counts(e)) return;
        const answers = form.answers();
        if (answers) void send("allow", answers);
      };
      const form = questionForm(questions, { onChange: () => (allow.disabled = !form.answers()), onSubmit: () => submit() });
      allow.disabled = true;
      allow.addEventListener("click", submit);
      deny.addEventListener("click", (e) => counts(e) && void send("deny"));
      item.el = askFrame(doc, { body: [form.el, askRest(doc, ask.rest)].filter(Boolean), actions: [allow, deny] }).el;
      item.el.classList.add("ask-questions");
      item.setDisabled = (flag) => {
        form.setDisabled(flag);
        allow.disabled = flag || !form.answers();
        deny.disabled = flag;
      };
    } else {
      const row = askRow(doc, ask, { reason: request.reason ?? "", from: from ? fromText(from) : "" });
      item.el = row.el;
      item.setDisabled = row.setDisabled;
      row.allow.addEventListener("click", (e) => counts(e) && void send("allow"));
      row.deny.addEventListener("click", (e) => counts(e) && void send("deny"));
      row.el.addEventListener("toggle", resized, true);
    }
    if (!item.el.hasAttribute("role")) {
      item.el.setAttribute("role", "group");
      item.el.setAttribute("aria-label", from ? `${fromText(from)} asks: ${cut(ask.question, ASKS_MAX)}` : ask.question);
    }
    item.el.dataset.approvalId = approvalId;
    item.el.dataset.session = sessionId;
    item.el.append(error);
    return item;
  }

  /** Takes the place's request out of use, or puts it back when it turns out to be open after all. */
  function setOver(item, how) {
    if (!how) {
      if (!item.el.hasAttribute("data-over")) return;
      item.el.removeAttribute("data-over");
      item.over = null;
      item.setDisabled(item.answered);
      item.error.hidden = true;
      return;
    }
    // That the turn was stopped is known a moment after its request is closed, and is then the better word.
    if (item.over && (item.over === how || how !== "stopped")) return;
    item.over = how;
    item.el.setAttribute("data-over", "");
    item.setDisabled(true);
    item.error.textContent = OVER_TEXT[how];
    item.error.hidden = false;
  }

  /** Says a request once, however often it takes the place. */
  function announce({ el: shown, request }) {
    const key = `${request.sessionId} ${request.approvalId}`;
    if (heard.has(key)) return;
    heard.add(key);
    live.replaceChildren(h("p", "", shown.getAttribute("aria-label")));
  }

  function settle() {
    const wantedKey = keyOf(wanted);
    const currentKey = current ? keyOf(current.request) : null;
    const state = current === null ? false : isOpen(current.request.sessionId, current.request.approvalId);
    const stillOpen = state === true || (state === null && !released ? null : false);
    released = false;
    const next = nextAsk({
      current: currentKey,
      wanted: wantedKey,
      stillOpen,
      pointed,
      busy: pointed || el.contains(doc.activeElement),
      answered: current?.answered === true,
    });
    if (next.hold) {
      if (current) setOver(current, next.over ? (typeof state === "string" ? state : "answered") : null);
      return;
    }
    for (const [key, item] of built) {
      const is = isOpen(item.request.sessionId, item.request.approvalId);
      // Not known yet: a half-filled answer is kept.
      if (is !== true && is !== null) built.delete(key);
    }
    const hadFocus = el.contains(doc.activeElement);
    current = null;
    if (wantedKey !== null) {
      if (!built.has(wantedKey)) built.set(wantedKey, make(wanted));
      current = built.get(wantedKey);
      setOver(current, null);
    }
    el.replaceChildren(...(current ? [current.el] : []));
    el.hidden = current === null;
    // Put there just now: it waits, even where it lay before.
    if (current) guard.watch(current.el, current.el.querySelector(".ask-actions > button"), true);
    if (current) announce(current);
    else live.replaceChildren();
    resized(hadFocus);
    guard.look();
  }

  el.addEventListener("pointerenter", () => (pointed = true));
  el.addEventListener("pointerleave", () => {
    pointed = false;
    settle();
  });
  // The focus lands on the next element first.
  el.addEventListener("focusout", () => setTimeout(settle));

  return {
    el,
    live,
    show(request, open) {
      wanted = request;
      isOpen = open;
      settle();
    },
    /** The page shows another session, or goes away: nothing is held for a pointer that was over the old one. */
    release() {
      pointed = false;
      released = true;
      if (el.contains(doc.activeElement)) doc.activeElement.blur();
    },
    look: guard.look,
    /** What is asked in the place now, or null. */
    get current() {
      return current?.request ?? null;
    },
  };
}
