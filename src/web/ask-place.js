// The one place to answer what an agent asks (D0093, slides 12 and 13): above the answer field, one
// request at a time. It is the shown session's oldest, else one line for another session that waits.
// A wrong Allow can't be taken back, so the place holds still: what a person is pointing at (or has
// the keyboard in) is never swapped for another request, and a request that has just come in takes no
// press for a moment. Each request keeps its own buttons, tied to its own session and id when made.
// Every text is set as textContent: what is asked may be written by a model or a web page.
import { askText, visibleText } from "./ask.js";
import { renderMarkdown } from "./markdown.js";
import { askRow, stateMark } from "./pieces.js";
import { questionForm, questionsOf } from "./questions.js";

/** A request that has just taken the place takes no press for this long (ms): the one before it got that press. */
export const ARM_MS = 600;
/** Another session's title in its line is at most this long. */
const FROM_MAX = 60;

/** Another session's name as its line says it: one line, its hidden characters written out. */
export function fromText(title) {
  const text = visibleText(String(title ?? "").replace(/\s+/g, " ").trim()) || "Untitled";
  return text.length > FROM_MAX ? `${text.slice(0, FROM_MAX - 1).trimEnd()}…` : text;
}

/**
 * Which request the place shows next: { hold } to keep the one there (`over` when it needs no answer
 * any more), or { show: the wanted one's key or null }. `busy`: somebody points at it or types in it;
 * `pointed`: points at it; `answered`: the person has just answered it here.
 */
export function nextAsk({ current, wanted, stillOpen, pointed, busy, answered }) {
  if (current === wanted) return { hold: true, over: false };
  if (current === null) return { show: wanted };
  if (!stillOpen) return pointed && !answered ? { hold: true, over: true } : { show: wanted };
  return busy ? { hold: true, over: false } : { show: wanted };
}

/**
 * `el` goes above the answer field. `answer(sessionId, approvalId, body)` sends one and rejects with
 * the words to show; `open(sessionId)` shows another session, where its question or plan is read.
 * show(request, isOpen): request is null or { sessionId, approvalId, toolName, input, reason, cwd,
 * from (another session's title, "" for the shown one's), more (how many wait behind it) };
 * isOpen(sessionId, approvalId) says whether one still waits.
 */
export function askPlace(doc, { answer, open = () => {}, resized = () => {} }) {
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const el = h("div", "ask-place");
  el.hidden = true;
  /** key -> what was built for it: a half-filled answer is there when its session is shown again. */
  const built = new Map();
  let current = null;
  let wanted = null;
  let isOpen = () => false;
  let pointed = false;
  let armedAt = 0;

  const keyOf = (r) => (r ? `${r.sessionId} ${r.approvalId}${r.from ? " from" : ""}` : null);

  function make(request) {
    const { sessionId, approvalId, from } = request;
    const questions = questionsOf(request.toolName, request.input);
    const ask = askText(request.toolName, request.input, { cwd: request.cwd ?? "" });
    const error = h("p", "ask-error small");
    error.setAttribute("role", "status");
    error.hidden = true;
    const item = { request, answered: false, buttons: [], setDisabled: () => {}, el: null, error };
    const send = async (decision, answers) => {
      // Not the press that was meant for the one before, and not twice.
      if (performance.now() < armedAt || item.answered || current !== item) return;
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
      item.el = h("div", "ask");
      const words = h("p", "ask-words");
      words.append(h("span", "ask-from", fromText(from)), " asks: ", ask.question);
      const go = h("button", "", questions ? "Answer" : "Read it");
      go.type = "button";
      go.addEventListener("click", () => performance.now() >= armedAt && open(sessionId));
      const actions = h("div", "ask-actions");
      actions.append(go);
      item.el.append(stateMark(doc, "ask", { arrive: true }), words, actions);
      item.setDisabled = (flag) => (go.disabled = flag);
    } else if (questions) {
      item.el = h("div", "ask ask-questions");
      const allow = h("button", "primary", "Answer");
      const deny = h("button", "ask-deny quiet", "Skip");
      allow.type = deny.type = "button";
      const submit = () => {
        const answers = form.answers();
        if (answers) void send("allow", answers);
      };
      const form = questionForm(questions, { onChange: () => (allow.disabled = !form.answers()), onSubmit: submit });
      allow.disabled = true;
      allow.addEventListener("click", submit);
      deny.addEventListener("click", () => void send("deny"));
      const actions = h("div", "ask-actions");
      actions.append(allow, deny);
      item.el.append(stateMark(doc, "ask", { arrive: true }), form.el, actions);
      item.setDisabled = (flag) => {
        form.setDisabled(flag);
        allow.disabled = flag || !form.answers();
        deny.disabled = flag;
      };
    } else {
      const row = askRow(doc, ask, { reason: request.reason ?? "", from: from ? fromText(from) : "" });
      item.el = row.el;
      item.setDisabled = row.setDisabled;
      row.allow.addEventListener("click", () => void send("allow"));
      row.deny.addEventListener("click", () => void send("deny"));
      const full = row.el.querySelector(".ask-full");
      if (ask.kind === "plan" && full) {
        const plan = h("div", "ask-full md");
        plan.tabIndex = 0;
        plan.setAttribute("role", "region");
        plan.setAttribute("aria-label", "The plan");
        plan.append(renderMarkdown(ask.full, doc));
        full.replaceWith(plan);
      }
      row.el.addEventListener("toggle", resized, true);
    }
    if (!item.el.hasAttribute("role")) {
      item.el.setAttribute("role", "group");
      item.el.setAttribute("aria-label", from ? `${fromText(from)} asks: ${ask.question}` : ask.question);
    }
    item.el.dataset.approvalId = approvalId;
    item.el.dataset.session = sessionId;
    item.el.append(error);
    return item;
  }

  function settle() {
    const wantedKey = keyOf(wanted);
    const currentKey = current ? keyOf(current.request) : null;
    const stillOpen = current !== null && isOpen(current.request.sessionId, current.request.approvalId);
    const next = nextAsk({
      current: currentKey,
      wanted: wantedKey,
      stillOpen,
      pointed,
      busy: pointed || el.contains(doc.activeElement),
      answered: current?.answered === true,
    });
    if (next.hold) {
      if (next.over && !current.el.hasAttribute("data-over")) {
        current.el.setAttribute("data-over", "");
        current.setDisabled(true);
        current.error.textContent = "Already answered.";
        current.error.hidden = false;
      }
      return;
    }
    for (const [key, item] of built) if (!isOpen(item.request.sessionId, item.request.approvalId)) built.delete(key);
    const hadFocus = el.contains(doc.activeElement);
    current = null;
    if (wantedKey !== null) {
      if (!built.has(wantedKey)) built.set(wantedKey, make(wanted));
      current = built.get(wantedKey);
      armedAt = performance.now() + ARM_MS;
      const { el: arming } = current;
      arming.setAttribute("data-arming", "");
      setTimeout(() => arming.removeAttribute("data-arming"), ARM_MS);
    }
    el.replaceChildren(...(current ? [current.el] : []));
    el.hidden = current === null;
    resized(hadFocus);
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
    show(request, open) {
      wanted = request;
      isOpen = open;
      settle();
    },
    /** The page shows another session, or goes away: nothing is held for a pointer that was over the old one. */
    release() {
      pointed = false;
      if (el.contains(doc.activeElement)) doc.activeElement.blur();
    },
    /** What is asked in the place now, or null. */
    get current() {
      return current?.request ?? null;
    },
  };
}
