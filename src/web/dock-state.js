// Pure logic for the dock: no DOM, no network, so it is unit tested with bun (test/web/dock.test.ts).
// dock.js draws what these return. The contract with the shell is docs/protocol.md, "Dock".
import { byActivity } from "./chat-format.js";
import { commandDigit, commandK, MAC } from "./keys.js";
import { askText, seaWord, STATES } from "./states.js";

/**
 * The most the island covers in each state, hanging from the top centre of the window: the same
 * numbers as the shell's DOCK_SIZES. The shell takes the mouse only inside this rectangle, so the
 * island is never drawn outside it. Idle is as narrow as its text, open as short as its content.
 * Chat is the chat view, the notch grown large (D0042): this size when the shell tells none
 * (`?chat=WxH`, parseChat). First is the first run (D0085): the most a step of it takes. Settings is
 * the island grown into a panel (D0088): the most it takes, never more than the window (settingsMost).
 */
export const DOCK_SIZES = {
  idle: { width: 164, height: 22 },
  peek: { width: 460, height: 48 },
  open: { width: 460, height: 480 },
  chat: { width: 960, height: 680 },
  first: { width: 460, height: 480 },
  settings: { width: 580, height: 640 },
};

/** The shell's window for a chat size: as large as the largest state, for the dock's whole life. The same as the shell's dockWindow. */
export function dockWindow(chat = DOCK_SIZES.chat) {
  return { width: Math.max(DOCK_SIZES.open.width, chat.width), height: Math.max(DOCK_SIZES.open.height, chat.height) };
}
/** The window for the chat's default size: the same numbers as the shell's DOCK_WINDOW. */
export const DOCK_WINDOW = dockWindow();

/** The most Settings covers for a chat size (D0088): inside the window, which fits the screen. The same as the shell's settingsMost. */
export function settingsMost(chat = DOCK_SIZES.chat) {
  const win = dockWindow(chat);
  return { width: Math.min(DOCK_SIZES.settings.width, win.width), height: Math.min(DOCK_SIZES.settings.height, win.height) };
}

/**
 * The chat's size the shell worked out for its display, from the page's query (`?chat=912x726`, in
 * CSS pixels), or null: none, or one smaller than the open dock or larger than any screen.
 */
export function parseChat(search) {
  const m = /^(\d{3,4})x(\d{3,4})$/.exec(new URLSearchParams(search).get("chat") ?? "");
  if (!m) return null;
  const chat = { width: Number(m[1]), height: Number(m[2]) };
  const fits = (v, least) => v >= least && v <= 4000;
  return fits(chat.width, DOCK_SIZES.open.width) && fits(chat.height, DOCK_SIZES.open.height) ? chat : null;
}

/**
 * Beside a Mac's notch, a wing on each side shows the idle pill's mark (left) and words (right): the
 * notch hides what is drawn under it. As wide as the longest sea word, "Sounding the depths…"
 * (D0093). The same number as the shell's NOTCH_WING.
 */
export const NOTCH_WING = 134;

/**
 * The notch the shell measured, from the page's query (`?notch=179x32`, in CSS pixels), or null: no
 * notch, or a value that is not a sensible one.
 */
export function parseNotch(search) {
  const m = /^(\d{2,3})x(\d{2})$/.exec(new URLSearchParams(search).get("notch") ?? "");
  if (!m) return null;
  const notch = { width: Number(m[1]), height: Number(m[2]) };
  return notch.width >= 40 && notch.width <= 400 && notch.height >= 16 && notch.height <= 64 ? notch : null;
}

/**
 * The most the island covers in each state, with a notch or without one. With one, it hangs from the
 * notch: idle is the notch and its wings at the notch's height, peek the peek's line below the
 * notch's band, open as before. The same as the shell's dockSizes.
 */
