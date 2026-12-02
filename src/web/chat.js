// The chat view: sessions in the sidebar, the selected one's events as a stream, a reply box.
// The contract is docs/protocol.md. Text from the model, from tools and from the person is untrusted:
// it reaches the page only as text nodes (textContent), never as markup.
import {
  approvalView,
  backoffMs,
  cutResult,
  decidedLabel,
  inputText,
  isOpenInTerminal,
  OPEN_IN_TERMINAL_HINT,
  pagesChanged,
  pickSession,
  relativeTime,
  replyState,
  resultLine,
  sessionStatus,
  startedInTerminal,
  stepsSummary,
  TERMINAL_MARK_TITLE,
  toolLabel,
  toolLabelText,
  toolSummary,
  unknownNote,
} from "./chat-format.js";
import {
  archivedLine,
  canStop,
  deleteConfirm,
  grouped,
  isFolded,
  manage,
  menuItems,
  readFolded,
  renameInline,
  sessionMenu,
  showHeadings,
  UNDO_MS,
  visible,
  workspacesOf,
  writeFolded,
} from "./chat-manage.js";
import { resumeControl } from "./chat-resume.js";
import { agentMark, agentName, agentOf, agentSvg, setAgentMark } from "./agent.js";
import { renderMarkdown } from "./markdown.js";
import { replyBox } from "./reply-box.js";
import { answersList, questionDecidedLabel, questionForm, questionsOf } from "./questions.js";
import { commandK, MAC } from "./keys.js";
import { guide, tip } from "./shortcuts.js";
import { shortcutsSheet, tooltips } from "./shortcuts-sheet.js";
import { iconKey, toolIcon } from "./tool-icons.js";
import { workingIndicator } from "./working.js";

const $ = (id) => document.getElementById(id);
const els = {
  sessions: $("sessions"),
  sessionsEmpty: $("sessions-empty"),
  connection: $("connection"),
  head: $("head"),
  title: $("title"),
  dot: $("dot"),
  workspace: $("workspace"),
  agent: $("agent"),
  status: $("status"),
  scroller: $("scroller"),
  stream: $("stream"),
  empty: $("empty"),
  reply: $("reply"),
  text: $("reply-text"),
  hint: $("reply-hint"),
  meta: $("meta"),
  search: $("search"),
  workspaceFilter: $("workspace-filter"),
  archivedView: $("archived-view"),
  undo: $("undo"),
  stop: $("stop"),
  confirm: $("confirm"),
  confirmTitle: $("confirm-title"),
  confirmBody: $("confirm-body"),
  confirmOk: $("confirm-ok"),
  main: document.querySelector(".main"),
};

/** The box's pictures and its queue (reply-box.js, D0066). */
const box = replyBox({
  form: els.reply,
  text: els.text,
  session: (id) => sessions.get(id),
  changed: () => {
    if (stick) follow();
  },
  sent: (id) => {
    if (id === selected) stick = true;
  },
});
const resume = resumeControl(document);
els.meta.append(resume.el);

/**
 * True inside the dock, grown into the chat (`/?embed=dock`, D0042): the page is the island's
 * content, dark on the notch's black, with no backdrop of its own. The dock shows and hides it
 * (window.cleatEmbed, below), and the page takes the keyboard only while it is shown. A link to
 * another page opens as a window of the shell (target _blank), never inside the island, and Esc that
 * nothing here takes steps back down to the small dock.
 */
const EMBED = new URLSearchParams(location.search).get("embed") === "dock";
/** False while the dock does not show the page: it puts the keyboard nowhere. Always true on its own. */
let active = !EMBED;
const collapse = $("collapse");
/** Tells the dock to step back down to its small open view. */
function stepDown() {
  try {
    window.parent.postMessage({ cleatEmbed: "down" }, location.origin);
  } catch {
    // No dock around it: nothing to step down to.
  }
}
if (EMBED) {
  document.documentElement.dataset.embed = "dock";
  document.body.classList.remove("backdrop");
  document.body.classList.add("dark");
  for (const a of document.querySelectorAll('a[href="/prompt"], a.settings-link')) a.target = "_blank";
  collapse.hidden = false;
  collapse.addEventListener("click", stepDown);
}

/** An element with a class and text. The text is set as textContent, so it is never parsed. */
function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** id -> SessionMeta, as last told by the runner. */
const sessions = new Map();
/** id -> { item, link, dot, title, time, mark, pin, more } in the sidebar. */
const rows = new Map();
/** workspace -> { item, head, name, count, list }: its heading and its rows in the sidebar (D0033). */
const groups = new Map();
let groupSeq = 0;
let selected = null;
/** Goes up with every selection, so an answer that arrives for an earlier one is dropped. */
let generation = 0;
/** seq of the newest event of the selected session that is on the page. */
let lastSeq = 0;
let loading = false;
let loadAgain = false;
/** toolUseId -> the parts of its <details>, to put the result into, and the run it is folded into. */
const tools = new Map();
/** A run of tool calls folded into one line (.steps) -> { el, body, count, line, mark, ids }. */
const runs = new WeakMap();
/** The working indicator at the stream's end while the selected session's turn runs (renderWorking), and its element. */
let working = null;
let workingEl = null;
/** When the selected session's latest turn began: its newest user message's time (ms), or null. */
let turnStart = null;
/** approvalId -> its card in the stream: { el, actions, error, buttons, decided }. */
const approvals = new Map();
/** sessionId -> assistant text streamed so far and not yet replaced by its assistant_text event. */
const streamed = new Map();
let streamedEl = null;
let loadErrorEl = null;
/** sessionId -> a reply typed but not sent, kept while another session is looked at. */
const typed = new Map();
let sending = false;
let replyError = "";
/** The session whose last reply was refused as open in a terminal: its hint offers "Send anyway". */
let openElsewhere = null;
let wantFocus = true;
/** True while the person is at the bottom of the stream: new events keep it there. */
let stick = true;
let followQueued = false;
/** What the sidebar lists: the archived sessions or the others, one workspace or all, and the search. */
const view = { archived: false, workspace: "", query: "" };
/** localStorage, or nothing where the page may not use it. */
function storage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
/** The workspaces folded in the sidebar, remembered across reloads; and those folded only for the search typed now. */
const folded = readFolded(storage());
const searchFolded = new Set();
const menu = sessionMenu(document);

