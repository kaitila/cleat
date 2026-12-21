// One session's sheet in the open dock (D0093): what was asked, how it goes, what came of it, and the
// steps and the earlier turns behind a quiet link each (not the files it changed: D0111). It draws from the session's
// events (turns.js) and redraws only the parts that changed, so a link opened, a selection and the
// scroll position stay while a turn goes on. dock.js has the head over it and the answer field under it.
// Everything here is untrusted text: it is set as textContent, or drawn by markdown.js.
import { decidedLabel, resultLine, taskEndText, taskWentWrong, toolLabel, toolSummary, unknownNote } from "./chat-format.js";
import { askText } from "./ask.js";
import { shortPath } from "./changes.js";
import { lastCalls, stepsText, turnsOf } from "./turns.js";
import { agentList, pullLink, queuedList, stateMark, trail } from "./pieces.js";
import { renderMarkdown } from "./markdown.js";
import { inkView } from "./ink.js";
import { flip } from "./follow.js";
import { messagePictures, setSaid } from "./pictures.js";
import { answersList, questionDecidedLabel, questionsOf } from "./questions.js";
import { failure, STATES, stepText } from "./states.js";
import { toolIcon } from "./tool-icons.js";
import { workingIndicator } from "./working.js";

/** The most earlier turns the sheet lists; the chat has them all. */
export const EARLIER_MAX = 5;

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * Draws a session into `el`. `onChat()` grows the dock into the chat. `giveBack(room, release)`: at a
 * turn's end `room()` px under it are to go; dock.js glides to the end there will be, then calls
 * `release()` (follow.js, settle). Returns {
 *   show(): another session: everything is emptied,
 *   add(events, whole): more events in seq order; `whole` when they start at the session's first,
 *   stream(text): the answer being written, "" when there is none,
 *   render(session): draws what changed,
 *   pause(): the sheet is out of sight: nothing on it ticks or moves,
 *   status(session): what a screen reader is told of it now, { key, step, text }, or null while nothing
 *     is known: `key` is another when the turn or its state is, `step` the step under way,
 *   result(): the last turn's end in a few words ("Done · 4.2 s"), or "",
 *   error(text): in place of the events that couldn't be read
 * }
 */
