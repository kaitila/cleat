// What the agent offers to do next (D0099), as replies one press away: "Want me to push it?" gives
// "Yes, push it". Only the agent's own closing words are read, by plain rules: no model guesses, and
// what isn't surely an offer gives nothing. A reply picked goes into the answer field, where it can be
// read whole and changed; sending it is the person's own Enter.
// nextSteps() has no DOM and is unit tested (test/web/next-steps.test.ts). The text is untrusted: it
// reaches the page only as textContent and the field's value.
import { firstLine, readableText, VERBS } from "./states.js";

/** More than this many is a list to read, not a choice to make. */
export const STEPS_MAX = 4;
/** A longer one says too much for a line: it is left to the sheet. */
export const STEP_CHARS = 120;

const YOUD = "you(?:[’']d| would)?";
/** "Want me to …?", with what may stand before it. */
const ASKS = new RegExp(`^(?:(?:so|and|or|otherwise|next|if useful|if helpful|if ${YOUD} (?:like|want)),? )?(?:do you want me to|would you like me to|want me to|like me to|shall i|should i) (.+)\\?$`, "i");
/** The same said as an offer. */
const OFFERS = [
  new RegExp(`^if ${YOUD} (?:like|want|prefer),? i(?: can| could|[’']ll| will) (.+)$`, "i"),
  new RegExp(`^i(?: can| could) (.+?),? if ${YOUD} (?:like|want|prefer)(?: me to| that| it)?$`, "i"),
  new RegExp(`^(?:just )?(?:let me know|tell me) if ${YOUD} (?:like|want) me to (.+)$`, "i"),
  /^(?:just )?say the word,? and i(?:[’']ll| will) (.+)$/i,
];
/** Between two things it could do: "…, or leave it?", "… or should I …?" */
const OR = /,? or (?:should i|shall i|do you want me to|would you like me to|want me to|would you (?:rather|prefer) i) |, or (?:just )?/i;
const MORE_VERBS = new Set("bring continue do draft go hold keep leave make put retry rework roll split switch tackle turn undo wait walk".split(" "));
const isVerb = (word) => VERBS.has(word) || MORE_VERBS.has(word);
/** The question after a list that makes its items the answers. */
const WHICH = /^(?:which|(?:what|where) (?:should|shall) i (?:start|begin|do|tackle|take)|(?:what|which) (?:next|first))\b.*\?$/i;
/** The line before a list that makes its items offers. */
const LIST_LEAD = /\b(?:want me to|like me to|should i|shall i|i can(?: also| next)?|i could(?: also| next)?)\s*:$/i;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** The agent's words from the person's side: "your branch" is "my branch", "the fix I described" is "the fix you described". Null when it can't be said so surely. */
function turned(text) {
  if (/\byou(?:[’'](?:re|ve|d|ll)| (?:are|have|had|want|wanted|need|needed|like|can|could|will|would|do|did|get|got|see|saw|prefer|said|asked|mentioned|think))\b/i.test(text)) return null;
  const words = { your: "my", yours: "mine", yourself: "myself", you: "me", my: "your", mine: "yours", me: "you", i: "you" };
  return text.replace(/\b(yourself|yours|your|you|mine|my|me|I)\b(?![’'])/g, (w) => words[w.toLowerCase()]);
}

/** One offer as the person would say it, or null. */
function said(text) {
  const plain = text.replace(/^(?:(?:also|then|next|now) |go ahead and )+/i, "").replace(/[\s.,;:?!]+$/, "");
  if (!plain || / or /i.test(plain)) return null;
  const mine = turned(plain);
  return mine && mine.length <= STEP_CHARS ? mine : null;
}

const capital = (text) => text[0].toUpperCase() + text.slice(1);

/** The answers one sentence asks for. */
function fromSentence(sentence) {
  const match = ASKS.exec(sentence) ?? OFFERS.map((o) => o.exec(sentence.replace(/[.!]+$/, ""))).find(Boolean);
  if (!match) return [];
  const [first, ...rest] = match[1].split(OR);
  // "…, or is something else first?" isn't a thing to do.
  const others = rest.filter((part) => isVerb(/^[a-z]+/i.exec(part)?.[0].toLowerCase() ?? ""));
  const steps = [first, ...others].map(said).filter(Boolean);
  return others.length ? steps.map(capital) : steps.map((s) => `Yes, ${s}`);
}

/** A list's items as answers: an item's bold words when it begins with them, else all of it. */
function fromList(items) {
  if (items.length < 2 || items.length > STEPS_MAX) return [];
  const steps = items.map((item) => said(firstLine(/^\*\*(.+?)\*\*/.exec(item.replace(ITEM, ""))?.[1] ?? item, 1000)));
  return steps.every(Boolean) ? steps.map(capital) : [];
}

/**
 * The replies the end of a turn asks for, at most STEPS_MAX, or none. `text` is the turn's last text
 * (a glance's `outcome`), in markdown. Read from its end: the last paragraph, and a list that stands
 * with it. An offer further up has been left behind by what came after it.
 */
export function nextSteps(text) {
  const prose = readableText(String(text ?? "")).replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\s*\1[^\n]*$|$(?![\s\S]))/gm, "\n\n");
  const lines = prose.split("\n").map((l) => l.trimEnd());
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (!lines.length) return [];

  /** Takes the list that ends the lines, with its items in order; none when they end otherwise. */
  const takeList = () => {
    const items = [];
    let i = lines.length;
    while (i > 0 && (ITEM.test(lines[i - 1]) || (items.length && !lines[i - 1].trim()))) {
      i -= 1;
      if (lines[i].trim()) items.unshift(lines[i]);
    }
    if (items.length) lines.length = i;
    return items;
  };
  const sentences = (line) => firstLine(line, 2000).split(/(?<=[.?!])\s+(?=[A-Z“"])/);

  if (ITEM.test(lines.at(-1))) {
    const items = takeList();
    return LIST_LEAD.test(firstLine(lines.at(-1) ?? "", 2000)) ? fromList(items) : [];
  }
  const last = [];
  while (lines.length && lines.at(-1).trim() && !ITEM.test(lines.at(-1))) last.unshift(...sentences(lines.pop()));
  if (WHICH.test(last[0] ?? "")) {
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    const steps = fromList(takeList());
    if (steps.length) return steps;
  }
  return [...new Set(last.flatMap(fromSentence))].slice(0, STEPS_MAX);
}

/**
 * The rows over an answer field: { el, show(steps) }. A press, or Enter on one, puts it in the field
 * (`taken()` then gives the field the keyboard, the page's own way). Up from the empty field goes to
 * them, Down past the last one back.
 */
export function nextRows(doc, field, taken = () => field.focus({ preventScroll: true })) {
  const el = doc.createElement("div");
  el.className = "next";
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", "What to say next");
  el.hidden = true;
  let shown = "";
  const take = (step) => {
    field.value = step;
    field.setSelectionRange(step.length, step.length);
    taken();
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  field.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || field.value || el.hidden) return;
    e.preventDefault();
    el.lastElementChild?.focus();
  });
  el.addEventListener("keydown", (e) => {
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    const at = doc.activeElement;
    if (e.key === "ArrowUp") at?.previousElementSibling?.focus();
    else (at?.nextElementSibling ?? field).focus({ preventScroll: true });
  });
  return {
    el,
    /** Shows these, or nothing. The same ones again change nothing, so a focus on one stays. */
    show(steps) {
      const key = steps.join("\n");
      if (key !== shown) {
        shown = key;
        el.replaceChildren(
          ...steps.map((step) => {
            const b = doc.createElement("button");
            b.type = "button";
            b.className = "next-step quiet";
            b.title = step;
            const arrow = doc.createElement("span");
            arrow.className = "next-mark";
            arrow.setAttribute("aria-hidden", "true");
            arrow.textContent = "↳";
            const words = doc.createElement("span");
            words.className = "next-words";
            words.textContent = step;
            b.append(arrow, words);
            b.addEventListener("click", () => take(step));
            return b;
          }),
        );
      }
      el.hidden = steps.length === 0;
    },
  };
}
