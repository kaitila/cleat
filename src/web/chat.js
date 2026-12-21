// The chat view (D0093): the sessions in their groups, and the one shown as a sheet, what came of it
// first, with one place to answer. The contract is docs/protocol.md. Text from the model, from tools
// and from the person is untrusted: it reaches the page only as text nodes (textContent), never as markup.
import { backoffMs, elsewhereHint, listTitle, pagesChanged, pickSession, relativeTime, replyState, resumeCommand, startedInTerminal, TERMINAL_MARK_TITLE } from "./chat-format.js";
import { archivedLine, canMove, canStop, deleteConfirm, manage, menuItems, namesWorkspace, renameInline, sessionMenu, UNDO_MS, visible, workspacesOf } from "./chat-manage.js";
import { agentMark, agentName, agentOf } from "./agent.js";
import { askPlace } from "./ask-place.js";
import { glances } from "./glances.js";
import { setMove, stillLedges } from "./ledge.js";
import { cutOff, goOnBody, goOnButton } from "./go-on.js";
import { nextRows, nextSteps } from "./next-steps.js";
import { calmWater, entry, fillMeta, setMark } from "./pieces.js";
import { keepReplies } from "./kept-replies.js";
import { enterFor, replyBox } from "./reply-box.js";
import { AFLOAT, calmText, failure, glanceOf, groupSessions, inbox, isUnseen, markOf, markSeen, readSeen, SEEN_KEY, seaWord, stateLine, stateOf, STATES, stepText, sunkText, surface, tellText } from "./states.js";
import { turnSheet } from "./turn-sheet.js";
import { turnsOf } from "./turns.js";
import { stepSession } from "./dock-state.js";
import { commandK, MAC, sessionStep } from "./keys.js";
import { guide, tip } from "./shortcuts.js";
import { shortcutsSheet, tooltips } from "./shortcuts-sheet.js";
import { crossText, glideFrom, places, settle, spring } from "./gone.js";

const $ = (id) => document.getElementById(id);
const els = {
  app: $("app"),
  sessions: $("sessions"),
  sessionsEmpty: $("sessions-empty"),
  connection: $("connection"),
  head: $("head"),
  title: $("title"),
  meta: $("meta"),
  more: $("head-more"),
  back: $("back"),
  scroller: $("scroller"),
  stream: $("stream"),
  said: $("said"),
  calm: $("calm"),
  empty: $("empty"),
  reply: $("reply"),
  asks: $("asks"),
  text: $("reply-text"),
  hint: $("reply-hint"),
  search: $("search"),
  workspaceFilter: $("workspace-filter"),
  archivedView: $("archived-view"),
  undo: $("undo"),
  stop: $("stop"),
  confirm: $("confirm"),
  confirmTitle: $("confirm-title"),
  confirmBody: $("confirm-body"),
  confirmOk: $("confirm-ok"),
};

/** The box's pictures and its queue (reply-box.js, D0066). */
const box = replyBox({
  form: els.reply,
  text: els.text,
  session: (id) => sessions.get(id),
  changed: () => {
    nextSoon();
    follow();
  },
  sent: (id) => {
    if (id === selected) stick = true;
  },
});

/**
 * True inside the dock, grown into the chat (`/?embed=dock`, D0042): the page is the island's
 * content, in the theme as it is, with no ground of its own. The dock shows and hides it
 * (window.cleatEmbed, below), and the page takes the keyboard only while it is shown. A link to
 * another page opens as a window of the shell (target _blank), never inside the island, and Esc that
 * nothing here takes steps back down to the small dock.
 */
const EMBED = new URLSearchParams(location.search).get("embed") === "dock";
/** False while the dock does not show the page: it puts the keyboard nowhere. Always true on its own. */
let active = !EMBED;
/** The runner isn't answering: the head says so at any width, and Stop waits for it. */
let offline = false;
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
  for (const a of document.querySelectorAll('a[href="/prompt"]')) a.target = "_blank";
  // The gear: Settings grows out of the dock's own island (D0088), not a page of its own.
  for (const a of document.querySelectorAll("a.settings-link")) {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      try {
        window.parent.postMessage({ cleatEmbed: "settings" }, location.origin);
      } catch {
        // No dock around it: nothing to grow.
      }
    });
  }
  // Laid out but not shown yet: its living marks hold still.
  stillLedges(document, true);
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
let selected = null;
/** Goes up with every selection, so an answer that arrives for an earlier one is dropped. */
let generation = 0;
/** seq of the newest event of the selected session that is on the page. */
let lastSeq = 0;
let loading = false;
let loadAgain = false;
/** sessionId -> assistant text streamed so far and not yet replaced by its assistant_text event. */
const streamed = new Map();
let loadErrorEl = null;
/** sessionId -> a reply typed but not sent, kept while another session is looked at. */
const typed = new Map();
let sending = false;
let replyError = "";
/** The session whose last reply was refused as open in a terminal: its hint offers "Send anyway". */
let openElsewhere = null;
/** Why it was: elsewhereHint's words. */
let elsewhere = "";
let wantFocus = true;
/** The replies typed and queued, kept over a reload. */
const kept = keepReplies({ key: "cleat.kept.chat", box, text: els.text, typed, selected: () => selected, sending: () => sending });
/** What a fetch that nothing answered says. */
const UNREACHABLE = "Cleat isn’t answering";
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
const menu = sessionMenu(document);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

/** Runs `draw` once in the next frame, however often it is asked for: events come faster than frames. */
function soon(draw) {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      draw();
    });
  };
}