export function dockSizes(notch, chat = DOCK_SIZES.chat) {
  if (!notch) return { ...DOCK_SIZES, chat, settings: settingsMost(chat) };
  const idle = { width: notch.width + 2 * NOTCH_WING, height: notch.height };
  return {
    idle,
    peek: { width: Math.max(DOCK_SIZES.peek.width, idle.width), height: notch.height + DOCK_SIZES.peek.height },
    open: DOCK_SIZES.open,
    chat,
    first: DOCK_SIZES.first,
    settings: settingsMost(chat),
  };
}

/** How wide the island is for each step of the first run (D0085); as tall as the step's content. */
export const FIRST_WIDTHS = { signin: 440, workspaces: 440, plugins: 440, task: 440, done: 380 };

/**
 * Settings' sections in the island (D0088), in the order of their pills: each key, its pill's word, and
 * how wide the island is for it: the same for all, so that a pill doesn't move the others (as tall as
 * its content, up to settingsMost). The first is the one it opens on the first time.
 */
export const SETTINGS_SECTIONS = [
  { key: "accounts", name: "Accounts", width: DOCK_SIZES.settings.width },
  { key: "general", name: "General", width: DOCK_SIZES.settings.width },
  { key: "agents", name: "Agents", width: DOCK_SIZES.settings.width },
  { key: "workspaces", name: "Workspaces", width: DOCK_SIZES.settings.width },
  { key: "keys", name: "Keys", width: DOCK_SIZES.settings.width },
  { key: "plugins", name: "Plugins", width: DOCK_SIZES.settings.width },
  { key: "notch", name: "Notch", width: DOCK_SIZES.settings.width },
  { key: "about", name: "About", width: DOCK_SIZES.settings.width },
];

/** The section Settings opens on: the one asked for when it is one, else the one shown last, else Accounts. */
export function settingsSection(asked, last = null) {
  const known = (key) => SETTINGS_SECTIONS.some((s) => s.key === key);
  return known(asked) ? asked : known(last) ? last : SETTINGS_SECTIONS[0].key;
}

/** The pill with nothing going on is shorter still: a sliver, where there is no notch to be. */
export const QUIET_HEIGHT = 16;

/** How long a peek shows, unless it waits for an approval. */
export const PEEK_MS = 5000;
/** How long the pointer rests on the island before it opens: a pointer that brushes past the top edge opens nothing. */
export const OPEN_MS = 80;
/** How long after the pointer left the open dock closes. */
export const CLOSE_MS = 400;
/** The most peeks that wait their turn: older ones are dropped. */
export const PEEK_MAX = 5;
/** How many of a session's newest events its sheet asks for first: the newest turn and some before it. The chat has them all. */
export const SHEET_EVENTS = 120;
/** A sheet the dock closed on is what it opens on again this long after: the pointer slipped off it, or the person looked something up. */
export const RETURN_MS = 60_000;
/** An approval takes no press until its buttons have stood still in view for this long (dock-press.js): a click meant for what was there before must not allow it. */
export const ASK_GUARD_MS = 600;

const KINDS = ["finished", "needs_approval", "error"];

/**
 * The island's rectangle in a state, inside the window: the same as the shell's islandRect. With a
 * notch, idle's is the notch and its wings while they show (`wings`: something going on, D0064),
 * else the notch alone: nothing is drawn beside it, and the menu bar there takes its clicks. The
 * wings are as wide as their words (`told`: the size drawn, as setState's third argument says it).
 */
export function islandRect(state, notch = null, chat = DOCK_SIZES.chat, wings = false, told = null) {
  const { width, height } = state === "idle" && notch ? (wings ? (told ?? dockSizes(notch, chat).idle) : notch) : dockSizes(notch, chat)[state];
  return { x: (dockWindow(chat).width - width) / 2, y: 0, width, height };
}