// ---------- the stream ----------

function follow() {
  if (!stick || followQueued) return;
  followQueued = true;
  requestAnimationFrame(() => {
    followQueued = false;
    if (stick) els.scroller.scrollTop = els.scroller.scrollHeight;
  });
}

els.scroller.addEventListener("scroll", () => {
  stick = els.scroller.scrollHeight - els.scroller.scrollTop - els.scroller.clientHeight < 48;
});

/**
 * True while an event that just happened is drawn, not one loaded with the rest of a session: what
 * it adds rises in (chat.css, .arrive).
 */
let live = false;

/**
 * Adds to the end of the stream, above the text that is still streaming. `still`: text that takes
 * the place of the same text streamed, which doesn't rise in again.
 */
function add(el, still = false) {
  if (live && !still) el.classList.add("arrive");
  els.stream.insertBefore(el, tail());
  follow();
  return el;
}

/** What stays at the stream's end: the streaming text, then the working mark. Null when neither is there. */
function tail() {
  if (streamedEl?.parentNode === els.stream) return streamedEl;
  return workingEl?.parentNode === els.stream ? workingEl : null;
}


/**
 * While the selected session's turn runs, the working indicator sits at the stream's end (D0051,
 * D0055, working.js): the step under way or an island word, and the time since the turn began. When
 * the turn ends it fades away.
 */
function renderWorking() {
  const session = selected ? sessions.get(selected) : undefined;
  if (session?.status !== "running") {
    working?.leave();
    working = null;
    workingEl = null;
    return;
  }
  if (!working) {
    working = workingIndicator(document);
    workingEl = working.el;
  }
  working.update({ step: runningStep(), since: turnStart });
  if (els.stream.lastElementChild !== workingEl) {
    els.stream.append(workingEl);
    follow();
  }
}

/** The tool name of the newest call still waiting for its result, or null. */
function runningStep() {
  let step = null;
  for (const tool of tools.values()) if (!tool.done) step = tool.name;
  return step;
}

function renderText(el, text, streaming = false) {
  el.replaceChildren(renderMarkdown(text, document, { streaming }));
}

let streamQueued = false;

/** Deltas come faster than frames: the streaming text is drawn again at most once a frame. */
function streamSoon(rising = false) {
  if (streamQueued) return;
  streamQueued = true;
  requestAnimationFrame(() => {
    streamQueued = false;
    live = rising && selected !== null;
    try {
      renderStreamed();
    } finally {
      live = false;
    }
  });
}

/** Shows (or removes) the selected session's streaming text as the last thing in the stream. */
function renderStreamed() {
  const text = selected ? streamed.get(selected) : undefined;
  if (!text) {
    streamedEl?.remove();
    streamedEl = null;
    return;
  }
  if (!streamedEl) streamedEl = h("div", `msg assistant md streaming${live ? " arrive" : ""}`);
  renderText(streamedEl, text, true);
  if (streamedEl.parentNode !== els.stream) els.stream.insertBefore(streamedEl, workingEl?.parentNode === els.stream ? workingEl : null);
  follow();
}

/** The tool call or run of them a new call joins: the last thing in the stream, when it is one. */
function lastStep() {
  const end = tail();
  const last = end ? end.previousElementSibling : els.stream.lastElementChild;
  return last?.matches(".tool, .steps") ? last : null;
}

/**
 * Folds `first`, a tool call on its own in the stream, into a run of steps: one quiet line ("11
 * steps · Gamma, Google Drive, Slack +2") that opens to the calls (D0051).
 */
function foldIntoRun(first) {
  const el = h("details", "steps");
  const summary = h("summary");
  const icons = h("span", "steps-icons");
  const count = h("span", "steps-count");
  const line = h("span", "steps-line");
  const mark = h("span", "tool-mark small");
  summary.append(icons, count, line, mark);
  const body = h("div", "steps-body");
  el.append(summary, body);
  summary.addEventListener("click", (e) => {
    e.preventDefault();
    toggleTool(el, body);
  });
  const run = { el, body, icons, count, line, mark, ids: [], iconKeys: "" };
  runs.set(el, run);
  first.replaceWith(el);
  const tool = tools.get(first.dataset.toolUseId);
  if (tool) joinRun(run, tool, false);
  else body.append(first);
  return run;
}

/** A call joins a run: it rises in when the page watches, and the run's count bumps. */
function joinRun(run, tool, rising = live) {
  if (rising) tool.details.classList.add("arrive");
  run.body.append(tool.details);
  run.ids.push(tool.id);
  tool.run = run;
  renderRun(run);
  if (rising) {
    run.count.classList.remove("bump");
    void run.count.offsetWidth;
    run.count.classList.add("bump");
  }
}

/** At most this many source icons sit on a run's line. */
const RUN_ICONS = 3;

/**
 * A run's line: the icons of its first sources, its count, and the call under way while one is,
 * else the sources it used; and how many failed.
 */
function renderRun(run) {
  const list = run.ids.map((id) => tools.get(id)).filter(Boolean);
  const { count, sources } = stepsSummary(list.map((t) => t.name));
  const last = list.at(-1);
  // One icon a source, ToolSearch's left out while there is anything else (as in its sources).
  const firsts = [];
  for (const t of list) {
    const key = iconKey(t.name);
    if (!firsts.some((f) => iconKey(f) === key)) firsts.push(t.name);
  }
  const shown = (firsts.length > 1 ? firsts.filter((n) => n !== "ToolSearch") : firsts).slice(0, RUN_ICONS);
  const keys = shown.map(iconKey).join(" ");
  if (keys !== run.iconKeys) {
    run.iconKeys = keys;
    run.icons.replaceChildren(...shown.map((n) => toolIcon(document, n)));
  }
  run.count.textContent = count;
  run.line.textContent = last && !last.done ? toolLabelText(last.name) : sources;
  const failed = list.filter((t) => t.failed).length;
  run.mark.textContent = failed ? `${failed} failed` : "";
}