export function sheetView(doc, el, { onChat, giveBack = (_room, release) => release() }) {
  const h = (tag, className, text) => {
    const made = doc.createElement(tag);
    if (className) made.className = className;
    if (text !== undefined) made.textContent = text;
    return made;
  };
  const place = (name) => {
    const box = h("div", "sheet-part");
    box.dataset.part = name;
    box.hidden = true;
    el.append(box);
    return box;
  };
  const parts = Object.fromEntries(["asked", "outcome", "work", "ended", "links", "steps", "earlier"].map((name) => [name, place(name)]));
  /** What each part was drawn from: it is drawn again only when that is another. */
  let drawn = {};
  let events = [];
  let whole = true;
  let streamed = "";
  let problem = "";
  /** The links that are open: "steps", "earlier", "asked". */
  let open = new Set();
  let working = null;
  let turns = [];
  let turnsFrom = null;
  let cwd = "";
  /** Something of this session was drawn: until then, what it has is there at once (nothing that was there arrives). */
  let seen = false;
  /** The parts under what came of it: as it is written they glide down, not jump (follow.js, flip). */
  const below = () => [parts.work, parts.ended, parts.links, parts.steps, parts.earlier];
  /** What came of the turn, or what is being written: one box, never drawn again from the start (ink.js). */
  const outcomeBox = h("div", "outcome md");
  /** The session last drawn, and whether a draw is under way. */
  let last = null;
  let drawing = false;
  // The last words written into a turn that has ended: it ends on the screen in the same frame (endTurn).
  const ink = inkView(doc, outcomeBox, {
    around: (change, done) => {
      if (done && !drawing && working && seen && !isLive(last)) return endTurn(change);
      flip(below, change);
    },
  });
  const isLive = (session) => session?.status === "running" || session?.status === "waiting_approval";

  /**
   * The turn's end, while the person watches: the working line fades where it was, and the sheet keeps
   * the height it had until the page has come down to the end it will have (giveBack), at once and in
   * one glide. Then the room goes, and nothing moves. `change` (the last words, the room ink kept under
   * them) is made in the same frame.
   */
  let holding = 0;
  function endTurn(change) {
    flip(() => Object.values(parts), () => {
      endWork();
      change();
      drawing = true;
      try {
        draw(last);
      } finally {
        drawing = false;
      }
    });
  }
  /** The working line goes: it fades where it was, and the sheet keeps the room it took (see endTurn). */
  function endWork() {
    const tall = el.offsetHeight;
    el.style.minHeight = `${tall}px`;
    if (!parts.work.hidden && parts.work.childElementCount > 0) ghost(parts.work);
    pause();
    part("work", null);
    const mine = (holding += 1);
    const room = () => (holding === mine && el.style.minHeight ? Math.max(0, tall - natural()) : 0);
    giveBack(room, () => {
      if (holding !== mine || !el.style.minHeight) return;
      // Whatever is left over (the person scrolled on the way) is drawn from where it was.
      flip(() => Object.values(parts), () => (el.style.minHeight = ""));
    });
  }
  /** The room is let go of at once: another session, or the sheet out of sight. */
  function letGo() {
    holding += 1;
    el.style.minHeight = "";
  }
  /** The sheet's height without what it holds: down to the end of the last part in the flow. */
  function natural() {
    let end = 0;
    for (const box of Object.values(parts)) if (!box.hidden) end = Math.max(end, box.offsetTop + box.offsetHeight);
    return end + (parseFloat(doc.defaultView.getComputedStyle(el).paddingBottom) || 0);
  }

  /** Markdown as the words it shows. */
  function plain(text) {
    if (!text) return "";
    const box = h("div");
    box.append(renderMarkdown(text, doc));
    return box.textContent.trim();
  }

  /** A copy of `box` that fades out where it is, over what takes its place. */
  function ghost(box) {
    const copy = box.cloneNode(true);
    copy.className = "sheet-ghost";
    copy.removeAttribute("data-part");
    copy.inert = true;
    copy.setAttribute("aria-hidden", "true");
    copy.style.top = `${box.offsetTop}px`;
    el.append(copy);
    // The sheet holds the room it took (endTurn): gone, nothing moves.
    const gone = () => copy.remove();
    copy.addEventListener("animationend", (e) => e.target === copy && gone());
    doc.defaultView.setTimeout(gone, 600);
  }

  function part(name, key, fill) {
    if (drawn[name] === key) return;
    drawn[name] = key;
    const made = key === null ? [] : fill().filter(Boolean);
    parts[name].replaceChildren(...made);
    parts[name].hidden = made.length === 0;
  }

  function markdown(text, className, streaming = false) {
    const box = h("div", className);
    box.append(renderMarkdown(text, doc, { streaming }));
    return box;
  }

  /** What the person asked: one line, all of it on a press. */
  function askedLine(user) {
    const line = h("button", "asked");
    setSaid(line, user.text);
    line.type = "button";
    const set = (on) => {
      line.toggleAttribute("data-clip", !on);
      line.setAttribute("aria-expanded", String(on));
    };
    set(false);
    line.addEventListener("click", () => set(line.hasAttribute("data-clip")));
    return line;
  }

  const didnt = (error) => {
    const line = h("p", "didnt");
    const { line: words, more, raw } = failure(error);
    const said = h("span", "didnt-words", words);
    if (more) said.append(h("span", "didnt-more", more));
    line.append(stateMark(doc, "fail"), said);
    if (raw) line.title = raw;
    return line;
  };

  /** A decided approval, or a call denied without asking: one quiet line, whole on its tooltip. */
  function saidLine(word, text, title = text) {
    const row = h("div", "tool-row");
    const what = h("span", "tool-line", oneLine(text));
    what.title = title;
    row.append(h("span", "tool-name", word), what);
    return row;
  }

  /** A turn's steps, each in its place: calls, words said on the way, and what the person decided. */
  function stepsOf(turn, cwd = "") {
    const failed = new Set(turn.events.filter((e) => e.kind === "tool_result" && e.isError).map((e) => e.toolUseId));
    const decided = new Map(turn.events.filter((e) => e.kind === "approval_resolved").map((e) => [e.approvalId, e]));
    const made = [];
    for (const e of turn.steps) {
      if (e.kind === "tool_use") {
        const row = h("div", "tool-row");
        const { source, action } = toolLabel(e.name);
        row.append(toolIcon(doc, e.name), h("span", "tool-name", source));
        if (action) row.append(h("span", "tool-action", action));
        const summary = shortPath(toolSummary(e.name, e.input), cwd);
        const line = h("span", e.name === "Bash" ? "tool-line mono" : "tool-line", summary);
        line.title = summary;
        row.append(line);
        if (failed.has(e.toolUseId)) row.append(h("span", "tool-mark", "didn’t work"));
        made.push(row);
      } else if (e.kind === "assistant_text") made.push(markdown(e.text, "said md"));
      else if (e.kind === "approval_request") {
        const answer = decided.get(e.approvalId);
        const questions = questionsOf(e.toolName, e.input);
        // Still open: it is asked under the sheet, where it is answered.
        if (!answer && turn.state === "running") continue;
        if (questions) {
          const box = h("div", "said-answers");
          box.append(h("span", "muted small", questionDecidedLabel(answer?.decision)), answersList(questions, answer?.decision === "allow" ? answer.answers : null));
          made.push(box);
        } else {
          const ask = askText(e.toolName, e.input);
          made.push(saidLine(decidedLabel(answer?.decision), ask.full, [ask.full, e.reason].filter(Boolean).join("\n\n")));
        }
      } else if (e.kind === "auto_denied") made.push(saidLine("Not allowed", [e.input || e.toolName, e.reason].filter(Boolean).join(": ")));
      else if (e.kind === "task_ended") {
        const line = h("div", "muted small task-end", taskEndText(e));
        line.toggleAttribute("data-error", taskWentWrong(e));
        made.push(line);
      } else if (e.kind !== "approval_resolved" && e.kind !== "tool_result") made.push(h("div", "muted small", unknownNote(e)));
    }
    return made;
  }

  /** A turn before the newest: what was asked, what came of it, and its own steps. */
  function earlierTurn(turn) {
    const box = h("section", "earlier-turn");
    if (turn.user) {
      box.append(askedLine(turn.user));
      const pictures = messagePictures(turn.user);
      if (pictures) box.append(pictures);
    }
    if (turn.outcome) box.append(markdown(turn.outcome.text, "said md"));
    if (turn.state === "failed") box.append(didnt(turn.error));
    if (turn.state === "stopped") box.append(h("p", "muted small", "You stopped it"));
    if (turn.steps.length) {
      const fold = h("details", "fold");
      fold.append(h("summary", "", stepsText(turn.count)));
      fold.addEventListener("toggle", () => fold.open && fold.childElementCount === 1 && fold.append(...stepsOf(turn, cwd)));
      box.append(fold);
    }
    return box;
  }

  function link(name, text) {
    const b = h("button", "fold-link", text);
    b.type = "button";
    b.dataset.opens = name;
    b.setAttribute("aria-expanded", String(open.has(name)));
    b.addEventListener("click", () => {
      if (!open.delete(name)) open.add(name);
      b.setAttribute("aria-expanded", String(open.has(name)));
      renderFolds();
      if (open.has(name)) parts[name].scrollIntoView({ block: "nearest" });
    });
    return b;
  }

  /** What the links open, drawn only while it is open. */
  function renderFolds() {
    const turn = turns.at(-1);
    part("steps", turn && open.has("steps") ? `${turn.events.at(-1)?.seq}` : null, () => stepsOf(turn, cwd));
    part("earlier", turns.length > 1 && open.has("earlier") ? `${turns.length}:${whole}` : null, () => {
      const before = turns.slice(0, -1).filter((t) => t.user);
      const made = before.slice(-EARLIER_MAX).reverse().map(earlierTurn);
      if (!whole || before.length > EARLIER_MAX) {
        const more = h("button", "fold-link", "All of it, in the chat");
        more.type = "button";
        more.addEventListener("click", () => onChat());
        made.push(more);
      }
      return made;
    });
  }

  function pause() {
    working?.leave();
    working?.el.remove();
    working = null;
    drawn.work = undefined;
  }

  function draw(session) {
    last = session;
    cwd = session?.cwd ?? "";
    const live = isLive(session);
    if (turnsFrom !== events || turns.at(-1)?.state === "running" !== live) {
      turns = turnsOf(events, { live });
      turnsFrom = events;
    }
    const turn = turns.at(-1) ?? null;
    const user = turn?.user ?? null;
    // The title is the first message's own words: said once.
    const said = user && oneLine(user.text) !== oneLine(session?.title);
    part("asked", user ? `${user.seq}:${said}` : null, () => [said ? askedLine(user) : null, messagePictures(user)]);

    // At work: the living mark with the step under way or a sea word, then the last steps before it.
    // While it waits for the person, the question under the sheet says so: only the steps are here.
    if (live && turn) {
      const done = new Set(turn.events.filter((e) => e.kind === "tool_result").map((e) => e.toolUseId));
      const calls = lastCalls(turn, 4, { agents: (session.agents ?? []).length > 0 });
      const waiting = session.status === "waiting_approval";
      const step = waiting ? undefined : calls.find((c) => !done.has(c.toolUseId));
      if (waiting) pause();
      else if (!working) {
        working = workingIndicator(doc);
        // Its clock ticks every second: the page says the step itself, in its one quiet status (dock.js, tell).
        working.el.removeAttribute("role");
        working.el.removeAttribute("aria-label");
        parts.work.replaceChildren(working.el);
        parts.work.hidden = false;
        drawn.work = undefined;
      }
      const agents = session.agents ?? [];
      working?.update({ step: step ? String(step.name ?? "Tool") : null, input: step?.input, since: turn.startedAt, waiting: false, agents });
      // The call that waits is asked under the sheet, whole: not said twice.
      const before = calls.filter((c) => (waiting ? done.has(c.toolUseId) : c !== step)).slice(0, 2);
      // The background agents come under the line, before the steps.
      const queued = session.queued ?? [];
      const key = `${before.map((c) => c.toolUseId).join()} ${JSON.stringify([agents, queued])}`;
      if (drawn.work !== key) {
        drawn.work = key;
        const lists = [agentList(doc, agents, drawn.agents ?? null), queuedList(doc, queued)].filter(Boolean);
        drawn.agents = agents;
        parts.work.replaceChildren(...(working ? [working.el] : []), ...lists, ...(before.length ? [trail(doc, before, cwd)] : []));
        parts.work.hidden = parts.work.childElementCount === 0;
      }
    } else if (working && seen && streamed === "" && turn?.state === "done" && ink.writing) {
      // Its last words are still being written: the working line stays under them till then (endTurn).
    } else if (seen && !parts.work.hidden && parts.work.childElementCount > 0) endWork();
    else {
      pause();
      part("work", null);
    }

    // Written now, or the stored text in the stream's place: it goes on from what is shown (ink.js).
    const text = streamed || turn?.outcome?.text || "";
    if (text && outcomeBox.parentNode !== parts.outcome) parts.outcome.replaceChildren(outcomeBox);
    parts.outcome.hidden = !text;
    ink.set(text, { streaming: streamed !== "", animate: seen && (live || streamed !== "") });
    part("ended", problem || (turn?.state === "failed" ? `f${turn.events.at(-1).seq}` : null), () => [problem ? h("p", "muted", problem) : didnt(turn.error)]);

    // While it works the last steps are in sight: the link comes with the ones before them.
    const steps = turn && turn.steps.length && (!live || turn.count > 3) ? stepsText(turn.count) : "";
    const before = turns.slice(0, -1).filter((t) => t.user).length;
    const earlier = before ? (whole ? `${before} earlier ${before === 1 ? "turn" : "turns"}` : "Earlier turns") : "";
    const pull = live ? null : pullLink(doc, turn);
    part("links", steps || earlier || pull ? `${steps}|${earlier}|${pull?.href ?? ""}` : null, () => {
      const links = h("div", "fold-links");
      if (steps) links.append(link("steps", steps));
      if (pull) links.append(pull);
      if (earlier) links.append(link("earlier", earlier));
      return [links];
    });
    renderFolds();
  }

  return {
    show() {
      pause();
      letGo();
      events = [];
      whole = true;
      streamed = "";
      problem = "";
      seen = false;
      ink.clear();
      for (const old of el.querySelectorAll(":scope > .sheet-ghost")) old.remove();
      open = new Set();
      drawn = {};
      turns = [];
      turnsFrom = null;
      for (const box of Object.values(parts)) {
        box.replaceChildren();
        box.hidden = true;
      }
    },
    add(more, fromStart = whole) {
      if (events.length === 0) whole = fromStart;
      if (more.length) events = [...events, ...more];
      problem = "";
    },
    stream(text) {
      streamed = text;
    },
    error(text) {
      problem = text;
    },
    render(session) {
      // What moved because of what changed glides from where it was (follow.js): a step, the end of a turn.
      flip(() => Object.values(parts), () => this.draw(session));
      seen = seen || events.length > 0;
    },
    draw(session) {
      drawing = true;
      try {
        draw(session);
      } finally {
        drawing = false;
      }
    },
    pause() {
      pause();
      ink.stop();
      letGo();
    },
    status(session) {
      const turn = turns.at(-1);
      if (!turn) return null;
      const state = session.status === "waiting_approval" ? "waiting" : turn.state;
      // A task just handed over, before its status has come: nothing has come of it yet.
      if (state === "done" && turn.events.length === 1) return null;
      const call = state === "running" ? turn.events.findLast((e) => e.kind === "tool_use") : null;
      const step = call ? stepText(call.name, call.input) : "";
      const text = {
        waiting: () => STATES.needs.name,
        running: () => step || STATES.running.name,
        failed: () => failure(turn.error).line,
        stopped: () => STATES.stopped.name,
        done: () => plain(turn.outcome?.text) || STATES.tied.name,
      }[state]();
      return { key: `${turns.length} ${state}`, step, text };
    },
    result() {
      const end = turns.at(-1)?.events.findLast((e) => e.kind === "result");
      return end ? resultLine(end) : "";
    },
  };
}
