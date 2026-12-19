// An agent's questions (Claude Code's AskUserQuestion) in an approval card: each question with its
// options to pick and a line for the person's own words. Their answers go back as the approval's
// `answers` (docs/protocol.md, D0039). The chat view and the dock draw the same card.
// Every text is set as textContent, so nothing the agent wrote is parsed, with its hidden characters
// written out; the answer sent back has the agent's own words, as it looks them up by them.
import { readableText } from "./visible.js";

export const ASK_USER_QUESTION = "AskUserQuestion";
/** One answer is at most this long (the runner's MAX_ANSWER). */
export const MAX_ANSWER = 4000;

/**
 * The questions of an AskUserQuestion input, as the card draws them, or null when the input is not
 * one it can draw (then the card is the usual Allow and Deny).
 */
export function questionsOf(toolName, input) {
  if (toolName !== ASK_USER_QUESTION || typeof input !== "object" || input === null) return null;
  const list = input.questions;
  if (!Array.isArray(list) || list.length === 0) return null;
  const seen = new Set();
  const out = [];
  for (const q of list) {
    if (typeof q !== "object" || q === null || typeof q.question !== "string" || !q.question || seen.has(q.question)) return null;
    seen.add(q.question);
    const options = (Array.isArray(q.options) ? q.options : [])
      .filter((o) => typeof o === "object" && o !== null && typeof o.label === "string" && o.label)
      .map((o) => ({ label: o.label, description: typeof o.description === "string" ? o.description : "", preview: typeof o.preview === "string" && o.preview.trim() ? o.preview : "" }));
    out.push({ question: q.question, header: typeof q.header === "string" ? q.header : "", multiSelect: q.multiSelect === true, options });
  }
  return out;
}

/**
 * One question's answer: the labels picked, then the person's own words, ", " between them, as
 * Claude Code joins a multiSelect answer. "" when nothing is picked or written.
 */
export function answerOf(picked, own) {
  const words = own.trim();
  return [...picked, ...(words ? [words] : [])].join(", ");
}

const DECIDED = { allow: "Answered", deny: "Skipped" };

/** What a decided question card says. One nobody answered (its turn is over) is "Not answered". */
export function questionDecidedLabel(decision) {
  return Object.hasOwn(DECIDED, decision) ? DECIDED[decision] : "Not answered";
}

function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

let forms = 0;
/** How long a pick is seen before the next question comes (ms). */
const SEEN_MS = 220;
/** The second click of a double click this soon after a question came was meant for the one before it (ms). */
const SETTLE_MS = 700;

/**
 * The options' previews (a mockup, a snippet) in one block under them, or null when none has one. It
 * shows the one of the option that is pointed at or has the keyboard, else the picked one's, at first
 * the first option's, and marks that option. The block is always as high as its longest, so that
 * nothing moves under the pointer.
 * follow(row, box, n, boxes): option n shows its own; `boxes` is filled by the form.
 */
function optionPreviews(options) {
  if (!options.some((o) => o.preview)) return null;
  const el = h("div", "option-previews well");
  const texts = options.map((o) => el.appendChild(h("pre", "", readableText(o.preview))));
  const rows = [];
  const show = (n) => {
    texts.forEach((pre, i) => pre.toggleAttribute("data-shown", i === n));
    rows.forEach((row, i) => row.toggleAttribute("data-shown", i === n));
  };
  return {
    el,
    follow(row, box, n, boxes) {
      rows.push(row);
      if (n === 0) show(0);
      row.addEventListener("pointerenter", () => show(n));
      row.addEventListener("pointerleave", () => {
        const picked = boxes.findIndex((b) => b.checked);
        if (picked >= 0) show(picked);
      });
      box.addEventListener("focus", () => show(n));
      box.addEventListener("change", () => box.checked && show(n));
    },
  };
}

/**
 * The questions as a form, one at a time (D0096): a fieldset each, only the current one shown, its
 * options as radio buttons (checkboxes for a multiSelect one), then a line for the person's own words.
 * With one option to pick, typing there clears it and picking one clears the words; a click on an
 * option goes on to the next question by itself. Arrow keys and Space only pick; a digit picks and
 * goes on as a click does; Enter goes on, and on the last question sends.
 * `counts(event)`: whether a press that sends may (dock-press.js); without an event it was Enter.
 * `send(decision)`: "allow" with answers() whole, or "deny". `stepped(last)`: another question is
 * shown; `last` when the button that was Next is now Answer, so it must stand still again first.
 * Returns { el, buttons (Back, Next or Answer, Skip), go (Next or Answer), answers() (null until every
 * question has an answer), setDisabled(flag) }.
 */