function toolCard(toolUseId, name, input) {
  const details = h("details", "tool");
  details.dataset.toolUseId = toolUseId;
  const summary = h("summary");
  const mark = h("span", "tool-mark small");
  const label = toolLabel(name);
  summary.append(toolIcon(document, name), h("span", "tool-name", label.source));
  if (label.action) summary.append(h("span", "tool-action", label.action));
  summary.append(h("span", name === "Bash" ? "tool-line mono" : "tool-line", toolSummary(name, input)), mark);
  const body = h("div", "tool-body");
  const result = h("pre", "tool-result well muted", "Waiting for the result.");
  body.append(h("div", "label", "Input"), h("pre", "tool-input well", inputText(input, 2)), h("div", "label", "Result"), result);
  details.append(summary, body);
  summary.addEventListener("click", (e) => {
    e.preventDefault();
    toggleTool(details, body);
  });
  const tool = { id: toolUseId, name: typeof name === "string" && name ? name : "Tool", details, body, result, mark, done: false, failed: false, run: null };
  tools.set(toolUseId, tool);
  // Calls in a row fold into one run of steps; text, an approval or a new turn starts the next.
  const prev = lastStep();
  if (prev?.classList.contains("steps")) joinRun(runs.get(prev), tool);
  else if (prev) joinRun(foldIntoRun(prev), tool);
  else add(details);
  follow();
  renderWorking();
  return tool;
}

function toolResult(event) {
  const tool = tools.get(event.toolUseId) ?? toolCard(event.toolUseId, "Tool result", undefined);
  const content = typeof event.content === "string" ? event.content : inputText(event.content, 2);
  const { text, cut } = cutResult(content);
  tool.done = true;
  tool.result.classList.toggle("muted", content === "");
  tool.result.textContent = content === "" ? "No output." : text;
  tool.body.querySelector(".show-all")?.remove();
  if (cut) {
    showAll(tool.result, content, tool.body);
  }
  if (event.isError) {
    tool.details.dataset.error = "true";
    tool.mark.textContent = "failed";
    tool.failed = true;
  }
  if (tool.run) renderRun(tool.run);
  follow();
  renderWorking();
}

/** A turn that ended leaves no call waiting: one without a result says so. */
function endOpenTools() {
  const touched = new Set();
  for (const tool of tools.values()) {
    if (!tool.done) tool.result.textContent = "No result.";
    tool.done = true;
    if (tool.run) touched.add(tool.run);
  }
  for (const run of touched) renderRun(run);
  renderWorking();
}

// ---------- motion ----------

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

/** A spring of base.css as an animation's timing: its curve and the duration that goes with it. */
function spring(name) {
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue(`--ease-${name}`).trim(), duration: parseFloat(style.getPropertyValue(`--dur-${name}`)) };
}

/**
 * Changes the stream's layout with `change` and lets what comes after `el` glide to its new place
 * on a spring (a FLIP: drawn where it was with a transform, which then goes). Only what is in view
 * moves; with reduced motion, nothing does.
 */
function flipAfter(el, change, name) {
  if (reducedMotion.matches) return change();
  const view = els.scroller.getBoundingClientRect();
  const before = new Map();
  // What follows `el` in its run of steps, then what follows the run in the stream.
  for (let node = el; node && node !== els.stream; node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      const box = next.getBoundingClientRect();
      if (box.top > view.bottom) break;
      before.set(next, box.top);
    }
  }
  change();
  const timing = spring(name);
  for (const [next, top] of before) {
    const dy = top - next.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) next.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], timing);
  }
}

/**
 * Opens or closes a tool row. Opening, its body springs in (chat.css, .tool[open] > .tool-body)
 * while the rows below it glide down; closing, the body fades out first, then the rows below
 * gather up on the softer spring.
 */
function toggleTool(details, body) {
  if (details.dataset.closing !== undefined) return;
  if (!details.open) {
    flipAfter(details, () => (details.open = true), "bouncy");
    return;
  }
  details.dataset.closing = "";
  const done = () => {
    delete details.dataset.closing;
    flipAfter(details, () => (details.open = false), "gentle");
  };
  if (reducedMotion.matches) return done();
  const end = (e) => {
    if (e.target !== body || e.animationName !== "fade-out") return;
    body.removeEventListener("animationend", end);
    done();
  };
  body.addEventListener("animationend", end);
}

/**
 * Selecting another session: a copy of the stream as it was, over the new one, fades away, while
 * the new one and its head fade in (chat.css, .stream-leaving and .entering).
 */
function crossFade() {
  els.main.querySelector(".stream-leaving")?.remove();
  for (const el of [els.stream, els.head]) {
    el.classList.remove("entering");
    void el.offsetWidth;
    el.classList.add("entering");
  }
  if (els.stream.childElementCount === 0) return;
  const copy = els.stream.cloneNode(true);
  for (const el of [copy, ...copy.querySelectorAll("[id]")]) el.removeAttribute("id");
  for (const el of copy.querySelectorAll(".arrive")) el.classList.remove("arrive");
  copy.style.translate = `0 ${-els.scroller.scrollTop}px`;
  const ghost = h("div", "stream-leaving");
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.top = `${els.scroller.offsetTop}px`;
  ghost.style.height = `${els.scroller.clientHeight}px`;
  ghost.append(copy);
  ghost.addEventListener("animationend", () => ghost.remove(), { once: true });
  els.main.append(ghost);
}

/** A cut text with a "show all" button after it, as a tool result has. */
function showAll(pre, full, parent) {
  const all = h("button", "show-all quiet small", "Show all");
  all.type = "button";
  all.addEventListener("click", () => {
    pre.textContent = full;
    all.remove();
  });
  parent.append(all);
}

/**
 * A tool call that waits for the person: what it is about to do, and Allow and Deny. The answer is
 * sent to the runner; the card changes when the runner's approval_resolved event arrives.
 */
