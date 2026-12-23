// The dock (D0093): the notch with nothing going on; a mark and one sea word while something runs; a
// peek when a session finishes or needs the person; and, on hover, the list of what matters, where the
// one that waits is answered, with each session's sheet one step in.
// The contract with the shell is docs/protocol.md, "Dock": the page picks one of six states (chat is the chat view grown out of the notch: D0042; first is the first run: D0085, dock-first.js; settings is Settings: D0088, settings.js) and
// tells the shell through window.cleatDock.setState, which is absent in a normal browser.
// The shell's window never changes size: the page draws the island inside it and animates it alone.
// Text from the model, from tools and from the person is untrusted: it reaches the page only as
// text nodes (textContent), never as markup.
import { fromText } from "./ask-place.js";
import { backoffMs, elsewhereHint, listTitle, pagesChanged, relativeTime, replyState, resumeCommand, startedInTerminal, TERMINAL_MARK_TITLE } from "./chat-format.js";
import { canMove, canStop, manage, menuItems, namesWorkspace, renameInline, sessionMenu, terminalItem, visible } from "./chat-manage.js";
import { keepReplies } from "./kept-replies.js";
import { enterFor, replyBox } from "./reply-box.js";
import { questionForm, questionsOf } from "./questions.js";
import { agentName, agentOf } from "./agent.js";
import { commandLabel, MAC } from "./keys.js";
import { guide, tip } from "./shortcuts.js";
import { shortcutsSheet, tooltips } from "./shortcuts-sheet.js";
import { askText, calmText, inbox, isUnseen, markOf, markSeen, readSeen, SEEN_KEY, stateLine, stateOf, STATES, sunkText, surface, tellText } from "./states.js";
import { cutOff, goOnBody, goOnButton } from "./go-on.js";
import { nextRows, nextSteps } from "./next-steps.js";
import { askFrame, askRow, calmWater, entry, fillMeta, holdMark, letLedgeGo, setMark } from "./pieces.js";
import { glances } from "./glances.js";
import {
  asideMove,
  asidePill,
  ASIDE_DELAY_MS,
  ASIDE_MAX_MS,
  ASK_GUARD_MS,
  asPeek,
  clickAction,
  CLOSE_MS,
  DOCK_SIZES,
  dockKey,
  dockOrder,
  dockSizes,
  dockWindow,
  dockWorkspaces,
  enqueue,
  ENTRY_FRESH_MS,
  entrySide,
  failedUnseen,
  inWorkspace,
  islandRect,
  islandSize,
  isLive,
  justStarted,
  mayClose,
  nextPeek,
  onIsland,
  OPEN_MS,
  opening,
  othersWaiting,
  parseChat,
  parseNotch,
  PEEK_MS,
  peekOver,
  peekWords,
  pillOf,
  pillRoom,
  preselect,
  savedWorkspace,
  saveSession,
  saveWorkspace,
  SHEET_EVENTS,
  showsWings,
  sideTab,
  stepSession,
  wingFor,
} from "./dock-state.js";
import { pressGuard } from "./dock-press.js";
import { sheetView } from "./dock-sheet.js";
import { addFolder, addItems } from "./dock-add.js";
import { firstRun } from "./dock-first.js";
import { settingsPanel } from "./settings.js";
import { updates } from "./update.js";
import { pluginDeck, POLL_MS, SESSIONS } from "./dock-plugins.js";
import { dressLedges, ledge, setMove } from "./ledge.js";
import { crossText, fadeAway, fadeIn, glideFrom, inSight, keepSpeed, places, settle, spring } from "./gone.js";
import { follower, sentIn } from "./follow.js";

// The mark beside the name in the first run (<span data-ledge>).
dressLedges(document);

/** A Mac's notch, from the shell (`?notch=WxH`): the island grows out of it. Null without one. */
const NOTCH = parseNotch(location.search);
/** How large the island grows into the chat on this display, from the shell (`?chat=WxH`, D0042). */
const CHAT = parseChat(location.search) ?? DOCK_SIZES.chat;
/** The most the island covers in each state, out of the notch or not (docs/protocol.md, "Dock"). */
const SIZES = dockSizes(NOTCH, CHAT);
/** The room the island has in the app: the most its window takes (--room-w, --room-h). */
const ROOM = dockWindow(CHAT);
/** The shell's window: as large as the largest state, for the page's whole life. */
const WINDOW = dockWindow(CHAT);

const $ = (id) => document.getElementById(id);
const els = {
  island: $("island"),
  surface: document.querySelector("#island > .surface"),
  pill: $("pill"),
  pillText: $("pill-text"),
  pillSize: $("pill-size"),
  pillSaid: $("pill-said"),
  peek: $("peek"),
  peekStrong: $("peek-strong"),
  peekRest: $("peek-rest"),
  panel: $("panel"),
  more: $("more"),
  addWs: $("add-ws"),
  list: $("list"),
  top: $("sessions-top"),
  find: $("find"),
  workspace: $("workspace"),
  rows: $("sessions-scroll"),
  sessions: $("sessions"),
  sessionsEmpty: $("sessions-empty"),
  sunk: $("sunk"),
  session: $("session"),
  back: $("back"),
  title: $("title"),
  meta: $("meta"),
  stop: $("stop"),
  scroller: $("scroller"),
  said: $("said"),
  stream: $("stream"),
  ask: $("ask"),
  reply: $("reply"),
  text: $("reply-text"),
  hint: $("reply-hint"),
  others: $("others"),
  othersText: $("others-text"),
  note: $("note"),
  expand: $("expand"),
  collapse: $("collapse"),
  chat: $("chat"),
  chatFrame: $("chat-frame"),
  first: $("first"),
  settings: $("settings"),
};

/** The marks on the pill and the peek: each is put in anew when it changes (pieces.js, setMark). */
let pillMark = $("pill-mark");
let peekMark = $("peek-mark");

/** The box's pictures and its queue (reply-box.js, D0066). */
const box = replyBox({ form: els.reply, text: els.text, session: (id) => sessions.get(id), changed: () => renderNext() });

/** What the agent offers to do next, over the answer field (D0100, next-steps.js): picked, it is the person's own words. */
const next = nextRows(document, els.text, () => focusReply(false));
/** Cut off, it goes on with one press (D0109). */
const onward = goOnButton(document, () => void goOn());
els.reply.before(next.el, onward);
function renderNext() {
  const session = selected ? sessions.get(selected) : undefined;
  const g = session ? known.get(session.id) : null;
  const quiet = session && !sending && !els.text.value && !box.hasPictures();
  const cut = quiet && cutOff(session, g);
  onward.hidden = !cut;
  const free = quiet && !cut && stateOf(session, g) === "tied" && !box.queued(session.id);
  next.show(free ? nextSteps(g?.outcome) : []);
}

/** What the open dock shows: "list", or "session", one session's sheet. */
let view = "list";
/** The session of the sheet, kept while the list is shown: its draft and its events are still its own. */
let selected = null;
/** The list's row that Enter opens and typing answers; the arrow keys move it. */
let activeRow = null;
/** True while the list's find field is asked for. */
let finding = false;
/** The sheet the dock was closed on, and when (opening, dock-state.js). */
let left = null;
const COMMAND = commandLabel();
const newTaskLink = els.panel.querySelector(".new-task");

/** The shell's part of the settings (GET /api/settings, then each { type: "settings" }), for the global hotkeys' tooltips and the guide. */
let shellKeys = null;
/** What each side of the notch opens (the settings' notchSides, D0060); null before they are known, or from an older runner. */
let sides = null;
/** The tooltips that name a key: the global ones are the person's own, so they are written again when the settings change. */
function renderTips() {
  const keys = { mac: MAC, shell: shellKeys };
  els.expand.title = tip("Open in the chat", "chatHotkey", keys);
  newTaskLink.title = $("chat-new").title = tip("New task", "hotkey", keys);
  els.collapse.title = `${tip("Back to the notch", "chat.down", keys)}. ${tip("Close the chat", "chatHotkey", keys)}`;
  els.back.title = tip("Back to the list", "dock.close", keys);
}

/** What was afloat since the dock opened: it stays until the next opening, however it has been read (states.js, inbox). */
const up = new Set();
/** How much of what has sunk is listed too, until the next opening: 0 none, 1 today's, 2 all (states.js, surface). */
let depth = 0;

/**
 * The list: { order, sunk, under, calm }. `order` is what it shows: what needs the person, what is at work,
 * what is new, the pinned, and, asked for, those of the `sunk` ones that aren't still `under` the line. While one is looked for, all that match,
 * in dock-state.js's order. `calm`: nothing is going on, so the water is.
 */
function listParts() {
  const all = visible(sessions.values(), { workspace, query: finding ? els.find.value : "" });
  if (finding) return { order: dockOrder(all), sunk: [], under: [], calm: false };
  const { groups, sunk } = inbox(all, { seen, up });
  const afloat = groups.flatMap((g) => g.sessions);
  const { shown, under } = surface(sunk, depth);
  return { order: [...afloat, ...shown], sunk, under, calm: depth === 0 && all.length > 0 && groups.every((g) => g.key === "pinned") };
}
const listOrder = () => listParts().order;

/** The session the open dock is on: the sheet's, or the list's active row. */
const at = () => (view === "session" ? selected : activeRow);

/** Shows the list, on a session (its active row). `find`: with its find field, which then has the keyboard. */
function showList(id = activeRow, { find = false, focus = true } = {}) {
  if (state === "open") els.panel.dataset.stepped = "";
  const stepped = view !== "list";
  if (stepped) steppedAt = performance.now();
  view = "list";
  finding = find;
  if (!find) els.find.value = "";
  activeRow = id;
  els.panel.dataset.view = view;
  arrived(els.list);
  els.list.hidden = false;
  if (!(stepped && stepGone(els.session, true))) els.session.hidden = true;
  drawSheet.pause();
  renderList();
  guard.look();
  if (activeRow) rows.get(activeRow)?.item.scrollIntoView({ block: "nearest" });
  if (focus) focusHere();
}

/** Shows a session's sheet, the keyboard in its answer field. `auto`: that focus is the dock's own, not the person's (focusReply). */
function showSession(id, auto = true) {
  if (state === "open") els.panel.dataset.stepped = "";
  const stepped = view !== "session";
  if (stepped) steppedAt = performance.now();
  view = "session";
  finding = false;
  els.find.value = "";
  activeRow = id;
  heard = null;
  els.panel.dataset.view = view;
  arrived(els.session);
  if (!(stepped && stepGone(els.list, false))) els.list.hidden = true;
  els.session.hidden = false;
  select(id);
  renderSheet();
  guard.look();
  focusReply(auto);
}
/**
 * One step in or back (D0093): what the panel showed stays where it was, over the panel and out of
 * reach, while it fades and goes the other way (dock.css, [data-going]); the view that comes fades in
 * a moment later, so the two cross and the island is never empty. Then it is hidden. False when it was
 * not in sight, and is hidden at once.
 */
