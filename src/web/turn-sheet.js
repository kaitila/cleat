// A turn on the sheet (D0093): what was asked as one quiet line, what came of it in reading size,
// the files it changed, and everything it did behind one line ("The 14 steps"), drawn only when opened.
// While it works: the living mark and the last few steps, fading down. An earlier turn is a quiet
// two-line row that opens in place. chat.js keeps the turns; turns.js works them out of the events.
// Every text is the person's, the agent's or a tool's: it is set as textContent, never as markup.
import { askText } from "./ask.js";
import { cutResult, inputText, relativeTime, resultLine, toolLabel, toolSummary, unknownNote } from "./chat-format.js";
import { renderMarkdown } from "./markdown.js";
import { messagePictures } from "./pictures.js";
import { changedList, stateMark, trail } from "./pieces.js";
import { answersList, questionDecidedLabel, questionsOf } from "./questions.js";
import { firstLine, STATES } from "./states.js";
import { iconByKey, toolIcon } from "./tool-icons.js";
import { lastCalls, stepsText } from "./turns.js";
import { workingIndicator } from "./working.js";

/** What was asked is one line until opened when it is longer than this, or has more lines. */
export const ASKED_MAX = 96;
/** How many of the last steps fade down under the mark. */
const TRAIL = 3;
/** An error longer than this is cut until the person asks for all of it. */
const ERROR_MAX = 600;
const ERROR_LINES = 8;

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/** Whether what was asked needs opening to be read whole. */
export function askedIsLong(text) {
  return /\n/.test(String(text ?? "").trim()) || oneLine(text).length > ASKED_MAX;
}

/** An earlier turn's second line: what came of it, in a few words. */
export function cameOf(turn) {
  if (turn.state === "failed") {
    const why = firstLine(turn.error, 100).replace(/\.$/, "");
    return why ? `${STATES.failed.name}: ${why}` : STATES.failed.name;
  }
  if (turn.state === "stopped") return "You stopped it";
  return firstLine(turn.outcome?.text) || NO_WORDS;
}

/** A finished turn that said nothing: no event with text at all. */
export const NO_WORDS = "It finished without a word";

/** How long it took and what it cost, "6 min 12 s · $0.42": "" when the events don't say (a turn from a terminal). */
export function tookText(turn) {
  const end = turn.events.findLast((e) => e.kind === "result");
  // Under a second says nothing.
  return end ? resultLine({ ...end, ok: true, durationMs: end.durationMs >= 1000 ? end.durationMs : undefined }).split(" · ").slice(1).join(" · ") : "";
}