function approvalCard(event) {
  const sessionId = selected;
  const el = h("section", "approval");
  el.dataset.approvalId = event.approvalId;
  el.dataset.state = "open";
  el.setAttribute("aria-label", "Approval needed");
  const head = h("div", "approval-head");
  // An agent's questions: the card is a form to answer them, Answer and Skip (questions.js, D0039).
  const questions = questionsOf(event.toolName, event.input);
  const state = h("span", "approval-state small", questions ? "Needs your answer" : "Needs your approval");
  head.append(h("span", "approval-tool", questions ? "Question" : String(event.toolName ?? "Tool")), state);
  el.append(head);
  const view = questions ? { path: "", text: "", full: "" } : approvalView(event.toolName, event.input);
  if (view.path) el.append(h("div", "approval-path mono", view.path));
  if (view.text) {
    const pre = h("pre", "approval-input well", view.text);
    el.append(pre);
    if (view.text.length < view.full.length) showAll(pre, view.full, el);
  }
  if (typeof event.reason === "string" && event.reason) el.append(h("div", "approval-reason muted small", event.reason));
  const actions = h("div", "approval-actions");
  const allow = h("button", "primary", questions ? "Answer" : "Allow");
  const deny = h("button", "", questions ? "Skip" : "Deny");
  const form = questions ? questionForm(questions, { onChange: () => (allow.disabled = !form.answers()), onSubmit: () => form.answers() && !allow.disabled && void answer("allow") }) : null;
  if (form) {
    el.append(form.el);
    allow.disabled = true;
  }
  const error = h("span", "approval-error muted small");
  error.setAttribute("role", "status");
  const buttons = [allow, deny];
  const answer = async (decision) => {
    const answers = decision === "allow" && form ? form.answers() : null;
    if (decision === "allow" && form && !answers) return;
    for (const b of buttons) b.disabled = true;
    form?.setDisabled(true);
    error.textContent = "";
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(event.approvalId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(answers ? { decision, answers } : { decision }),
      });
      if (res.status === 404) throw new Error("this approval is no longer open");
      if (!res.ok) throw new Error(await errorText(res));
      // The buttons stay off: approval_resolved follows on the WebSocket and replaces them.
    } catch (e) {
      error.textContent = `Couldn't send: ${e instanceof TypeError ? "the runner is not reachable" : e.message}`;
      for (const b of buttons) b.disabled = false;
      form?.setDisabled(false);
      if (form) allow.disabled = !form.answers();
    }
  };
  allow.type = deny.type = "button";
  allow.addEventListener("click", () => void answer("allow"));
  deny.addEventListener("click", () => void answer("deny"));
  actions.append(allow, deny, error);
  el.append(actions);
  approvals.set(event.approvalId, { el, actions, state, questions, form });
  add(el);
}

/**
 * The card after its answer: what was decided, and no buttons. `decision` undefined: nobody answered.
 * A question card shows each question with the answer given, in the place of its form.
 */
function approvalDecided(card, decision, answers) {
  if (card.el.dataset.state !== "open") return;
  card.el.dataset.state = decision === "allow" || decision === "deny" ? decision : "unanswered";
  card.el.removeAttribute("aria-label");
  card.state.textContent = card.questions ? questionDecidedLabel(decision) : decidedLabel(decision);
  card.actions.remove();
  if (card.form) card.form.el.replaceWith(answersList(card.questions, decision === "allow" ? answers : null));
  follow();
}

/** A turn that ended leaves no approval to answer. */
function endOpenApprovals() {
  for (const card of approvals.values()) approvalDecided(card, undefined);
}

/**
 * The pictures pasted into a message (D0056): a thumbnail each, titled by the "[Image #n]" its text
 * names it with. A picture the runner saved is served by its name; any other path is shown as text.
 */
function pictures(paths) {
  const row = h("div", "msg-images");
  paths.forEach((path, i) => {
    const name = String(path).split("/").at(-1) ?? "";
    if (/^[0-9a-f-]{36}\.png$/.test(name)) {
      const img = h("img", "msg-image");
      img.alt = `Image ${i + 1}`;
      img.title = `[Image #${i + 1}]`;
      img.loading = "lazy";
      img.src = `/api/images/${name}`;
      // Gone from the runner (its data folder was cleared): say so, quietly.
      img.addEventListener("error", () => img.replaceWith(h("span", "attachment mono muted", `[Image #${i + 1}] ${path}`)), { once: true });
      row.append(img);
    } else row.append(h("span", "attachment mono muted", `[Image #${i + 1}] ${path}`));
  });
  return row;
}

/** Draws one stored event. Events arrive in seq order; one already on the page is skipped. */
function apply(event) {
  if (!event || typeof event.seq !== "number" || event.seq <= lastSeq) return;
  lastSeq = event.seq;
  switch (event.kind) {
    case "user": {
      const el = add(h("div", "msg user card"));
      el.append(h("div", "user-text", event.text));
      if (event.imagePath) el.append(h("div", "attachment mono muted", event.imagePath));
      if (Array.isArray(event.images) && event.images.length > 0) el.append(pictures(event.images));
      // The turn this message starts: the working indicator counts from here.
      const at = Date.parse(event.ts);
      turnStart = Number.isFinite(at) ? at : null;
      renderWorking();
      break;
    }
    case "assistant_text":
      renderText(add(h("div", "msg assistant md"), streamedEl?.parentNode === els.stream), event.text);
      break;
    case "tool_use":
      toolCard(event.toolUseId, event.name, event.input);
      break;
    case "tool_result":
      toolResult(event);
      break;
    case "approval_request":
      approvalCard(event);
      break;
    case "approval_resolved": {
      const card = approvals.get(event.approvalId);
      if (card) approvalDecided(card, event.decision, event.answers);
      break;
    }
    case "result":
      endOpenTools();
      endOpenApprovals();
      add(h("div", event.ok ? "note num muted small" : "note num error small", resultLine(event)));
      if (!event.ok && event.text) add(h("div", "error", event.text));
      break;
    case "error":
      endOpenTools();
      endOpenApprovals();
      add(h("div", "error", event.message));
      break;
    case "stopped":
      endOpenTools();
      endOpenApprovals();
      add(h("div", "note muted small", "Stopped"));
      break;
    default:
      add(h("div", "note muted small", unknownNote(event)));
  }
}

async function errorText(res) {
  try {
    const body = await res.json();
    if (typeof body?.error === "string" && body.error) return body.error;
  } catch {
    // Not JSON: the status says enough.
  }
  return `the runner answered ${res.status}`;
}

/** Fetches the selected session's events after the newest one on the page (all of them at first). */
async function catchUp() {
  if (!selected) return;
  if (loading) {
    loadAgain = true;
    return;
  }
  loading = true;
  const id = selected;
  const mine = generation;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/events${lastSeq ? `?after=${lastSeq}` : ""}`);
    if (mine !== generation) return;
    if (!res.ok) throw new Error(await errorText(res));
    const body = await res.json();
    if (mine !== generation) return;
    loadErrorEl?.remove();
    loadErrorEl = null;
    for (const event of body.events ?? []) apply(event);
    renderStreamed();
  } catch (e) {
    if (mine !== generation) return;
    loadErrorEl?.remove();
    loadErrorEl = add(h("div", "note muted small", `Couldn't load this session: ${e instanceof TypeError ? "the runner is not reachable" : e.message}`));
  } finally {
    loading = false;
    if (loadAgain) {
      loadAgain = false;
      void catchUp();
    }
  }
}

