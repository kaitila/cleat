// A turn on the sheet (D0093): what was asked as one quiet line, what came of it in reading size, and
// everything it did behind one line ("The 14 steps"), drawn only when opened. Not the files it changed (D0111).
// While it works: the living mark and the last few steps, fading down. An earlier turn is a quiet
// two-line row that opens in place. chat.js keeps the turns; turns.js works them out of the events.
// Every text is the person's, the agent's or a tool's: it is set as textContent, never as markup.
import { askText } from "./ask.js";
import { cutResult, inputText, relativeTime, resultLine, taskEndText, taskWentWrong, toolLabel, toolSummary, unknownNote } from "./chat-format.js";
import { renderMarkdown } from "./markdown.js";
import { inkView } from "./ink.js";
import { flip } from "./follow.js";
import { messagePictures, setSaid } from "./pictures.js";
import { shortPath } from "./changes.js";
import { agentList, pullLink, queuedList, stateMark, trail } from "./pieces.js";
import { answersList, questionDecidedLabel, questionsOf } from "./questions.js";
import { failure, firstLine } from "./states.js";
import { iconByKey, toolIcon } from "./tool-icons.js";
import { lastCalls, stepsText } from "./turns.js";
import { workingIndicator } from "./working.js";

/** What was asked is one line until opened when it is longer than this, or has more lines. */
export const ASKED_MAX = 96;
/** How many of the last steps fade down under the mark. */
const TRAIL = 2;
/** An error longer than this is cut until the person asks for all of it. */
const ERROR_MAX = 600;
const ERROR_LINES = 8;

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/** Whether what was asked needs opening to be read whole. */
export function askedIsLong(text) {
  return /\n/.test(String(text ?? "").trim()) || oneLine(text).length > ASKED_MAX;
}

/**
 * What the quiet line says of what was asked, under the sheet's title: what the title already says
 * isn't said again, so after a title cut short ("Make the notch's list…") comes the rest of it. "" when the title is all
 * of it, the whole text when the title is the person's own or Claude's.
 */
export function askedRest(text, title) {
  const whole = String(text ?? "").trim();
  const line = whole.split("\n")[0].trim();
  const head = String(title ?? "").trim();
  const stem = head.replace(/…$/, "").trimEnd();
  if (!stem || !line.startsWith(stem)) return whole;
  if (line === head) return whole.slice(line.length).trim();
  // Only a title cut from this: one the person shortened by hand is its own.
  if (!head.endsWith("…") && head.length < 79) return whole;
  let at = stem.length;
  // Cut inside a word: from that word's start.
  if (/\S/.test(line[at] ?? "")) at = line.slice(0, at).search(/\S+$/);
  const rest = whole.slice(at).trim();
  return at > 0 ? `…${rest}` : whole;
}

/** An earlier turn's second line: what came of it, in a few words. */
export function cameOf(turn) {
  if (turn.state === "failed") return failure(turn.error).line;
  if (turn.state === "stopped") return "You stopped it";
  return firstLine(turn.outcome?.text) || NO_WORDS;
}

/** A finished turn that said nothing: no event with text at all. */
export const NO_WORDS = "It finished without a word";

/** How long it took and what it cost, "6m 12s · $0.42": "" when the events don't say (a turn from a terminal). */
export function tookText(turn) {
  const end = turn.events.findLast((e) => e.kind === "result");
  return end ? resultLine({ ...end, ok: true }).split(" · ").slice(1).join(" · ") : "";
}

/** The words on the fold: how many steps, or what else is in there. "" when there is nothing to open. */
export function foldText(turn) {
  if (turn.count > 0) return stepsText(turn.count);
  if (turn.steps.length === 0) return "";
  return turn.steps.some((e) => e.kind === "assistant_text") ? stepsText(0) : turn.steps.length === 1 ? "A note" : "The notes";
}

/** How many of its calls didn't work, beside the fold: "2 didn’t work", "" for none. */
export function failedText(turn) {
  const failed = turn.events.filter((e) => e.kind === "tool_result" && e.isError === true).length;
  return failed ? `${failed} didn’t work` : "";
}