/**
 * The size the island is drawn at: never more than the state's rectangle. Idle is as wide as the
 * pill's content (`measured.pill`, in pixels; with a notch, the notch and both wings) and at least as wide as it is tall, and shorter with nothing going on
 * (`measured.quiet`); open is as tall
 * as the panel's content (`measured.panel`); the first run has its step's size (`measured.first`),
 * Settings its section's (`measured.settings`); peek and chat are exactly their rectangles.
 */
export function islandSize(state, measured, notch = null, chat = DOCK_SIZES.chat) {
  const sizes = dockSizes(notch, chat);
  const most = sizes[state];
  const fit = (value, least, limit) => Math.min(limit, Math.max(least, Math.ceil(Number.isFinite(value) ? value : 0)));
  // With a notch, idle is the notch itself when nothing goes on (black on black: nothing shows), else the notch and its wings.
  if (state === "idle" && notch) return { width: measured?.quiet ? notch.width : fit(measured?.pill, notch.width, most.width), height: notch.height };
  if (state === "idle") {
    const height = measured?.quiet ? Math.min(QUIET_HEIGHT, most.height) : most.height;
    return { width: fit(measured?.pill, height, most.width), height };
  }
  if (state === "first") return { width: fit(measured?.first?.width, sizes.idle.height, most.width), height: fit(measured?.first?.height, sizes.idle.height, most.height) };
  if (state === "settings") return { width: fit(measured?.settings?.width, sizes.idle.height, most.width), height: fit(measured?.settings?.height, sizes.idle.height, most.height) };
  if (state === "open") return { width: most.width, height: fit(measured?.panel, sizes.peek.height, most.height) };
  return { ...most };
}

/**
 * Whether the idle pill shows its wings beside a notch (D0064): with something going on. The shell
 * is told (setState's second argument), and takes the mouse on them then.
 */
export function showsWings(state, notch, quiet) {
  return Boolean(notch) && state === "idle" && !quiet;
}

/**
 * Whether a point is on the island: `x` from the island's middle, `y` from the top edge. On what
 * is drawn (`drawn`), and, closed, anywhere in the state's rectangle, which is where the shell
 * takes the mouse: the dot of a quiet pill is small, its rectangle is the handle.
 */
export function onIsland(state, drawn, x, y, notch = null, chat = DOCK_SIZES.chat) {
  const inside = (size) => y >= 0 && y < size.height && Math.abs(x) <= size.width / 2;
  // Idle under a notch: the notch, and its wings while they are drawn (D0064), as the shell takes the mouse there only.
  if (state === "idle" && notch) return inside(notch) || inside(drawn);
  return inside(drawn) || (state !== "open" && state !== "first" && state !== "settings" && inside(dockSizes(notch, chat)[state]));
}

/** A point outside the island older than this (ms) doesn't say where the pointer came from. */
export const ENTRY_FRESH_MS = 1000;

/**
 * The side the pointer entered the closed island from (D0060): "left", "right" or "below". `from` is
 * the last point outside and `to` the first one on it, both as onIsland takes them, and `size` the
 * state's rectangle. It is the edge the line between them crosses: a fast pointer's first point may
 * be well inside, near another edge. With no point outside (Linux tells the page of none), the edge
 * nearest to `to`.
 */
export function entrySide(from, to, size) {
  const half = size.width / 2;
  if (from) {
    // How far along the line each edge it starts beyond is crossed: the last one is where it enters.
    const crossed = [];
    if (from.x < -half) crossed.push(["left", (-half - from.x) / (to.x - from.x)]);
    if (from.x > half) crossed.push(["right", (from.x - half) / (from.x - to.x)]);
    if (from.y >= size.height) crossed.push(["below", (from.y - size.height) / (from.y - to.y)]);
    if (crossed.length) return crossed.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  }
  const near = [["below", size.height - to.y], ["left", to.x + half], ["right", half - to.x]];
  return near.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
}

/**
 * The tab the dock opens on from a side (D0060): the one the settings give it, while it is there
 * (`has`); else the sessions (null). A session that peeks is what the person opens it for.
 */