// ---------- the sidebar and the head ----------

function wanted() {
  return new URLSearchParams(location.search).get("session");
}

/**
 * The session the URL asks for if there is one (archived too), else the newest the sidebar lists,
 * in a group that isn't folded when there is one, so opening the page leaves the folds as they were.
 */
function pickFor(wantedId) {
  if (wantedId && sessions.has(wantedId)) return wantedId;
  const list = visible(sessions.values(), { ...view, workspace: "", query: "" });
  const headings = showHeadings(sessions.values(), { archived: view.archived });
  return pickSession(list.filter((s) => !(headings && folded.has(s.workspace))), null) ?? pickSession(list, null);
}

/** A group's heading is drawn: is this group folded now (remembered, or for this search)? */
function foldedNow(workspace, headings) {
  return isFolded(workspace, { folded, searchFolded, query: view.query, headings });
}

/** A group in the sidebar: a heading that folds it, and the list of its rows. Made once per workspace. */
function groupFor(workspace) {
  let group = groups.get(workspace);
  if (group) return group;
  const item = h("li", "group");
  const head = h("button", "group-head row");
  head.type = "button";
  const list = h("ul", "group-list");
  list.id = `group-${(groupSeq += 1)}`;
  head.setAttribute("aria-controls", list.id);
  const name = h("span", "group-name");
  const count = h("span", "group-count num");
  head.append(name, count, h("span", "group-chevron"));
  head.addEventListener("click", () => toggleGroup(workspace));
  item.append(head, list);
  group = { item, head, name, count, list };
  groups.set(workspace, group);
  return group;
}

/**
 * Folds or unfolds a group: while a search is typed, only for that search; otherwise remembered.
 * Unfolding, its rows drop in on the gentle spring (chat.css, .unfolding) while the groups below
 * glide down; folding, the rows go at once and the groups below gather up on the same spring.
 */
function toggleGroup(workspace) {
  const set = view.query.trim() ? searchFolded : folded;
  const group = groups.get(workspace);
  glideAfter(group?.item, () => {
    if (set.has(workspace)) set.delete(workspace);
    else set.add(workspace);
    if (set === folded) writeFolded(storage(), folded);
    const hidden = group ? [...group.list.children].filter((li) => li.hidden) : [];
    renderSidebar();
    if (reducedMotion.matches) return;
    for (const li of hidden) {
      if (li.hidden) continue;
      li.classList.add("unfolding");
      li.addEventListener("animationend", () => li.classList.remove("unfolding"), { once: true });
    }
  });
}

/** The sidebar's FLIP: what comes after `el` in the list glides from where it was to its new place. */
function glideAfter(el, change) {
  if (reducedMotion.matches || !el) return change();
  const box = els.sessions.getBoundingClientRect();
  const before = new Map();
  for (let next = el.nextElementSibling; next; next = next.nextElementSibling) {
    const top = next.getBoundingClientRect().top;
    if (top > box.bottom) break;
    before.set(next, top);
  }
  change();
  const timing = spring("gentle");
  for (const [next, top] of before) {
    const dy = top - next.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) next.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], timing);
  }
}

/** A session's one-line row: its dot, its agent's glyph, the terminal mark if it has one, its title, Pinned, its time. */
function rowFor(session) {
  let row = rows.get(session.id);
  if (row) return row;
  const item = h("li", "session-item");
  item.dataset.id = session.id;
  const link = h("a", "session row");
  link.href = `/?session=${encodeURIComponent(session.id)}`;
  link.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    select(session.id, true);
  });
  row = {
    item,
    link,
    dot: h("span", "dot"),
    agent: agentMark(document, agentOf(session)),
    title: h("span", "session-title"),
    time: h("time", "session-time muted small"),
    mark: terminalMark(),
    pin: h("span", "pin-mark small", "Pinned"),
    more: h("button", "more quiet small", "…"),
  };
  row.more.type = "button";
  row.more.setAttribute("aria-label", "Session actions");
  row.more.title = "Rename, pin, fork, archive or delete";
  row.more.setAttribute("aria-haspopup", "menu");
  row.more.addEventListener("click", () => openMenu(session.id, row.more));
  link.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openMenu(session.id, { x: e.clientX, y: e.clientY });
  });
  item.append(link, row.more);
  rows.set(session.id, row);
  return row;
}

function renderSidebar() {
  const list = visible(sessions.values(), view);
  const headings = showHeadings(sessions.values(), view);
  const byWorkspace = grouped(list);
  const shown = new Set(list.map((s) => s.id));
  for (const id of [...rows.keys()]) {
    if (!shown.has(id)) {
      rows.get(id).item.remove();
      rows.delete(id);
    }
  }
  const named = new Set(byWorkspace.map((g) => g.workspace));
  for (const [workspace, group] of [...groups]) {
    if (!named.has(workspace)) {
      group.item.remove();
      groups.delete(workspace);
    }
  }
  els.sessions.classList.toggle("grouped", headings);
  const now = Date.now();
  byWorkspace.forEach(({ workspace, sessions: inGroup }, g) => {
    const group = groupFor(workspace);
    const isShut = foldedNow(workspace, headings);
    const name = workspace || "No workspace";
    group.head.hidden = !headings;
    group.head.setAttribute("aria-expanded", String(!isShut));
    group.head.setAttribute("aria-label", `${name}, ${inGroup.length} ${inGroup.length === 1 ? "session" : "sessions"}`);
    group.name.textContent = name;
    group.count.textContent = String(inGroup.length);
    group.list.setAttribute("aria-label", name);
    inGroup.forEach((session, i) => {
      const row = rowFor(session);
      row.dot.dataset.status = session.status;
      row.dot.title = sessionStatus(session);
      row.title.textContent = session.title || "Untitled";
      // One line: the mark only for a session started in the terminal, Pinned only when pinned.
      setAgentMark(row.agent, agentOf(session));
      const parts = [row.dot, row.agent, ...(startedInTerminal(session) ? [row.mark] : []), row.title, ...(session.pinned ? [row.pin] : []), row.time];
      if (parts.some((p, k) => row.link.childNodes[k] !== p) || row.link.childNodes.length !== parts.length) {
        // A title being renamed has its input right after it: keep it there.
        const input = row.link.querySelector("input.rename");
        row.link.replaceChildren(...parts);
        if (input) row.title.after(input);
      }
      row.time.dateTime = session.updatedAt;
      row.time.textContent = relativeTime(session.updatedAt, now);
      if (session.id === selected) row.link.setAttribute("aria-current", "true");
      else row.link.removeAttribute("aria-current");
      // A folded group still shows the session that is open, so the list never hides where you are.
      row.item.hidden = isShut && session.id !== selected;
      // Moved only when the order changed, so a focused row keeps its focus.
      if (group.list.children[i] !== row.item) group.list.insertBefore(row.item, group.list.children[i] ?? null);
    });
    if (els.sessions.children[g] !== group.item) els.sessions.insertBefore(group.item, els.sessions.children[g] ?? null);
  });
  els.sessionsEmpty.textContent = sessions.size === 0 ? "No sessions yet." : view.query || view.workspace ? "Nothing matches." : view.archived ? "No archived sessions." : "Every session is archived.";
  els.sessionsEmpty.hidden = list.length > 0;
  els.empty.hidden = sessions.size > 0;
  els.stream.hidden = sessions.size === 0;
  renderWorkspaces();
}