/** The rest of a call's input, without what the row already draws in its own way; undefined when nothing is left. */
export function restOf(input, drawn) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const rest = Object.fromEntries(Object.entries(input).filter(([key]) => !drawn.includes(key)));
  return Object.keys(rest).length ? rest : undefined;
}

const DECIDED = { allow: "Allowed", deny: "Denied" };

/**
 * One turn's element. `session()`: the session it belongs to. `resized()`: after a fold opened or
 * closed, so the page knows whether the person is still at its end. `atEnd()`: whether they are.
 * draw(turn, { text, past, live, title, waiting, step }): `text` is what streams now; `past`: not the
 * newest; `live`: it is happening, so what arrives moves; `title`: the sheet's, not said twice.
 * `giveBack(room, release)`: at a turn's end, `room()` px under it are to go; the page glides to the
 * end there will be and then calls `release()` (follow.js, settle). Default: released at once.
 */
export function turnSheet(doc, { session, resized = () => {}, atEnd = () => true, giveBack = (_room, release) => release() }) {
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const button = (className, text) => {
    const b = h("button", className, text);
    b.type = "button";
    return b;
  };

  const el = h("section", "turn");
  let turn = null;
  let now = {};
  /** An earlier turn opened by the person (or left open as the next one began). */
  let open = false;
  let built = null;

  /**
   * Text that opens and folds with a press, and can be selected all the same: the button, for the
   * keyboard and a screen reader, lies under the words (chat.css .text-toggle). A drag selects, a
   * press that only lets go of a selection does nothing more, and an open one waits a moment before
   * it folds, as a second press may be picking a word.
   */
  function pressable(holder, toggle, isOpen, flip) {
    const picked = () => {
      const s = doc.defaultView.getSelection();
      return !!s && !s.isCollapsed && s.containsNode(holder, true);
    };
    let from = null;
    let folding = 0;
    holder.addEventListener("pointerdown", (e) => (from = { x: e.clientX, y: e.clientY, picked: picked() }));
    holder.addEventListener("click", (e) => {
      clearTimeout(folding);
      const key = e.detail === 0;
      const dragged = from !== null && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4;
      if (!key && (e.detail > 1 || dragged || from?.picked || picked())) return;
      if (key || !isOpen()) return flip();
      folding = setTimeout(() => !picked() && isOpen() && flip(), 250);
    });
  }

  // ---------- an earlier turn, folded ----------

  const row = h("div", "turn-row");
  const rowAsked = h("span", "turn-asked");
  const rowTime = h("time", "turn-when");
  const rowCame = h("span", "turn-came");
  const rowHead = h("span", "turn-head");
  rowHead.append(rowAsked, rowTime);
  const rowToggle = button("text-toggle");
  row.append(rowToggle, rowHead, rowCame);
  pressable(row, rowToggle, () => open, () => {
    setOpen(!open);
    resized();
  });

  function drawRow() {
    const at = turn.endedAt ?? turn.startedAt;
    const asked = open ? String(turn.user?.text ?? "").trim() : oneLine(turn.user?.text);
    setSaid(rowAsked, asked || (turn.user ? "A picture" : "Before this"));
    // The sheet's own time is in its head: an earlier turn says its time only when it is another.
    const when = at === null ? "" : relativeTime(new Date(at).toISOString());
    rowTime.textContent = when === now.when ? "" : when;
    if (at !== null) rowTime.dateTime = new Date(at).toISOString();
    rowCame.textContent = cameOf(turn);
    rowCame.hidden = open;
    rowToggle.setAttribute("aria-expanded", String(open));
    rowToggle.setAttribute("aria-label", open ? "Fold this turn" : `Open this turn: ${firstLine(rowAsked.textContent, 80)}`);
  }

  function setOpen(next) {
    if (open === next) return;
    open = next;
    draw(turn, { ...now, live: false });
    if (open) el.querySelector(":scope > .turn-body")?.classList.add("arrive");
  }

  // ---------- the whole turn ----------

  function build() {
    const body = h("div", "turn-body");
    const pictures = h("div", "turn-pictures");
    const held = h("div", "turn-held");
    const outcome = h("div", "outcome md");
    const note = h("div", "turn-note");
    const work = h("div", "turn-work");
    const links = h("div", "fold-links");
    const fold = button("fold-link");
    const took = h("span", "turn-took");
    const steps = h("div", "turn-steps");
    for (const part of [note, work, steps]) part.hidden = true;
    steps.id = `steps-${(foldSeq += 1)}`;
    fold.setAttribute("aria-controls", steps.id);
    fold.setAttribute("aria-expanded", "false");
    links.append(fold, took);
    body.append(h("p", "asked"), pictures, held, outcome, note, work, links, steps);
    const failed = h("span", "turn-took");
    fold.after(failed);
    const b = { ink: null, failed, body, asked: body.firstElementChild, askedOpen: false, pictures, held, outcome, shown: null, shownText: null, note, noteKey: "", work, working: null, trailKey: "", agentsKey: "", links, fold, took, pull: null, steps, rows: new Map() };
    // What came of it is written into one box (ink.js): what is under it glides down as it grows.
    // Its last words written, a turn that has ended ends on the screen in the same frame (endTurn).
    b.ink = inkView(doc, outcome, {
      around: (change, done) => {
        if (done && b.working && !workGoesOn() && now.live && b.body.isConnected) return endTurn(b, change);
        flip(() => [note, work, links, steps], change);
      },
    });
    fold.addEventListener("click", () => {
      steps.hidden = !steps.hidden;
      fold.setAttribute("aria-expanded", String(!steps.hidden));
      if (!steps.hidden) drawSteps(b, false);
      else {
        steps.replaceChildren();
        b.rows.clear();
      }
      resized();
    });
    const text = turn.user?.text ?? "";
    const pics = turn.user ? messagePictures(turn.user) : null;
    if (pics) pictures.append(pics);
    pictures.hidden = !pics;
    b.askedSays = text;
    return b;
  }

  function drawAsked(b) {
    const text = String(b.askedSays).trim();
    // Said once: the sheet's title is often the first thing asked, word for word.
    const rest = askedRest(text, now.title);
    const long = askedIsLong(rest);
    // Short, it is a line to read; long, a button that opens it.
    if (long !== Boolean(b.askedToggle)) {
      const next = h(long ? "div" : "p", "asked");
      b.askedToggle = long ? button("text-toggle") : null;
      if (long) {
        next.append(b.askedToggle, h("p", "asked-text"));
        pressable(next, b.askedToggle, () => b.askedOpen, () => {
          b.askedOpen = !b.askedOpen;
          drawAsked(b);
          resized();
        });
      }
      b.asked.replaceWith(next);
      b.asked = next;
    }
    // An earlier turn's own row says it already.
    b.asked.hidden = now.past || !rest;
    const words = !long ? rest : b.askedOpen ? text : oneLine(rest);
    const shown = long ? b.asked.lastElementChild : b.asked;
    setSaid(shown, words);
    if (!long) return;
    b.asked.toggleAttribute("data-clip", !b.askedOpen);
    b.askedToggle.setAttribute("aria-expanded", String(b.askedOpen));
    b.askedToggle.setAttribute("aria-label", b.askedOpen ? "Fold what was asked" : "Show all that was asked");
  }

  /** The newest text: streaming, or what was said last. A new one takes the old one's place, unless somebody is reading there. */
  function drawOutcome(b) {
    const streaming = typeof now.text === "string" && now.text !== "";
    // An API error is also the last thing the agent "said": the note says it, in plain words.
    const said = turn.state === "failed" && turn.outcome?.text.trim() === turn.error.trim() ? null : turn.outcome;
    const key = streaming ? "now" : said ? (said.seq ?? "result") : null;
    const text = streaming ? now.text : (said?.text ?? "");
    const same = key === b.shown || (b.shown === "now" && key !== null && text.startsWith((b.shownText ?? "").trimEnd().slice(0, 200)));
    if (!same) {
      if (now.live && b.shown !== null && !atEnd()) {
        const old = b.outcome.cloneNode(true);
        old.classList.remove("arrive");
        b.held.append(old);
      }
    }
    // Written as it comes, and the stored text in the stream's place goes on from it: nothing is drawn twice.
    b.ink.set(text, { streaming, animate: now.live === true });
    b.shown = key;
    b.shownText = text;
    b.outcome.hidden = key === null;
    // What it said on the way to the next step is quieter than what it says at the end.
    const passed = turn.state === "running" && !streaming && turn.outcome !== null && turn.events.findLast((e) => e.kind === "tool_use")?.seq > turn.outcome.seq;
    b.outcome.toggleAttribute("data-passed", passed);
    if (atEnd() || turn.state !== "running") releaseHeld(b);
  }

  function releaseHeld(b) {
    if (b.held.childElementCount && atEnd()) b.held.replaceChildren();
  }

  /** How it ended when it didn't simply finish, or that it finished without saying anything. */
  function drawNote(b) {
    const key = turn.state === "failed" ? `failed ${turn.error}` : turn.state === "stopped" ? "stopped" : turn.state === "done" && !turn.outcome && turn.user ? "none" : "";
    if (key === b.noteKey) return;
    b.noteKey = key;
    b.note.replaceChildren();
    b.note.hidden = key === "";
    b.note.dataset.state = turn.state;
    if (turn.state === "failed") {
      // The same line as everywhere; under it what the line leaves out.
      const { line, more, raw } = failure(turn.error);
      b.note.append(stateMark(doc, "fail", { arrive: now.live }), h("p", "turn-why", line));
      if (more) {
        const { text, cut } = cutResult(more, ERROR_MAX, ERROR_LINES);
        const whole = h("p", "turn-more", text);
        b.note.append(whole);
        if (cut) b.note.append(showAll(whole, more));
      }
      if (raw) b.note.append(rawError(raw));
    } else if (key) b.note.append(h("span", "", turn.state === "stopped" ? "You stopped it here." : `${NO_WORDS}.`));
    if (now.live && key) arrive(b.note);
  }

  /** The error as it came, for who needs its type and its request id. */
  function rawError(raw) {
    const fold = h("details", "fold turn-raw");
    fold.append(h("summary", "", "The full error"), h("pre", "well", raw));
    fold.addEventListener("toggle", resized);
    return fold;
  }

  /** It is at work, or its last words are still being written out: the working line stays under them till then. */
  const workGoesOn = () => turn.state === "running" && now.busy === true;

  function drawWork(b) {
    // Only a turn that finished, and only while it catches up with what came: one stopped or failed ends at once.
    const catching = b.working !== null && turn.state === "done" && now.live === true && !now.past && !(typeof now.text === "string" && now.text !== "") && b.ink.writing;
    const running = workGoesOn() || catching;
    if (!running) {
      if (!b.working) return;
      b.working.stop();
      b.working = null;
      b.trailKey = "";
      b.agentsKey = "";
      // It fades where it was, out of the flow: what came of the turn takes its place at once.
      const ghost = b.work.cloneNode(true);
      ghost.className = "turn-ghost";
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      ghost.style.top = `${b.work.offsetTop}px`;
      b.work.replaceChildren();
      if (now.live) {
        b.body.append(ghost);
        // The steps come up once it has gone, not through it (chat.css).
        const gone = () => {
          if (!ghost.isConnected) return;
          ghost.remove();
          arrive(b.links);
        };
        ghost.addEventListener("animationend", (e) => e.target === ghost && gone());
        setTimeout(gone, 400);
      }
      b.work.hidden = true;
      return;
    }
    b.work.hidden = false;
    if (!b.working) {
      const handed = turn.startedAt !== null && Date.now() - turn.startedAt < 4000;
      b.working = workingIndicator(doc, { drop: handed && now.live });
      // Its clock ticks every second: the page says the step itself, in its one quiet status (chat.js tell).
      b.working.el.removeAttribute("role");
      b.working.el.removeAttribute("aria-label");
      b.work.append(b.working.el);
    }
    // The newest call still without its result is the step under way; the ones before it fade down.
    const results = new Set(turn.events.filter((e) => e.kind === "tool_result").map((e) => e.toolUseId));
    const current = turn.events.findLast((e) => e.kind === "tool_use" && !results.has(e.toolUseId)) ?? null;
    const agents = session()?.agents ?? [];
    b.working.update({ step: current?.name ?? null, input: current?.input, since: turn.startedAt, waiting: now.waiting, word: now.word, agents });
    // The background agents and the replies waiting to go in, under the line, before the steps.
    const queued = session()?.queued ?? [];
    const agentsKey = JSON.stringify([agents, queued]);
    if (agentsKey !== b.agentsKey) {
      const [shown, wasQueued] = b.agentsKey ? JSON.parse(b.agentsKey) : [null, []];
      const was = JSON.stringify(wasQueued);
      b.agentsKey = agentsKey;
      for (const old of b.work.querySelectorAll(".agents")) old.remove();
      const waiting = queuedList(doc, queued);
      // A reply just queued comes in softly, as everything that arrives does.
      if (waiting && now.live && JSON.stringify(queued) !== was) waiting.classList.add("arrive");
      const lists = [agentList(doc, agents, now.live ? shown : null), waiting].filter(Boolean);
      if (lists.length) b.working.el.after(...lists);
    }
    const before = lastCalls(turn, TRAIL + 1, { agents: agents.length > 0 }).filter((e) => e !== current).slice(0, TRAIL);
    const key = before.map((e) => e.seq).join();
    if (key === b.trailKey) return;
    const list = trail(doc, before, session()?.cwd ?? "");
    const grew = now.live && b.trailKey !== "" && before[0]?.seq > Number(b.trailKey.split(",")[0]);
    b.trailKey = key;
    const old = b.work.querySelector(".trail");
    // The oldest step goes: it fades where it was while the one before it settles into its place.
    const gone = grew && old?.childElementCount === TRAIL && before.length === TRAIL ? old.lastElementChild : null;
    old?.remove();
    if (before.length) b.work.append(list);
    if (!grew) return;
    list.classList.add("stepped");
    if (!gone) return;
    gone.classList.add("trail-gone");
    gone.inert = true;
    gone.removeAttribute("title");
    gone.style.top = `${list.lastElementChild.offsetTop}px`;
    list.append(gone);
    const drop = () => gone.remove();
    gone.addEventListener("animationend", drop, { once: true });
    setTimeout(drop, 800);
  }

  function drawFold(b) {
    // At work there is nothing to open before a step has come back.
    const words = turn.state === "running" && b.steps.hidden && !turn.events.some((e) => e.kind === "tool_result") ? "" : foldText(turn);
    const took = tookText(turn);
    const pull = pullLink(doc, turn);
    if (pull?.href !== b.pull?.href) {
      b.pull?.remove();
      b.pull = pull;
      if (pull) b.took.before(pull);
    }
    b.links.hidden = !words && !took && !pull;
    b.fold.hidden = !words;
    if (b.fold.textContent !== words) b.fold.textContent = words;
    b.failed.textContent = words ? failedText(turn) : "";
    b.failed.hidden = !b.failed.textContent;
    b.took.textContent = took;
    if (!b.steps.hidden) drawSteps(b, now.live);
  }

  // ---------- the steps ----------

  /** Every event of the turn that isn't the question, the outcome or the end, in order; the ones already there stay as they are. */
  function drawSteps(b, live) {
    const results = new Map();
    const answers = new Map();
    const called = new Set();
    for (const e of turn.events) {
      if (e.kind === "tool_result") results.set(e.toolUseId, e);
      else if (e.kind === "approval_resolved") answers.set(e.approvalId, e);
      else if (e.kind === "tool_use") called.add(e.toolUseId);
      else if (e.kind === "approval_request") called.add(e.approvalId);
    }
    const over = turn.state !== "running";
    const keep = new Set();
    let at = b.steps.firstElementChild;
    for (const e of turn.steps) {
      // A result is in its call's row, an answer in its question's.
      if (e.kind === "tool_result" && called.has(e.toolUseId)) continue;
      if (e.kind === "approval_resolved" && called.has(e.approvalId)) continue;
      keep.add(e.seq);
      let item = b.rows.get(e.seq);
      if (!item) {
        item = stepOf(e);
        b.rows.set(e.seq, item);
        if (live) item.el.classList.add("arrive");
      }
      item.update?.({ result: results.get(e.toolUseId), answer: answers.get(e.approvalId), over });
      if (item.el === at) at = at.nextElementSibling;
      else b.steps.insertBefore(item.el, at);
    }
    for (const [seq, item] of b.rows) {
      if (keep.has(seq)) continue;
      item.el.remove();
      b.rows.delete(seq);
    }
  }

  /** A quiet row that opens to its body, which is made when it is first opened. */
  function stepRow({ icon, name, action = "", line = "", mono = false, body }) {
    const details = h("details", "tool");
    const summary = h("summary");
    const mark = h("span", "tool-mark small");
    summary.append(icon, h("span", "tool-name", name));
    if (action) summary.append(h("span", "tool-action", action));
    summary.append(h("span", mono ? "tool-line mono" : "tool-line", line), mark);
    details.append(summary);
    let inside = null;
    details.addEventListener("toggle", () => {
      if (details.open && !inside) {
        inside = h("div", "tool-body");
        body(inside);
        details.append(inside);
      }
      resized();
    });
    return { el: details, mark, redraw: () => {
      if (!inside) return;
      inside.replaceChildren();
      body(inside);
    } };
  }

  /** A block of text under its caption, cut when it is long. */
  function block(into, caption, text, className, { whole = false } = {}) {
    const shown = whole ? { text, cut: false } : cutResult(text);
    const pre = h("pre", `${className} well`, shown.text);
    into.append(h("div", "label", caption), pre);
    if (shown.cut) into.append(showAll(pre, text));
  }

  function showAll(pre, full) {
    const all = button("show-all quiet small", "Show all");
    all.addEventListener("click", () => {
      pre.textContent = full;
      all.remove();
      resized();
    });
    return all;
  }

  /** What a call was given: a command as it was typed, an edit as what went and what came, the rest as it is. */
  function inputOf(into, name, input) {
    if (input === undefined) return;
    const fields = typeof input === "object" && input !== null && !Array.isArray(input) ? input : {};
    let drawn = [];
    if (name === "Bash" && typeof fields.command === "string") {
      block(into, typeof fields.description === "string" && fields.description ? fields.description : "Command", fields.command, "tool-input", { whole: true });
      drawn = ["command", "description"];
    } else if (name === "Edit" && typeof fields.file_path === "string" && typeof fields.new_string === "string" && typeof fields.old_string === "string") {
      block(into, "File", fields.file_path, "tool-input");
      if (fields.old_string) block(into, "Before", fields.old_string, "tool-before");
      block(into, "After", fields.new_string, "tool-after");
      drawn = ["file_path", "old_string", "new_string", ...(fields.replace_all === false ? ["replace_all"] : [])];
    } else if (name === "Write" && typeof fields.file_path === "string" && typeof fields.content === "string") {
      block(into, "File", fields.file_path, "tool-input");
      block(into, "Text", fields.content, "tool-after");
      drawn = ["file_path", "content"];
    } else if (name === "ExitPlanMode" && typeof fields.plan === "string") {
      into.append(h("div", "label", "The plan"), markdownBlock(fields.plan));
      drawn = ["plan"];
    }
    const rest = drawn.length ? restOf(input, drawn) : input;
    if (rest !== undefined) block(into, drawn.length ? "With" : "Input", inputText(rest, 2), drawn.length ? "tool-rest" : "tool-input");
  }

  function markdownBlock(text) {
    const md = h("div", "tool-text well md");
    md.append(renderMarkdown(text, doc));
    return md;
  }

  function callRow(e) {
    const { source, action } = toolLabel(e.name);
    let state = { result: undefined, over: false };
    const item = stepRow({
      icon: toolIcon(doc, e.name),
      name: source,
      action,
      // From the session's folder down; its row opens to the whole of it.
      line: shortPath(toolSummary(e.name, e.input), session()?.cwd ?? ""),
      mono: e.name === "Bash",
      body: (into) => {
        inputOf(into, e.name, e.input);
        const { result, over } = state;
        if (!result) into.append(h("div", "label", "Result"), h("p", "tool-none muted small", over ? "No result." : "Not yet."));
        else resultOf(into, result);
      },
    });
    return {
      el: item.el,
      update({ result, over }) {
        if (result === state.result && over === state.over) return;
        state = { result, over };
        // A call the turn ended without a result for was cut off: said on its row, not only inside it.
        item.mark.textContent = result?.isError ? "didn’t work" : !result && over ? "didn’t finish" : "";
        item.el.toggleAttribute("data-error", result?.isError === true || (!result && over));
        item.redraw();
      },
    };
  }

  function resultOf(into, e) {
    const content = typeof e.content === "string" ? e.content : inputText(e.content, 2);
    if (content === "") into.append(h("div", "label", "Result"), h("p", "tool-none muted small", "No output."));
    else block(into, "Result", content, "tool-result");
  }

  /** An approval or the agent's questions, as they were asked and what was answered. */
  function askedRow(e) {
    const ask = askText(e.toolName, e.input, { cwd: session()?.cwd ?? "" });
    const questions = questionsOf(e.toolName, e.input);
    let answer;
    let over = false;
    const item = stepRow({
      icon: iconByKey(doc, "question"),
      name: "Asked you",
      line: ask.question,
      body: (into) => {
        if (questions) return void into.append(answersList(questions, answer?.decision === "allow" ? (answer.answers ?? null) : null));
        if (ask.kind === "plan") into.append(h("div", "label", "The plan"), markdownBlock(ask.full));
        else inputOf(into, e.toolName, e.input);
        if (typeof e.reason === "string" && e.reason) into.append(h("div", "label", "Why it asked"), h("p", "tool-why", e.reason));
      },
    });
    item.el.classList.add("step-ask");
    const say = () => {
      const open = !answer && !over;
      item.mark.textContent = open ? "waiting for you" : (questions ? questionDecidedLabel(answer?.decision) : (DECIDED[answer?.decision] ?? "Not answered")).toLowerCase();
      item.el.dataset.state = answer?.decision ?? (open ? "open" : "unanswered");
    };
    say();
    return {
      el: item.el,
      update(next) {
        if (next.answer === answer && next.over === over) return;
        answer = next.answer;
        over = next.over;
        say();
        item.redraw();
      },
    };
  }

  function stepOf(e) {
    const note = (text) => ({ el: h("p", "step-note", text) });
    switch (e.kind) {
      case "assistant_text": {
        const said = h("div", "step-text md");
        said.append(renderMarkdown(e.text, doc));
        return { el: said };
      }
      case "tool_use":
        return callRow(e);
      case "tool_result": {
        const item = stepRow({ icon: toolIcon(doc, ""), name: "Tool result", line: oneLine(inputText(e.content)).slice(0, 80), body: (into) => resultOf(into, e) });
        if (e.isError) item.mark.textContent = "didn’t work";
        return { el: item.el };
      }
      case "approval_request":
        return askedRow(e);
      case "auto_denied":
        return note([`Wasn’t allowed: ${[toolLabel(e.toolName).source, e.input].filter(Boolean).join(" ")}`, e.reason].filter(Boolean).join(". "));
      case "permission_mode":
        return note(`It runs in ${e.mode} mode, as ${e.requested} isn’t available here: it asks you more often.`);
      case "result":
        return note(resultLine(e));
      case "error":
        return note(((f) => [f.line, f.more].filter(Boolean).join("\n"))(failure(e.message)));
      case "stopped":
        return note("You stopped it here.");
      case "task_ended": {
        const item = note(taskEndText(e));
        item.el.classList.add("step-task");
        item.el.toggleAttribute("data-error", taskWentWrong(e));
        return item;
      }
      default:
        return note(unknownNote(e));
    }
  }

  // ---------- drawing ----------

  function arrive(node) {
    node.classList.remove("arrive");
    void node.offsetWidth;
    node.classList.add("arrive");
  }

  function draw(next, options) {
    turn = next;
    const became = options.past && !now.past && built !== null;
    now = options;
    // The turn just finished stays as it is when the next one begins: nobody loses their place.
    if (became) {
      open = true;
      hold(built, 0);
    }
    el.toggleAttribute("data-past", now.past === true);
    el.toggleAttribute("data-open", !now.past || open);
    if (now.past) {
      drawRow();
      if (row.parentNode !== el) el.prepend(row);
      if (!open) {
        stop();
        built?.body.remove();
        built = null;
        return;
      }
    } else row.remove();
    // Tied up while somebody watches, the turn keeps the height it had until the sheet has come down to its new end.
    const tall = now.live && !now.past && built?.working && !workGoesOn() ? built.body.offsetHeight : 0;
    built ??= build();
    if (built.body.parentNode !== el) el.append(built.body);
    // What a change moves (the working line going, the links coming) glides from where it was (follow.js).
    const b = built;
    const parts = () => (now.live ? [...b.body.children] : []);
    if (tall) b.body.style.minHeight = `${tall}px`;
    flip(parts, () => {
      drawAsked(b);
      drawOutcome(b);
      drawNote(b);
      drawWork(b);
      drawFold(b);
      if (now.past || turn.state === "running") hold(b, 0);
      else if (tall && !b.working) hold(b, tall);
      else if (tall) b.body.style.minHeight = "";
    });
  }

  /** The last words are written into a turn that has ended: the room under them and the working line go together. */
  function endTurn(b, change) {
    const tall = b.body.offsetHeight;
    // Kept from the start: nothing in between is laid out shorter (a clamp of the scroll would jump).
    b.body.style.minHeight = `${tall}px`;
    flip(() => [...b.body.children], () => {
      change();
      drawWork(b);
      drawFold(b);
      hold(b, tall);
    });
  }

  /**
   * The body keeps `px` of height, the room what was at work took, while the sheet comes down to the
   * end it will have without it: at once and in one glide (the page's follower, giveBack), so nothing
   * is left empty and nothing waits. Then the room goes, and nothing moves. A sheet shorter than its
   * window, or one the person has scrolled up, has nothing to come down to: the room goes at once.
   * 0: holds nothing, at once.
   */
  function hold(b, px) {
    const mine = (b.holding = (b.holding ?? 0) + 1);
    if (!px) return void (b.body.style.minHeight = "");
    b.body.style.minHeight = `${px}px`;
    const room = () => (b.holding === mine && b.body.style.minHeight ? Math.max(0, px - natural(b)) : 0);
    giveBack(room, () => {
      if (b.holding !== mine || !b.body.style.minHeight) return;
      // Whatever is left over (the person scrolled on the way) is drawn from where it was: a glide, not a jump.
      flip(() => [el.parentElement], () => (b.body.style.minHeight = ""));
    });
  }

  /** The body's height without what it holds: down to the end of the last part in the flow. */
  function natural(b) {
    let end = 0;
    for (const part of b.body.children) {
      if (part.hidden || part.classList.contains("turn-ghost")) continue;
      end = Math.max(end, part.offsetTop + part.offsetHeight);
    }
    return end + (parseFloat(doc.defaultView.getComputedStyle(b.body).paddingBottom) || 0);
  }

  function stop() {
    built?.working?.stop();
    if (built) built.working = null;
  }

  return {
    el,
    draw,
    /** Puts an earlier turn back to its row. */
    fold() {
      if (now.past) setOpen(false);
    },
    /** What came of it as plain words, for who hears it. */
    outcomeText: () => {
      // All of it, also while the last words are still being written out (ink.js).
      if (!built || built.outcome.hidden) return "";
      const whole = renderMarkdown(built.shownText ?? "", doc);
      return [...whole.childNodes].map((n) => n.textContent.trim()).filter(Boolean).join("\n");
    },
    /** The person is at the end again: what was kept for them to read goes to the steps. */
    settle() {
      if (built) releaseHeld(built);
    },
    /** The step's and the time's clock stops: the page shows something else. */
    stop,
  };
}
let foldSeq = 0;