function stepGone(from, back) {
  if (state !== "open" || els.panel.classList.contains("leaving") || document.hidden || !inSight(from) || matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  const at = from.getBoundingClientRect();
  const base = els.panel.getBoundingClientRect();
  from.style.setProperty("--gone-y", `${at.top - base.top}px`);
  from.style.setProperty("--gone-h", `${at.height}px`);
  from.dataset.going = back ? "back" : "in";
  from.inert = true;
  // Read for its side effect: the style is worked out, so its fade is there to wait for.
  getComputedStyle(from).opacity;
  const going = from.getAnimations().filter((a) => a.animationName === "gone");
  if (!going.length) return arrived(from), false;
  void Promise.allSettled(going.map((a) => a.finished)).then(() => arrived(from));
  return true;
}

/** A view that was going is put back as it was: hidden unless it is the view now. */
function arrived(el) {
  if (!el.hasAttribute("data-going")) return;
  delete el.dataset.going;
  el.inert = false;
  el.style.removeProperty("--gone-y");
  el.style.removeProperty("--gone-h");
  el.hidden = el !== (view === "list" ? els.list : els.session);
}

/** From the sheet back to the list, where its session is, though it may have sunk. */
function stepBack() {
  if (listParts().under.some((s) => s.id === selected)) up.add(selected);
  showList(selected);
}
els.back.addEventListener("click", stepBack);

/** When the panel last stepped in or back: what was under the pointer then is something else now. */
let steppedAt = 0;
// The second click of a double click on a row is not for what the sheet has there: its Stop, the chat.
window.addEventListener("click", (e) => {
  if (state !== "open" || e.detail < 2 || performance.now() - steppedAt > ASK_GUARD_MS) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

/** Makes a row the active one: where what is typed goes, where the arrows start, what Enter opens. */
function activate(id) {
  if (!id || id === activeRow || !rows.has(id)) return;
  const was = rows.get(activeRow);
  was?.item.removeAttribute("data-active");
  was?.link.removeAttribute("aria-current");
  activeRow = id;
  const row = rows.get(id);
  row.item.setAttribute("data-active", "");
  row.link.setAttribute("aria-current", "true");
}
const rowIdOf = (target) => target?.closest?.(".session-item")?.dataset.id ?? null;
// The active row is the one with the keyboard, on it or on its Allow: never another than the one that is typed on.
els.sessions.addEventListener("focusin", (e) => activate(rowIdOf(e.target)));
// And the pointer takes both along, unless the keyboard is in a request or a name being edited.
els.sessions.addEventListener("pointermove", (e) => {
  const id = rowIdOf(e.target);
  const on = document.activeElement;
  if (e.pointerType === "touch" || !id || id === activeRow || menu.isOpen || renaming || on?.closest?.(".ask")) return;
  activate(id);
  if (on?.matches(".session-row")) rows.get(id)?.link.focus({ preventScroll: true });
}, { passive: true });
// A held Enter is one press: what it opens or lands on takes none of its repeats (a kept draft, a question's answer).
els.panel.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !e.repeat || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

/** Puts the keyboard where this view takes it: the answer field, the find field, or the list's active row. */
function focusHere() {
  if (state !== "open" || deck.current !== SESSIONS) return;
  if (view === "session") focusReply(true);
  else if (finding) els.find.focus({ preventScroll: true });
  else (rows.get(activeRow)?.link ?? els.panel).focus({ preventScroll: true });
}

/** Moves the list's active row, and the keyboard with it unless it is in the find field. */
function move(step) {
  const { order, under } = listParts();
  // Down past the last one: what has sunk comes up.
  if (step > 0 && under.length && (!order.length || order.at(-1).id === activeRow)) depth += 1;
  activeRow = stepSession(listOrder().map((s) => s.id), activeRow, step);
  els.panel.dataset.keys = "";
  renderList();
  if (!activeRow) return;
  rows.get(activeRow)?.item.scrollIntoView({ block: "nearest" });
  if (document.activeElement !== els.find) rows.get(activeRow)?.link.focus({ preventScroll: true });
}

els.find.addEventListener("input", () => {
  activeRow = listOrder()[0]?.id ?? null;
  els.rows.scrollTop = 0;
  renderList();
});

/** Whether a key types something: a character, or a paste. With Alt too: on many layouts it is how @ and | are typed. */
function types(e) {
  const typed = !e.metaKey && !e.ctrlKey && ([...e.key].length === 1 ? e.key !== " " : e.key === "Dead" || e.key === "Process");
  return typed || ((MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && e.key.toLowerCase() === "v");
}

/**
 * Keys in the list: Up and Down move the active row and Enter opens it, from the find field too.
 * Anything typed goes straight to the active session: its sheet opens with the words in its answer
 * field, as a reply typed at once always did (D0036), and a paste goes the same way. On a sheet what
 * is typed goes to its answer field from wherever the keyboard is: Allow was pressed, the steps opened.
 */
document.addEventListener("keydown", (e) => {
  if (state !== "open" || deck.current !== SESSIONS || e.isComposing || e.defaultPrevented || menu.isOpen || sheet.isOpen || renaming) return;
  const on = document.activeElement;
  const inFind = on === els.find;
  if (!inFind && on?.matches("input, textarea, select")) return;
  if (view === "session") {
    // The field has the focus before the key's own action, so the character lands in it.
    if (types(e)) focusReply(false);
    return;
  }
  // Its own keys open and scroll what is folded in a request.
  if (on?.matches("summary, .ask-body") && !types(e)) return;
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && plain && !e.shiftKey) {
    e.preventDefault();
    move(e.key === "ArrowDown" ? 1 : -1);
  } else if (e.key === "Enter" && plain) {
    // On a row or a button, Enter is its own click.
    if (!inFind && on?.matches("a, button")) return;
    const ids = listOrder().map((s) => s.id);
    const id = ids.includes(activeRow) ? activeRow : ids[0];
    if (!id) return;
    e.preventDefault();
    showSession(id);
  } else if (!inFind && activeRow && rows.has(activeRow)) {
    if (types(e)) showSession(activeRow, false);
  }
});
document.addEventListener("keydown", (e) => (e.key === "Tab" || e.key.startsWith("Arrow")) && (els.panel.dataset.keys = ""), true);
window.addEventListener("pointermove", () => delete els.panel.dataset.keys, { passive: true });

/** While the command key is held, the list's first nine rows show the digit that opens them. */
function commandHeld(on) {
  els.panel.toggleAttribute("data-command", on);
}
document.addEventListener("keydown", (e) => commandHeld(e.key === (COMMAND === "⌘" ? "Meta" : "Control") && !e.altKey && !e.shiftKey));
document.addEventListener("keyup", () => commandHeld(false));
window.addEventListener("blur", () => commandHeld(false));

/**
 * The list rows' right-click menu (Rename, Pin, Archive) and "…": on a sheet Open in chat, Continue in
 * terminal and the same three; on the list its find. It lives in the panel, inside the island.
 */
const menu = sessionMenu(document, els.panel, {
  // Under the notch's band: the hardware covers what is in it. A panel shorter than the menu grows to it.
  top: () => parseFloat(getComputedStyle(els.panel).paddingTop) || 0,
  air: 8,
  fit: (height) => (els.panel.style.minHeight = height ? `${Math.min(SIZES.open.height, height)}px` : ""),
});

/**
 * The keyboard shortcuts (D0046): ? in the open dock while the keyboard is not in a text box, or
 * "Keyboard shortcuts" in the head's "…". Over the whole panel, which is as tall as the open dock
 * may be while it shows; Esc puts it away and nothing else.
 */
const sheet = shortcutsSheet(document, els.panel, {
  sections: () => guide({ mac: MAC, shell: shellKeys }),
  keys: () => state === "open",
  onChange: (on) => {
    els.panel.toggleAttribute("data-sheet", on);
    els.panel.style.minHeight = on ? `${SIZES.open.height}px` : "";
    if (!on) scheduleClose();
  },
});
// No shadow in the dock (its window is the island): the guide is the panel's own colour (dock.css).
sheet.el.classList.remove("glass-float");
// Tooltips drawn inside the island, where the shell takes the mouse (an OS tooltip may not show for the dock at all).
tooltips(document, els.panel, { enabled: () => state === "open" });
/** True while a row's title is being edited: like a reply being typed, it holds the dock open. */
let renaming = false;

/**
 * The plugins' tabs (D0057, dock-plugins.js): Sessions, then one per plugin that is on. Back on
 * Sessions the keyboard goes where its view takes it; a row's Ask starts a session and grows into the chat on it.
 */
const deck = pluginDeck(document, els.panel, {
  onTab: (id) => {
    if (id !== SESSIONS) {
      drawSheet.pause();
      return;
    }
    render();
    focusHere();
  },
  onTask: (prompt) => void startTask(prompt),
});

/** The plugins, from GET /api/plugins; later changes come on the socket ('plugins'). */
async function loadPlugins() {
  try {
    const res = await fetch("/api/plugins");
    if (res.ok) deck.setPlugins((await res.json())?.plugins ?? []);
  } catch {
    // An older runner, or none: no tabs until the socket says otherwise.
  }
}

/** A plugin row's Ask: a new session on its prompt, in the workspace last used (else the first there is), shown in the chat. */
async function startTask(prompt) {
  // A refusal is said under the sessions, so that tab comes back to say it.
  const refused = (text) => {
    deck.show(SESSIONS);
    say(text);
  };
  try {
    const { workspaces = [], lastUsed = null } = await (await fetch("/api/workspaces")).json();
    const workspace = lastUsed ?? workspaces.find((w) => w.exists)?.name;
    if (!workspace) return refused("Add a workspace in Settings first");
    const res = await fetch("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace, prompt }) });
    if (!res.ok) return refused(await errorText(res));
    const { session } = await res.json();
    deck.show(SESSIONS);
    goChat(session.id);
  } catch (e) {
    refused(unreachable(e));
  }
}

/**
 * A plugin's hotkey (the shell's onPlugin): the dock opens on the plugin's tab, with the keyboard in
 * its find field; pressed again while that tab is shown, it closes. From the chat it steps down first.
 */
function pluginKey(id) {
  if (!deck.has(id)) return;
  if (state === "open" && deck.current === id) return close();
  if (state === "chat") stepDown();
  else if (state !== "open") {
    open();
    // Opened by a key, not the pointer: it stays until the pointer has been on it and left, or Esc.
    steppedDown = true;
  }
  // After the opening, which starts on Sessions: the tab loads its view and its find field gets the keyboard.
  deck.show(id, true);
}
/** A refusal of Stop, Rename, Pin or Archive, or "Copied": said at the panel's foot for a few seconds. */
let saying = "";
let sayingTimer = 0;
/** The runner can't be reached: said at the panel's foot until it can. */
let offline = false;

/** An element with a class and text. The text is set as textContent, so it is never parsed. */
function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** id -> SessionMeta, as last told by the runner. */
const sessions = new Map();
/** What each session's events say about it now: the question it asks, the step it is on, what came of it. */
const known = glances({ onChange: (id) => glanced(id) });
/** What the person has looked at (states.js): shared with the chat view, whose changes come as a storage event. */
let seen = readSeen(storage());
window.addEventListener("storage", (e) => {
  if (e.key !== SEEN_KEY) return;
  seen = readSeen(storage());
  renderPill();
  renderSoon();
});
/** The sessions the dock counts: archived ones are out of the way here too. */
const shown = () => [...sessions.values()].filter((s) => s.archived !== true);
/** The workspace the open dock lists ("" for all), remembered for the next time (dock-state.js). */
let workspace = savedWorkspace(storage());
/** The sessions the open dock lists and opens on: those of the workspace chosen. The pill counts them all. */
const listed = () => inWorkspace(shown(), workspace);

/** localStorage, or null where the page may not have it. */
function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// ---------- the states ----------

/** What the island shows: "idle", "peek", "open", "chat", "first" or "settings". */
let state = "idle";
/** Aside for a sign-in in the browser (D0090, stepAside): { from: "first" | "settings", login }, else null. */
let aside = null;
let asideTimer = 0;
/** The sign-ins it already stepped aside for: brought back by hand, it doesn't go again for the same one. */
const asideFor = new Set();
/** What the shell was last told. Null before the first call. */
let told = null;
/** The size the island is drawn at now (or is on its way to). */
let drawn = { width: 0, height: 0 };

/** Whether the idle pill shows its wings beside the notch now (D0064). */
const wings = (s = state) => showsWings(s, NOTCH, els.pill.dataset.tone === "none");

/**
 * Tells the shell the state, at once, growing or shrinking: its window never changes, it only needs
 * to know where the island is for the mouse, the wings beside the notch included (D0064), as wide as
 * their words are now (D0093). In the
 * first run (D0085) the step's size goes with it, and in Settings (D0088) the section's: either may stay
 * a while, and covers no more than it draws. A select's list open in Settings may hang past the island:
 * then the most Settings covers.
 */
function tellShell(next) {
  const wide = wings(next);
  const size = next === "first" || (next === "idle" && wide) ? { ...drawn } : next === "settings" ? (settings.picking() ? { ...SIZES.settings } : { ...drawn }) : undefined;
  const key = `${next}:${wide}:${size ? `${size.width}x${size.height}` : ""}`;
  if (told === key) return;
  told = key;
  try {
    if (size) window.cleatDock?.setState(next, wide, size);
    else window.cleatDock?.setState(next, wide);
  } catch {
    // No bridge worth the name: the page works the same without it.
  }
}

const LAYERS = { idle: els.pill, peek: els.peek, open: els.panel, chat: els.chat, first: els.first, settings: els.settings };

/**
 * Whether a layer is off. The chat is never taken out of the layout, only out of sight and reach
 * (data-off and inert, dock.css): its page stays laid out at its full size, ready to be seen.
 */
const isOff = (el) => (el === els.chat ? el.hasAttribute("data-off") : el.hidden);
function setOff(el, off) {
  if (el !== els.chat) {
    el.hidden = off;
    return;
  }
  el.toggleAttribute("data-off", off);
  el.inert = off;
}

/** Each layer's way out under way: a newer one, or its coming back, leaves an older one with nothing to do. */
const leavings = new WeakMap();

/**
 * Shows a state's content, or lets it fade out and then takes it away. Its fades are transitions
 * (dock.css): one that comes back while it goes turns round from where it is (data-turn, at once), and
 * is never cut to nothing to fade in again.
 */
function show(el, on) {
  if (on) {
    const turned = el.classList.contains("leaving");
    leavings.delete(el);
    if (turned) {
      el.dataset.turn = "";
      el.classList.remove("leaving");
      // Read for its side effect: the style is worked out, so the fade it turns into is there to wait for.
      getComputedStyle(el).opacity;
      // Once it is back, the next entrance waits for the shape again.
      void Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => {
        if (!el.classList.contains("leaving")) delete el.dataset.turn;
      });
    }
    setOff(el, false);
    return;
  }
  if (isOff(el) || el.classList.contains("leaving")) return;
  delete el.dataset.turn;
  el.classList.add("leaving");
  const mine = {};
  leavings.set(el, mine);
  const gone = () => {
    if (leavings.get(el) !== mine) return;
    getComputedStyle(el).opacity;
    // Under prefers-reduced-motion nothing runs, and it goes at once.
    const going = el.getAnimations().filter((a) => a.playState === "running" || a.playState === "pending");
    if (going.length) return void Promise.allSettled(going.map((a) => a.finished)).then(gone);
    leavings.delete(el);
    setOff(el, true);
    el.classList.remove("leaving");
  };
  gone();
}

/** The states whose size goes to the shell with them: told once it is measured (resize). */
const SIZED = ["idle", "first", "settings"];

/**
 * Draws the island at the size its state and content ask for. Only the clip changes (dock.css):
 * no box changes size, here or in the shell.
 */
function resize() {
  const size = islandSize(state, { pill: NOTCH ? parseFloat(els.pill.style.width) : els.pill.offsetWidth, panel: els.panel.offsetHeight, quiet: els.pill.dataset.tone === "none", ...(state === "first" ? { first: first.size() } : {}), ...(state === "settings" ? { settings: settings.size() } : {}) }, NOTCH, CHAT);
  if (size.width === drawn.width && size.height === drawn.height) return;
  drawn = size;
  // Both the island and its surface: the size is not inherited, so each springs to it (dock.css). A
  // spring cut short (a change of mind, the content growing while it opens) goes on at its speed.
  const shapes = [els.island, els.surface];
  const turned = keepSpeed(shapes, ["--island-w", "--island-h"]);
  for (const el of shapes) {
    el.style.setProperty("--island-w", `${size.width}px`);
    el.style.setProperty("--island-h", `${size.height}px`);
  }
  turned();
  if (SIZED.includes(state)) tellShell(state);
}

/**
 * The most the island is drawn at (dock.css, --cap-w and --cap-h): open and chat are held inside
 * their rectangles, so a spring's overshoot flattens there; idle and peek are not held (null).
 */
function cap(size) {
  for (const el of [els.island, els.surface]) {
    if (size) {
      el.style.setProperty("--cap-w", `${size.width}px`);
      el.style.setProperty("--cap-h", `${size.height}px`);
    } else {
      el.style.removeProperty("--cap-w");
      el.style.removeProperty("--cap-h");
    }
  }
}

/** A duration of base.css, in milliseconds (`--dur-soft`, `--lag`). */
function ms(name) {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
}

let fromTimer = 0;
let restTimer = 0;

/**
 * What an open dock does now and then: the rows' times, a timeline's now, and the plugin tab's view
 * asked for again (D0076). Both stop with it: a closed dock has no timer at all.
 */
const OPEN_TIMERS = [[30_000, () => {
  render();
  deck.tick();
}], [POLL_MS, () => deck.poll()]];
let ticking = [];
function tickWhileOpen(on) {
  for (const t of ticking) clearInterval(t);
  ticking = on ? OPEN_TIMERS.map(([every, run]) => setInterval(run, every)) : [];
}

/** Changes the state: the content swaps and the island's shape follows. */
function go(next) {
  const before = state;
  state = next;
  if (before !== next) tickWhileOpen(next === "open");
  // Arrived, an open dock follows its content without the drop's overshoot (dock.css, data-rest).
  clearTimeout(restTimer);
  delete els.island.dataset.rest;
  if (next === "open") restTimer = setTimeout(() => (els.island.dataset.rest = ""), ms("--dur-drop") + ms("--lag"));
  if (next !== "open") deck.closed();
  // Back on the open dock (from the chat, say): the tab shown is looked at again, and kept fresh.
  else if (before !== "open") deck.opened();
  if (!SIZED.includes(next)) tellShell(next);
  els.island.dataset.state = next;
  clearTimeout(fromTimer);
  delete els.island.dataset.from;
  if (before === "chat" && next === "open") {
    // Back down from the chat: the shape shrinks on the soft spring, not held to the open dock's
    // rectangle until it is inside it (dock.css, [data-from="chat"]).
    els.island.dataset.from = "chat";
    cap(null);
    // Arrived: the height's spring, the later of the two, has ended. A timer in case no transition runs (reduced motion, nothing to move).
    const arrived = () => {
      clearTimeout(fromTimer);
      els.island.removeEventListener("transitionend", onEnd);
      if (els.island.dataset.from !== "chat") return;
      delete els.island.dataset.from;
      if (state === "open") cap(SIZES.open);
    };
    const onEnd = (e) => {
      if (e.target === els.island && e.propertyName === "--island-h") arrived();
    };
    els.island.addEventListener("transitionend", onEnd);
    fromTimer = setTimeout(arrived, 3 * (ms("--dur-soft") + 2 * ms("--lag")) + 200);
  } else cap(next === "open" || next === "chat" || next === "first" || next === "settings" ? SIZES[next] : null);
  for (const [name, el] of Object.entries(LAYERS)) show(el, name === next);
  resize();
  // Of the size the island already has: nothing to spring, but the shell is told all the same.
  if (SIZED.includes(next)) tellShell(next);
  guard.look();
  liveBrand();
  if (next === "idle") renderPill(true);
}

// The pill is as wide as its text and the panel as tall as its content: when either changes
// (another count, the font arriving, an answer streaming in), the island follows.
const sized = new ResizeObserver(() => {
  resize();
  guard.look();
});
sized.observe(els.pill);
sized.observe(els.panel);
// The font arrived, or the text's size changed: the pill's words are measured again.
new ResizeObserver(() => {
  measured.clear();
  renderPill(true);
}).observe(els.pillSize);

// ---------- idle: the pill ----------

/** The pill's words -> their width in pixels, as it draws them. */
const measured = new Map();
function wordsWidth(text) {
  if (!measured.has(text)) {
    const was = els.pillSize.textContent;
    els.pillSize.textContent = text;
    const width = Math.ceil(els.pillSize.getBoundingClientRect().width);
    els.pillSize.textContent = was;
    measured.set(text, width);
  }
  return measured.get(text);
}

/**
 * What a screen reader is told of the pill, politely and once: that a session needs the person, with
 * its question, or didn't finish, or that work goes on. Not each new word, nor how many run.
 */
let pillTold = "";
let pillTimer = 0;
function sayPill(pill) {
  pillTold = pill.tone === "running" ? STATES.running.name : pill.tone === "none" ? "" : pill.label;
  if (pillTimer || els.pillSaid.textContent === pillTold) return;
  // A moment later, and only while the pill is what shows: a peek and the open dock say it themselves.
  pillTimer = setTimeout(() => {
    pillTimer = 0;
    if (state === "idle" && els.pillSaid.textContent !== pillTold) els.pillSaid.textContent = pillTold;
  }, CLOSE_MS);
}

/** The pill speaks for the sign-in the island is aside for, not for the sessions. */
let pillAside = false;
/** The tone its words were last drawn in: the colour they fade away in. */
let pillTone = "none";

/**
 * Draws the pill: a mark and a few words, or nothing at all. `quiet`: what the runner said on
 * connecting, not news: its mark is simply there. Else a mark that changes makes its one small move.
 */
function renderPill(quiet = false) {
  // Aside for a sign-in in the browser (D0090): the pill says so, unless a session waits for the person.
  const sessionsPill = pillOf(shown(), { glance: known.get, seen, fits: (text) => wordsWidth(text) <= pillRoom(NOTCH) });
  pillAside = Boolean(aside) && sessionsPill.tone !== "needs";
  const pill = pillAside ? asidePill(aside.login, aside.ended) : sessionsPill;
  els.pill.dataset.tone = pill.tone;
  els.island.dataset.tone = pill.tone;
  // The words cross over: the old ones fade where they were as the new ones fade in, here or in the
  // wing they move to. Words that come where there were none fade in; words that go fade out.
  // The old ones lie on the island itself: the pill is about to change its width round them.
  if (els.pillText.textContent !== pill.text) {
    const shown = state === "idle" && !els.pill.classList.contains("leaving");
    if (shown && inSight(els.pillText)) fadeAway(els.pillText, els.island, { was: "pill-text", look: "small", tone: pillTone });
    els.pillText.textContent = pill.text;
    els.pillText.hidden = pill.text === "";
    if (shown && pill.text) fadeIn(els.pillText);
  }
  pillTone = pill.tone;
  els.pillText.hidden = pill.text === "";
  if (els.pill.getAttribute("aria-label") !== pill.label) els.pill.setAttribute("aria-label", pill.label);
  pillMark = setMark(pillMark, pill.mark, { arrive: !quiet && state === "idle" });
  sayPill(pill);
  liveBrand();
  // Beside a notch its wings are as wide as the words, centred on it: they move only when the words change.
  if (NOTCH && pill.text) {
    const wing = wingFor(wordsWidth(pill.text));
    els.island.style.setProperty("--wing", `${wing}px`);
    els.pill.style.width = `${NOTCH.width + 2 * wing}px`;
  }
  // With nothing going on the sliver is shorter still.
  els.pill.style.height = `${islandSize("idle", { quiet: pill.tone === "none" }, NOTCH).height}px`;
  resize();
  // The wings came or went: the shell takes the mouse on them, or no more (D0064).
  tellShell(state);
}

/** The chat covers the pill, so the mark in its strip says the same (D0097): it dives while anything runs, and is the sand ring while a session waits. */
const brandMark = ledge(document);
$("chat-mark").append(brandMark);
function liveBrand() {
  const move = state !== "chat" ? "calm" : { needs: "buoy", running: "dives" }[els.pill.dataset.tone] ?? "calm";
  if (brandMark.dataset.move !== move) setMove(brandMark, move);
}

// ---------- peek ----------

/** The peeks that wait their turn, newest last. */
let queue = [];
/** The peek on show, and when it came up. */
let peeking = null;
let peekShownAt = 0;
let peekTimer = 0;
/** The session that peeked last, since the dock was last open: it is preselected on opening. */
let lastPeeked = null;

/** The peek's one line (dock-state.js, peekWords): the question in full words once its event has come. */
function renderPeek() {
  const session = sessions.get(peeking.sessionId);
  const { mark, strong, rest } = peekWords(peeking, known.get(peeking.sessionId)?.asks[0] ?? null, session?.cwd);
  els.peek.dataset.kind = peeking.kind;
  peekMark = setMark(peekMark, mark, { arrive: true });
  // On show, one peek after another, or its question's words come: the old words fade where they were.
  if (state === "peek" && !els.peek.classList.contains("leaving")) {
    crossText(els.peekStrong, strong, els.peek, { look: "strong" });
    crossText(els.peekRest, rest, els.peek, { look: "muted" });
  } else {
    if (els.peekStrong.textContent !== strong) els.peekStrong.textContent = strong;
    if (els.peekRest.textContent !== rest) els.peekRest.textContent = rest;
  }
}

/**
 * The living mark's one move as a peek comes up: what needs the person is the Buoy, a result surfaces.
 * Then the Ledge hands over to the still mark: its dot, a sand ring or a sea dot already, glides onto
 * the mark as it fades, and the still one comes (pieces.js, letLedgeGo).
 */
const PEEK_MOVE = { needs_approval: "buoy", finished: "surface" };
function playPeek() {
  const move = PEEK_MOVE[peeking.kind];
  const mark = peekMark;
  for (const old of mark.querySelectorAll(":scope > .ledge")) old.remove();
  if (!move || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const living = ledge(document, move);
  mark.append(living);
  // The still mark is away at once while the move plays (base.css): it comes back when the move hands over.
  holdMark(mark);
  living.addEventListener("animationend", (e) => {
    if (e.target.classList.contains("ledge-dot") && living.isConnected && !living.classList.contains("ledge-gone")) letLedgeGo(living, mark);
  });
}

/** Shows the next peek that waits, or goes back to the pill when none does. */
function showPeek() {
  clearTimeout(peekTimer);
  const next = nextPeek(queue, shown());
  queue = next.queue;
  peeking = next.peek;
  if (!peeking) {
    if (state === "peek") go("idle");
    return;
  }
  lastPeeked = peeking.sessionId;
  peekShownAt = Date.now();
  renderPeek();
  playPeek();
  // One peek after another: the island is already its size, and the new line crosses over the old (renderPeek).
  go("peek");
  // One that waits for an approval stays until its session no longer waits (checkPeek).
  if (peeking.kind !== "needs_approval") peekTimer = setTimeout(showPeek, PEEK_MS);
}

/** After the sessions changed: a peek for an approval that was answered is over. */
function checkPeek() {
  if (state === "peek" && peeking && peekOver(peeking, shown(), Date.now() - peekShownAt)) showPeek();
}

function onNotification(notification) {
  const peek = asPeek(notification);
  // Open, the list shows it; grown into the chat, its sidebar. The first run and Settings are not talked over.
  if (!peek || state === "open" || state === "chat" || state === "first" || state === "settings") return;
  queue = enqueue(queue, peek);
  if (!peeking) showPeek();
}

// ---------- open: what it knows, and when it is drawn ----------

/** A session's glance changed (glances.js): whatever shows it is drawn again. */
function glanced(id) {
  if (isLive(sessions.get(id))) renderPill(true);
  if (state === "peek" && peeking?.sessionId === id) renderPeek();
  renderSoon();
}

let renderQueued = false;
/** Draws the open dock again at the next frame, once however much changed. */
function renderSoon() {
  if (renderQueued || state !== "open") return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (state === "open") render();
  });
}

/** Draws what the open dock shows. */
function render() {
  renderNote();
  if (deck.current !== SESSIONS) return;
  if (view === "session") renderSheet();
  else renderList();
  guard.look();
}

/** The line at the panel's foot: what was refused or copied, for a moment; else that the runner is away. */
function renderNote() {
  const text = saying || (offline ? "Reconnecting…" : "");
  if (els.note.textContent !== text) els.note.textContent = text;
  els.note.hidden = text === "";
}

function say(text) {
  clearTimeout(sayingTimer);
  saying = text;
  renderNote();
  sayingTimer = setTimeout(() => {
    saying = "";
    renderNote();
  }, 4000);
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

const UNREACHABLE = "Cleat isn’t answering";
const unreachable = (e) => (e instanceof TypeError ? UNREACHABLE : e.message);

// ---------- open: what a session asks ----------

/** approvalId -> { el, session }: one element for each open approval, moved between the list and the sheet with whatever was picked or typed in it. */
const asking = new Map();

/** Which presses on them count (dock-press.js). */
const guard = pressGuard(els.panel, { wait: ASK_GUARD_MS, shown: () => state === "open" && deck.current === SESSIONS });
for (const el of [els.rows, els.scroller, els.ask]) el.addEventListener("scroll", () => guard.look(), { passive: true });

/** The question a session waits on, when its events have come; its oldest one first. */
const askOf = (session) => (session?.status === "waiting_approval" ? (known.get(session.id)?.asks[0] ?? null) : null);

/**
 * Forgets the approvals that are no longer open. After a reconnect a session's events are read again,
 * and until then nothing says that one is over: while its session waits it stays as it is.
 */
function forgetAsks() {
  for (const [approvalId, { el, session }] of asking) {
    const open = known.get(session)?.asks;
    if (open ? open.some((a) => a.approvalId === approvalId) : sessions.get(session)?.status === "waiting_approval") continue;
    el.remove();
    asking.delete(approvalId);
  }
}

/** The element of what a session asks now: its oldest request's, or the one it had until its events have been read again. Null for none. */
function askElOf(session) {
  if (session?.status !== "waiting_approval") return null;
  const ask = askOf(session);
  if (ask) return askEl(session, ask);
  if (known.get(session.id)) return null;
  return [...asking.values()].find((a) => a.session === session.id)?.el ?? null;
}

/** Puts a request's element in its place, guarded; taking it away is the caller's. */
function putAsk(parent, el) {
  const moved = el.parentNode !== parent;
  if (moved) parent.append(el);
  guard.watch(el, el.querySelector(".primary"), moved);
}

/**
 * An approval's element: the question with the exact call, Allow and Deny (pieces.js, askRow), or an
 * agent's own questions as a form, one at a time (questions.js, D0039, D0096). The answer goes to the runner;
 * the element goes when its approval_resolved event arrives.
 */
function askEl(session, ask) {
  const kept = asking.get(ask.approvalId);
  if (kept) return kept.el;
  const questions = questionsOf(ask.toolName, ask.input);
  const asked = askText(ask.toolName, ask.input, { cwd: session.cwd });
  const error = h("p", "ask-error muted small");
  error.setAttribute("role", "status");
  let form = null;
  let row;
  if (questions) {
    form = questionForm(questions, {
      counts: (e = { detail: 0 }) => guard.takes(row.el, e),
      send: (decision) => void answer(decision),
      stepped: (last) => {
        if (last) guard.watch(row.el, form.go, true);
        guard.look();
      },
    });
    const { el } = askFrame(document, { body: [form.el], actions: form.buttons });
    el.classList.add("ask-questions");
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", questions.length === 1 ? "Its question" : "Its questions");
    row = { el, setDisabled: form.setDisabled };
  } else row = askRow(document, asked, { reason: ask.reason ?? "" });
  row.el.append(error);
  let sent = false;
  const answer = async (decision) => {
    const answers = decision === "allow" && form ? form.answers() : null;
    if (sent || (decision === "allow" && form && !answers)) return;
    sent = true;
    row.setDisabled(true);
    error.textContent = "";
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/approvals/${encodeURIComponent(ask.approvalId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(answers ? { decision, answers } : { decision }),
      });
      if (res.status === 404) throw new Error("it is no longer waiting for this");
      if (!res.ok) throw new Error(await errorText(res));
      // The buttons stay off: approval_resolved follows on the WebSocket and takes the question away.
    } catch (e) {
      sent = false;
      error.textContent = `Couldn’t send it: ${unreachable(e)}`;
      row.setDisabled(false);
    }
  };
  // Only a press on buttons that have stood still (dock-press.js).
  row.allow?.addEventListener("click", (e) => guard.takes(row.el, e) && void answer("allow"));
  row.deny?.addEventListener("click", (e) => guard.takes(row.el, e) && void answer("deny"));
  // In the list they may be held for the pointer or the keyboard on them (renderList): let go once it leaves.
  row.el.addEventListener("pointerleave", renderSoon);
  row.el.addEventListener("focusout", renderSoon);
  row.el.addEventListener("toggle", () => guard.look(), true);
  asking.set(ask.approvalId, { el: row.el, session: session.id });
  return row.el;
}

/** The session whose buttons in the list the person is on, with the pointer or the keyboard: nothing there moves until they leave. */
function heldRow() {
  for (const { el, session } of asking.values()) {
    if (el.isConnected && els.sessions.contains(el) && sessions.get(session)?.status === "waiting_approval" && ((inside && el.matches(":hover")) || el.contains(document.activeElement))) return session;
  }
  return null;
}

// ---------- open: the list ----------

/** id -> { item, link, mark, time, key, ... } in the list. */
const rows = new Map();
/** A long list is drawn this many rows at a time, more as it is scrolled. */
const ROWS = 60;
let limit = ROWS;
/** True while the list is drawn for an opening: its rows are simply there; one that comes later rises in. */
let opened = false;

/** The rows on show have their lines asked for; the rest when they are scrolled to. */
const onShow = new IntersectionObserver((entries) => {
  known.want(entries.filter((e) => e.isIntersecting).map((e) => sessions.get(e.target.dataset.id)).filter(Boolean));
}, { root: els.rows });
els.rows.addEventListener("scroll", () => {
  edgesSoon();
  if (els.rows.scrollTop + els.rows.clientHeight * 2 < els.rows.scrollHeight || limit >= sessions.size) return;
  limit += ROWS;
  renderSoon();
}, { passive: true });

/** A new row: a link to the chat view on its session. A plain click opens its sheet here instead. */
function makeRow(session) {
  const item = h("li", "session-item");
  item.dataset.id = session.id;
  const mark = markOf(session, { glance: known.get(session.id), unseen: isUnseen(session, seen) });
  const link = entry(document, { mark, title: "" });
  link.classList.add("session-row");
  link.href = `/?session=${encodeURIComponent(session.id)}`;
  link.target = "_blank";
  link.rel = "noopener";
  link.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    showSession(session.id);
  });
  link.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const current = sessions.get(session.id);
    if (current) menu.open(menuItems(current, false), { x: e.clientX, y: e.clientY }, (action) => void act(session.id, action));
  });
  const row = { item, link, mark: link.querySelector(".state-mark"), title: link.querySelector(".entry-title"), time: link.querySelector(".entry-time"), where: h("span", "entry-where"), pin: h("span", "row-pin muted small", "Pinned"), key: h("kbd", "row-key"), line: null, lineFor: "" };
  row.time.before(row.pin);
  row.time.after(row.key);
  item.append(link);
  onShow.observe(item);
  return row;
}