/** The words on the fold: how many steps, or what else is in there. "" when there is nothing to open. */
export function foldText(turn) {
  if (turn.count > 0) return stepsText(turn.count);
  if (turn.steps.length === 0) return "";
  return turn.steps.some((e) => e.kind === "assistant_text") ? stepsText(0) : turn.steps.length === 1 ? "A note" : "The notes";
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
 */
export function turnSheet(doc, { session, resized = () => {}, atEnd = () => true }) {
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

  // ---------- an earlier turn, folded ----------

  const row = button("turn-row");
  const rowAsked = h("span", "turn-asked");
  const rowTime = h("time", "turn-when");
  const rowCame = h("span", "turn-came");
  const rowHead = h("span", "turn-head");
  rowHead.append(rowAsked, rowTime);
  row.append(rowHead, rowCame);
  row.addEventListener("click", () => {
    // Text being selected in it is not a press.
    if (open && doc.defaultView.getSelection()?.toString()) return;
    setOpen(!open);
    resized();
  });

  function drawRow() {
    const at = turn.endedAt ?? turn.startedAt;
    rowAsked.textContent = open ? String(turn.user?.text ?? "").trim() : oneLine(turn.user?.text);
    if (!rowAsked.textContent) rowAsked.textContent = turn.user ? "A picture" : "Before this";
    // The sheet's own time is in its head: an earlier turn says its time only when it is another.
    const when = at === null ? "" : relativeTime(new Date(at).toISOString());
    rowTime.textContent = when === now.when ? "" : when;
    if (at !== null) rowTime.dateTime = new Date(at).toISOString();
    rowCame.textContent = cameOf(turn);
    rowCame.hidden = open;
    row.setAttribute("aria-expanded", String(open));
    row.title = open ? "Fold it" : "";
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
    const asked = button("asked");
    const pictures = h("div", "turn-pictures");
    const held = h("div", "turn-held");
    const outcome = h("div", "outcome md");
    const note = h("div", "turn-note");
    const work = h("div", "turn-work");
    const changed = h("div", "turn-changed");
    const links = h("div", "fold-links");
    const fold = button("fold-link");
    const took = h("span", "turn-took");
    const steps = h("div", "turn-steps");
    for (const part of [note, work, changed, steps]) part.hidden = true;
    steps.id = `steps-${(foldSeq += 1)}`;
    fold.setAttribute("aria-controls", steps.id);
    fold.setAttribute("aria-expanded", "false");
    links.append(fold, took);
    body.append(asked, pictures, held, outcome, note, work, changed, links, steps);
    const b = { body, asked, askedOpen: false, pictures, held, outcome, shown: null, shownText: null, note, noteKey: "", work, working: null, trailKey: "", changed, changedKey: "", links, fold, took, steps, rows: new Map() };
    asked.addEventListener("click", () => {
      if (b.askedOpen && doc.defaultView.getSelection()?.toString()) return;
      b.askedOpen = !b.askedOpen;
      drawAsked(b);
      resized();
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
    // Said once: the sheet's title is often the first thing asked, word for word.
    b.askedSays = text;
    return b;
  }

  function drawAsked(b) {
    const text = String(b.askedSays).trim();
    const long = askedIsLong(text);
    // An earlier turn's own row says it already.
    b.asked.hidden = now.past || !text || (!long && oneLine(text) === oneLine(now.title));
    b.asked.disabled = !long;
    b.asked.toggleAttribute("data-clip", long && !b.askedOpen);
    b.asked.textContent = long && !b.askedOpen ? oneLine(text) : text;
    if (long) b.asked.setAttribute("aria-expanded", String(b.askedOpen));
    else b.asked.removeAttribute("aria-expanded");
    b.asked.title = long && !b.askedOpen ? "Show all of it" : "";
  }

  /** The newest text: streaming, or what was said last. A new one takes the old one's place, unless somebody is reading there. */
  function drawOutcome(b) {
    const streaming = typeof now.text === "string" && now.text !== "";
    const key = streaming ? "now" : turn.outcome ? (turn.outcome.seq ?? "result") : null;
    const text = streaming ? now.text : (turn.outcome?.text ?? "");
    const same = key === b.shown || (b.shown === "now" && key !== null && text.startsWith((b.shownText ?? "").trimEnd().slice(0, 200)));
    if (!same) {
      if (now.live && b.shown !== null && !atEnd()) {
        const old = b.outcome.cloneNode(true);
        old.classList.remove("arrive");
        b.held.append(old);
      }
      if (now.live && key !== null) arrive(b.outcome);
    }
    if (text !== b.shownText || streaming !== (b.shown === "now")) b.outcome.replaceChildren(renderMarkdown(text, doc, { streaming }));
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
      const { text, cut } = cutResult(turn.error.trim(), ERROR_MAX, ERROR_LINES);
      // The head says it didn't finish: here it is why.
      b.note.append(stateMark(doc, "fail", { arrive: now.live }));
      if (!text) b.note.append(h("span", "turn-why", STATES.failed.name));
      else {
        const why = h("p", "turn-why", text);
        b.note.append(why);
        if (cut) b.note.append(showAll(why, turn.error.trim()));
      }
    } else if (key) b.note.append(h("span", "", turn.state === "stopped" ? "You stopped it here." : `${NO_WORDS}.`));
    if (now.live && key) arrive(b.note);
  }

  function drawWork(b) {
    const running = turn.state === "running" && now.busy === true;
    if (!running) {
      if (!b.working) return;
      b.working.stop();
      b.working = null;
      b.trailKey = "";
      // It fades where it was, out of the flow: what came of the turn takes its place at once.
      const ghost = b.work.cloneNode(true);
      ghost.className = "turn-ghost";
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      ghost.style.top = `${b.work.offsetTop}px`;
      b.work.replaceChildren();
      if (now.live) {
        b.body.append(ghost);
        // What changed and the steps come up once it has gone, not through it (chat.css).
        const gone = () => {
          if (!ghost.isConnected) return;
          ghost.remove();
          for (const part of [b.changed, b.links]) arrive(part);
        };
        setTimeout(gone, 400);
        ghost.addEventListener("animationend", (e) => e.target === ghost && gone());
      }
      b.work.hidden = true;
      return;
    }
    b.work.hidden = false;
    if (!b.working) {
      const handed = turn.startedAt !== null && Date.now() - turn.startedAt < 4000;
      b.working = workingIndicator(doc, { drop: handed && now.live });
      b.work.append(b.working.el);
    }
    // The newest call still without its result is the step under way; the ones before it fade down.
    const results = new Set(turn.events.filter((e) => e.kind === "tool_result").map((e) => e.toolUseId));
    const current = turn.events.findLast((e) => e.kind === "tool_use" && !results.has(e.toolUseId)) ?? null;
    b.working.update({ step: current?.name ?? null, input: current?.input, since: turn.startedAt, waiting: now.waiting, word: now.word });
    const before = lastCalls(turn, TRAIL + 1).filter((e) => e !== current).slice(0, TRAIL);
    const key = before.map((e) => e.seq).join();
    if (key === b.trailKey) return;
    const list = trail(doc, before);
    const grew = now.live && b.trailKey !== "" && before[0]?.seq > Number(b.trailKey.split(",")[0]);
    b.trailKey = key;
    b.work.querySelector(".trail")?.remove();
    if (before.length) b.work.append(list);
    if (grew) list.classList.add("stepped");
  }

  function drawChanged(b) {
    // The numbers are the whole turn's: only once it has ended.
    const key = turn.state === "running" ? "" : String(turn.events.at(-1)?.seq ?? 0);
    if (key === b.changedKey) return;
    b.changedKey = key;
    b.changed.replaceChildren();
    const list = key ? changedList(doc, turn.changes, session()?.cwd ?? "") : null;
    b.changed.hidden = !list;
    if (!list) return;
    b.changed.append(list);
    if (now.live) arrive(b.changed);
  }

  function drawFold(b) {
    // At work there is nothing to open before a step has come back.
    const words = turn.state === "running" && b.steps.hidden && !turn.events.some((e) => e.kind === "tool_result") ? "" : foldText(turn);
    const took = tookText(turn);
    b.links.hidden = !words && !took;
    b.fold.hidden = !words;
    if (b.fold.textContent !== words) b.fold.textContent = words;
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

  /** A path inside the session's folder, from that folder on; its row opens to the whole of it. */
  function inFolder(line) {
    const cwd = (session()?.cwd ?? "").replace(/[\\/]+$/, "");
    return cwd && line.startsWith(cwd) && /^[\\/]./.test(line.slice(cwd.length)) ? line.slice(cwd.length + 1) : line;
  }

  function callRow(e) {
    const { source, action } = toolLabel(e.name);
    let state = { result: undefined, over: false };
    const item = stepRow({
      icon: toolIcon(doc, e.name),
      name: source,
      action,
      line: inFolder(toolSummary(e.name, e.input)),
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
        item.mark.textContent = result?.isError ? "didn’t work" : "";
        item.el.toggleAttribute("data-error", result?.isError === true);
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
        return note(`${STATES.failed.name}: ${e.message}`);
      case "stopped":
        return note("You stopped it here.");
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
      built.body.style.minHeight = "";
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
    // Tied up while somebody watches, the turn keeps the height it had: nothing above it moves.
    const tall = now.live && built?.working && turn.state !== "running" ? built.body.offsetHeight : 0;
    built ??= build();
    if (built.body.parentNode !== el) el.append(built.body);
    drawAsked(built);
    drawOutcome(built);
    drawNote(built);
    drawWork(built);
    drawChanged(built);
    drawFold(built);
    if (tall || turn.state === "running") built.body.style.minHeight = tall ? `${tall}px` : "";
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
    /** The person is at the end again: what was kept for them to read goes to the steps. */
    settle() {
      if (built) releaseHeld(built);
    },
    /** The step's and the time's clock stops: the page shows something else. */
    stop,
  };
}
let foldSeq = 0;