/** The workspace filter's options: every workspace a session is in, and the one chosen even if none is now. */
function renderWorkspaces() {
  const names = workspacesOf(sessions.values());
  if (view.workspace && !names.includes(view.workspace)) names.push(view.workspace);
  const have = [...els.workspaceFilter.options].slice(1).map((o) => o.value);
  if (have.join("\n") === names.join("\n")) return;
  const options = names.map((name) => {
    const o = document.createElement("option");
    o.value = name;
    o.textContent = name;
    return o;
  });
  // Keep the first option ("All workspaces") and the select's <button> (base.css, .select).
  while (els.workspaceFilter.options.length > 1) els.workspaceFilter.options[1].remove();
  els.workspaceFilter.append(...options);
  els.workspaceFilter.value = view.workspace;
}

// ---------- managing a session: the menu, rename, archive with undo, delete with a confirmation ----------

let undoTimer = 0;

/** The quiet line under the list, for a few seconds: what was done (with Undo), or why it couldn't be. */
function say(text, undo) {
  clearTimeout(undoTimer);
  const parts = [h("span", "undo-text", text)];
  if (undo) {
    const b = h("button", "quiet small", "Undo");
    b.type = "button";
    b.addEventListener("click", () => {
      els.undo.hidden = true;
      undo();
    });
    parts.push(b);
  }
  els.undo.replaceChildren(...parts);
  els.undo.hidden = false;
  undoTimer = setTimeout(() => (els.undo.hidden = true), UNDO_MS);
}

/** Runs one operation; a refusal is said on the line. Resolves with the answer, or null. */
async function run(verb, id, action, body) {
  try {
    return await manage(id, action, body);
  } catch (e) {
    say(`Couldn't ${verb}: ${e.message}`);
    return null;
  }
}

function openMenu(id, at) {
  const session = sessions.get(id);
  if (!session) return;
  menu.open(menuItems(session, true), at, (action) => void act(id, action));
}

async function act(id, action) {
  const session = sessions.get(id);
  if (!session) return;
  switch (action) {
    case "rename":
      return startRename(id);
    case "pin":
      return void (await run(session.pinned ? "unpin" : "pin", id, "pin", { pinned: !session.pinned }));
    case "archive":
      return archive(id, !session.archived);
    case "fork": {
      const answer = await run("fork", id, "fork");
      if (!answer?.session) return;
      sessions.set(answer.session.id, answer.session);
      // The fork is a session like the others: it shows in the list it belongs to.
      if (view.archived) setArchivedView(false);
      select(answer.session.id, true);
      return;
    }
    case "delete":
      return confirmDelete(id);
  }
}

/** Archives (with Undo on the line) or brings back. */
async function archive(id, archived) {
  const session = sessions.get(id);
  if (!session) return;
  const answer = await run(archived ? "archive" : "unarchive", id, "archive", { archived });
  if (!answer) return;
  if (archived) say(archivedLine(session), () => void run("unarchive", id, "archive", { archived: false }));
  else say(`Unarchived “${session.title || "Untitled"}”.`);
}

/** Rename in place: in its row when the list shows it, else in the head. */
function startRename(id) {
  const session = sessions.get(id);
  if (!session) return;
  const row = rows.get(id);
  const titleEl = row && !row.item.hidden ? row.title : id === selected ? els.title : null;
  if (!titleEl || titleEl.hidden) return;
  void renameInline(document, titleEl, session.title || "", (title) => run("rename", id, "rename", { title }));
}

/** Delete, after a confirmation in the page that says what goes. */
function confirmDelete(id) {
  const session = sessions.get(id);
  if (!session) return;
  const text = deleteConfirm(session);
  els.confirmTitle.textContent = text.title;
  els.confirmBody.textContent = text.body;
  els.confirmOk.textContent = text.confirm;
  els.confirm.returnValue = "";
  els.confirm.onclose = async () => {
    els.confirm.onclose = null;
    if (els.confirm.returnValue !== "ok") return;
    await run("delete", id, "delete");
  };
  els.confirm.showModal();
  // The safe answer has the focus.
  els.confirm.querySelector('button[value="cancel"]').focus();
}

function setArchivedView(on) {
  view.archived = on;
  els.archivedView.setAttribute("aria-pressed", String(on));
  renderSidebar();
}

els.search.addEventListener("input", () => {
  view.query = els.search.value;
  // Each search starts with every group open.
  if (!view.query.trim()) searchFolded.clear();
  renderSidebar();
});
els.search.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && els.search.value) {
    e.preventDefault();
    els.search.value = "";
    view.query = "";
    searchFolded.clear();
    renderSidebar();
  }
});
els.workspaceFilter.addEventListener("change", () => {
  view.workspace = els.workspaceFilter.value;
  renderSidebar();
});
els.archivedView.addEventListener("click", () => setArchivedView(!view.archived));

let stopping = null;
els.stop.addEventListener("click", async () => {
  const id = selected;
  if (!id || stopping) return;
  stopping = id;
  // What was queued waits for the person: Stop means stop.
  box.pause(id, "stopped");
  renderHead();
  await run("stop", id, "stop");
  stopping = null;
  renderHead();
});