/** True while the open list is in sight and drawn for changes, not for an opening: what changes in it moves. */
const lively = () => opened && state === "open" && view === "list" && deck.current === SESSIONS && !els.panel.classList.contains("leaving");

/**
 * A row taken out of the list while in sight fades where it was, a copy over its place (dock.css,
 * .row-gone) that is only looked at; the rows under it glide up into the room (renderList).
 */
function rowGone(item, at) {
  const box = els.rows.getBoundingClientRect();
  if (at.bottom < box.top || at.top > box.bottom) return;
  const copy = item.cloneNode(true);
  copy.className = "row-gone";
  for (const el of copy.querySelectorAll("[id], .session-row, .gone")) {
    if (el.classList.contains("gone")) el.remove();
    el.removeAttribute("id");
    el.classList.remove("session-row");
  }
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  const base = els.sessions.getBoundingClientRect();
  copy.style.setProperty("--gone-x", `${at.left - base.left - els.sessions.clientLeft}px`);
  copy.style.setProperty("--gone-y", `${at.top - base.top - els.sessions.clientTop}px`);
  copy.style.setProperty("--gone-w", `${at.width}px`);
  copy.style.setProperty("--gone-h", `${at.height}px`);
  els.sessions.append(copy);
  const end = () => copy.remove();
  const fade = copy.getAnimations()[0];
  if (fade) fade.finished.then(end, end);
  else end();
}