export function sideTab(sides, side, { peeking = false, has }) {
  const id = peeking ? null : sides?.[side];
  return typeof id === "string" && id !== "sessions" && has(id) ? id : null;
}

/**
 * What a click on the island does (D0042): "chat" grows it into the chat, "down" steps the chat back
 * down to the open dock, null leaves it to what was clicked. One click from the notch: on the pill or
 * the peek; on the open dock, on the notch's band above its head or on the head itself, but not on
 * one of the head's controls (`control`); on the chat, the notch's band steps it back down, again not from a control. `y` is
 * from the island's top edge; the first run is left to its own buttons; `head`: the click was on the open dock's head.
 */
export function clickAction(state, { y, head = false, control = false }, notch = null) {
  const band = notch !== null && y >= 0 && y < notch.height;
  if (state === "idle" || state === "peek") return "chat";
  if (state === "open") return !control && (band || head) ? "chat" : null;
  // The button that grew it is in the band too: its own click is not a step back.
  if (state === "chat") return band && !control ? "down" : null;
  return null;
}

/** Around the pill's words: from the notch to them and from them to the pill's end (dock.css, .pill: --space-3 twice). */
const WORDS_PAD = 24;

/** How wide each wing is for words of a width, in pixels: both alike, so the island stays centred on the notch (D0093). */
export function wingFor(words) {
  return Math.min(NOTCH_WING, Math.ceil(words) + WORDS_PAD);
}

/** The widest words the pill takes whole: in a wing, or beside its mark where there is no notch. */
export function pillRoom(notch) {
  // The mark and the gap after it (--dot and --space-2).
  return notch ? NOTCH_WING - WORDS_PAD : DOCK_SIZES.idle.width - WORDS_PAD - 15;
}

/** Whether a session that didn't finish is still news: it ended after the person last looked. */
export function failedUnseen(session, seen) {
  if (session?.status !== "error") return false;
  const at = seen?.seq?.[session.id];
  if (typeof at === "number") return session.lastSeq > at;
  return session.source !== "terminal" && session.updatedAt > (seen?.since ?? "");
}

/**
 * What the idle pill says for a set of sessions: { tone, mark, text, label }. `tone` is "needs",
 * "running", "failed" or "none" (nothing is drawn: the notch itself). What waits for the person wins
 * over what runs, and that over the newest one that didn't finish, which is said until they have looked.
 * `text` is the question itself when it fits (`fits(text)`, measured by the page), or one sea word; `label` is what a screen reader
 * hears, the number at work with it. `glance(id)` gives a session's glance (glances.js), `seen` is readSeen's.
 */
export function pillOf(sessions, { glance = () => null, seen = null, fits = () => true } = {}) {
  const all = [...sessions];
  const waiting = byActivity(all.filter((s) => s.status === "waiting_approval"));
  if (waiting.length > 1) return { tone: "needs", mark: "ask", text: `${waiting.length} need you`, label: `${waiting.length} sessions need you` };
  if (waiting.length) {
    const ask = glance(waiting[0].id)?.asks[0];
    const question = ask ? askText(ask.toolName, ask.input, { cwd: waiting[0].cwd }).question : "";
    return { tone: "needs", mark: "ask", text: question && fits(question) ? question : STATES.needs.name, label: question ? `${STATES.needs.name}: ${question}` : STATES.needs.name };
  }
  const running = dockOrder(byActivity(all.filter((s) => s.status === "running")));
  if (running.length) {
    const text = seaWord(running[0], glance(running[0].id));
    return { tone: "running", mark: "run", text, label: `${running.length} running: ${text}` };
  }
  const newest = byActivity(all.filter((s) => s.status === "idle" || s.status === "error"))[0];
  if (failedUnseen(newest, seen)) return { tone: "failed", mark: "fail", text: STATES.failed.name, label: `${STATES.failed.name}: ${newest.title || "Untitled"}` };
  return { tone: "none", mark: "none", text: "", label: "Cleat" };
}

