// The working line at the end of a stream while a turn runs (D0051, D0053, D0093), shared by the chat
// view and the dock: the living mark (ledge.js), the step under way in plain words with its icon
// ("Editing notch.ts"), or between steps one sea word, and how long the turn has run. An icon makes
// its one move as its step begins. The element comes from the page's #working-template; its text is
// set as textContent.
import { elapsedLabel, workingWord } from "./chat-format.js";
import { ledge, setMove } from "./ledge.js";
import { agentsText, stepText } from "./states.js";
import { playIcon, toolIcon } from "./tool-icons.js";

/** How long a sea word stays before the next one. */
export const WORD_MS = 9000;
/** How often the time and the word are looked at. */
const TICK_MS = 1000;

/** How long the dot's fall keeps the mark before it dives (--dur-drop-in, 1560ms, and a short rest). */
const DROP_MS = 1800;

/** Plays a one-off animation class again from its start. */
function replay(node, name) {
  node.classList.remove(name);
  void node.offsetWidth;
  node.classList.add(name);
}

/**
 * A new working line: { el, update({ step, input, since, waiting, word, agents }), leave(), stop() }. `agents`: how many
 * background agents the turn waits on; with no step under way the line says so. `step` and `input`: the
 * call under way, or null; `word`: the sea word to keep to (the one the session's row says), else they take turns; `since`: when the turn began (ms), or null for no time; `waiting`: it waits
 * for the person, so the mark is the buoy and the words say so. `leave` fades it out and removes it;
 * `stop` only stops its clock, for a page that takes it away itself. `drop`: the task was handed over
 * just now, so the dot falls and settles once before it begins to dive.
 */
export function workingIndicator(doc, { drop = false } = {}) {
  const el = doc.getElementById("working-template").content.firstElementChild.cloneNode(true);
  const icon = el.querySelector(".working-step");
  const label = el.querySelector(".working-word");
  const time = el.querySelector(".working-time");
  const mark = ledge(doc, drop ? "drop" : "dives");
  let dropping = drop;
  if (drop) setTimeout(() => {
    dropping = false;
    if (!now.waiting) setMove(mark, "dives");
  }, DROP_MS);
  el.querySelector(".working-mark").append(mark);
  let now = { step: null, input: undefined, since: null, waiting: false, word: "", agents: [] };
  let word = workingWord();
  let wordAt = Date.now();
  let shown = "";
  let shownIcon = "";

  function draw() {
    const at = Date.now();
    if (!now.step && at - wordAt >= WORD_MS) {
      word = workingWord(Math.random(), word);
      wordAt = at;
    }
    const text = now.waiting ? "Waiting for you" : now.step ? stepText(now.step, now.input) : now.agents.length ? agentsText(now.agents) : now.word || word;
    if (text !== shown) {
      shown = text;
      label.textContent = text;
      replay(label, "swap");
    }
    const iconName = now.waiting ? "" : (now.step ?? "");
    if (iconName !== shownIcon) {
      shownIcon = iconName;
      icon.replaceChildren(...(iconName ? [toolIcon(doc, iconName)] : []));
      icon.hidden = !iconName;
      if (iconName) playIcon(icon.firstElementChild);
    }
    const elapsed = now.since === null ? "" : elapsedLabel(at - now.since);
    if (time.textContent !== elapsed) time.textContent = elapsed;
    time.hidden = elapsed === "";
  }

  const timer = setInterval(draw, TICK_MS);

  return {
    el,
    update(next) {
      // Back between steps: the sea word starts its own few seconds again.
      if (now.step && !next.step) wordAt = Date.now();
      now = { step: next.step ?? null, input: next.input, since: Number.isFinite(next.since) ? next.since : null, waiting: next.waiting === true, word: next.word ?? "", agents: next.agents ?? [] };
      el.toggleAttribute("data-asking", now.waiting);
      if (!dropping || now.waiting) setMove(mark, now.waiting ? "buoy" : "dives");
      draw();
    },
    stop: () => clearInterval(timer),
    leave() {
      clearInterval(timer);
      if (!el.isConnected) return;
      el.classList.add("leaving");
      const gone = () => el.remove();
      el.addEventListener("animationend", (e) => e.target === el && gone());
      setTimeout(gone, 600);
    },
  };
}