/** What each session's events say about it now: the line under its title, and what it asks (glances.js). */
const glance = glances({
  onChange(id) {
    sidebarSoon();
    asksSoon();
    if (id !== selected) return;
    headSoon();
    nextSoon();
  },
});
/** What was seen: a finished session keeps its dot until then (states.js). */
let seen = readSeen(storage());
window.addEventListener("storage", (e) => {
  if (e.key !== SEEN_KEY) return;
  seen = readSeen(storage());
  sidebarSoon();
});
/** The person looks at the sheet: its session is seen. */
function look() {
  const session = selected ? sessions.get(selected) : undefined;
  if (!session || !active || document.hidden || (!EMBED && !document.hasFocus()) || !sheetShown()) return;
  if (seen.seq[session.id] === session.lastSeq) return;
  seen = markSeen(storage(), session);
  sidebarSoon();
}
window.addEventListener("focus", look);
document.addEventListener("visibilitychange", () => {
  // Come back to: what was read before has sunk by now.
  if (!EMBED && !document.hidden) settleList();
  look();
});

// ---------- the sheet: the selected session's turns ----------

/** This many earlier turns are listed above the newest; the ones before them are behind one line. */
const EARLIER = 2;
/** The session's events, a list for each turn. */
let turns = [];
/** Each turn's element by its place in `turns`: made for the ones on the page. */
const sheets = new Map();
/** The first turn on the page. */
let from = 0;
const earlier = h("button", "fold-link earlier");
earlier.type = "button";
earlier.addEventListener("click", () => {
  from = 0;
  drawTurns(false);
  sheets.get(0)?.el.querySelector("button")?.focus({ preventScroll: true });
});

/** The scroller as it was last looked at: what moves it when its size changed is the page, not the person. */
let scrolled = { top: 0, of: 0 };
/** True while the person is at the end of the sheet: what happens there keeps it there. */
let stick = true;
const atEnd = () => els.scroller.scrollHeight - els.scroller.scrollTop - els.scroller.clientHeight < 48;
/**
 * Keeps the person at the end as the sheet grows: it glides there rather than jumping, a little of
 * the way each frame, so a new turn or a paragraph that came at once rises into view. The person's
 * own wheel, touch or key stops it.
 */
let gliding = 0;
let glideAt = 0;
function glideToEnd(t) {
  const sc = els.scroller;
  const end = sc.scrollHeight - sc.clientHeight;
  const gap = end - sc.scrollTop;
  if (!stick || gap <= 1 || reducedMotion.matches) {
    if (stick) sc.scrollTop = end;
    gliding = 0;
    edges();
    return;
  }
  const dt = glideAt ? Math.min(t - glideAt, 50) : 16;
  glideAt = t;
  // About a sixth of the way at each frame: calm for a whole turn, unseen for a line.
  sc.scrollTop += Math.max(1, gap * (1 - Math.exp(-dt / 90)));
  edges();
  gliding = requestAnimationFrame(glideToEnd);
}
/** `now`: straight there, as when a session is opened at its end. */
function follow(now = false) {
  if (now && stick) {
    letGo();
    els.scroller.scrollTop = els.scroller.scrollHeight;
    return edges();
  }
  if (gliding || !stick) return void (!stick && edges());
  glideAt = 0;
  gliding = requestAnimationFrame(glideToEnd);
}
function letGo() {
  cancelAnimationFrame(gliding);
  gliding = 0;
}
for (const type of ["wheel", "touchstart", "keydown", "pointerdown"]) els.scroller.addEventListener(type, letGo, { passive: true });
/** A hairline where the sheet goes on behind the head or the answer field, and where the list does behind its foot. */
function edges() {
  scrolled = { top: els.scroller.scrollTop, of: els.scroller.scrollHeight - els.scroller.clientHeight };
  els.head.toggleAttribute("data-scrolled", els.scroller.scrollTop > 4);
  els.reply.toggleAttribute("data-more", els.scroller.scrollHeight - els.scroller.scrollTop - els.scroller.clientHeight > 4);
  els.sessions.toggleAttribute("data-more", els.sessions.scrollHeight - els.sessions.scrollTop - els.sessions.clientHeight > 4);
}
els.sessions.addEventListener("scroll", edges, { passive: true });
els.scroller.addEventListener("scroll", () => {
  // The glide's own steps: it is at the end in all but name.
  if (gliding) return edges();
  const was = stick;
  const { scrollTop: top, scrollHeight, clientHeight } = els.scroller;
  const of = scrollHeight - clientHeight;
  if (atEnd()) stick = true;
  else if (of === scrolled.of || top < Math.min(scrolled.top, of) - 1) stick = false;
  edges();
  if (stick && !was) for (const sheet of sheets.values()) sheet.settle();
});
// The answer field grew, an approval came, the window changed: whoever was at the end still is.
new ResizeObserver(follow).observe(els.scroller);

/** The selected session's turn runs, or waits for the person. */
const busyNow = () => {
  const status = sessions.get(selected)?.status;
  return status === "running" || status === "waiting_approval";
};

/** Turn `i` worked out of its events (turns.js). The newest one again each time, the rest once. */
const worked = new Map();
function turnAt(i) {
  const last = i === turns.length - 1;
  if (!last && worked.has(i)) return worked.get(i);
  const turn = turnsOf(turns[i], { live: last && busyNow() })[0];
  if (!last) worked.set(i, turn);
  return turn;
}

/** Adds an event to its turn. */
function keep(event) {
  if (event.kind === "user" || turns.length === 0) turns.push([]);
  turns.at(-1).push(event);
}

/** Draws the turns on the page. `live`: something just happened, so what arrives moves. */
function drawTurns(live = false) {
  const session = sessions.get(selected);
  const last = turns.length - 1;
  earlier.hidden = from === 0;
  earlier.textContent = `${from} earlier ${from === 1 ? "turn" : "turns"}`;
  if (earlier.parentNode !== els.stream) els.stream.prepend(earlier);
  for (let i = from; i <= last; i++) {
    let sheet = sheets.get(i);
    // An earlier turn changes only when it stops being the newest.
    if (sheet && i < last - 1) continue;
    if (!sheet) {
      sheet = turnSheet(document, { session: () => sessions.get(selected), resized: () => {
          stick = atEnd();
          edges();
        }, atEnd: () => stick });
      sheets.set(i, sheet);
      const next = [...sheets.keys()].filter((k) => k > i).sort((a, b) => a - b)[0];
      els.stream.insertBefore(sheet.el, next === undefined ? null : sheets.get(next).el);
    }
    const newest = i === last;
    sheet.draw(turnAt(i), {
      past: !newest,
      when: relativeTime(session?.updatedAt ?? ""),
      live,
      text: newest ? streamed.get(selected) : undefined,
      busy: newest && busyNow(),
      waiting: session?.status === "waiting_approval",
      word: newest && busyNow() ? seaWord(session, glance.get(selected)) : "",
      title: i === 0 ? session?.title : undefined,
    });
  }
  // A new turn began while the person watches the end: the one before the last folds to its row.
  if (live && stick) for (const [i, sheet] of sheets) if (i < last - 1) sheet.fold();
  if (live) follow();
  tell();
}