// ---------- a sign-in in the browser: the island steps aside (D0090) ----------

/** How long the row's "Finish in your browser" shows before the island steps aside: long enough to be read. */
export const ASIDE_DELAY_MS = 700;
/** The longest the island stays aside for one sign-in: a minute past the runner's own 15 (logins.ts). */
export const ASIDE_MAX_MS = 16 * 60_000;

/**
 * What a sign-in's new state (a LoginState) means for an island that steps aside while the person is
 * in the browser: "browser" while its page is open there (running, with a link, asking nothing here);
 * "ask" when it asks something here; "done" when it worked; "ended" when it failed or was cancelled
 * (the runner's time-out too); null while it is only starting.
 */
export function asideMove(login) {
  if (!login || typeof login !== "object") return null;
  if (login.status === "done") return "done";
  if (login.status !== "running") return "ended";
  if (login.question) return "ask";
  return typeof login.url === "string" && login.url ? "browser" : null;
}

/**
 * What the idle pill says while the island is aside for a sign-in: "Paste code" while the sign-in waits
 * for the code its page shows (Claude Code's is pasted in the island), with the ring of what needs the person, else "Signing in"; once it ended
 * without working (`ended`), "Not signed in" with the mark of what didn't finish, until the person looks.
 */
export function asidePill(login, ended = false) {
  const text = ended ? "Not signed in" : login?.code === true ? "Paste code" : "Signing in";
  const [tone, mark] = ended ? ["failed", "fail"] : login?.code === true ? ["needs", "ask"] : ["running", "run"];
  return { tone, mark, text, label: text };
}

/** A notification from the WebSocket, or null when it isn't one the dock can show. */
export function asPeek(notification) {
  if (typeof notification !== "object" || notification === null) return null;
  const { kind, sessionId, title, body } = notification;
  if (!KINDS.includes(kind) || typeof sessionId !== "string" || !sessionId) return null;
  return { kind, sessionId, title: typeof title === "string" && title ? title : "Untitled", body: typeof body === "string" ? body : "" };
}

/**
 * The queue with one more peek, newest last. A session's newer peek replaces its older one that
 * still waits (finished after needs approval: only the end is worth showing), and only the newest
 * `max` wait.
 */
export function enqueue(queue, peek, max = PEEK_MAX) {
  const next = [...queue.filter((p) => p.sessionId !== peek.sessionId), peek];
  return next.slice(Math.max(0, next.length - max));
}

/** A peek for an approval is worth showing only while its session still waits for one. */
function stale(peek, sessions) {
  if (peek.kind !== "needs_approval") return false;
  return [...sessions].find((s) => s.id === peek.sessionId)?.status !== "waiting_approval";
}

/** The next peek to show and what stays queued: { peek, queue }. `peek` is null when nothing waits. */
export function nextPeek(queue, sessions) {
  const all = [...sessions];
  const rest = [...queue];
  while (rest.length) {
    const peek = rest.shift();
    if (!stale(peek, all)) return { peek, queue: rest };
  }
  return { peek: null, queue: rest };
}

/** How recent a session's start must be for the dock to take it as one the person just started. */
export const STARTED_MS = 30_000;

/**
 * True for a session the person just started from this app (the pop-up, the snip, New task): one the
 * dock had not seen (`known` false), not imported from a terminal, created in the last STARTED_MS.
 * A session that is only new to the dock (a reconnect, an old one coming back) is not.
 */
export function justStarted(session, known, now) {
  if (known || !session || session.source === "terminal") return false;
  const at = Date.parse(session.createdAt ?? "");
  return Number.isFinite(at) && now - at >= -STARTED_MS && now - at <= STARTED_MS;
}