/** What a row says under its title: kept as it was while its events are asked for again after a reconnect. */
function renderLine(row, session, g, unseen, now) {
  if (!g && row.line && row.lineFor === `${session.status}:${session.lastSeq}`) return;
  row.lineFor = `${session.status}:${session.lastSeq}`;
  const { text, tone } = stateLine(session, { glance: g, unseen, now });
  // In sight, the line crosses over to its new words (gone.js); drawn for an opening, it simply is.
  const crossing = lively() && inSight(row.item);
  if (!text) {
    if (row.line && crossing) fadeAway(row.line, row.item, { was: "entry-line" });
    row.line?.remove();
    row.line = null;
    return;
  }
  if (!row.line) {
    row.line = h("span", "entry-line");
    row.link.append(row.line);
    row.line.textContent = text;
    if (crossing) fadeIn(row.line);
  }
  if (crossing) crossText(row.line, text, row.item, { was: "entry-line" });
  else if (row.line.textContent !== text) row.line.textContent = text;
  if (tone) row.line.dataset.tone = tone;
  else delete row.line.dataset.tone;
}

const calm = calmWater(document);
/** The line for what has sunk: pressed, today's are listed, pressed again the older ones, the keyboard on the first that came. */
els.sunk.addEventListener("click", () => {
  const first = listParts().under[0]?.id ?? null;
  depth += 1;
  activeRow = first;
  renderList();
  rows.get(first)?.link.focus({ preventScroll: true });
});

/** Until then, a change is the person's own (Pin, Archive, Rename from the list) and the list is put in order under the pointer too. */
let ownMoveUntil = 0;
const OWN_MOVE_MS = 3000;
// The pointer leaves the list: what kept its place under it goes where it belongs.
els.sessions.addEventListener("pointerleave", renderSoon);

function renderList() {
  forgetAsks();
  // The rows' FLIP (gone.js): where each is drawn before the change, so what moves glides from there
  // to its new place on the island's own soft spring, and what comes or goes fades. An opening's
  // rows are simply there; under reduced motion nothing travels.
  const moving = lively() && inSight(els.sessions) && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const before = moving ? places([...[...rows.values()].map((r) => r.item), els.sunk, els.sessionsEmpty]) : null;
  const fresh = [];
  const parts = listParts();
  let ordered = parts.order;
  const held = heldRow();
  // Nothing moves under the hand (docs/design.md, rule 7): while the pointer rests on the list, a row
  // that changes state keeps its place; the list is put in order again once the pointer leaves it.
  const pointed = inside && els.sessions.matches(":hover") && Date.now() > ownMoveUntil;
  if (held || pointed) {
    // The rows stay in the order they are in; what is new comes after them.
    const place = new Map([...els.sessions.children].map((el, i) => [el.dataset.id, i]));
    ordered = ordered.map((s, i) => [place.get(s.id) ?? place.size + i, s]).sort((a, b) => a[0] - b[0]).map(([, s]) => s);
  }
  if (!ordered.some((s) => s.id === activeRow)) activeRow = ordered[0]?.id ?? null;
  limit = Math.max(limit, ordered.findIndex((s) => s.id === activeRow) + 1);
  const drawn = ordered.slice(0, limit);
  const ids = new Set(drawn.map((s) => s.id));
  const focused = document.activeElement?.closest?.(".session-item")?.dataset.id ?? null;
  for (const [id, row] of rows) {
    if (ids.has(id)) continue;
    onShow.unobserve(row.item);
    if (before?.has(row.item)) rowGone(row.item, before.get(row.item));
    before?.delete(row.item);
    row.item.remove();
    rows.delete(id);
  }
  const now = Date.now();
  // Exactly one waits: it is answered here, without opening it. With more, each is opened to be answered.
  const waiting = shown().filter((s) => s.status === "waiting_approval");
  const asks = held ?? (waiting.length === 1 ? waiting[0].id : null);
  const named = namesWorkspace(sessions.values(), { workspace });
  drawn.forEach((session, i) => {
    let row = rows.get(session.id);
    if (!row) {
      rows.set(session.id, (row = makeRow(session)));
      if (opened) fresh.push(row.item);
    }
    const g = known.get(session.id);
    const unseen = isUnseen(session, seen);
    const title = listTitle(session);
    if (row.title.textContent !== title) row.title.textContent = title;
    row.pin.hidden = session.pinned !== true;
    // Which workspace, beside the time, while the list holds more than one (D0106).
    const where = named ? session.workspace || "" : "";
    if (row.where.textContent !== where) row.where.textContent = where;
    if (where) {
      if (row.where.parentNode !== row.pin.parentNode) row.pin.before(row.where);
    } else row.where.remove();
    row.time.dateTime = session.updatedAt;
    row.time.textContent = relativeTime(session.updatedAt, now);
    renderLine(row, session, g, unseen, now);
    // What a row doesn't show: where it runs and on what, for who asks; a tooltip only where the title is cut off.
    const about = [session.workspace, agentName(agentOf(session)), startedInTerminal(session) ? TERMINAL_MARK_TITLE : ""].filter(Boolean).join(" · ");
    const tipped = title.length > 40 ? `${title}\n${about}` : "";
    if (row.tipped !== tipped) {
      row.tipped = tipped;
      row.link.title = tipped;
      delete row.link.dataset.tip;
    }
    if (row.about !== about) {
      row.about = about;
      row.link.setAttribute("aria-description", about);
    }
    row.key.textContent = i < 9 ? `${COMMAND}${i + 1}` : "";
    row.key.hidden = i >= 9;
    const active = session.id === activeRow;
    row.item.toggleAttribute("data-active", active);
    if (active) row.link.setAttribute("aria-current", "true");
    else row.link.removeAttribute("aria-current");
    const ask = session.id === asks ? askElOf(session) : null;
    row.item.toggleAttribute("data-asks", ask !== null);
    for (const el of row.item.querySelectorAll(":scope > .ask")) if (el !== ask) el.remove();
    const asked = ask !== null && ask.parentNode !== row.item;
    if (ask) putAsk(row.item, ask);
    // A question that comes into a row in sight rises under its title as the row opens round it.
    if (asked && before?.has(row.item)) settle(ask, "came");
    // Moved only when the order changed.
    if (els.sessions.children[i] !== row.item) els.sessions.insertBefore(row.item, els.sessions.children[i] ?? null);
    // Its mark changes once it is in its place: a move takes a row out and back, which would cut a morph short.
    row.mark = setMark(row.mark, markOf(session, { glance: g, unseen }));
  });
  // A row that moved, or a question answered, took the keyboard with it: back to the row.
  if (focused && document.activeElement === document.body && state === "open") (rows.get(focused) ?? rows.get(activeRow))?.link.focus({ preventScroll: true });
  const none = offline && sessions.size === 0 ? "" : finding && els.find.value.trim() ? "No session matches that" : workspace && shown().length > 0 ? `No sessions in ${workspace}` : "No sessions yet. Start one with New task.";
  els.sessionsEmpty.textContent = none;
  els.sessionsEmpty.hidden = ordered.length > 0 || parts.sunk.length > 0 || none === "";
  if (parts.calm) {
    // All of them, whichever workspace is listed: what it says is true of every one.
    calm.say(calmText(sessions.values(), seen));
    if (!calm.el.isConnected) els.sessions.before(calm.el);
  } else calm.el.remove();
  const sunk = sunkText(parts.under.length, depth > 0);
  if (els.sunk.textContent !== sunk) {
    els.sunk.textContent = sunk;
    if (before?.has(els.sunk)) fadeIn(els.sunk);
  }
  els.sunk.hidden = parts.under.length === 0;
  els.sessions.hidden = ordered.length === 0;
  els.top.hidden = !finding && workspace === "";
  els.find.hidden = !finding;
  renderWorkspaces();
  if (before) glideFrom(before, spring(document, "soft"));
  if (lively()) for (const item of fresh) settle(item, "arrive");
  edgesSoon();
}