/**
 * What a screen reader is told, in one quiet status: that it works, the step when it changes, that
 * it waits for the person, and once, when the turn ends, what came of it. No time, and nothing of
 * what was there already when the session was opened.
 */
const told = { id: null, key: "", step: "" };
function tell() {
  const session = sessions.get(selected);
  // Until its events are here nothing is known of it.
  if (!session || turns.length === 0) return;
  const i = turns.length - 1;
  const turn = turnAt(i);
  // A task just handed over, before its status has come: nothing has come of it yet.
  if (turn.state === "done" && turn.events.length === 1 && told.id === selected) return;
  const state = session.status === "waiting_approval" ? "waiting" : turn.state;
  const first = told.id !== selected;
  const key = `${i} ${state}`;
  const call = state === "running" ? turn.events.findLast((e) => e.kind === "tool_use") : null;
  const step = call ? stepText(call.name, call.input) : "";
  if (!first && key === told.key && (!step || step === told.step)) return;
  Object.assign(told, { id: selected, key, step: step || (key === told.key ? told.step : "") });
  if (first) return setText(els.said, "");
  if (!active) return;
  const ended = { failed: () => failure(turn.error).line, stopped: () => STATES.stopped.name, done: () => sheets.get(i)?.outcomeText() || STATES.tied.name };
  setText(els.said, state === "waiting" ? STATES.needs.name : state === "running" ? step || STATES.running.name : ended[state]());
}

let arriving = false;
const drawSoon = soon(() => {
  const live = arriving;
  arriving = false;
  if (turns.length) drawTurns(live);
});

/** Draws one stored event. Events arrive in seq order; one already on the page is skipped. */
function apply(event) {
  if (!event || typeof event.seq !== "number" || event.seq <= lastSeq) return false;
  lastSeq = event.seq;
  keep(event);
  return true;
}

function clearTurns() {
  for (const sheet of sheets.values()) sheet.stop();
  sheets.clear();
  worked.clear();
  turns = [];
  from = 0;
  loadErrorEl = null;
  els.stream.replaceChildren();
}