/**
 * Whether the peek on show is over: after five seconds, except one for an approval, which stays
 * until its session no longer waits (answered here, in the chat view, or its turn ended).
 */
export function peekOver(peek, sessions, shownMs) {
  if (peek.kind === "needs_approval") return stale(peek, sessions);
  return shownMs >= PEEK_MS;
}

/**
 * A peek's one line: { mark, strong, rest }. One that waits for the person asks its question, then says
 * whose it is; a result is its session's title, then what came of it ("Didn’t finish: no display" when
 * nothing did). `ask` is the open approval when the page knows it, for the question in full words.
 */
export function peekWords(peek, ask = null, cwd = "") {
  if (peek.kind === "needs_approval") return { mark: "ask", strong: ask ? askText(ask.toolName, ask.input, { cwd }).question : peek.body || STATES.needs.name, rest: peek.title };
  return { mark: peek.kind === "error" ? "fail" : "done", strong: peek.title, rest: peek.body };
}

/**
 * Whether the open dock may close now. It stays open while the pointer is on it or held down
 * (a selection dragged out of it), and while the reply box has the focus or text in it. A focus
 * the dock gave the box itself, on opening, is not the person's, and text counts only while the
 * dock has the keyboard: dock.js does not count either.
 */
export function mayClose({ pointerInside, pointerDown, replyFocused, replyText }) {
  return !pointerInside && !pointerDown && !replyFocused && !(replyText ?? "").trim();
}

/**
 * The session the chat grows on when nothing names one: the one peeking now; else the one that peeked
 * last, since the dock was last open; else the one it was last left on (`remembered`), while it is
 * listed; else the newest that waits for approval; else the newest.
 */
export function preselect(sessions, peeking, lastPeeked, remembered = null) {
  const ordered = byActivity(sessions);
  const has = (id) => typeof id === "string" && ordered.some((s) => s.id === id);
  if (has(peeking)) return peeking;
  if (has(lastPeeked)) return lastPeeked;
  if (has(remembered)) return remembered;
  const waiting = ordered.find((s) => s.status === "waiting_approval");
  if (waiting) return waiting.id;
  return ordered[0]?.id ?? null;
}

/**
 * What the dock opens on (D0093): { view: "list" | "session", id }. `id` is the sheet's session, or the
 * list's active row, the one Enter opens and typing answers (null: the first). Whatever needs the
 * person is the fewest steps away:
 * - opened on a peek (`peeking`): a result or a failure is its sheet; a question is the list when it is
 *   the only one waiting, as it can be answered there, else the sheet that asks
 * - something waits: the list, where it is first
 * - the sheet it was closed on (`left`: { id, at, draft }) within RETURN_MS, or with words typed in it,
 *   unless another session has had news since (`lastPeeked`)
 * - else the list, on the one that had news last
 * `sessions` is in the dock's order.
 */
export function opening(sessions, { peeking = null, lastPeeked = null, left = null, now = Date.now() } = {}) {
  const has = (id) => typeof id === "string" && sessions.some((s) => s.id === id);
  const waiting = sessions.filter((s) => s.status === "waiting_approval");
  if (peeking && has(peeking.sessionId)) {
    const inList = peeking.kind === "needs_approval" && waiting.length === 1;
    return { view: inList ? "list" : "session", id: peeking.sessionId };
  }
  if (waiting.length) return { view: "list", id: waiting[0].id };
  const news = has(lastPeeked) ? lastPeeked : null;
  if (left && has(left.id) && (!news || news === left.id) && (left.draft || now - left.at < RETURN_MS)) return { view: "session", id: left.id };
  return { view: "list", id: news };
}

/** Where the open dock keeps the session it was last left on (localStorage), to open on it again. */
export const SESSION_KEY = "cleat.dock.session";