export function questionForm(questions, { counts = () => true, send = () => {}, stepped = () => {} } = {}) {
  const el = h("div", "questions");
  const id = ++forms;
  const many = questions.length > 1;
  const end = questions.length - 1;
  let at = 0;
  let off = false;
  let steppedAt = -Infinity;
  let seen = 0;

  const back = h("button", "ask-back quiet", "Back");
  const go = h("button", "primary");
  const skip = h("button", "ask-deny quiet", many ? "Skip all" : "Skip");
  for (const b of [back, go, skip]) b.type = "button";

  const items = questions.map((q, i) => {
    const set = h("fieldset", "question");
    const legend = h("legend", "question-text");
    legend.append(h("span", "question-words", readableText(q.question)));
    if (many) legend.append(" ", h("span", "question-at num", `${i + 1} of ${questions.length}`));
    set.append(legend);
    const boxes = [];
    const previews = optionPreviews(q.options);
    q.options.forEach((o, n) => {
      const row = h("label", "option");
      const box = h("input");
      box.type = q.multiSelect ? "checkbox" : "radio";
      box.name = `question-${id}-${i}`;
      box.value = o.label;
      const words = h("span", "option-words");
      words.append(h("span", "option-label", readableText(o.label)));
      if (o.description) words.append(h("span", "option-description muted small", readableText(o.description)));
      row.append(box, words);
      if (n < 9) {
        const key = h("kbd", "option-key", String(n + 1));
        key.setAttribute("aria-hidden", "true");
        row.append(key);
      }
      set.append(row);
      boxes.push(box);
      previews?.follow(row, box, n, boxes);
      // A click with the pointer; the arrow keys' own clicks have no detail, and only move the pick.
      row.addEventListener("click", (e) => {
        if (e.detail > 0 && !q.multiSelect) goOnSoon();
      });
    });
    if (previews) set.append(previews.el);
    const own = h("input", "input option-own");
    own.type = "text";
    own.maxLength = MAX_ANSWER;
    own.placeholder = q.options.length === 0 ? "Your answer" : q.multiSelect ? "Something else too" : "Or in your own words";
    own.setAttribute("aria-label", `${readableText(q.question)}: your own answer`);
    own.addEventListener("input", () => {
      clearTimeout(seen);
      if (!q.multiSelect && own.value.trim()) for (const b of boxes) b.checked = false;
      draw();
    });
    for (const b of boxes) {
      b.addEventListener("change", () => {
        if (!q.multiSelect && b.checked) own.value = "";
        draw();
      });
    }
    set.append(own);
    el.append(set);
    return { q, set, boxes, own, read: () => answerOf(boxes.filter((b) => b.checked).map((b) => b.value), own.value) };
  });

  const answers = () => {
    const out = {};
    for (const { q, read } of items) {
      const answer = read();
      if (!answer) return null;
      out[q.question] = answer;
    }
    return out;
  };

  function draw() {
    items.forEach(({ set }, i) => {
      set.hidden = i !== at;
      set.disabled = off;
    });
    back.hidden = at === 0;
    const word = at === end ? "Answer" : "Next";
    if (go.textContent !== word) go.textContent = word;
    go.disabled = off || !(at === end ? answers() : items[at].read());
    back.disabled = skip.disabled = off;
  }

  function step(to) {
    clearTimeout(seen);
    if (off || to === at || to < 0 || to > end) return;
    // The keyboard goes along: it was on what is now hidden, or on a button that may be off.
    const held = el.contains(document.activeElement) || [back, go].includes(document.activeElement);
    el.dataset.to = to > at ? "next" : "back";
    at = to;
    steppedAt = performance.now();
    draw();
    const { boxes, own } = items[at];
    if (held) (boxes.find((b) => b.checked) ?? (own.value || boxes.length === 0 ? own : boxes[0])).focus({ preventScroll: true });
    stepped(at === end);
  }

  /** On to the next question once the pick has been seen. The last one waits for Answer. */
  function goOnSoon() {
    clearTimeout(seen);
    const from = at;
    if (from < end) seen = setTimeout(() => at === from && el.isConnected && items[from].read() && step(from + 1), SEEN_MS);
  }

  /** Next, or on the last question all of it is sent: never with one unanswered, nor by a press that doesn't count. */
  function goOn(event) {
    if (off || !items[at].read()) return;
    if (at < end) step(at + 1);
    else if (answers() && counts(event)) send("allow");
  }

  // The second click of a double click on an option would pick in the question that came after it.
  el.addEventListener("click", (e) => {
    if (e.detail < 2 || performance.now() - steppedAt >= SETTLE_MS || !e.target.closest(".option")) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  el.addEventListener("keydown", (e) => {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const { q, boxes, own } = items[at];
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      const box = boxes.find((b) => b === e.target);
      // On an option with none picked yet, Enter picks it and goes on; on the last question it only picks.
      if (box && !q.multiSelect && !items[at].read()) {
        box.checked = true;
        box.dispatchEvent(new Event("change", { bubbles: true }));
        if (at === end) return;
      }
      goOn();
    } else if (/^[1-9]$/.test(e.key) && e.target !== own && boxes[Number(e.key) - 1]) {
      e.preventDefault();
      if (e.repeat) return;
      const box = boxes[Number(e.key) - 1];
      box.focus({ preventScroll: true });
      if (q.multiSelect || !box.checked) {
        box.checked = !box.checked;
        box.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (!q.multiSelect) goOnSoon();
    }
  });
  back.addEventListener("click", () => step(at - 1));
  go.addEventListener("click", goOn);
  skip.addEventListener("click", (e) => counts(e) && send("deny"));
  draw();

  return {
    el,
    buttons: [back, go, skip],
    go,
    answers,
    setDisabled(flag) {
      off = flag;
      clearTimeout(seen);
      draw();
    },
  };
}

/** A decided card's questions and what was answered: each question, then its answer (none when skipped). */
export function answersList(questions, answers) {
  const list = h("dl", "question-answers");
  for (const q of questions) {
    list.append(h("dt", "small muted", readableText(q.question)));
    const answer = answers && typeof answers[q.question] === "string" ? answers[q.question] : "";
    if (answer) list.append(h("dd", "", readableText(answer)));
  }
  return list;
}
