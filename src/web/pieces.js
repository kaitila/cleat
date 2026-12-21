// The sheet's and the lists' pieces as elements (D0093): drawn once here, so the notch and the chat
// view show the same thing. base.css has their look, states.js and changes.js their words.
// Every text is set as textContent: titles, commands and paths are untrusted.
import { shortPath } from "./changes.js";
import { toolLabel, toolSummary } from "./chat-format.js";
import { inSight, spring } from "./gone.js";
import { ledge } from "./ledge.js";
import { renderMarkdown } from "./markdown.js";
import { metaParts, STATES, stepText } from "./states.js";
import { iconByKey, playIcon, toolIcon } from "./tool-icons.js";
import { pullRequest } from "./turns.js";
import { moreQuestion, moreText, readableText, saysAll, sizeText, textParts } from "./visible.js";

function h(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const SAYS = { run: STATES.running.name, ask: STATES.needs.name, done: STATES.tied.name, fail: STATES.failed.name, stop: STATES.stopped.name };

/**
 * A state's mark, always the same 7px wide so titles line up: "run", "ask", "done", "fail", "stop", "none"
 * (markOf in states.js). `living`: "run" as the tiny living Ledge instead of a fog dot. `arrive`: it
 * has just changed, so it makes its one small move. Its name is there for a screen reader.
 */
export function stateMark(doc, mark, { living = false, arrive = false } = {}) {
  const el = h(doc, "span", "state-mark");
  name(el, mark);
  if (arrive) el.setAttribute("data-in", "");
  if (mark === "run" && living) el.append(ledge(doc, "dives"));
  return el;
}

/** The mark's name and its look: data-shape is the last mark it drew, so one gone to "none" fades away as itself. */
function name(el, mark) {
  el.dataset.mark = mark;
  if (mark !== "none") el.dataset.shape = mark;
  if (Object.hasOwn(SAYS, mark)) {
    el.removeAttribute("aria-hidden");
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", SAYS[mark]);
  } else {
    el.removeAttribute("role");
    el.removeAttribute("aria-label");
    el.setAttribute("aria-hidden", "true");
  }
}

const stillPrefers = (doc) => doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
/** The mark's own transitions under way (its ::after's). */
const morphs = (el) => el.getAnimations({ subtree: true }).filter((a) => a.effect?.pseudoElement === "::after" && typeof a.transitionProperty === "string");
/** Where the Ledge's dot is from the mark's middle, in px: the way it glides to become the mark, or from it. */
function dotFrom(living, el) {
  const dot = living.querySelector(".ledge-dot")?.getBoundingClientRect();
  const at = el.getBoundingClientRect();
  if (!dot?.width) return null;
  return { x: at.left + at.width / 2 - (dot.left + dot.width / 2), y: at.top + at.height / 2 - (dot.top + dot.height / 2) };
}

/**
 * The living Ledge in a mark gives way to its still shape: it fades as its dot glides onto the mark's
 * middle, where the shape grows (base.css, .ledge-gone). Out of sight it is simply gone.
 */
export function letLedgeGo(living, el) {
  const doc = el.ownerDocument;
  if (doc.hidden || !inSight(el)) return void living.remove();
  const to = stillPrefers(doc) ? null : dotFrom(living, el);
  living.classList.add("ledge-gone");
  if (to) living.animate([{ translate: "0 0" }, { translate: `${to.x}px ${to.y}px` }], { ...spring(doc, "soft"), fill: "forwards" });
  const end = () => living.remove();
  const fade = living.getAnimations().find((a) => a.animationName === "ledge-fade");
  if (fade) fade.finished.then(end, end);
  else end();
}

/** The living Ledge comes into a mark in sight: it fades in as the shape goes, its dot gliding out of the mark's middle. */
function bringLedge(living, el) {
  const doc = el.ownerDocument;
  living.classList.add("ledge-came");
  const from = stillPrefers(doc) ? null : dotFrom(living, el);
  if (from) living.animate([{ translate: `${from.x}px ${from.y}px` }, { translate: "0 0" }], spring(doc, "soft"));
  const done = () => living.classList.remove("ledge-came");
  const fade = living.getAnimations().find((a) => a.animationName === "ledge-fade-in");
  if (fade) fade.finished.then(done, done);
  else done();
}

/** Ends the mark's morph where it is going: it is simply there (or away). */
export function holdMark(el) {
  for (const a of morphs(el)) a.finish();
}

/**
 * Changes a mark in place, and crosses over to the new one rather than cutting (D0128): the shape
 * morphs to the new mark's (base.css, .state-mark), one that comes from nothing grows in, one that goes
 * fades away. `living` (when given): "run" is the living Ledge, which fades as the still shape comes,
 * and the other way round. `arrive: false`, or out of sight: the new mark is simply there.
 */
export function setMark(el, mark, { living, arrive = true } = {}) {
  const lively = living === undefined ? null : el.querySelector(":scope > .ledge:not(.ledge-gone)");
  const wantsLedge = living !== undefined && mark === "run" && living;
  if (el.dataset.mark === mark && Boolean(lively) === wantsLedge) return el;
  const doc = el.ownerDocument;
  const shown = arrive && !doc.hidden && inSight(el);
  // Was the shape away (nothing, or the Ledge in its place)? Then it comes as the new one, not morphing from the old.
  const away = el.dataset.mark === "none" || Boolean(el.querySelector(":scope > .ledge:not(.ledge-gone)"));
  name(el, mark);
  if (lively && !wantsLedge) shown ? letLedgeGo(lively, el) : lively.remove();
  if (wantsLedge && !lively) {
    const fresh = ledge(doc, "dives");
    el.append(fresh);
    if (shown) bringLedge(fresh, el);
  }
  for (const a of morphs(el)) if (!shown || (away && a.transitionProperty !== "opacity" && a.transitionProperty !== "scale")) a.finish();
  return el;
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

/** "Open PR #117", beside the steps' link, for a turn whose outcome names one pull request (pullRequest); else null. */
export function pullLink(doc, turn) {
  const pr = turn && pullRequest(turn);
  if (!pr) return null;
  const a = h(doc, "a", "fold-link", `Open PR #${pr.number}`);
  a.href = pr.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = pr.url;
  return a;
}

/** The last calls of a turn at work, the newest first, fading down (lastCalls in turns.js). `cwd` shortens their paths. */
export function trail(doc, calls, cwd = "") {
  const el = h(doc, "ul", "trail");
  for (const call of calls) {
    const { source, action } = toolLabel(call.name);
    const row = h(doc, "li", "trail-step");
    // The icon says what kind of step it was; its name is there for who hovers or hears it.
    row.title = action ? `${source} ${action}` : source;
    const icon = toolIcon(doc, call.name);
    icon.classList.add("trail-icon");
    row.append(icon, h(doc, "span", "trail-line", shortPath(toolSummary(call.name, call.input), cwd) || stepText(call.name, call.input)));
    el.append(row);
  }
  return el;
}

/**
 * The background agents and shells a turn waits on (SessionMeta.agents), under its working line, which
 * already says "Waiting on 3 agents": each one is what it was asked to do, after an icon of what it does
 * now (its last tool, else its kind) and that step in a word: "Reading". Null when there are none.
 * `before` is the list drawn last: an agent that is new, or has begun another kind of step, makes its
 * icon's one small move (playIcon, D0093); the others stay still.
 */
export function agentList(doc, agents, before = null) {
  if (!agents?.length) return null;
  const el = h(doc, "ul", "agents");
  for (const agent of agents) {
    const row = h(doc, "li", "agent-row");
    const kind = agent.type === "shell" ? "terminal" : agent.type === "workflow" ? "graph" : "agent";
    const icon = agent.lastTool ? toolIcon(doc, agent.lastTool) : iconByKey(doc, kind);
    icon.classList.add("agent-icon");
    row.append(icon, h(doc, "span", "agent-line", agent.type === "workflow" ? `Workflow · ${agent.description}` : agent.description));
    if (agent.lastTool) {
      const step = stepText(agent.lastTool, {});
      row.append(h(doc, "span", "agent-step", step));
      row.title = `${agent.description}: ${step}`;
    }
    const was = before?.find((a) => a.id === agent.id);
    if (before && (!was || iconKeyOf(was) !== iconKeyOf(agent))) playIcon(icon);
    el.append(row);
  }
  return el;
}

const iconKeyOf = (agent) => `${agent.type ?? ""}|${agent.lastTool ?? ""}`;

/**
 * The replies sent mid-turn that the agent hasn't taken up yet (SessionMeta.queued, D0117), under the
 * working line as Claude Code shows them under its own: each one's first line. Null when there are none.
 */
export function queuedList(doc, queued) {
  if (!queued?.length) return null;
  const el = h(doc, "ul", "agents queued-replies");
  for (const reply of queued) {
    const row = h(doc, "li", "agent-row");
    const line = (reply.text.trim().split("\n")[0] ?? "").trim();
    const pictures = reply.pictures ? (reply.pictures === 1 ? " · 1 picture" : ` · ${reply.pictures} pictures`) : "";
    row.append(h(doc, "span", "agent-name", "Queued"), h(doc, "span", "agent-line", `${line}${pictures}`));
    el.append(row);
  }
  return el;
}

/** Text with a long run of empty lines or spaces as a marked line of its own: "40 empty lines". */
function fillText(doc, el, text) {
  for (const part of textParts(text)) el.append(typeof part === "string" ? doc.createTextNode(part) : h(doc, "span", "ask-gap", part.gap));
  return el;
}

let frames = 0;

/**
 * The frame of what an agent asks: the sand ring, `say` (the question, why), `body` (what is being
 * allowed) and the buttons. The frame has a limit and `body` scrolls inside it, so the buttons stay
 * in view; while any of it is out of sight a line under it says how much: "61 lines, 45 below", or of
 * a question "More of this question below".
 * Returns { el, row }: `el` takes what the page adds under the buttons.
 */
export function askFrame(doc, { say = null, body = [], actions = [] }) {
  const el = h(doc, "div", "ask");
  const row = h(doc, "div", "ask-row");
  row.append(stateMark(doc, "ask", { arrive: true }));
  if (say) row.append(say);
  if (body.length) {
    const box = h(doc, "div", "ask-body");
    const all = h(doc, "div", "ask-all");
    const more = h(doc, "p", "ask-more");
    more.id = `ask-more-${++frames}`;
    more.hidden = true;
    all.append(...body);
    box.append(all);
    row.append(box, more);
    sayMore(doc, box, all, more);
  }
  const buttons = h(doc, "div", "ask-actions");
  buttons.append(...actions);
  row.append(buttons);
  el.append(row);
  return { el, row };
}

/** Keeps `more` saying how much of `box` is out of sight: as it scrolls, and as it or what is in it changes size. */
function sayMore(doc, box, all, more) {
  const view = doc.defaultView;
  const count = () => {
    const line = parseFloat(view.getComputedStyle(box).lineHeight) || 1;
    const { scrollTop, clientHeight, scrollHeight } = box;
    // A line cut through the middle is out of sight; a hair of its leading isn't.
    const away = (px) => (px > 1 ? Math.max(1, Math.ceil(px / line - 0.3)) : 0);
    // A question says so in words.
    const asked = all.querySelector(".question:not([hidden])");
    const from = box.getBoundingClientRect().top - scrollTop;
    const text = asked ? moreQuestion({ end: asked.getBoundingClientRect().bottom - from, top: scrollTop, bottom: scrollTop + clientHeight }) : moreText({ lines: Math.round(scrollHeight / line), above: away(scrollTop), below: away(scrollHeight - clientHeight - scrollTop) });
    if (more.textContent !== text) more.textContent = text;
    more.hidden = text === "";
    // The keyboard must reach the end of it, and a screen reader hears that there is more.
    if (text) {
      box.tabIndex = 0;
      box.setAttribute("role", "region");
      box.setAttribute("aria-label", "All of it");
      box.setAttribute("aria-describedby", more.id);
    } else if (doc.activeElement !== box) for (const name of ["tabindex", "role", "aria-label", "aria-describedby"]) box.removeAttribute(name);
  };
  box.addEventListener("scroll", count, { passive: true });
  const sizes = new view.ResizeObserver(count);
  sizes.observe(box);
  sizes.observe(all);
}

/** The fields of a call that its question and command don't show, as a list; null for none. */
function askRest(doc, rest) {
  if (!rest.length) return null;
  const list = h(doc, "dl", "ask-rest");
  for (const { name, value } of rest) list.append(h(doc, "dt", "", name), fillText(doc, h(doc, "dd", "mono"), value));
  return list;
}

/** Text folded behind a line that says it isn't shown, and how much it is: "Show the text, 212 lines". */
function folded(doc, what, size, texts) {
  const el = h(doc, "details", "fold ask-text");
  const line = h(doc, "summary", "", `Show ${what}, ${size}`);
  el.append(line, ...texts);
  el.addEventListener("toggle", () => (line.textContent = el.open ? `Hide ${what}` : `Show ${what}, ${size}`));
  return el;
}

/** A plan as markdown with its source folded under it, or its source alone when the drawing would lose a word of it. */
function planBody(doc, text) {
  const plan = h(doc, "div", "ask-full md");
  plan.append(renderMarkdown(text, doc, { exact: true }));
  if (!saysAll(text, plan.textContent)) return [fillText(doc, h(doc, "pre", "ask-full"), text)];
  return [plan, folded(doc, "it as it was written", sizeText(text), [fillText(doc, h(doc, "pre", "ask-added"), text)])];
}

/** A reason longer than this has its place with what scrolls, not beside the question. */
const WHY_MAX = 160;

/**
 * An approval as one question with its two answers, in the answer field's place (slide 13): the sand
 * ring, "Allow git push?", why, Allow and Deny. Under them everything else the call will do: the
 * tool's exact name when it isn't a built-in one, the exact command or path unless the question says
 * all of it, every other field of the input, and what a file gets, folded behind a line that says so.
 * `ask`: askText's answer. `reason`: the event's; without one, what the agent says the command does,
 * in quotes. `from`: another session's title, for the line "Notch steps aside asks: git push".
 * Returns { el, allow, deny, setDisabled(flag) }: the page answers through its own API call.
 */
export function askRow(doc, ask, { reason = "", from = "" } = {}) {
  const { rest = [], raw = "", says = "" } = ask;
  const whose = readableText(from);
  const words = h(doc, "p", "ask-words");
  if (whose) words.append(h(doc, "span", "ask-from", whose), " asks: ");
  // For another session the command alone is the question, when the question is nothing more.
  const command = whose && ask.verbatim && ask.parts.find((p) => p.mono);
  for (const part of command ? [command] : ask.parts) words.append(part.mono ? h(doc, "code", "", part.text) : part.text);
  const say = h(doc, "div", "ask-say");
  say.append(words);
  const body = [];
  // The agent's own words for its command: not a reason, so in quotes, and then not listed again.
  const own = !reason && says && says.length <= WHY_MAX && !says.includes("\n");
  const why = reason ? readableText(reason) : own ? `“${says}”` : "";
  if (why) {
    const line = h(doc, "p", "ask-why", why);
    if (why.length > WHY_MAX + 2) body.push(line);
    else say.append(line);
  }
  if (raw && raw !== ask.full) body.push(h(doc, "p", "ask-tool mono", raw));
  if (ask.kind === "plan") body.push(...planBody(doc, ask.full));
  else if (!ask.verbatim) body.push(fillText(doc, h(doc, "pre", "ask-full"), ask.full));
  const list = askRest(doc, own ? rest.filter((f) => f.name !== "description") : rest);
  if (list) body.push(list);
  // What a file gets (and what it replaces): the path above says which.
  if (ask.removed) {
    const size = `${sizeText(ask.removed)} out and ${ask.detail ? sizeText(ask.detail) : "nothing"} in`;
    body.push(folded(doc, "the change", size, [fillText(doc, h(doc, "pre", "ask-removed"), ask.removed), ...(ask.detail ? [fillText(doc, h(doc, "pre", "ask-added"), ask.detail)] : [])]));
  } else if (ask.detail) body.push(folded(doc, ask.kind === "web" ? "what it asks of the page" : "the text", sizeText(ask.detail), [fillText(doc, h(doc, "pre", "ask-added"), ask.detail)]));
  const allow = h(doc, "button", "primary", "Allow");
  const deny = h(doc, "button", "ask-deny quiet", "Deny");
  allow.type = "button";
  deny.type = "button";
  const { el } = askFrame(doc, { say, body, actions: [allow, deny] });
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", whose ? `${whose} asks: ${ask.question}` : ask.question);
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

/**
 * Calm water (D0100): the still picture and what it says, { el, say({ title, line }) }. The picture is
 * a mask in the text's own colour (base.css, .calm-water), so it is one file for every theme.
 */
export function calmWater(doc) {
  const el = doc.createElement("div");
  el.className = "calm";
  const water = doc.createElement("div");
  water.className = "calm-water";
  water.setAttribute("aria-hidden", "true");
  const title = doc.createElement("p");
  title.className = "calm-title";
  const line = doc.createElement("p");
  line.className = "calm-line";
  el.append(water, title, line);
  return {
    el,
    say(words) {
      if (title.textContent !== words.title) title.textContent = words.title;
      if (line.textContent !== words.line) line.textContent = words.line;
      line.hidden = !words.line;
    },
  };
}