/** The session the dock was last left on, from `storage` (localStorage); null when there is none or it can't be read. */
export function savedSession(storage) {
  try {
    const value = storage?.getItem(SESSION_KEY);
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

/** Remembers the session shown, for the next opening. Nothing to remember (null) forgets it. */
export function saveSession(storage, id) {
  try {
    if (id) storage?.setItem(SESSION_KEY, id);
    else storage?.removeItem(SESSION_KEY);
  } catch {
    // Not remembered: the dock opens on its usual pick.
  }
}

/**
 * What a key does in the open dock, or null (D0040). ⌘K (Ctrl+K off a Mac) opens or closes the
 * list's find ({ find: true }); ⌘1..9 opens the session in that row of the list ({ nth: 1..9 });
 * Ctrl+Tab and Ctrl+Shift+Tab, and Alt+Down and Alt+Up, the next or the one before ({ step }).
 * Never Alt with a digit: on a Finnish or German Mac, Option+2 is @.
 */
export function dockKey(event, mac = MAC) {
  if (!event || event.isComposing) return null;
  if (commandK(event, mac)) return { find: true };
  const nth = commandDigit(event, mac);
  if (nth !== null) return { nth };
  if (event.key === "Tab" && event.ctrlKey && !event.altKey && !event.metaKey) return { step: event.shiftKey ? -1 : 1 };
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.key === "ArrowUp") return { step: -1 };
  if (event.key === "ArrowDown") return { step: 1 };
  return null;
}

/** A session at work: running a turn, or waiting for the person. */
export const isLive = (session) => session?.status === "waiting_approval" || session?.status === "running";

/**
 * The open dock's order of sessions (its list, ⌘1..9, the steps): the ones that wait for the
 * person first, then the running ones, then the rest as they come (`list` is already pinned first,
 * then the newest: chat-manage.js, visible). So what needs a look is always at the top.
 */
export function dockOrder(list) {
  const rank = (s) => (s.status === "waiting_approval" ? 0 : s.status === "running" ? 1 : 2);
  return [...list].map((s, i) => [s, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([s]) => s);
}

/** The sessions that wait for the person, beside the one shown (`selected`). */
export function othersWaiting(order, selected) {
  return order.filter((s) => s.id !== selected && s.status === "waiting_approval");
}

/** The session `step` rows from `current` in the list `ids`, stopping at either end; from outside the list, the first (down) or the last (up). */
export function stepSession(ids, current, step) {
  if (ids.length === 0) return null;
  const at = ids.indexOf(current);
  if (at === -1) return step > 0 ? ids[0] : ids[ids.length - 1];
  return ids[Math.min(ids.length - 1, Math.max(0, at + step))];
}

/** Where the open dock keeps the workspace it shows (localStorage): "" or absent for all of them. */
export const WORKSPACE_KEY = "cleat.dock.workspace";

/** The workspace the dock was last left on, from `storage` (localStorage); "" for all, or when it can't be read. */
export function savedWorkspace(storage) {
  try {
    const value = storage?.getItem(WORKSPACE_KEY);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** Remembers the workspace chosen ("" for all). Storage that refuses (a private window) only forgets. */
export function saveWorkspace(storage, workspace) {
  try {
    if (workspace) storage?.setItem(WORKSPACE_KEY, workspace);
    else storage?.removeItem(WORKSPACE_KEY);
  } catch {
    // Not remembered: the dock still filters until it is reloaded.
  }
}

/**
 * The workspace filter's choices after "All workspaces": each workspace that has a session the dock
 * lists (archived ones are out of the way), by name, and the one chosen even when none is left in it.
 */
export function dockWorkspaces(sessions, chosen = "") {
  const names = new Set();
  for (const s of sessions) if (s.archived !== true && typeof s.workspace === "string" && s.workspace) names.add(s.workspace);
  if (chosen) names.add(chosen);
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** The sessions of one workspace, or all of them for "". */
export function inWorkspace(sessions, workspace) {
  return workspace ? [...sessions].filter((s) => s.workspace === workspace) : [...sessions];
}