/** The session a key acts on: the row with the focus, else the one shown. */
function keyTarget() {
  const item = document.activeElement?.closest?.(".session-item");
  return item?.dataset.id ?? selected;
}

document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || menu.isOpen || els.confirm.open) return;
  const typing = document.activeElement?.matches?.("input, textarea, select, [contenteditable]");
  if (e.key === "F2") {
    const id = keyTarget();
    if (!id || typing) return;
    e.preventDefault();
    startRename(id);
  } else if (e.key === "Delete" && !typing) {
    const id = keyTarget();
    const session = id ? sessions.get(id) : undefined;
    if (!session || session.archived) return;
    e.preventDefault();
    void archive(id, true);
  }
});

/** The quiet glyph of a session started in the terminal, with its words as the tooltip. */
function terminalMark() {
  const mark = h("span", "terminal-mark mono", ">_");
  mark.title = TERMINAL_MARK_TITLE;
  mark.setAttribute("aria-label", TERMINAL_MARK_TITLE);
  mark.setAttribute("role", "img");
  return mark;
}

function renderHead() {
  const session = selected ? sessions.get(selected) : undefined;
  els.head.hidden = !session;
  document.title = session ? `${session.title || "Untitled"} · Cleat` : "Cleat";
  renderWorking();
  if (!session) return;
  els.title.textContent = session.title || "Untitled";
  els.dot.dataset.status = session.status;
  els.workspace.textContent = session.workspace;
  // The head names the agent, after its glyph.
  const kind = agentOf(session);
  if (els.agent.dataset.agent !== kind) {
    els.agent.dataset.agent = kind;
    els.agent.replaceChildren(agentSvg(document, kind), agentName(kind));
  }
  els.status.textContent = session.archived ? `${sessionStatus(session)} · archived` : sessionStatus(session);
  els.stop.hidden = !canStop(session);
  els.stop.disabled = stopping === session.id;
  els.stop.textContent = stopping === session.id ? "Stopping" : "Stop";
  resume.show(session);
}

// ---------- the reply box ----------

function grow() {
  els.text.style.height = "auto";
  els.text.style.height = `${els.text.scrollHeight + els.text.offsetHeight - els.text.clientHeight}px`;
}

function renderReply() {
  const session = selected ? sessions.get(selected) : undefined;
  els.reply.hidden = !session;
  const state = replyState(session);
  // Mid-turn the box stays on: what is sent then is queued.
  const enabled = (state.enabled || state.queues === true) && !sending;
  if (!enabled && document.activeElement === els.text) wantFocus = true;
  els.text.disabled = !enabled;
  if (!sending && openElsewhere === selected && selected) {
    // Refused as open in a terminal: say so, and offer to send it all the same.
    const anyway = h("button", "send-anyway quiet small", "Send anyway");
    anyway.type = "button";
    anyway.addEventListener("click", () => void send(true));
    els.hint.replaceChildren(`${OPEN_IN_TERMINAL_HINT} `, anyway);
  } else {
    els.hint.textContent = replyError ? `Couldn't send: ${replyError}` : sending ? "Sending." : state.hint;
  }
  // Back to the box once, at the start and after a turn, unless the person has moved on to something
  // else. Inside the dock, only while it shows the page: else the focus waits for it.
  if (enabled && active) {
    const focused = document.activeElement;
    if (wantFocus && (focused === null || focused === document.body || focused === els.text)) els.text.focus({ preventScroll: true });
    wantFocus = false;
  }
}

/**
 * Sends the typed reply, pictures and all. Mid-turn, or behind replies already queued, it is queued
 * instead (reply-box.js, D0066). `force`: even though the session looks open in a terminal ("Send anyway").
 */
async function send(force = false) {
  const id = selected;
  const state = replyState(id ? sessions.get(id) : undefined);
  if (!id || sending || !els.text.value.trim() || !(state.enabled || state.queues)) return;
  sending = true;
  replyError = "";
  openElsewhere = null;
  wantFocus = true;
  renderReply();
  try {
    // Waits for pictures still uploading.
    const { prompt, images } = await box.read();
    const queue = !force && (state.queues === true || (box.queued(id) > 0 && !box.paused(id)));
    if (queue) box.enqueue(id, { prompt, images });
    else {
      const body = { prompt, ...(images.length ? { images } : {}), ...(force ? { force: true } : {}) };
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const error = await errorText(res);
        // The typed text stays in the box for "Send anyway".
        if (isOpenInTerminal(res.status, error)) {
          openElsewhere = id;
          return;
        }
        throw new Error(error);
      }
    }
    // The reply itself arrives as a user event on the WebSocket, like everything else in the stream.
    typed.delete(id);
    if (selected === id) {
      els.text.value = "";
      box.clear();
      grow();
      stick = true;
    }
  } catch (e) {
    if (selected === id) replyError = e instanceof TypeError ? "the runner is not reachable" : e.message;
  } finally {
    sending = false;
    renderReply();
  }
}

els.text.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  void send();
});
els.text.addEventListener("input", () => {
  grow();
  if (replyError) {
    replyError = "";
    renderReply();
  }
});
els.reply.addEventListener("submit", (e) => e.preventDefault());

// ---------- selecting ----------

/**
 * Shows a session. `reveal`: it was asked for (a click, the search, a link), so a folded group that
 * holds it unfolds; a session picked for the person (the newest) leaves the folds alone.
 */
function select(id, push = false, reveal = true) {
  // Inside the dock there is no address bar: its history stays as it is.
  if (push && !EMBED) history.pushState(null, "", id ? `/?session=${encodeURIComponent(id)}` : "/");
  if (id === selected) return;
  if (selected) {
    if (els.text.value) typed.set(selected, els.text.value);
    else typed.delete(selected);
  }
  if (selected) crossFade();
  selected = id;
  box.show(id);
  // A session chosen in a folded group (from the search, or a link) unfolds its group.
  const workspace = id ? sessions.get(id)?.workspace : undefined;
  if (reveal && workspace !== undefined) {
    searchFolded.delete(workspace);
    if (folded.delete(workspace)) writeFolded(storage(), folded);
  }
  generation += 1;
  lastSeq = 0;
  tools.clear();
  approvals.clear();
  streamedEl = null;
  // The stream is emptied below: the old indicator goes with it, its clock stopped.
  working?.leave();
  working = null;
  workingEl = null;
  turnStart = null;
  loadErrorEl = null;
  els.stream.replaceChildren();
  stick = true;
  replyError = "";
  openElsewhere = null;
  els.text.value = (id && typed.get(id)) || "";
  renderSidebar();
  renderHead();
  renderReply();
  grow();
  renderStreamed();
  void catchUp();
}