async function errorText(res) {
  try {
    const body = await res.json();
    if (typeof body?.error === "string" && body.error) return body.error;
  } catch {
    // Not JSON: the status says enough.
  }
  return `Cleat answered ${res.status}. Try again, or in a terminal: cleat restart`;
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
  const first = lastSeq === 0;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/events${lastSeq ? `?after=${lastSeq}` : ""}`);
    if (mine !== generation) return;
    if (!res.ok) throw new Error(await errorText(res));
    const body = await res.json();
    if (mine !== generation) return;
    loadErrorEl?.remove();
    loadErrorEl = null;
    let more = false;
    for (const event of body.events ?? []) more = apply(event) || more;
    if (more || first) {
      if (first) from = Math.max(0, turns.length - 1 - EARLIER);
      if (turns.length) {
        // What its row says is in its newest turn: no need to ask for it again.
        glance.events(id, turns.at(-1));
        drawTurns(false);
      }
      if (first) {
        // At work, its end is what there is to see; finished, what came of it, from its first line.
        stick = busyNow();
        if (stick) follow(true);
        else {
          els.scroller.scrollTop = 0;
          stick = atEnd();
        }
      } else follow();
    }
    renderHead();
    renderAsks();
    look();
  } catch (e) {
    if (mine !== generation) return;
    loadErrorEl?.remove();
    loadErrorEl = h("div", "load-error muted small", `Couldn’t load this session: ${e instanceof TypeError ? UNREACHABLE : e.message}`);
    els.stream.append(loadErrorEl);
  } finally {
    loading = false;
    if (loadAgain) {
      loadAgain = false;
      void catchUp();
    }
  }
}

// ---------- what an agent asks ----------

/** The shown session's open requests, oldest first, from its newest turn. */
function openHere() {
  if (!selected || !busyNow() || turns.length === 0) return [];
  return glanceOf(turns.at(-1))?.asks ?? [];
}

/**
 * Whether a request still waits: true; null while its session's events aren't here (a reconnect, a
 * read that failed), which isn't an answer; else how it ended, as ask-place.js's OVER_TEXT names it.
 */
function asksStill(sessionId, approvalId) {
  const session = sessions.get(sessionId);
  if (!session) return "over";
  const here = sessionId === selected;
  const g = here ? (turns.length ? glanceOf(turns.at(-1)) : null) : glance.get(sessionId);
  const open = here ? busyNow() : session.status === "waiting_approval";
  if (open && g?.asks.some((a) => a.approvalId === approvalId)) return true;
  if (g?.allowed.includes(approvalId)) return "answered";
  // It waits, and what is here doesn't say for what.
  if (session.status === "waiting_approval" && !g?.asks.length) return null;
  return g?.end === "stopped" ? "stopped" : "over";
}

/** The person answered with the focus in the place: it goes on to the field. */
let answered = false;
const asks = askPlace(document, {
  panel: document.querySelector(".main"),
  shown: () => active && sheetShown(),
  async answer(sessionId, approvalId, body) {
    let res;
    // Its buttons are off from now on, and the focus falls from them to the page.
    answered = asks.el.contains(document.activeElement);
    try {
      res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error(UNREACHABLE);
    }
    if (res.status === 404) throw new Error("it is no longer waiting");
    if (!res.ok) throw new Error(await errorText(res));
  },
  open: (id) => select(id, true),
  resized(hadFocus) {
    follow();
    // Answered from the keyboard: the keyboard goes on to the answer field.
    const left = hadFocus || (answered && (document.activeElement === document.body || document.activeElement === null));
    answered = false;
    if (left && active && !els.text.disabled) els.text.focus({ preventScroll: true });
  },
});
els.asks.replaceWith(asks.el, asks.live);

// ---------- what to say next (D0100) ----------

const next = nextRows(document, els.text);
/** Cut off, it goes on with one press (D0109). */
const onward = goOnButton(document, () => void goOn());
asks.live.after(next.el, onward);
/** The agent's closing offer, while nothing else is said or on its way: typed words and a queue come first. */
function renderNext() {
  const session = selected ? sessions.get(selected) : undefined;
  const g = session ? glance.get(session.id) : null;
  const quiet = session && !sending && !els.text.value && !box.hasPictures();
  const cut = quiet && cutOff(session, g);
  onward.hidden = !cut;
  const free = quiet && !cut && stateOf(session, g) === "tied" && !box.queued(session.id);
  next.show(free ? nextSteps(g?.outcome) : []);
}
const nextSoon = soon(renderNext);
/** A queued reply gone, a longer draft, another window size: whatever changes size around the place may move it. */
const moved = new ResizeObserver(() => asks.look());
for (const el of [els.scroller, ...els.reply.children]) moved.observe(el);

function renderAsks() {
  const here = openHere();
  let request = null;
  if (here.length) request = { sessionId: selected, ...here[0], cwd: sessions.get(selected)?.cwd, from: "" };
  else {
    // One other session that waits, the one that has waited longest, so another that comes doesn't take its place.
    const waiting = [...sessions.values()].filter((s) => s.id !== selected && s.archived !== true && s.status === "waiting_approval").sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : 1));
    glance.want(waiting);
    const current = asks.current;
    const other = waiting.find((s) => s.id === current?.sessionId && glance.get(s.id)?.asks.length) ?? waiting.find((s) => glance.get(s.id)?.asks.length);
    if (other) request = { sessionId: other.id, ...glance.get(other.id).asks[0], cwd: other.cwd, from: other.title || "Untitled" };
  }
  asks.show(request, asksStill);
  placeReply();
  renderHint();
}
const asksSoon = soon(renderAsks);

// ---------- the sidebar ----------

/** id -> its row's parts. */
const rows = new Map();
/** A group's key (states.js, GROUPS) -> { el, list }. */
const groups = new Map();
/** The rows in sight: only what is read is asked for (glances.js). */
const inSight = new Set();
const sight = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (e.isIntersecting) inSight.add(e.target.dataset.id);
      else inSight.delete(e.target.dataset.id);
    }
    wantGlances();
  },
  { root: els.sessions, rootMargin: "50%" },
);
function wantGlances() {
  glance.want([...inSight].map((id) => sessions.get(id)).filter(Boolean));
}

/** What was afloat since the list was last come back to: it stays, however it has been read (states.js, inbox). */
const up = new Set();
/** How much of what has sunk is listed too: 1 today's, as it opens, 2 all (states.js, surface). */
let depth = 1;
/** Under today's: the line for the ones before. Pressed, the keyboard goes on to the first of them. */
const older = h("button", "sunk");
older.type = "button";
older.addEventListener("click", () => {
  const first = older.dataset.first;
  depth = 2;
  renderSidebar();
  rows.get(first)?.link.focus({ preventScroll: true });
});
/** The list as it is when it is opened: today's, and the older ones under the one line. */
function settleList() {
  up.clear();
  depth = 1;
  sidebarSoon();
}

function wanted() {
  return new URLSearchParams(location.search).get("session");
}

/** The session the URL asks for if there is one (archived too), else what is going on (pickSession), else none: calm water. */
function pickFor(wantedId) {
  if (wantedId && sessions.has(wantedId)) return wantedId;
  return pickSession(visible(sessions.values(), { ...view, workspace: "", query: "" }), null);
}

/** A session's row: its mark, its title, its time, and the line under it. */
function rowFor(session) {
  let row = rows.get(session.id);
  if (row) return row;
  const item = h("li", "session-item");
  item.dataset.id = session.id;
  const link = entry(document, { mark: markFor(session), title: "", living: true });
  link.classList.add("session");
  link.href = `/?session=${encodeURIComponent(session.id)}`;
  link.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    select(session.id, true);
  });
  const more = h("button", "more quiet small", "…");
  more.type = "button";
  more.setAttribute("aria-label", "Session actions");
  more.title = "Rename, pin, fork, archive or delete";
  more.setAttribute("aria-haspopup", "menu");
  more.addEventListener("click", () => openMenu(session.id, more));
  link.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openMenu(session.id, { x: e.clientX, y: e.clientY });
  });
  item.append(link, more);
  row = { item, link, mark: link.querySelector(".state-mark"), title: link.querySelector(".entry-title"), time: link.querySelector(".entry-time"), where: h("span", "entry-where"), line: h("span", "entry-line"), more };
  // Which agent, for the few that aren't Claude Code's. Where it began is in the tooltip.
  if (agentOf(session) === "codex") row.time.before((row.agent = agentMark(document, "codex")));
  rows.set(session.id, row);
  sight.observe(item);
  return row;
}

const markFor = (session) => markOf(session, { glance: glance.get(session.id), unseen: isUnseen(session, seen) });

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** Puts what is known of a session in its row: only what changed, so nothing in it starts over. `named`: its workspace shows. */
function fillRow(row, session, now, named) {
  row.mark = setMark(row.mark, markFor(session), { living: true });
  const title = session.title || "Untitled";
  setText(row.title, listTitle(session));
  // Which workspace, beside the time, while the list holds more than one (D0106).
  const where = named ? session.workspace || "" : "";
  setText(row.where, where);
  if (where) {
    if (row.where.parentNode !== row.time.parentNode) (row.agent ?? row.time).before(row.where);
  } else row.where.remove();
  const status = stateOf(session);
  // At work, the time is how long, in the line; else when it was last active.
  setText(row.time, status === "running" ? "" : relativeTime(session.updatedAt, now));
  row.time.dateTime = session.updatedAt;
  const line = stateLine(session, { glance: glance.get(session.id), unseen: isUnseen(session, seen), now });
  // A line that changes in sight crosses over to its new words (gone.js); a list drawn anew is simply there.
  if (drawnOrder !== null && inSight.has(session.id) && !document.hidden) crossText(row.line, line.text, row.item, { was: "entry-line" });
  else setText(row.line, line.text);
  if (line.tone) row.line.dataset.tone = line.tone;
  else delete row.line.dataset.tone;
  if (line.text) {
    if (row.line.parentNode !== row.link) row.link.append(row.line);
  } else row.line.remove();
  const about = [session.workspace, agentName(agentOf(session)), startedInTerminal(session) ? TERMINAL_MARK_TITLE : "", session.pinned ? "pinned" : ""].filter(Boolean).join(" · ");
  const says = `${title}\n${about}`;
  if (row.says !== says) {
    row.says = says;
    row.link.title = says;
  }
  if (session.id === selected) row.link.setAttribute("aria-current", "true");
  else row.link.removeAttribute("aria-current");
}

/** A group of the list: its heading and its rows. */
function groupFor({ key, name }) {
  let group = groups.get(key);
  if (group) return group;
  const el = h("section", "group");
  el.dataset.group = key;
  const head = h("h2", "entry-group", name);
  head.id = `group-${key}`;
  const list = h("ul", "group-list");
  list.setAttribute("aria-labelledby", head.id);
  el.append(head, list);
  group = { el, list };
  groups.set(key, group);
  return group;
}

/** The list as it was drawn last, so it glides only when the order changes while the page is watched. */
let drawnOrder = null;

const calm = calmWater(document);
els.calm.append(calm.el);

/** Looked for, or the archive: all of them by day. Else what is afloat, today's, and the rest behind one line. */
function listParts(list, now) {
  const all = view.archived || view.query.trim() !== "";
  return all ? { groups: groupSessions(list, now), sunk: [] } : inbox(list, { seen, up });
}

function renderSidebar() {
  const list = visible(sessions.values(), view);
  const now = Date.now();
  const { groups: afloat, sunk } = listParts(list, now);
  const { shown: risen, under } = surface(sunk, depth, now);
  const named = namesWorkspace(sessions.values(), view);
  const open = under.find((s) => s.id === selected);
  // The one on the sheet is in the list too, wherever it was opened from.
  if (open) afloat.splice(afloat.at(-1)?.key === "pinned" ? -1 : afloat.length, 0, { key: "open", name: AFLOAT.open, sessions: [open] });
  const grouped = [...afloat, ...groupSessions(risen, now)];
  const order = grouped.map((g) => `${g.key}:${g.sessions.map((s) => s.id).join()}`).join("|");
  const scope = `${view.archived} ${view.workspace} ${view.query} ${depth}`;
  // Glides once the list is drawn and while it shows the same: an order that changes, a row that comes or goes, a line that does.
  const moves = drawnOrder !== null && drawnOrder.scope === scope;
  glide(moves, () => {
    const shown = new Set(grouped.flatMap((g) => g.sessions.map((s) => s.id)));
    for (const [id, row] of rows) {
      if (shown.has(id)) continue;
      sight.unobserve(row.item);
      inSight.delete(id);
      row.item.remove();
      rows.delete(id);
    }
    const named = new Set(grouped.map((g) => g.key));
    for (const [key, group] of groups) if (!named.has(key)) group.el.remove();
    const left = under.filter((s) => s !== open);
    setText(older, sunkText(left.length, true));
    older.dataset.first = left[0]?.id ?? "";
    if (left.length === 0) older.remove();
    const parts = grouped.map((g) => ({ g, el: groupFor(g).el }));
    if (left.length) parts.push({ g: null, el: older });
    parts.forEach(({ g, el }, n) => {
      // A group that comes while the list is watched: its heading rises in; its rows come or glide as rows do.
      const fresh = !el.isConnected && drawnOrder !== null && g !== null;
      if (els.sessions.children[n] !== el) els.sessions.insertBefore(el, els.sessions.children[n] ?? null);
      if (fresh) settle(el.firstElementChild, "arrive");
      if (!g) return;
      const group = groupFor(g);
      g.sessions.forEach((session, i) => {
        const row = rowFor(session);
        fillRow(row, session, now, named);
        // Moved only when the order changed, so a focused row keeps its focus.
        if (group.list.children[i] !== row.item) group.list.insertBefore(row.item, group.list.children[i] ?? null);
      });
    });
  });
  drawnOrder = { scope, order };
  follow();
  els.sessionsEmpty.textContent = sessions.size === 0 ? "No sessions yet" : view.query || view.workspace ? "Nothing matches" : view.archived ? "No archived sessions" : "Every session is archived";
  els.sessionsEmpty.hidden = list.length > 0;
  els.empty.hidden = sessions.size > 0;
  els.stream.hidden = sessions.size === 0 || !selected;
  els.calm.hidden = sessions.size === 0 || Boolean(selected);
  calm.say(calmText(sessions.values(), seen));
  renderWorkspaces();
  wantGlances();
}
const sidebarSoon = soon(renderSidebar);

/**
 * The list's FLIP (gone.js): what is in sight glides from where it is drawn to its new place, the
 * headings with it, and a new row rises in. A row already gliding turns from where it is seen, so a
 * second change in the middle of a move never makes it jump.
 */
function glide(on, change) {
  if (!on || reducedMotion.matches || document.hidden) return change();
  const before = places([...[...inSight].map((id) => rows.get(id)?.item), ...[...groups.values()].map((g) => g.el.firstElementChild), older]);
  const known = new Set(rows.keys());
  change();
  glideFrom(before, spring(document, "gentle"));
  for (const [id, row] of rows) if (!known.has(id)) settle(row.item, "arrive");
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
    say(`Couldn’t ${verb} it: ${e.message}`);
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
    case "resume":
      return copyCommand(session);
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

/**
 * Continue in terminal: the command that resumes the session there, on the clipboard (D0093: in the
 * menu). One at work here moves there first (D0113), and the same command opens it.
 */
async function copyCommand(session) {
  const command = resumeCommand(session);
  if (!command) return;
  const moves = canMove(session);
  let copied = true;
  try {
    await navigator.clipboard.writeText(command);
  } catch {
    copied = false;
  }
  if (moves) {
    say("Moving it to the terminal…");
    if (!(await run("move", session.id, "handover"))) return;
  }
  if (copied) say(moves ? "It goes on in the terminal. Copied: paste it there to open it" : "Copied: paste it in a terminal");
  else say(`${moves ? "It goes on in the terminal. " : ""}Couldn’t copy it: ${command}`);
}

/** Archives (with Undo on the line) or brings back. */
async function archive(id, archived) {
  const session = sessions.get(id);
  if (!session) return;
  const answer = await run(archived ? "archive" : "unarchive", id, "archive", { archived });
  if (!answer) return;
  if (archived) say(archivedLine(session), () => void run("unarchive", id, "archive", { archived: false }));
  else say(`Unarchived “${session.title || "Untitled"}”`);
}

/** Rename in place: in its row when the list shows it, else in the head. */
function startRename(id) {
  const session = sessions.get(id);
  if (!session) return;
  const row = rows.get(id);
  // In its row when the list is shown and has it, else in the head.
  const listed = row && (!slim.matches || els.app.dataset.pane === "list");
  const titleEl = listed ? row.title : id === selected ? els.title : null;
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
  renderSidebar();
});
els.search.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && els.search.value) {
    e.preventDefault();
    els.search.value = "";
    view.query = "";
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
els.more.addEventListener("click", () => selected && openMenu(selected, els.more));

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

// ---------- the head ----------

/** The state the head showed last, so a turn that ties up while it is watched surfaces once. */
let headState = "";
function renderHead() {
  const session = selected ? sessions.get(selected) : undefined;
  els.head.hidden = !session;
  document.title = session ? `${session.title || "Untitled"} · Cleat` : "Cleat";
  if (!session) return;
  const title = session.title || "Untitled";
  setText(els.title, title);
  els.title.title = title;
  const g = glance.get(session.id);
  const state = stateOf(session, g);
  fillMeta(els.meta, session, { glance: g });
  if (session.archived) els.meta.append(h("span", "lead-dot", "·"), h("span", "", "archived"));
  els.meta.dataset.state = state;
  const mark = els.meta.querySelector(".ledge");
  if (mark && headState === `${session.id} running`) setMove(mark, "surface");
  headState = `${session.id} ${state}`;
  if (offline) els.meta.append(h("span", "lead-dot", "·"), h("span", "", "Reconnecting"));
  els.stop.hidden = !canStop(session);
  els.stop.disabled = stopping === session.id || offline;
  setText(els.stop, stopping === session.id ? "Stopping" : "Stop");
}
const headSoon = soon(renderHead);

// ---------- the answer field ----------

function grow() {
  els.text.style.height = "auto";
  // Not in sight, it measures nothing: as tall as its line, never 0.
  if (els.text.scrollHeight) els.text.style.height = `${els.text.scrollHeight}px`;
}

/** The line under the field: only when there is something to say. The keys are in the shortcuts (?). */
function renderHint() {
  const session = selected ? sessions.get(selected) : undefined;
  const state = replyState(session);
  if (!sending && openElsewhere === selected && selected) {
    // Refused as open in a terminal: say so, and offer to send it all the same.
    if (els.hint.querySelector(".send-anyway")) return;
    const anyway = h("button", "send-anyway quiet small", "Send anyway");
    anyway.type = "button";
    anyway.addEventListener("click", () => void (els.text.value.trim() ? send(true) : goOn(true)));
    els.hint.replaceChildren(`${elsewhere} `, anyway);
    return;
  }
  const more = openHere().length - 1;
  let text = "";
  if (replyError) text = `Couldn’t send it: ${replyError}`;
  else if (sending) text = "Sending…";
  else if (more > 0) text = more === 1 ? "One more question after this" : `${more} more questions after this`;
  else if (session?.status === "running" && session.terminalTurn === true) text = state.hint;
  if (els.hint.textContent !== text) els.hint.textContent = text;
}

/** The foot of the sheet: the answer field with a session open; without one only another session's question, if one asks. */
function placeReply() {
  const session = Boolean(selected && sessions.has(selected));
  els.reply.hidden = !session && !asks.current;
  els.reply.toggleAttribute("data-ask-only", !session);
}

function renderReply() {
  const session = selected ? sessions.get(selected) : undefined;
  const appears = (els.reply.hidden || els.reply.hasAttribute("data-ask-only")) && Boolean(session);
  placeReply();
  if (appears) grow();
  const state = replyState(session);
  // Mid-turn the box stays on: what is sent then is queued.
  const enabled = (state.enabled || state.queues === true) && !sending;
  if (!enabled && document.activeElement === els.text) wantFocus = true;
  els.text.disabled = !enabled;
  // Mid-turn it is for when the turn ends, also while the turn waits for an answer.
  const words = tellText(session, { after: state.queues === true });
  if (els.text.placeholder !== words) {
    els.text.placeholder = words;
    els.text.setAttribute("aria-label", words);
  }
  renderHint();
  renderNext();
  // Back to the box once, at the start and after a turn, unless the person has moved on to something
  // else. Inside the dock, only while it shows the page: else the focus waits for it.
  if (enabled && active) {
    const focused = document.activeElement;
    if (wantFocus && (focused === null || focused === document.body || focused === els.text)) els.text.focus({ preventScroll: true });
    wantFocus = false;
  }
}

/** Sends a message to the session. False when it is open elsewhere: the hint then offers to send it all the same. */
async function post(id, body) {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return true;
  const error = await errorText(res);
  elsewhere = elsewhereHint(res.status, error);
  if (!elsewhere) throw new Error(error);
  openElsewhere = id;
  return false;
}

/** The Continue button (go-on.js, D0109): the session goes on from where it was cut off. What was queued follows. */
async function goOn(force = false) {
  const id = selected;
  const session = id ? sessions.get(id) : undefined;
  if (!session || sending || !cutOff(session, glance.get(id))) return;
  sending = true;
  replyError = "";
  openElsewhere = null;
  wantFocus = true;
  renderReply();
  try {
    if (await post(id, await goOnBody(session, force))) box.resume(id);
  } catch (e) {
    if (selected === id) replyError = e instanceof TypeError ? UNREACHABLE : e.message;
  } finally {
    sending = false;
    renderReply();
  }
}

/**
 * Sends the typed reply, pictures and all. Mid-turn the runner queues it for the turn (D0117); behind
 * replies this page still holds it is queued here instead (reply-box.js, D0066). `force`: even though the session looks open in a terminal ("Send anyway").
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
    // Mid-turn it goes to the runner at once, which queues it for the turn: the agent takes it up after
    // the step under way (D0117). Only behind replies this page still holds (D0066) does it wait here.
    const behind = !force && box.queued(id) > 0 && !box.paused(id);
    if (behind) box.enqueue(id, { prompt, images });
    else {
      const body = { prompt, ...(images.length ? { images } : {}), ...(force ? { force: true } : {}) };
      try {
        if (!(await post(id, body))) return;
      } catch (e) {
        // The turn is ending or being stopped right now: it waits here for the next one, as before.
        if (!(e instanceof Error) || !e.message.startsWith(BUSY_START)) throw e;
        box.enqueue(id, { prompt, images });
      }
    }
    // The reply itself arrives as a user event on the WebSocket, like everything else in the stream.
    typed.delete(id);
    if (selected === id) {
      els.text.value = "";
      box.clear();
      grow();
      stick = true;
      follow();
    }
  } catch (e) {
    if (selected === id) replyError = e instanceof TypeError ? UNREACHABLE : e.message;
  } finally {
    sending = false;
    renderReply();
  }
}

/** The runner's 409 for a turn that is ending or being stopped (sessions.ts BUSY). */
const BUSY_START = "a turn is running";

/** Text the session's turn didn't take up, back in its reply box: before what is there, if anything. */
function giveBack(id, text) {
  if (id === selected) {
    els.text.value = els.text.value.trim() ? `${text}\n\n${els.text.value}` : text;
    grow();
    renderReply();
  } else {
    const draft = typed.get(id) ?? "";
    typed.set(id, draft.trim() ? `${text}\n\n${draft}` : text);
  }
}

const forField = enterFor(document, els.text);
els.text.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  // Not one that began elsewhere (on Allow, say): its repeats, or its second tap, send nothing.
  if (forField(e)) void send();
});
els.text.addEventListener("input", () => {
  grow();
  replyError = "";
  renderHint();
  renderNext();
});
els.reply.addEventListener("submit", (e) => e.preventDefault());

// ---------- selecting ----------

/** Under 700px the list and the sheet take turns. */
const slim = matchMedia("(max-width: 700px)");
const sheetShown = () => !slim.matches || els.app.dataset.pane === "sheet";
function showPane(pane) {
  // Turned once, a pane that comes fades in (chat.css); the first one is simply there.
  if (els.app.dataset.pane && els.app.dataset.pane !== pane) els.app.dataset.turned = "";
  els.app.dataset.pane = pane;
  asks.look();
  if (pane === "sheet") look();
}
els.back.addEventListener("click", () => {
  showPane("list");
  rows.get(selected)?.link.focus({ preventScroll: false });
});

/** Shows a session. `push`: the person chose it, so the address says it and Back returns. */
function select(id, push = false) {
  // Inside the dock there is no address bar: its history stays as it is.
  if (push && !EMBED) history.pushState(null, "", id ? `/?session=${encodeURIComponent(id)}` : "/");
  if (push) showPane("sheet");
  // Nothing to show: a slim window goes to the list, as calm water alone there has no way back to it
  // (the session shown was deleted, or a link named one that is gone).
  if (!id && slim.matches) showPane("list");
  if (id === selected) return;
  if (selected) {
    if (els.text.value) typed.set(selected, els.text.value);
    else typed.delete(selected);
    for (const el of [els.stream, els.head]) settle(el, "entering");
  }
  asks.release();
  selected = id;
  box.show(id);
  generation += 1;
  lastSeq = 0;
  clearTurns();
  setText(els.said, "");
  stick = true;
  replyError = "";
  openElsewhere = null;
  els.text.value = (id && typed.get(id)) || "";
  renderSidebar();
  renderHead();
  renderReply();
  renderAsks();
  grow();
  void catchUp();
}

window.addEventListener("popstate", () => {
  select(wanted() ? pickFor(wanted()) : null);
  showPane(wanted() ? "sheet" : "list");
});

// ---------- the connection ----------

let attempt = 0;

/** The runner's build id from the first hello; another one later means new pages: reload (D0054). */
let build = null;

function onMessage(message) {
  switch (message?.type) {
    case "hello": {
      // New pages: once nobody is typing here, so it goes on as it is until then.
      if (pagesChanged(build, message.build) && kept.reload()) return;
      build ??= message.build ?? null;
      attempt = 0;
      els.connection.hidden = true;
      offline = false;
      // What streamed while away is the runner's to say now: its stored events follow (catchUp).
      streamed.clear();
      sessions.clear();
      for (const session of message.sessions ?? []) sessions.set(session.id, session);
      // It answers again: the last reply's "isn't answering" is over, and its text is still in the field.
      if (replyError === UNREACHABLE) replyError = "";
      box.connected(sessions.values());
      if (selected && sessions.has(selected)) {
        // Connected again: fetch what was missed while away.
        glance.reset();
        renderSidebar();
        renderHead();
        renderReply();
        drawSoon();
        asksSoon();
        void catchUp();
      } else {
        // A slim window without a session in its address opens on the list.
        if (!wanted() && !selected && !EMBED) showPane("list");
        select(pickFor(wanted() ?? kept.selected));
        renderSidebar();
      }
      break;
    }
    case "session": {
      const session = message.session;
      if (!session?.id) break;
      const before = sessions.get(session.id)?.status;
      sessions.set(session.id, session);
      box.update(session);
      // Calm water isn't left by itself: only for the one asked for, or the first there ever is.
      if (!selected && (wanted() === session.id || sessions.size === 1)) select(session.id);
      sidebarSoon();
      asksSoon();
      if (session.id === selected) {
        headSoon();
        renderReply();
        if (before !== session.status) arriving = true;
        // A reply queued or taken up, a background agent come or gone: under the turn's mark at once, not at its next event.
        drawSoon();
        look();
      }
      break;
    }
    case "removed": {
      const id = message.sessionId;
      if (!sessions.delete(id)) break;
      streamed.delete(id);
      typed.delete(id);
      box.forget(id);
      glance.drop(id);
      if (id === selected) {
        const next = pickFor(null);
        if (!EMBED) history.replaceState(null, "", next ? `/?session=${encodeURIComponent(next)}` : "/");
        select(next);
      }
      renderSidebar();
      asksSoon();
      break;
    }
    case "event": {
      const event = message.event;
      if (!event) break;
      glance.event(message.sessionId, event);
      // Stopped from another page, or moved to the terminal (D0113): what was queued here waits for the person too.
      if (event.kind === "stopped") box.pause(message.sessionId, "stopped");
      // Replies the turn never took up come back to the box, as Esc gives them back in Claude Code (D0117).
      if ((event.kind === "stopped" || event.kind === "error") && event.unsent?.length) giveBack(message.sessionId, event.unsent.join("\n\n"));
      // The complete text (or the turn's end) replaces what was streamed.
      if (event.kind === "assistant_text" || event.kind === "result" || event.kind === "error" || event.kind === "stopped") streamed.delete(message.sessionId);
      if (message.sessionId !== selected) break;
      if (loading || event.seq > lastSeq + 1) {
        // Still loading, or one was missed: take it from the stored events, in order.
        void catchUp();
      } else if (apply(event)) {
        arriving = true;
        drawSoon();
        asksSoon();
      }
      break;
    }
    case "delta":
      if (typeof message.text !== "string") break;
      streamed.set(message.sessionId, (streamed.get(message.sessionId) ?? "") + message.text);
      if (message.sessionId === selected && !loading) {
        arriving = true;
        drawSoon();
      }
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
    // The text being read stays until the runner answers again (hello), and the head says why it stopped.
    offline = true;
    renderHead();
    els.connection.textContent = "Reconnecting";
    els.connection.hidden = false;
    setTimeout(connect, backoffMs(attempt));
    attempt += 1;
  });
}

// The times: "11m ago", and a group's day when it turns.
setInterval(() => {
  sidebarSoon();
  headSoon();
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
  els.search.title = tip("Find a session", "chat.find", keys);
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
  showPane("list");
  els.search.focus();
  els.search.select();
});

// On its own page Esc puts the sheet away, back to calm water; typed words keep it.
if (!EMBED) {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || menu.isOpen || els.confirm.open) return;
    if (e.key === "Escape" && selected && !els.text.value) {
      e.preventDefault();
      select(null, true);
      showPane("list");
    }
  });
}

// Ctrl+Tab and Alt+Down, Ctrl+Shift+Tab and Alt+Up: the next session of the list as it is drawn, or
// the one before, as in the open dock (D0040). The keyboard goes to its answer field, but stays in the
// search, and on the list's rows moves along. A rename keeps its own keys, and a select its Alt+Down.
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || menu.isOpen || sheet.isOpen || els.confirm.open) return;
  const step = sessionStep(e);
  const at = document.activeElement;
  if (step === null || at?.matches?.("select")) return;
  e.preventDefault();
  // In the list's order, and on past what is afloat into what has sunk.
  const { groups: drawn, sunk } = listParts(visible(sessions.values(), view), Date.now());
  const ids = [...drawn.flatMap((g) => g.sessions), ...sunk].map((s) => s.id);
  const next = stepSession(ids, selected, step);
  if (!next || next === selected) return;
  const onRow = !slim.matches && Boolean(at?.closest?.(".session-item"));
  if (!onRow && at !== els.search) {
    if (at !== els.text) at?.blur?.();
    wantFocus = true;
  }
  select(next, true);
  const row = rows.get(next);
  if (onRow) row?.link.focus({ preventScroll: true });
  row?.item.scrollIntoView({ block: "nearest" });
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
   * What the dock asks of the page. show: the island grew into it, on a session (its id) or on what
   * is going on, else calm water (pickSession), but never away from words typed and not sent; the
   * keyboard goes to the answer field. hide: it shrank away; the keyboard leaves it.
   * selected: the session shown, for the small dock to step down onto.
   */
  window.cleatEmbed = {
    show(id) {
      active = true;
      stillLedges(document, false);
      if (typeof id === "string" && id) showPane("sheet");
      const typing = els.text.value.trim() !== "" || box.hasPictures();
      const pick = typeof id === "string" && id ? id : typing ? selected : pickFor(null);
      settleList();
      if (pick !== selected) select(pick);
      if (!pick) showPane("list");
      // At work, the sheet at its end; and the keyboard in the answer field.
      if (busyNow()) stick = true;
      follow(true);
      wantFocus = true;
      renderReply();
      asks.look();
      look();
    },
    hide() {
      active = false;
      asks.look();
      wantFocus = false;
      stillLedges(document, true);
      menu.close();
      sheet.close(false);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
    selected: () => selected,
    /** Nobody is writing here: the dock may reload its pages. */
    quiet: kept.quiet,
  };
}

renderSidebar();
renderHead();
renderReply();
connect();