/** The workspace filter: "All workspaces", then each workspace that has a session, and the one chosen. */
function renderWorkspaces() {
  const names = dockWorkspaces(sessions.values(), workspace);
  const have = [...els.workspace.options].slice(1).map((o) => o.value);
  if (have.join("\n") !== names.join("\n")) {
    // Keep the first option ("All workspaces") and the select's <button> (base.css, .select).
    while (els.workspace.options.length > 1) els.workspace.options[1].remove();
    for (const name of names) {
      const o = h("option", "", name);
      o.value = name;
      els.workspace.append(o);
    }
  }
  if (els.workspace.value !== workspace) els.workspace.value = workspace;
}

els.workspace.addEventListener("change", () => {
  workspace = els.workspace.value;
  saveWorkspace(storage(), workspace);
  activeRow = null;
  renderList();
});

/** The list has been read: what didn't finish is no longer news to the pill. */
function lookedAtList() {
  for (const s of shown()) if (failedUnseen(s, seen)) seen = markSeen(storage(), s);
  renderPill(true);
}

async function run(verb, id, action, body) {
  try {
    return await manage(id, action, body);
  } catch (e) {
    say(`Couldn’t ${verb}: ${e.message}`);
    return null;
  }
}

/** The menu's choice. Archived, a session leaves the list; the chat view's Archived view brings it back. */
async function act(id, action) {
  const session = sessions.get(id);
  if (!session) return;
  // The person's own change moves the row they changed, though the pointer is on the list.
  if (action === "pin" || action === "archive" || action === "rename") ownMoveUntil = Date.now() + OWN_MOVE_MS;
  // The chat is the island grown large, on this session (D0042), not a window.
  if (action === "chat") goChat(id);
  else if (action === "resume") await copyResume(session);
  else if (action === "pin") await run(session.pinned ? "unpin" : "pin", id, "pin", { pinned: !session.pinned });
  else if (action === "archive") await run(session.archived ? "unarchive" : "archive", id, "archive", { archived: !session.archived });
  else if (action === "rename") {
    // The title is edited where it stands: on the sheet, or in its row.
    const title = view === "session" ? els.title : rows.get(id)?.title;
    if (!title) return;
    renaming = true;
    await renameInline(document, title, session.title || "", (text) => run("rename", id, "rename", { title: text }));
    renaming = false;
    focusHere();
    scheduleClose();
  }
}

/** Copies the command that continues the session in a terminal, and says so for a moment. One at work here moves there first (D0113). */
async function copyResume(session) {
  const command = resumeCommand(session);
  if (!command) return;
  const moves = canMove(session);
  let said = "Copied";
  try {
    await navigator.clipboard.writeText(command);
  } catch {
    said = "Couldn’t copy";
  }
  if (moves) {
    say("Moving it to the terminal…");
    if (!(await run("move it", session.id, "handover"))) return;
    said = `In the terminal now. ${said}`;
  }
  say(said);
}

/**
 * True when the press that makes this click landed on "…" while its menu was open: the menu closed on
 * the press (chat-manage.js), and the click must not open it again. Seen first, in the capture phase.
 */
let moreWasOpen = false;
/** The same for "+" (D0136); `menuFrom`: which of the two opened the menu. */
let addWasOpen = false;
let menuFrom = null;
window.addEventListener("pointerdown", (e) => {
  moreWasOpen = menu.isOpen && menuFrom === els.more && e.target instanceof Node && els.more.contains(e.target);
  addWasOpen = menu.isOpen && menuFrom === els.addWs && e.target instanceof Node && els.addWs.contains(e.target);
}, true);

/** "…": on a sheet, what the person may do with its session; on the list, its find. A second press puts it away. */
els.more.addEventListener("click", () => {
  if (moreWasOpen || menu.isOpen) {
    moreWasOpen = false;
    menu.close();
    return;
  }
  const onSessions = deck.current === SESSIONS;
  const session = onSessions && view === "session" && selected ? sessions.get(selected) : undefined;
  const items = [];
  if (session) {
    items.push({ action: "chat", label: "Open in chat" });
    if (resumeCommand(session)) items.push(terminalItem(session));
    items.push(...menuItems(session, false));
  } else if (onSessions && shown().length > 0) items.push({ action: "find", label: "Find a session" });
  // Settings grows out of the same island (D0088): never a window of its own.
  items.push({ action: "keys", label: "Keys" }, { action: "settings", label: "Settings" });
  els.more.setAttribute("aria-expanded", "true");
  menuFrom = els.more;
  menu.open(items, els.more, (action) => {
    if (action === "keys") sheet.open();
    else if (action === "settings") showSettings();
    else if (action === "find") showList(activeRow, { find: true });
    else if (session) void act(session.id, action);
  });
});
/**
 * "+" (D0136): a workspace in one click. The folders the runner suggests (the first run's, not
 * workspaces already), then the folder dialog; what came of it is said at the panel's foot.
 */
els.addWs.addEventListener("click", async () => {
  if (addWasOpen || menu.isOpen) {
    addWasOpen = false;
    menu.close();
    return;
  }
  els.addWs.setAttribute("aria-expanded", "true");
  let welcome = null;
  try {
    const res = await fetch("/api/welcome");
    if (res.ok) welcome = await res.json();
  } catch {
    // No suggestions: the dialog is still there.
  }
  if (menu.isOpen) return;
  menuFrom = els.addWs;
  menu.open(addItems(welcome?.suggestions, welcome?.home, { pick: Boolean(pickFolder) }), els.addWs, async (action) => {
    if (action === "settings") return showSettings("workspaces");
    let path = action.startsWith("folder:") ? action.slice("folder:".length) : null;
    if (action === "pick") {
      const picked = await pickFolder().catch(() => null);
      if (!picked) return;
      if (picked.error) return say(picked.error);
      path = picked.path;
    }
    if (!path) return;
    const got = await addFolder(path);
    if (got.error) say(`Not added: ${got.error}`);
    else if (got.already) say(`${got.already} is a workspace already`);
    else say(`Added ${got.added}: a new task can run there now`);
  });
  if (!menu.isOpen) els.addWs.setAttribute("aria-expanded", "false");
});
new MutationObserver(() => {
  if (!menu.isOpen) for (const b of [els.more, els.addWs]) b.setAttribute("aria-expanded", "false");
}).observe(menu.el, { attributes: true, attributeFilter: ["hidden"] });

let edgesQueued = false;
/**
 * Marks a scrolling box's edges that have more past them (dock.css draws a hairline there): above it
 * when it is scrolled down, under it when there is more below.
 */
function edgesSoon() {
  if (edgesQueued) return;
  edgesQueued = true;
  requestAnimationFrame(() => {
    edgesQueued = false;
    for (const s of [els.rows, els.scroller]) {
      s.toggleAttribute("data-above", s.scrollTop > 1);
      s.toggleAttribute("data-below", s.scrollHeight - s.scrollTop - s.clientHeight > 1);
    }
  });
}
els.scroller.addEventListener("scroll", edgesSoon, { passive: true });

/**
 * True while the sheet keeps to its end: after the person sends, and whenever they are at the end
 * (or it all fits). What arrives then keeps it there, so a reply's latest lines never wait below the
 * fold. Scrolling up lets go; back at the end, it holds again.
 */
let stick = false;
/**
 * The sheet has drawn what it read when it opened. Until then it is empty and "all fits": that must not
 * make it keep to its end, or the sheet a person opens lands at the end of the answer, past what was asked.
 */
let sheetDrawn = false;
/** The scroller as it was last seen: a change of its size is the page's, a move without one the person's. */
let scrolled = { top: 0, of: 0 };
const sheetAtEnd = () => els.scroller.scrollHeight - els.scroller.scrollTop - els.scroller.clientHeight < 24;
function noteScroll() {
  scrolled = { top: els.scroller.scrollTop, of: els.scroller.scrollHeight - els.scroller.clientHeight };
}
/** Keeps to the end with weight: a step of the stream is one glide, not a jump (follow.js). */
const following = follower(els.scroller, { onStep: noteScroll });
/** To the end, when the sheet keeps to it: gliding there, or at once (`now`), as after a send. */
function keepToEnd(now = false) {
  if (sheetDrawn && els.scroller.scrollHeight <= els.scroller.clientHeight + 1) stick = true;
  if (stick && now === true) following.jump();
  else if (stick) following.go();
  noteScroll();
}
els.scroller.addEventListener("scroll", () => {
  // Its own glide: at the end in all but name.
  if (following.moving()) return noteScroll();
  const { scrollTop: top, scrollHeight, clientHeight } = els.scroller;
  const of = scrollHeight - clientHeight;
  if (sheetAtEnd()) stick = true;
  // Moved up while the sheet kept its size, or above where the sheet's own change could put it: the person.
  else if (of === scrolled.of || top < Math.min(scrolled.top, of) - 1) stick = false;
  noteScroll();
}, { passive: true });
// What arrives (a step, a line of the answer, the answer field growing) and the island's own size.
new ResizeObserver(keepToEnd).observe(els.scroller);
new ResizeObserver(keepToEnd).observe(els.stream);

// ---------- open: one session's sheet ----------

const drawSheet = sheetView(document, els.stream, {
  onChat: () => goChat(selected),
  // At its end the sheet comes down at once to the end it will have when the turn's room goes (follow.js).
  giveBack: (room, release) => (stick && !document.hidden ? following.settle(room, release) : release()),
});
/** Goes up with every selection, so an answer that arrives for an earlier one is dropped. */
let generation = 0;
/** seq of the newest event of the sheet's session that it has. */
let lastSeq = 0;
let loading = false;
let loadAgain = false;
/** sessionId -> assistant text streamed so far and not yet replaced by its assistant_text event. */
const streamed = new Map();
/** sessionId -> a reply typed but not sent, kept while another session is looked at. */
const typed = new Map();
let sending = false;
let replyError = "";
/** The session whose last reply was refused as open in a terminal: its hint offers "Send anyway". */
let openElsewhere = null;
/** Why it was: elsewhereHint's words. */
let elsewhere = "";
/** The replies typed and queued in the small dock, kept over a reload. */
const kept = keepReplies({ key: "cleat.kept.dock", box, text: els.text, typed, selected: () => selected, sending: () => sending });
/** True when the box was switched off while it had the focus: the focus goes back to it when the turn ends. */
let wantFocus = false;
/**
 * True while the box has the focus only because the dock gave it (on opening, or after a hotkey):
 * the person has not clicked or typed in it, so it does not hold the dock open (holds). `pendingAuto`
 * is the same for a focus that waits for the box to be switched on again (wantFocus).
 */
let autoFocused = false;
let pendingAuto = false;