/** Selects what the URL asks for, else the newest; only the one asked for unfolds its group. */
function selectWanted(wantedId) {
  const id = pickFor(wantedId);
  select(id, false, id !== null && id === wantedId);
}

window.addEventListener("popstate", () => selectWanted(wanted() ?? selected));

// ---------- the connection ----------

let attempt = 0;

/** The runner's build id from the first hello; another one later means new pages: reload (D0054). */
let build = null;

function onMessage(message) {
  switch (message?.type) {
    case "hello": {
      if (pagesChanged(build, message.build)) return location.reload();
      build ??= message.build ?? null;
      attempt = 0;
      els.connection.hidden = true;
      sessions.clear();
      for (const session of message.sessions ?? []) sessions.set(session.id, session);
      if (selected && sessions.has(selected)) {
        // Connected again: fetch what was missed while away.
        renderSidebar();
        renderHead();
        renderReply();
        void catchUp();
      } else {
        selectWanted(wanted());
        renderSidebar();
      }
      break;
    }
    case "session": {
      const session = message.session;
      if (!session?.id) break;
      sessions.set(session.id, session);
      box.update(session);
      if (!selected) selectWanted(wanted());
      renderSidebar();
      if (session.id === selected) {
        renderHead();
        renderReply();
      }
      break;
    }
    case "removed": {
      const id = message.sessionId;
      if (!sessions.delete(id)) break;
      streamed.delete(id);
      typed.delete(id);
      box.forget(id);
      if (id === selected) {
        const next = pickFor(null);
        if (!EMBED) history.replaceState(null, "", next ? `/?session=${encodeURIComponent(next)}` : "/");
        select(next, false, false);
      }
      renderSidebar();
      break;
    }
    case "event": {
      const event = message.event;
      if (!event) break;
      // The complete text (or the turn's end) replaces what was streamed.
      if (event.kind === "assistant_text" || event.kind === "result" || event.kind === "error" || event.kind === "stopped") streamed.delete(message.sessionId);
      if (message.sessionId !== selected) break;
      if (loading || event.seq > lastSeq + 1) {
        // Still loading, or one was missed: take it from the stored events, in order.
        void catchUp();
      } else {
        live = true;
        try {
          apply(event);
          renderStreamed();
        } finally {
          live = false;
        }
      }
      break;
    }
    case "delta":
      if (typeof message.text !== "string") break;
      streamed.set(message.sessionId, (streamed.get(message.sessionId) ?? "") + message.text);
      if (message.sessionId === selected) streamSoon(!loading);
      break;
    case "settings":
      shellKeys = message.settings?.shell ?? null;
      renderTips();
      if (sheet.isOpen) sheet.open();
      break;
  }
}

function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.addEventListener("message", (e) => {
    let message;
    try {
      message = JSON.parse(e.data);
    } catch {
      return;
    }
    onMessage(message);
  });
  ws.addEventListener("close", () => {
    // Deltas aren't stored, so a half-streamed text can't be completed: the stored text follows.
    streamed.clear();
    renderStreamed();
    els.connection.textContent = "reconnecting";
    els.connection.hidden = false;
    setTimeout(connect, backoffMs(attempt));
    attempt += 1;
  });
}

setInterval(() => {
  const now = Date.now();
  for (const [id, row] of rows) row.time.textContent = relativeTime(sessions.get(id)?.updatedAt ?? "", now);
}, 30_000);

// ---------- the keys (D0046) ----------

/** The shell's part of the settings, for the global hotkeys in the tooltips and the guide. */
let shellKeys = null;
const keysButton = $("keys-button");
/** Every shortcut: ? when the keyboard is not in a text box, or the ? in the sidebar's head. */
const sheet = shortcutsSheet(document, document.body, {
  sections: () => guide({ mac: MAC, shell: shellKeys }),
  keys: () => active && !menu.isOpen && !els.confirm.open,
});
keysButton.addEventListener("click", () => sheet.toggle());
tooltips(document, document.body);

/** The tooltips that name a key, the global ones as the person recorded them. */
function renderTips() {
  const keys = { mac: MAC, shell: shellKeys };
  document.querySelector(".sidebar .new-task").title = tip("New task", "hotkey", keys);
  els.search.title = tip("Search sessions", "chat.find", keys);
  if (EMBED) collapse.title = `${tip("Back to the dock", "chat.down", keys)}. ${tip("Close the chat", "chatHotkey", keys)}`;
}
renderTips();
void fetch("/api/settings")
  .then((res) => (res.ok ? res.json() : null))
  .then((settings) => {
    shellKeys = settings?.shell ?? null;
    renderTips();
  })
  .catch(() => {});

// ⌘K (Ctrl+K off a Mac) finds a session, as in the open dock.
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || menu.isOpen || els.confirm.open || !commandK(e)) return;
  e.preventDefault();
  els.search.focus();
  els.search.select();
});

// ---------- inside the dock (D0042) ----------

if (EMBED) {
  // Esc that nothing on the page took (the search, a menu, a rename, the confirmation and the
  // shortcuts take theirs first): back to the small dock.
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || menu.isOpen || els.confirm.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      stepDown();
    }
  });
  /**
   * What the dock asks of the page. show: the island grew into it, on a session (its id) or on the
   * one shown; the keyboard goes to its reply. hide: it shrank away; the keyboard leaves it.
   * selected: the session shown, for the small dock to step down onto.
   */
  window.cleatEmbed = {
    show(id) {
      active = true;
      if (typeof id === "string" && id && id !== selected) select(id, false, true);
      // The stream at its newest, and the keyboard in the reply box (once it is on, if a turn runs).
      stick = true;
      follow();
      wantFocus = true;
      renderReply();
    },
    hide() {
      active = false;
      wantFocus = false;
      menu.close();
      sheet.close(false);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
    selected: () => selected,
  };
}

renderSidebar();
renderHead();
renderReply();
connect();