/** Fetches the sheet's events after the newest one it has: at first, the newest turn and some before it. */
async function catchUp() {
  if (!selected) return;
  if (loading) {
    loadAgain = true;
    return;
  }
  loading = true;
  const id = selected;
  const mine = generation;
  const read = async (after) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/events${after ? `?after=${after}` : ""}`);
    if (!res.ok) throw new Error(await errorText(res));
    const { events } = await res.json();
    return Array.isArray(events) ? events : [];
  };
  try {
    let after = lastSeq || Math.max(0, (sessions.get(id)?.lastSeq ?? 0) - SHEET_EVENTS);
    let events = await read(after);
    // A turn longer than that: from the start, so its question is there.
    if (!lastSeq && after && !events.some((e) => e.kind === "user")) events = await read((after = 0));
    if (mine !== generation) return;
    events = events.filter((e) => e.seq > lastSeq);
    drawSheet.add(events, lastSeq ? undefined : after === 0);
    lastSeq = events.at(-1)?.seq ?? lastSeq;
    sheetDrawn = true;
  } catch (e) {
    if (mine !== generation) return;
    drawSheet.error(`Couldn’t read this session: ${unreachable(e)}`);
    sheetDrawn = true;
  } finally {
    loading = false;
    renderSoon();
    if (loadAgain) {
      loadAgain = false;
      void catchUp();
    }
  }
}

/** Draws the sheet: its head, what its events say, and the one place to answer. */
function renderSheet() {
  const session = selected ? sessions.get(selected) : undefined;
  if (!session || view !== "session") return;
  const title = session.title || "Untitled";
  if (els.title.textContent !== title) {
    els.title.textContent = title;
    // Its tooltip is for a title that is cut off.
    delete els.title.dataset.tip;
    if (els.title.scrollHeight > els.title.clientHeight + 1) els.title.title = title;
    else els.title.removeAttribute("title");
  }
  const g = known.get(selected);
  const meta = JSON.stringify([session.workspace, session.agent, session.status, session.terminalTurn, session.updatedAt, g?.end, g?.since, Math.floor(Date.now() / 30_000)]);
  if (els.meta.dataset.for !== meta) {
    els.meta.dataset.for = meta;
    fillMeta(els.meta, session, { glance: g });
  }
  els.stop.hidden = !canStop(session);
  els.stop.disabled = stopping === session.id;
  els.stop.textContent = stopping === session.id ? "Stopping…" : "Stop";
  drawSheet.stream(streamed.get(selected) ?? "");
  drawSheet.render(session);
  // How long it took and what it cost: for who asks.
  const about = [drawSheet.result(), startedInTerminal(session) ? TERMINAL_MARK_TITLE : ""].filter(Boolean).join("\n");
  if (els.meta.dataset.about !== about) {
    els.meta.dataset.about = about;
    els.meta.title = about;
    delete els.meta.dataset.tip;
  }
  renderAsk(session);
  renderReply();
  lookedAt(session);
  edgesSoon();
  tell(session);
}

/**
 * What a screen reader is told of the sheet, in one quiet status, as the chat's (chat.js, tell): the
 * step when it changes, that it waits for the person, and once, when the turn ends, what came of it.
 * Nothing of what was there when the sheet was opened.
 */
let heard = null;
function tell(session) {
  if (state !== "open") return;
  const now = drawSheet.status(session);
  if (!now) return;
  const before = heard;
  const same = before?.key === now.key;
  if (same && (!now.step || now.step === before.step)) return;
  heard = { key: now.key, step: now.step || (same ? before.step : "") };
  const text = before ? now.text : "";
  if (els.said.textContent !== text) els.said.textContent = text;
}

/** Another session's title in the foot line is at most this long: its question is what must be read whole. */
const OTHER_TITLE_MAX = 32;

/** Over the answer field: what this session asks. Under it: that another one waits too. */
function renderAsk(session) {
  forgetAsks();
  const el = askElOf(session);
  for (const other of [...els.ask.children]) if (other !== el) other.remove();
  els.ask.hidden = el === null;
  if (el) putAsk(els.ask, el);
  const others = othersWaiting(dockOrder(shown()), session.id);
  els.others.hidden = others.length === 0;
  if (!others.length) return;
  const ask = askOf(others[0]);
  const asked = ask && askText(ask.toolName, ask.input, { cwd: others[0].cwd });
  const text = others.length > 1 ? `${others.length} others are waiting for you` : asked ? `${fromText(others[0].title, OTHER_TITLE_MAX)} asks: ${asked.short}` : `${others[0].title || "Untitled"} is waiting for you`;
  if (els.othersText.textContent !== text) els.othersText.textContent = text;
}
els.others.addEventListener("click", () => {
  const others = othersWaiting(dockOrder(shown()), selected);
  if (others.length === 1) showSession(others[0].id);
  else showList(others[0]?.id);
});

/** The sheet is in front of the person: what it shows is seen. */
function lookedAt(session) {
  if (state !== "open" || isLive(session) || seen.seq[session.id] === session.lastSeq) return;
  seen = markSeen(storage(), session);
  renderPill(true);
}

let stopping = null;
els.stop.addEventListener("click", async () => {
  const id = selected;
  if (!id || stopping) return;
  stopping = id;
  // What was queued waits for the person: Stop means stop.
  box.pause(id, "stopped");
  renderSheet();
  await run("stop", id, "stop");
  stopping = null;
  renderSheet();
});

function grow() {
  els.text.style.height = "auto";
  // Not in sight, it measures nothing: as tall as its line, never 0.
  if (els.text.scrollHeight) els.text.style.height = `${els.text.scrollHeight + els.text.offsetHeight - els.text.clientHeight}px`;
}

function renderReply() {
  const session = selected ? sessions.get(selected) : undefined;
  const replying = replyState(session);
  // Mid-turn the box stays on: what is sent then is queued.
  const enabled = (replying.enabled || replying.queues === true) && !sending;
  // Switched off under the person's caret (their reply was sent): the focus comes back with the box.
  if (!enabled && document.activeElement === els.text) {
    wantFocus = true;
    pendingAuto = autoFocused;
  }
  els.text.disabled = !enabled;
  // One place to answer, the same words whatever the session does: mid-turn, for when the turn ends.
  const tell = `${tellText(session)}${replying.queues ? " for after this" : ""}`;
  if (els.text.placeholder !== tell) {
    els.text.placeholder = tell;
    els.text.setAttribute("aria-label", tell);
  }
  if (!sending && openElsewhere === selected && selected) {
    // Refused as open in a terminal: say so, and offer to send it all the same.
    if (!els.hint.querySelector(".send-anyway")) {
      const anyway = h("button", "send-anyway quiet small", "Send anyway");
      anyway.type = "button";
      anyway.addEventListener("click", () => void (els.text.value.trim() ? send(true) : goOn(true)));
      els.hint.replaceChildren(`${elsewhere} `, anyway);
    }
    els.hint.hidden = false;
  } else {
    els.hint.textContent = replyError ? `Couldn’t send it: ${replyError}` : "";
    els.hint.hidden = !replyError;
  }
  renderNext();
  // Back to the box after the turn, unless the person has moved on or the dock has closed.
  if (enabled && wantFocus) {
    wantFocus = false;
    const active = document.activeElement;
    if (state === "open" && view === "session" && (active === null || active === document.body || active === els.text)) {
      els.text.focus({ preventScroll: true });
      autoFocused = pendingAuto;
    }
    pendingAuto = false;
  }
  // The box may have lost the focus by being switched off: nothing else says so.
  scheduleClose();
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
  if (!session || sending || !cutOff(session, known.get(id))) return;
  sending = true;
  replyError = "";
  openElsewhere = null;
  wantFocus = true;
  renderReply();
  try {
    if (await post(id, await goOnBody(session, force))) box.resume(id);
  } catch (e) {
    if (selected === id) replyError = unreachable(e);
  } finally {
    sending = false;
    renderReply();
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
    // The reply itself arrives as a user event on the WebSocket, like everything else on the sheet.
    typed.delete(id);
    if (selected === id) {
      els.text.value = "";
      box.clear();
      grow();
      // What was sent and what comes of it arrive at the end: the sheet goes there and stays.
      // What was sent stays in sight: the sheet waits where it is until it is drawn, then glides to it,
      // and the answer coming in under it never pushes it out of the top.
      following.hold(sentIn(els.stream, ".asked", prompt));
      stick = true;
      keepToEnd();
    }
  } catch (e) {
    if (selected === id) replyError = unreachable(e);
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
  if (forField(e)) void send();
});
els.text.addEventListener("input", () => {
  grow();
  renderNext();
  if (replyError) {
    replyError = "";
    renderReply();
  }
  scheduleClose();
});
els.text.addEventListener("blur", () => {
  autoFocused = false;
  scheduleClose();
});
// The person's own click in the box: from now on its focus holds the dock open.
els.text.addEventListener("pointerdown", () => {
  autoFocused = false;
});

/**
 * Puts the keyboard in the reply box, so the person can type at once. `auto`: the dock did it, not
 * the person, so it does not hold the dock open. A box switched off (a turn running) gets it when it
 * comes back on.
 */
function focusReply(auto) {
  if (state !== "open" || view !== "session" || deck.current !== SESSIONS) return;
  if (els.text.disabled) {
    wantFocus = true;
    pendingAuto = auto;
    return;
  }
  els.text.focus({ preventScroll: true });
  autoFocused = auto;
}
els.reply.addEventListener("submit", (e) => e.preventDefault());

/** Makes a session the sheet's. The one it already is only fetches what it missed. */
function select(id) {
  const session = sessions.get(id);
  if (session) known.want([session]);
  if (id === selected && id !== null) {
    void catchUp();
    return;
  }
  if (selected) {
    if (els.text.value) typed.set(selected, els.text.value);
    else typed.delete(selected);
  }
  selected = id;
  box.show(id);
  generation += 1;
  lastSeq = 0;
  drawSheet.show();
  following.stop();
  els.scroller.scrollTop = 0;
  stick = false;
  sheetDrawn = false;
  noteScroll();
  replyError = "";
  openElsewhere = null;
  wantFocus = false;
  // Remembered: the snip offers it first (D0072).
  saveSession(storage(), id);
  els.text.value = (id && typed.get(id)) || "";
  renderReply();
  grow();
  void catchUp();
}

// ---------- opening and closing ----------

/** The pointer is on the island; a button of it is held down. */
let inside = false;
let down = false;
/** Closed with Esc under the pointer: it has to leave before it can open the dock again. */
let dismissed = false;
let openTimer = 0;
let closeTimer = 0;

/** A point of the page as dock-state.js takes it: from the island's middle and its top edge. */
function spot(x, y) {
  const box = els.island.getBoundingClientRect();
  return { x: x - (box.left + box.width / 2), y: y - box.top };
}

/**
 * Whether a point of the page is on the island. The island's box never changes, so it does not say:
 * the size it is drawn at does, and, closed, the state's whole rectangle (dock-state.js).
 */
function over(x, y) {
  const at = spot(x, y);
  return onIsland(state, drawn, at.x, at.y, NOTCH, CHAT);
}

/** Where the pointer last was outside the island, and when; whether its last move was on it; the side it came from (D0060). */
let outside = null;
let wasOn = false;
let side = "below";

/** Follows the pointer to a point of the page, and notes the side it enters the island from. */
function track(e) {
  const on = over(e.clientX, e.clientY);
  const at = spot(e.clientX, e.clientY);
  if (!on) outside = { ...at, time: performance.now() };
  else if (!wasOn) side = entrySide(outside && performance.now() - outside.time < ENTRY_FRESH_MS ? outside : null, at, islandRect(state, NOTCH, CHAT, wings(), state === "idle" ? drawn : null));
  wasOn = on;
  return on;
}

/**
 * Opens the dock under the pointer, on the tab its side opens (D0060); a peek opens on its session.
 * The tab is shown after the opening, which starts on Sessions, as a plugin's hotkey does.
 */
function openFromSide() {
  // Aside for a sign-in in the browser (D0090): passing over the notch opens nothing (a click does);
  // once it ended, the notch opens on the step or section it was on.
  if (aside) return aside.ended ? comeBack(false) : undefined;
  // The first run was tucked away unfinished: the notch opens on it again.
  if (first.due) return showFirst();
  const tab = sideTab(sides, side, { peeking: state === "peek", has: deck.has });
  open();
  if (tab) deck.show(tab, true);
}

/**
 * True after the chat stepped back down to the open dock (Esc): the pointer may be anywhere the chat
 * was, so the open dock stays until the pointer has come onto it and left it again, or Esc, a press
 * beside it or another app's window puts it away.
 */
let steppedDown = false;

/** The pointer is on the island, or not. Opening waits a moment: a pointer that brushes past opens nothing. */
function point(on) {
  if (!on) dismissed = false;
  const next = on && !dismissed;
  if (next === inside) return;
  inside = next;
  clearTimeout(openTimer);
  if (!inside) {
    scheduleClose();
    return;
  }
  steppedDown = false;
  stayOpen();
  // Hover opens the small dock from the pill or a peek; the chat is grown into by a click (clickAction).
  if (state === "idle" || state === "peek") openTimer = setTimeout(() => inside && (state === "idle" || state === "peek") && openFromSide(), OPEN_MS);
}

/** True while the workspace switch's list is open: it may hang past the island's edge. */
function picking() {
  try {
    return els.workspace.matches(":open");
  } catch {
    // No :open in this browser: its list is the system's own, and the pointer can't leave for it.
    return false;
  }
}

function holds() {
  return {
    pointerInside: inside,
    pointerDown: down,
    // A row's menu, a title being edited, a find being typed or an answer to its questions holds it open as a focused reply box does.
    replyFocused: (document.hasFocus() && ((document.activeElement === els.text && !autoFocused) || (finding && els.find.value !== "") || document.activeElement?.matches(".questions input[type=text]"))) || deck.holds() || menu.isOpen || sheet.isOpen || renaming || picking() || steppedDown,
    // A draft holds it open only while the dock has the keyboard: once the person has gone to another
    // app, nothing they could press reaches the dock (not Esc, not a press beside it), so it closes
    // when the pointer is away, and the draft is kept for when it opens again.
    replyText: document.hasFocus() && view === "session" ? els.text.value : "",
  };
}

/**
 * Opens the small dock on what matters now (dock-state.js, opening). `onto`: on that session's sheet
 * (stepping down from the chat).
 */
function open(onto = null) {
  if (state === "open") return;
  clearTimeout(peekTimer);
  const draft = selected !== null && els.text.value.trim() !== "";
  const all = dockOrder(visible(sessions.values()));
  const on = onto && sessions.has(onto) ? { view: "session", id: onto } : opening(all, { peeking, lastPeeked, left: left ? { ...left, draft } : draft ? { id: selected, at: 0, draft } : null });
  // Each opening starts on the workspace the person chose, unless what it opens on, or a session that
  // waits for them, is in another: this time the list shows them all, and the choice stays for the next.
  workspace = savedWorkspace(storage());
  if (workspace && all.some((s) => s.workspace !== workspace && (s.id === on.id || s.status === "waiting_approval"))) workspace = "";
  // Opened, the peeks are answered by what it shows.
  peeking = null;
  queue = [];
  lastPeeked = null;
  left = null;
  limit = ROWS;
  up.clear();
  depth = 0;
  opened = false;
  delete els.panel.dataset.keys;
  delete els.panel.dataset.stepped;
  // Every opening starts on Sessions. A plugin's hotkey (pluginKey) and a side of the notch that is
  // given a plugin (openFromSide) switch to its tab after this.
  deck.show(SESSIONS);
  // Drawn before it is shown, so the island springs to its height once.
  renderNote();
  if (on.view === "session") showSession(on.id);
  else showList(on.id, { focus: false });
  els.rows.scrollTop = 0;
  go("open");
  opened = true;
  if (on.view === "session") {
    renderSheet();
    grow();
  } else lookedAtList();
  // The keyboard is the dock's while it is open (the shell focuses the window): typing answers at once.
  focusHere();
}

function close() {
  stayOpen();
  if (state !== "open" && state !== "chat") return;
  if (state === "chat") {
    const chat = embed();
    const id = chat?.selected?.() ?? null;
    chatLeft = id ? { id, at: Date.now() } : null;
    chat?.hide();
  } else if (view === "session" && deck.current === SESSIONS) left = { id: selected, at: Date.now() };
  sheet.close(false);
  steppedDown = false;
  // Closed under the pointer (Esc): it stays closed until the pointer has left.
  dismissed = inside;
  inside = false;
  wantFocus = false;
  // The shell gives the keyboard back to the window below when it hears "idle".
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  go("idle");
  drawSheet.pause();
}

function stayOpen() {
  clearTimeout(closeTimer);
  closeTimer = 0;
}

/** Closes the open dock a moment from now, if nothing holds it open then either. */
function scheduleClose() {
  if (state !== "open" || !mayClose(holds())) return stayOpen();
  // Already on its way: a sheet that is drawn again and again doesn't put it off.
  if (closeTimer) return;
  closeTimer = setTimeout(() => {
    closeTimer = 0;
    if (state === "open" && mayClose(holds())) close();
  }, CLOSE_MS);
}

// The pointer is followed by where it is, not by which element it is on: the island's box is as
// large as the window in every state, and only its clip says where the island is.
window.addEventListener("pointermove", (e) => point(track(e)));
document.documentElement.addEventListener("pointerleave", () => {
  wasOn = false;
  point(false);
});
window.addEventListener("pointerdown", (e) => {
  // The workspace switch's list may hang past the island: a press on it is a press on the dock.
  const on = track(e) || (e.target instanceof Element && els.workspace.contains(e.target));
  point(on);
  // A press beside the open dock or the chat puts it away at once, whatever is typed in it: the draft is kept.
  // Not the chat when the person keeps it open (D0110).
  if ((state === "open" || (state === "chat" && !chatStays())) && !on) close();
  else down = true;
});
for (const type of ["pointerup", "pointercancel"]) {
  window.addEventListener(type, () => {
    down = false;
    scheduleClose();
  });
}
// The person went to another window: the reply box, empty or not, no longer holds the dock open (holds).
window.addEventListener("blur", () => {
  down = false;
  scheduleClose();
  focusGoneSoon();
});
document.addEventListener("keydown", (e) => {
  // The first run goes back into the notch and waits there.
  if (e.key === "Escape" && !e.isComposing && state === "first") {
    e.preventDefault();
    hideFirst();
    return;
  }
  // Settings gathers back into the notch, unless the Esc was a field's own (a filter emptied, a select's list closed).
  if (e.key === "Escape" && !e.isComposing && state === "settings") {
    if (e.defaultPrevented || settings.picking()) return;
    e.preventDefault();
    hideSettings();
    return;
  }
  if (e.key === "Escape" && !e.isComposing && state === "chat") {
    e.preventDefault();
    stepDown();
    return;
  }
  // Esc in the workspace switch's open list closes the list, not the dock.
  if (e.key !== "Escape" || e.isComposing || state !== "open" || picking()) return;
  e.preventDefault();
  // An event open on a plugin's timeline: Esc closes it, and a second one the dock.
  if (deck.escape()) return;
  // On a plugin's tab the sheet or the find behind it is not what the person looks at.
  if (deck.current !== SESSIONS) return close();
  // One step at a time: the find, then the sheet, then the dock.
  if (view === "session") return stepBack();
  if (finding) return showList();
  close();
});

// ⌘K: the list's find, open or closed. ⌘1..9: the sheet of the session in that row. Ctrl+Tab and
// Alt+Down, Ctrl+Shift+Tab and Alt+Up: the next one or the one before (dock-state.js, dockKey, D0040):
// on a sheet its sheet, in the list the active row.
document.addEventListener("keydown", (e) => {
  if (state !== "open" || deck.current !== SESSIONS || picking() || menu.isOpen || sheet.isOpen || renaming) return;
  const key = dockKey(e);
  if (!key) return;
  e.preventDefault();
  if ("find" in key) return showList(at(), { find: view === "session" || !finding });
  if ("step" in key && view === "list") return move(key.step);
  // Both go on past what is afloat, into what has sunk.
  const { order, sunk } = listParts();
  const every = [...new Set([...order, ...sunk].map((s) => s.id))];
  const next = "nth" in key ? every[key.nth - 1] : stepSession(every, selected, key.step);
  if (!next || (view === "session" && next === selected)) return;
  showSession(next, document.activeElement !== els.text || autoFocused);
});

/**
 * A task the person just started (the pop-up, the snip, New task) becomes the notch's session: the
 * next opening is on it, an open sheet nobody is writing on, or the chat, switches to it at once, and the choice is remembered.
 * News that arrives after it (a peek) still wins, as for any session.
 */
function showStarted(session) {
  lastPeeked = session.id;
  saveSession(storage(), session.id);
  if (state === "open") {
    // In a workspace the dock is not filtering on: this time the list shows them all.
    if (workspace && session.workspace !== workspace) {
      workspace = "";
    }
    // Not while the person is in the answer field or has words in it: they would land in another session's.
    const writing = els.text.value.trim() !== "" || (document.hasFocus() && document.activeElement === els.text) || els.ask.contains(document.activeElement);
    if (view === "session" && deck.current === SESSIONS) {
      if (!writing) showSession(session.id);
    }
    // Nor while the keyboard is on a row: what is typed goes to the row that shows it.
    else {
      if (!(document.hasFocus() && els.sessions.contains(document.activeElement))) activeRow = session.id;
      renderSoon();
    }
  } else if (state === "chat") {
    embed()?.show(session.id);
  }
}

// ---------- the first run (D0085) ----------

/** In a browser, where there is no shell: /welcome and /settings are whole pages there. */
const BROWSER = typeof window.cleatDock?.setState !== "function";

/**
 * The first run in the island (dock-first.js). The shell says when the page may ask for it (onFirstRun);
 * in a browser it is the page at /welcome.
 */
/** The OS's folder dialog, from the shell: the first run's Workspaces step and Settings' Add workspace (D0136). Null in a browser. */
const pickFolder = typeof window.cleatDock?.pickFolder === "function" ? () => window.cleatDock.pickFolder() : null;
const first = firstRun(document, els.first, {
  mac: MAC,
  show: () => showFirst(),
  hide: () => hideFirst(),
  resized: () => state === "first" && resize(),
  shown: () => state === "first",
  keys: () => {
    showSettings("keys");
    backToFirst = true;
  },
  pick: pickFolder,
  browser: BROWSER,
});
/** Settings was opened from the first run: put away, it goes back to that step. */
let backToFirst = false;

/** Grows the island into the first run, on the step it was left on. It stays until it is done, or put away (Esc, the pop-up). */
function showFirst() {
  clearTimeout(openTimer);
  stayOpen();
  clearTimeout(peekTimer);
  peeking = null;
  queue = [];
  if (state !== "first") go("first");
  first.resume();
}

/** Gathers it back into the notch. Under the pointer, the notch stays closed until the pointer has left. */
function hideFirst() {
  if (state !== "first") return;
  dismissed = inside;
  inside = false;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  go("idle");
}

// ---------- Settings (D0088) ----------

/**
 * Settings in the island (settings.js): the tray's Settings and a link to /settings (the shell's
 * onSettings), the head's "…" and the chat's gear; in a browser, the page at /settings.
 */
const settings = settingsPanel(document, els.settings, {
  mac: MAC,
  resized: () => state === "settings" && resize(),
  close: () => hideSettings(),
  // In the app, never the window's own width: an opaque dock's window is as wide as what is asked for here.
  room: () => (BROWSER ? document.documentElement.clientWidth || Infinity : ROOM.width),
  pick: pickFolder,
});
/** A new version: About's line and button, and the question at the list's foot (update.js, D0098). */
const newVersion = updates(document, { storage: storage(), resized: () => (state === "open" || state === "settings") && resize() });
els.settings.style.setProperty("--settings-h", `${SIZES.settings.height}px`);
// A select's list opening or closing in Settings changes what the shell takes the mouse on (tellShell).
for (const type of ["click", "change", "keydown", "focusout"]) {
  els.settings.addEventListener(type, () => setTimeout(() => state === "settings" && tellShell("settings"), 0));
}

/** Grows the island into Settings, on a section (its key) or the one it showed last. It stays until closed: the close button, Esc, the pop-up. */
function showSettings(section = null) {
  clearTimeout(openTimer);
  stayOpen();
  clearTimeout(peekTimer);
  peeking = null;
  queue = [];
  drawSheet.pause();
  menu.close();
  sheet.close(false);
  if (state === "chat") embed()?.hide();
  settings.open(section);
  if (state !== "settings") go("settings");
  // The keyboard is Settings' (the shell gives the window the keyboard): the chosen pill has it.
  els.settings.querySelector('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
}

/** Gathers Settings back into the notch. Under the pointer, the notch stays closed until the pointer has left. */
function hideSettings() {
  if (state !== "settings") return;
  if (backToFirst) {
    backToFirst = false;
    if (first.due) return showFirst();
  }
  dismissed = inside;
  inside = false;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  go("idle");
}

try {
  window.cleatDock?.onSettings?.((section) => showSettings(typeof section === "string" ? section : null));
} catch {
  // An older bridge: its shell still has a Settings window.
}

// ---------- a sign-in in the browser: the island steps aside (D0090) ----------

/**
 * While a sign-in started in the first run or Settings has its page open in the browser, the island
 * gathers into the notch so it covers none of that page, a moment after the row said "Finish in your
 * browser". The pill says "Signing in" ("Paste code" while Claude Code waits for the code its page
 * shows). The pointer only passing over the notch (the browser's tabs are right under it) brings nothing
 * back; a click brings back the step or section it was on, to paste the code or cancel. It comes back by
 * itself when the sign-in worked or asks something here. One that failed, was cancelled or timed out
 * (the runner's 15 minutes; ASIDE_MAX_MS should the runner say nothing; the runner gone) doesn't spring
 * open over whatever the person is doing: the pill says "Not signed in" until they look.
 * Only in the shell with the dock on: in a browser tab the sign-in page is another tab, and with the dock
 * off the window is there for Settings alone and would close once Settings is put away (D0088).
 */
let asideWait = 0;

function stepAside(login) {
  if (!login?.id || typeof window.cleatDock?.setState !== "function") return;
  const move = asideMove(login);
  if (aside?.login.id === login.id) {
    aside.login = login;
    if (move === "done" || move === "ask") comeBack(true);
    else if (move === "ended") endAside();
    else renderPill();
    return;
  }
  if (move !== "browser" || asideFor.has(login.id) || (state !== "first" && state !== "settings") || shellKeys?.dock === false) return;
  asideFor.add(login.id);
  if (asideFor.size > 20) asideFor.delete(asideFor.values().next().value);
  const from = state;
  clearTimeout(asideWait);
  asideWait = setTimeout(() => {
    // Meanwhile it asked something, ended, or the person went elsewhere: it stays.
    if (state !== from || asideMove(latestLogin.get(login.id) ?? login) !== "browser") return;
    aside = { from, login: latestLogin.get(login.id) ?? login, ended: false };
    clearTimeout(asideTimer);
    asideTimer = setTimeout(endAside, ASIDE_MAX_MS);
    // Under the pointer (it just pressed the row's button), the notch stays closed until the pointer has left.
    dismissed = inside;
    inside = false;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    go("idle");
    renderPill();
  }, ASIDE_DELAY_MS);
}

/** The newest state of each sign-in seen, for the moment the island steps aside. */
const latestLogin = new Map();
function noteLogin(login) {
  if (!login?.id) return;
  const seen = latestLogin.get(login.id);
  if (seen && seen.version >= login.version) return;
  latestLogin.set(login.id, login);
  if (latestLogin.size > 20) latestLogin.delete(latestLogin.keys().next().value);
}

/** It ended without working: the pill says so, and waits for the person. */
function endAside() {
  if (!aside) return;
  clearTimeout(asideTimer);
  aside.ended = true;
  renderPill();
}

/**
 * Back from aside, on the step or section it was on. `auto`: the sign-in worked or asks something.
 * Then it comes back only from the pill or a peek: a dock or chat the person opened meanwhile is theirs.
 */
function comeBack(auto) {
  const from = aside?.from ?? null;
  aside = null;
  clearTimeout(asideTimer);
  renderPill();
  if (!from || (auto && state !== "idle" && state !== "peek")) return;
  if (from === "first") {
    if (first.due) showFirst();
  } else showSettings();
  // Brought back by the person: the keyboard goes where the sign-in waits for them (Claude Code's code box, a question).
  if (auto) return;
  const layer = from === "first" ? els.first : els.settings;
  const field = [...layer.querySelectorAll(".inline-code, .inline-answer, .inline-choices button")].find((el) => el.offsetParent !== null);
  field?.focus({ preventScroll: true });
}

// ---------- the chat: the island grown large (D0042) ----------

/** What the chat's page lets the dock ask of it (chat.js, window.cleatEmbed), or null until it has loaded. */
function embed() {
  try {
    return els.chatFrame.contentWindow?.cleatEmbed ?? null;
  } catch {
    return null;
  }
}
/** The session to show once the chat's page is there: asked for before it had loaded ("" for its own pick). */
let chatWanted = null;
/** The session the chat was closed on, and when: it comes back to it for a minute (preselect). */
let chatLeft = null;

/**
 * Grows the island into the chat, on a session: the one given, else the one the small dock is
 * on (open), the one peeking, or the chat's own pick (calm water when nothing is going on, D0100). The chat's page is already laid out in it; it
 * comes into sight as the shape grows, and the keyboard goes to its reply box.
 */
function goChat(id = null) {
  clearTimeout(openTimer);
  stayOpen();
  clearTimeout(peekTimer);
  const pick = id ?? (state === "open" ? at() : preselect(listed(), peeking?.sessionId ?? null, lastPeeked, chatLeft));
  peeking = null;
  queue = [];
  lastPeeked = null;
  chatLeft = null;
  steppedDown = false;
  drawSheet.pause();
  menu.close();
  sheet.close(false);
  if (pick) saveSession(storage(), pick);
  if (state !== "chat") go("chat");
  // The frame first, so the keyboard is in the chat even while its reply box is off (a turn running).
  els.chatFrame.focus({ preventScroll: true });
  const chat = embed();
  if (chat) chat.show(pick);
  else chatWanted = pick ?? "";
}

/** Back down from the chat to the small dock (Esc, its button, the notch's band), on the session the chat shows. */
function stepDown() {
  if (state !== "chat") return;
  const chat = embed();
  const id = chat?.selected?.() ?? selected;
  chat?.hide();
  // Wherever the pointer is, it is on the open dock only once it moves there (point).
  inside = false;
  open(typeof id === "string" ? id : null);
  steppedDown = true;
}

/** The person keeps the chat open when they click elsewhere (Settings, General; D0110). Esc, its button, its hotkey and the pop-up still put it away. */
const chatStays = () => shellKeys?.chatStaysOpen === true;

/** The window lost the keyboard to another app (not to the chat's own frame): the chat is put away, as a press beside it would. */
function focusGoneSoon() {
  setTimeout(() => {
    if (state === "chat" && !chatStays() && !document.hasFocus()) close();
  }, 60);
}

els.chatFrame.addEventListener("load", () => {
  const win = els.chatFrame.contentWindow;
  win?.addEventListener("blur", focusGoneSoon);
  if (state === "chat" && chatWanted !== null) embed()?.show(chatWanted || null);
  chatWanted = null;
});

// The chat's page asks to step back down (its Esc, its button). Only its own frame, on this origin.
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== els.chatFrame.contentWindow) return;
  if (e.data?.cleatEmbed === "down") stepDown();
  // The chat's gear: Settings, out of the same island (D0088).
  else if (e.data?.cleatEmbed === "settings") showSettings();
});

// One click from the notch to the chat (dock-state.js, clickAction): the pill, the peek, the notch's
// band over the open dock or its head; the band over the chat steps it back down.
window.addEventListener("click", (e) => {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !over(e.clientX, e.clientY)) return;
  const target = e.target instanceof Element ? e.target : null;
  const control = target?.closest("button, a, input, select, textarea, label, summary, .menu, [contenteditable]") != null;
  const head = target?.closest(".panel-head, .session-head") != null;
  const action = clickAction(state, { y: e.clientY - els.island.getBoundingClientRect().top, head, control }, NOTCH);
  // Aside for a sign-in (D0090): the click brings it back, unless the pill says a session needs the person.
  if (action === "chat" && aside && pillAside) comeBack(false);
  else if (action === "chat" && first.due) showFirst();
  else if (action === "chat") goChat(state === "peek" ? peeking?.sessionId ?? null : null);
  else if (action === "down") stepDown();
});
els.expand.addEventListener("click", () => goChat());
els.collapse.addEventListener("click", stepDown);

// The shell asks for the chat (its tray's Open chat, a link to the chat view anywhere): the island grows into it.
try {
  window.cleatDock?.onChat?.((id) => goChat(typeof id === "string" && id ? id : null));
} catch {
  // A bridge without it: the chat is grown into from the page only.
}

// The chat's own hotkey (D0046): it grows the island into the chat from wherever the dock is, and
// pressed again while the chat is shown, puts it away. The shell gives the dock the keyboard when it
// hears "chat", as for a click.
try {
  window.cleatDock?.onChatKey?.(() => {
    if (state === "chat") close();
    else goChat(null);
  });
} catch {
  // An older bridge: the hotkey opens the chat through onChat.
}

// The pop-up is opening (the hotkey, New task): an open dock or chat goes back to the pill, so the
// island does not cover the pop-up. The pointer may still be on it, or it was opened by a key: either
// would hold it open (holds), so it is put away here rather than left to the blur.
try {
  window.cleatDock?.onAway?.(() => {
    clearTimeout(openTimer);
    backToFirst = false;
    if (state === "first") first.away();
    else if (state === "settings") hideSettings();
    else close();
  });
} catch {
  // An older bridge: the dock closes as it did, when the pointer leaves it.
}

// The page is loaded and the shell lets it open into the first run, when that is due (D0085).
try {
  window.cleatDock?.onFirstRun?.(() => void first.start());
} catch {
  // An older bridge: its shell still has the welcome window.
}

// A plugin's hotkey (D0057): the shell hands the dock the plugin's id.
try {
  window.cleatDock?.onPlugin?.((id) => typeof id === "string" && pluginKey(id));
} catch {
  // An older bridge: the plugins' tabs are opened from the page only.
}

// ---------- the connection ----------

let attempt = 0;
/** About as many rows as the open dock shows at once. */
const FIRST_ROWS = 12;

/** The runner's build id from the first hello; another one later means new pages: reload (D0054). */
let build = null;

function onMessage(message) {
  if (message) first.onMessage(message);
  if (message) settings.onMessage(message);
  if (message?.type === "update" && message.update) newVersion.set(message.update);
  // After the first run and Settings have drawn it (and opened its page in the browser).
  if (message?.type === "login") {
    noteLogin(message.login);
    stepAside(message.login);
  }
  switch (message?.type) {
    case "hello": {
      // New pages, the chat's in the island with them: once nobody is typing in either.
      if (pagesChanged(build, message.build) && kept.reload(() => embed()?.quiet?.() ?? true)) return;
      build ??= message.build ?? null;
      attempt = 0;
      offline = false;
      sessions.clear();
      for (const session of message.sessions ?? []) sessions.set(session.id, session);
      if (replyError === UNREACHABLE) replyError = "";
      box.connected(sessions.values());
      // What was kept may have missed events: asked for again, and the first rows before the dock opens.
      known.reset();
      known.want([...shown().filter(isLive), ...dockOrder(visible(sessions.values())).slice(0, FIRST_ROWS)]);
      renderPill(true);
      checkPeek();
      void newVersion.load();
      // A runner that restarted may have other plugins.
      void loadPlugins();
      if (selected && !sessions.has(selected)) select(null);
      if (state !== "open") break;
      // Connected again: fetch what was missed while away; with its session gone, back to the list.
      if (view === "session" && selected) void catchUp();
      else if (view === "session") showList(null);
      render();
      break;
    }
    case "session": {
      const session = message.session;
      if (!session?.id) break;
      const started = justStarted(session, sessions.has(session.id), Date.now());
      const putAway = session.archived === true && sessions.get(session.id)?.archived !== true;
      sessions.set(session.id, session);
      // Its queue moves on even while the dock is closed.
      box.update(session);
      renderPill();
      checkPeek();
      if (started) showStarted(session);
      if (state !== "open") break;
      // Archived, here or in the chat: its sheet is done with too.
      if (putAway && view === "session" && session.id === selected) showList(null);
      known.want([session]);
      renderSoon();
      break;
    }
    case "removed": {
      const id = message.sessionId;
      if (!sessions.delete(id)) break;
      streamed.delete(id);
      typed.delete(id);
      box.forget(id);
      known.drop(id);
      renderPill();
      checkPeek();
      if (id !== selected) renderSoon();
      else {
        select(null);
        if (state === "open" && view === "session") showList(null);
      }
      break;
    }
    case "event": {
      const event = message.event;
      if (!event) break;
      // The complete text (or the turn's end) replaces what was streamed.
      if (event.kind === "assistant_text" || event.kind === "result" || event.kind === "error" || event.kind === "stopped") streamed.delete(message.sessionId);
      known.event(message.sessionId, event);
      // Stopped from another page, or moved to the terminal (D0113): what was queued here waits for the person too.
      if (event.kind === "stopped") box.pause(message.sessionId, "stopped");
      // Replies the turn never took up come back to the box, as Esc gives them back in Claude Code (D0117).
      if ((event.kind === "stopped" || event.kind === "error") && event.unsent?.length) giveBack(message.sessionId, event.unsent.join("\n\n"));
      // Out of sight, the sheet isn't drawn: showing it fetches what was missed.
      if (state !== "open" || view !== "session" || message.sessionId !== selected) break;
      if (loading || event.seq > lastSeq + 1) {
        // Still loading, or one was missed: take it from the stored events, in order.
        void catchUp();
      } else {
        drawSheet.add([event]);
        lastSeq = Math.max(lastSeq, event.seq);
        renderSoon();
      }
      break;
    }
    case "delta":
      if (typeof message.text !== "string") break;
      streamed.set(message.sessionId, (streamed.get(message.sessionId) ?? "") + message.text);
      if (state === "open" && view === "session" && message.sessionId === selected) renderSoon();
      break;
    case "notification":
      onNotification(message.notification);
      break;
    case "plugins":
      deck.setPlugins(message.plugins);
      break;
    case "plugin_view":
      deck.onView(message.plugin, message.view);
      break;
    case "settings":
      shellKeys = message.settings?.shell ?? null;
      sides = message.settings?.notchSides ?? null;
      renderTips();
      if (sheet.isOpen) sheet.open();
      break;
  }
}

/** The settings, once: the person's global hotkeys, for the tooltips and the guide, and the notch's sides. Later changes come on the socket. */
async function loadKeys() {
  try {
    const res = await fetch("/api/settings");
    if (!res.ok) return;
    const settings = await res.json();
    shellKeys = settings?.shell ?? null;
    sides = settings?.notchSides ?? null;
    renderTips();
  } catch {
    // The defaults stay; the socket's next settings message has them.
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
    // Quietly: the pill keeps saying what it last knew, and only the open dock says so.
    streamed.clear();
    offline = true;
    renderNote();
    renderSoon();
    settings.offline();
    first.offline();
    // The runner went away with the sign-in: nothing will say it ended (D0090).
    endAside();
    setTimeout(connect, backoffMs(attempt));
    attempt += 1;
  });
}

// The contract's sizes (docs/protocol.md, "Dock"). The island's box is the window; each state's
// content has its own size and never changes with the island's shape.
els.island.style.width = `${WINDOW.width}px`;
els.island.style.height = `${WINDOW.height}px`;
// Out of a notch (dock.css, [data-notch]): the pill spans the notch and its wings, and the peek's
// line and the panel's content start below the notch's band.
if (NOTCH) {
  els.island.dataset.notch = "";
  els.island.style.setProperty("--notch-w", `${NOTCH.width}px`);
  els.island.style.setProperty("--notch-h", `${NOTCH.height}px`);
} else els.pill.style.maxWidth = `${SIZES.idle.width}px`;
els.peek.style.width = `${SIZES.peek.width}px`;
els.peek.style.height = `${DOCK_SIZES.peek.height}px`;
els.panel.style.width = `${SIZES.open.width}px`;
els.panel.style.maxHeight = `${SIZES.open.height}px`;
els.chat.style.width = `${SIZES.chat.width}px`;
els.chat.style.height = `${SIZES.chat.height}px`;
renderPill();
renderTips();
go("idle");
connect();
void loadKeys();
// The two pages that stand alone in a browser (no shell): the island hangs from a page of its own (dock.css).
if (!BROWSER) {
  document.documentElement.style.setProperty("--room-w", `${ROOM.width}px`);
  document.documentElement.style.setProperty("--room-h", `${ROOM.height}px`);
}
document.documentElement.toggleAttribute("data-browser", BROWSER && location.pathname !== "/dock");
// In a browser: the address cleat setup gives where there is no shell (D0085).
if (location.pathname === "/welcome") void first.start(true);
// Settings in a browser: the address of Settings where there is no shell (D0088).
if (location.pathname === "/settings") showSettings();
// The chat's page, loaded once and kept (D0042): soon after the dock's own, so it does not hold up the pill.
setTimeout(() => {
  els.chatFrame.src = "/?embed=dock";
}, 300);
