// The snip overlay (/assets/snip.html): the shell opens one per display on the snip hotkey, each on
// its own frozen capture. Drag an area (a click takes the whole display), and a prompt box appears
// under it, centred, with the focus in it: type the task, Enter starts the session with the area attached.
// Tab or ⌘1..9 (Ctrl+1..9 off a Mac) switches the workspace, Alt+A flips the agent (the workspace's own until flipped),
// Shift+Enter is a new line, Esc closes every overlay.
// ⌘K (Ctrl+K off a Mac) turns the target to a reply to a session that exists (D0072): a picker
// offers the session the dock was last left on first, and finds the others; ⌘K again, or a click
// on the chip, goes back to a new task. A reply posts the task and the area to that session.
// The shell's half is window.cleatSnip (shell/src/snip-preload.ts): getCapture(), crop(rect)
// and close(). The runner's half is POST /api/sessions, or POST /api/sessions/:id/messages for a
// reply (docs/protocol.md).
import { agentMark, agentName, agentOf, agentSvg, flipAgent, isAgentKey, pickAgent, taskPlaceholder } from "./agent.js";
import { workspaceDigit, anchorBox, anchorLabel, devicePixels, errorText, initialWorkspace, isClick, selectionOf, sessionBody, sizeText, stepWorkspace, UNREACHABLE, wholeDisplay } from "./snip-geometry.js";
import { continuable, elsewhere, sessionFor } from "./continue.js";
import { glances } from "./glances.js";
import { seenOf } from "./around.js";
import { offeredSession, pickerRows, replyBody, replyRefusal, sessionTitle, stepRow, targetText } from "./snip-target.js";
import { savedSession, saveSession } from "./dock-state.js";
import { commandK, MAC } from "./keys.js";
import { hintLine, keyText, tip } from "./shortcuts.js";
import { renderHint, tooltips } from "./shortcuts-sheet.js";

/** A selection narrower or shorter than this, in CSS pixels, shows no corner marks: they would cover it. */
const SMALL = 32;
/** Only a start that takes longer than this says "Starting…". */
const STARTING_AFTER_MS = 400;
/** The selection is read once it has been still this long (ms): a new one drawn at once is read instead. */
const READ_AFTER_MS = 300;

/** The guess waits for a pause in the typing this long (ms). */
const GUESS_AFTER_MS = 250;
/** A session's title in the hint line, at most this long. */
const HINT_TITLE_MAX = 32;
const clipped = (text) => (text.length > HINT_TITLE_MAX ? `${text.slice(0, HINT_TITLE_MAX - 1).trimEnd()}\u2026` : text);

/** Fetches JSON from the runner. Throws an Error whose message is the line to show, with the answer's `status`. */
async function api(path, init) {
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new Error(UNREACHABLE);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(errorText(res.status, body)), { status: res.status });
  return body;
}

/** localStorage, or null where the page may not have it. */
function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function start() {
  const bridge = window.cleatSnip;
  // In a transparent window (the shell says so in the address) the frozen screen fades into the live one as the snip closes.
  if (new URLSearchParams(location.search).has("clear")) document.documentElement.dataset.clear = "";
  // The overlays on the other displays fade with this one: same origin, so a BroadcastChannel reaches them.
  const others = typeof BroadcastChannel === "function" ? new BroadcastChannel("cleat-snip") : null;
  const $ = (id) => document.getElementById(id);
  const frozen = $("frozen");
  const shade = $("shade");
  const selection = $("selection");
  const size = $("size");
  const hint = $("hint");
  const box = $("box");
  const task = $("task");
  const chip = $("workspace");
  const chipName = $("workspace-name");
  const status = $("status");
  const agentButton = $("agent");
  const targetAgent = $("target-agent");
  const keys = $("keys");
  const picker = $("picker");
  const find = $("find");
  const targets = $("targets");

  /** The selection, in CSS pixels of this window, or null before the first. */
  let sel = null;
  /** Where the press started while a drag is on. */
  let press = null;
  let workspaces = [];
  let workspace = null;
  /** The agent the person flipped to, or null to follow the workspace's. */
  let agentOverride = null;
  const agent = () => pickAgent(workspaces, workspace, agentOverride);
  let loaded = false;
  let busy = false;
  /** The selection last cropped and the Windows path it was saved as, so sending again after an error doesn't save it twice. */
  let cropped = null;
  /** What the snip shows, in a few words, once the runner has read it (D0131): ⌘K opens on the session it is plainly about. */
  let shows = { rect: null, about: "" };
  let reading = 0;
  const sameRect = (a, b) => a !== null && b !== null && ["x", "y", "width", "height"].every((k) => a[k] === b[k]);
  /** The sessions as the selection settled (GET /api/sessions), and what came of each: the guess weighs them before ⌘K (D0133). */
  let known = null;
  const came = glances({ onChange: () => guessSoon() });
  /** The session the task and the snip are plainly about, named in the hint line; null for none. */
  let guessed = null;
  let guessing = 0;
  const guessSoon = () => {
    clearTimeout(guessing);
    guessing = setTimeout(guess, GUESS_AFTER_MS);
  };
  function guess() {
    const about = sameRect(shows.rect, sel) ? shows.about : "";
    const meant = known === null || workspace === null || target.kind === "reply" ? null : meantNow(known, about);
    if (meant?.id === guessed?.id) return;
    guessed = meant;
    if (target.kind !== "reply") drawTarget();
  }
  /** The session plainly meant, in any workspace, from the task, the snip and what came of each session. */
  function meantNow(sessions, about) {
    came.want([...continuable(sessions, workspace), ...elsewhere(sessions, workspace)]);
    return sessionFor(task.value, sessions, { workspace, outcome: (id) => came.get(id)?.outcome ?? "", shown: guessed?.id ?? null, seen: seenOf([], [about]), now: Date.now(), last: savedSession(storage()) });
  }
  async function know() {
    try {
      const { sessions } = await api("/api/sessions");
      known = Array.isArray(sessions) ? sessions : [];
    } catch {
      // Not known: nothing is guessed until ⌘K asks again.
    }
    guessSoon();
  }

  /** Crops the selection as it settles and has the runner read it; sending takes the same crop. */
  function readSoon() {
    clearTimeout(reading);
    if (!bridge || sel === null) return;
    void know();
    const rect = { x: sel.x, y: sel.y, width: sel.width, height: sel.height };
    reading = setTimeout(async () => {
      try {
        if (!sameRect(rect, sel)) return;
        let imagePath = sameRect(cropped?.rect ?? null, rect) ? cropped.path : null;
        if (imagePath === null) {
          imagePath = await bridge.crop(rect);
          cropped = { rect, path: imagePath };
        }
        const { about } = await api("/api/images/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ imagePath }) });
        if (typeof about === "string" && sameRect(rect, sel)) {
          shows = { rect, about };
          guessSoon();
        }
      } catch {
        // Not read: ⌘K opens on the dock's session, as before.
      }
    }, READ_AFTER_MS);
  }
  /** Where the task goes: { kind: "new" } in the workspace (the default), or { kind: "reply", session }. */
  let target = { kind: "new" };
  /** The sessions the picker lists (GET /api/sessions, when the switch was last turned), and the one it offered first. */
  let replyList = [];
  let offered = null;
  /** The picker's highlighted row: Enter takes it. */
  let highlight = null;
  const picking = () => !picker.hidden;

  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
  const say = (text, kind = "") => {
    status.replaceChildren(text);
    status.dataset.kind = kind;
    placeBox();
  };
  const tell = (text, kind = "") => {
    hint.replaceChildren(text);
    hint.dataset.kind = kind;
    hint.hidden = false;
  };

  function drawWorkspace() {
    if (target.kind === "reply") return;
    guessSoon();
    chipName.textContent = workspace ?? "No workspace";
    const i = workspaces.findIndex((w) => w.name === workspace);
    chip.title = `Workspace${i >= 0 ? ` ${i + 1} of ${workspaces.length}` : ""}: the next one (${keyText("task.step")}, ${keyText("task.workspace")})`;
    drawAgent();
  }

  /** The word for the agent the task starts on; the task box asks who does it. */
  function drawAgent() {
    const kind = agent();
    agentButton.dataset.agent = kind;
    agentButton.textContent = agentName(kind);
    agentButton.title = `Starts on ${agentName(kind)}. ${tip(`Switch to ${agentName(flipAgent(kind))}`, "task.agent")}`;
    agentButton.setAttribute("aria-label", `Agent: ${agentName(kind)}. Switch to ${agentName(flipAgent(kind))}`);
    task.placeholder = taskPlaceholder(kind, true);
  }

  /**
   * The chip and the hint line for the target. A reply's chip is the session's agent glyph and
   * title; the agent switch goes, since a reply goes to the agent the session runs on.
   */
  function drawTarget() {
    const reply = target.kind === "reply";
    targetAgent.hidden = !reply;
    chip.dataset.target = target.kind;
    agentButton.hidden = reply;
    if (reply) {
      const kind = agentOf(target.session);
      targetAgent.replaceChildren(agentSvg(document, kind));
      targetAgent.title = agentName(kind);
      chipName.textContent = sessionTitle(target.session);
      chip.title = `${targetText(target)}, on ${agentName(kind)}. ${tip("Back to a new task", "task.reply")}`;
      chip.setAttribute("aria-keyshortcuts", MAC ? "Meta+K" : "Control+K");
      task.placeholder = taskPlaceholder(kind, true);
    } else {
      chip.setAttribute("aria-keyshortcuts", "Tab");
      drawWorkspace();
    }
    task.setAttribute("aria-label", `Task: ${targetText(target, workspace)}`);
    const line = hintLine(reply ? "snip-reply" : "snip", MAC);
    // The session the snip is plainly about is named before ⌘K takes it (D0133).
    if (!reply && guessed) line[0] = { ...line[0], word: `reply to ${clipped(sessionTitle(guessed))}` };
    renderHint(document, keys, line);
    fit();
  }

  /**
   * Turns the target to a reply: the sessions are asked for again, the one the dock was last left on
   * is offered first, and the picker opens on it with the keyboard in its find.
   */
  async function toReply() {
    busy = true;
    try {
      const { sessions } = await api("/api/sessions");
      replyList = Array.isArray(sessions) ? sessions : [];
    } catch (e) {
      say(e.message, "error");
      return;
    } finally {
      busy = false;
    }
    const last = savedSession(storage());
    // The session the snip and the task are plainly about, in any workspace; else the one the dock was last left on.
    const about = sameRect(shows.rect, sel) ? shows.about : "";
    const meant = meantNow(replyList, about);
    offered = meant?.id ?? offeredSession(replyList, last);
    const session = replyList.find((s) => s.id === offered);
    if (!session) {
      say("No session to reply to yet", "error");
      return;
    }
    target = { kind: "reply", session };
    say("");
    drawTarget();
    openPicker();
  }

  /** Back to a new task in the workspace. */
  function toNew() {
    target = { kind: "new" };
    closePicker();
    say(workspace === null && loaded ? noWorkspaceText(workspaces) : "", workspace === null && loaded ? "error" : "");
    drawTarget();
    task.focus();
  }

  function openPicker() {
    picker.hidden = false;
    find.value = "";
    highlight = target.kind === "reply" ? target.session.id : null;
    renderRows();
    find.focus();
    fit();
  }

  /** The picker closes and the keyboard goes back to the task. */
  function closePicker() {
    if (picker.hidden) return;
    picker.hidden = true;
    fit();
    task.focus();
  }

  /** The picker's rows, narrowed by its find: each the agent's glyph, the title and the workspace. */
  function renderRows() {
    const rows = pickerRows(replyList, { query: find.value, first: offered });
    if (!rows.some((s) => s.id === highlight)) highlight = rows[0]?.id ?? null;
    if (rows.length === 0) {
      const none = document.createElement("p");
      none.className = "none small muted";
      none.textContent = "No session matches that.";
      targets.replaceChildren(none);
      return;
    }
    targets.replaceChildren(
      ...rows.map((s) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "row target";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(s.id === highlight));
        row.dataset.id = s.id;
        const title = document.createElement("span");
        title.className = "target-title";
        title.textContent = sessionTitle(s);
        const where = document.createElement("span");
        where.className = "small muted";
        where.textContent = s.workspace ?? "";
        row.append(agentMark(document, agentOf(s)), title, where);
        row.addEventListener("click", () => choose(s.id));
        return row;
      }),
    );
    targets.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }

  /** A row taken: the task replies to that session, and the keyboard goes back to the task. */
  function choose(id) {
    const session = replyList.find((s) => s.id === id);
    if (!session) return;
    target = { kind: "reply", session };
    say("");
    closePicker();
    drawTarget();
  }

  /** The picker's keys: Up and Down move the highlight, Enter takes it, Esc goes back to the box. */
  function onPickerKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      closePicker();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      highlight = stepRow(pickerRows(replyList, { query: find.value, first: offered }), highlight, e.key === "ArrowDown" ? 1 : -1);
      renderRows();
      return;
    }
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      if (highlight) choose(highlight);
      return;
    }
    // Tab stays in the picker: nothing behind it is for the keyboard while it is open.
    if (e.key === "Tab") e.preventDefault();
  }

  /** A reply refused as open in a terminal: say so, and offer to send it all the same (force). */
  function offerAnyway(text) {
    const anyway = document.createElement("button");
    anyway.type = "button";
    anyway.className = "send-anyway quiet small";
    anyway.textContent = "Send anyway";
    anyway.addEventListener("click", () => void submit(true));
    const why = document.createElement("span");
    why.className = "why";
    why.textContent = text;
    why.title = text;
    status.replaceChildren(why, anyway);
    status.dataset.kind = "error";
    placeBox();
  }

  function flip() {
    agentOverride = flipAgent(agent());
    drawAgent();
  }

  /** As noWorkspaceText in prompt.js. */
  const noWorkspaceText = (list) =>
    list.length === 0 ? "No workspaces yet: add one in Settings" : "No workspace folder was found: fix the paths in Settings";

  async function loadWorkspaces() {
    const { workspaces: list, lastUsed } = await api("/api/workspaces");
    workspaces = list;
    workspace = initialWorkspace(list, lastUsed);
    loaded = true;
    drawWorkspace();
    if (workspace === null) say(noWorkspaceText(list), "error");
  }

  /**
   * The shade with the selection cut out of it, the hairline round it, and its size. The edge is
   * drawn on the device pixels the crop takes (devicePixels), one device pixel wide, so it is crisp
   * at any display scale and what is inside it is what is saved. Drawn at once on every move: the
   * selection follows the pointer with no easing.
   */
  function drawSelection() {
    if (sel === null) {
      shade.style.clipPath = "";
      selection.hidden = true;
      delete selection.dataset.settle;
      size.hidden = true;
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    document.documentElement.style.setProperty("--device-px", `${1 / ratio}px`);
    const { width: w, height: h } = viewport();
    const px = devicePixels(sel, ratio, viewport());
    const [x, y, width, height] = [px.x / ratio, px.y / ratio, px.width / ratio, px.height / ratio];
    shade.style.clipPath = `path(evenodd, "M0 0H${w}V${h}H0Z M${x} ${y}H${x + width}V${y + height}H${x}Z")`;
    Object.assign(selection.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
    selection.hidden = sel.width < 1 && sel.height < 1;
    selection.toggleAttribute("data-small", width < SMALL || height < SMALL);
    size.textContent = sizeText(px);
    size.hidden = selection.hidden;
    placeLabel();
  }

  function placeLabel(placement = box.hidden ? "below" : box.dataset.placement) {
    if (size.hidden || sel === null) return;
    const at = anchorLabel(sel, { width: size.offsetWidth, height: size.offsetHeight }, viewport(), placement);
    Object.assign(size.style, { left: `${at.x}px`, top: `${at.y}px` });
  }

  /** The task box grows with its text, up to its max-height, and the box is placed again. */
  function fit() {
    // The sent task shows until there is another to show in its place.
    if (task.value !== "") sent?.remove();
    task.style.height = "auto";
    task.style.height = `${task.scrollHeight}px`;
    placeBox();
  }

  function placeBox() {
    if (box.hidden || sel === null) return;
    const at = anchorBox(sel, { width: box.offsetWidth, height: box.offsetHeight }, viewport());
    Object.assign(box.style, { left: `${at.x}px`, top: `${at.y}px` });
    box.dataset.placement = at.placement;
    placeLabel(at.placement);
  }

  /** Starts a CSS animation over: the attribute off, a style read so the browser sees it gone, on again. */
  function replay(el, name) {
    el.removeAttribute(name);
    void el.offsetWidth;
    el.setAttribute(name, "");
  }

  function showBox() {
    box.hidden = false;
    fit();
    // The focus first, so typing never waits for the spring.
    if (picking()) find.focus();
    else task.focus();
    replay(box, "data-in");
    replay(selection, "data-settle");
  }

  function onDown(e) {
    if (e.button !== 0 || box.contains(e.target) || busy || closing) return;
    e.preventDefault();
    clearTimeout(reading);
    press = { x: e.clientX, y: e.clientY };
    sel = selectionOf(press, press, viewport());
    hint.hidden = true;
    box.hidden = true;
    delete box.dataset.in;
    delete selection.dataset.settle;
    drawSelection();
    document.documentElement.setPointerCapture?.(e.pointerId);
  }

  function onMove(e) {
    if (press === null) return;
    sel = selectionOf(press, { x: e.clientX, y: e.clientY }, viewport());
    drawSelection();
  }

  function onUp(e) {
    if (press === null) return;
    const end = { x: e.clientX, y: e.clientY };
    sel = selectionOf(press, end, viewport());
    // A click, or a drag along one line, takes the whole display.
    if (isClick(press, end) || sel.width < 1 || sel.height < 1) sel = wholeDisplay(viewport());
    press = null;
    drawSelection();
    showBox();
    readSoon();
  }

  /** The task on its way to the runner, drawn where it was: fixed at Enter. What is typed after is the next one's. */
  let sent = null;

  /** Takes the task out of its box, to be sent. Returns what puts it back, above what was typed since (true when there was something). */
  function take() {
    const text = task.value;
    sent = document.createElement("div");
    sent.className = "task sent";
    sent.inert = true;
    sent.textContent = text;
    task.before(sent);
    task.value = "";
    fit();
    return () => {
      const newer = task.value.trim() !== "";
      const before = newer ? `${text}\n\n` : text;
      const caret = newer ? task.selectionStart : 0;
      task.value = newer ? before + task.value : text;
      task.setSelectionRange(before.length + caret, before.length + caret);
      sent.remove();
      sent = null;
      fit();
      return newer;
    };
  }

  /** On its way. With another task begun in the box, about the same snip, the box stays for that one. */
  function done(text) {
    if (task.value.trim() === "") return close(true);
    sent.remove();
    sent = null;
    say(`${text}. Enter sends this one, with the same snip`);
  }

  /** Sends the task: starts a session in the workspace, or replies to the target. `force`: send anyway, though it looks open in a terminal. */
  async function submit(force = false) {
    const prompt = task.value;
    if (busy || sel === null || !prompt.trim() || picking()) return;
    const reply = target.kind === "reply" ? target.session : null;
    busy = true;
    const back = take();
    // Only one that takes a while says so.
    if (status.dataset.kind === "error" && (reply || workspace !== null)) say("");
    const slow = setTimeout(() => say(reply ? "Sending…" : "Starting…"), STARTING_AFTER_MS);
    try {
      if (!reply && !loaded) await loadWorkspaces();
      if (!reply && workspace === null) {
        back();
        say(noWorkspaceText(workspaces), "error");
        return;
      }
      // Where it goes is fixed too: the words under the box are the next task's from here.
      const to = workspace;
      const by = agent();
      const rect = { x: sel.x, y: sel.y, width: sel.width, height: sel.height };
      const same = cropped && ["x", "y", "width", "height"].every((k) => cropped.rect[k] === rect[k]);
      let imagePath = same ? cropped.path : null;
      if (imagePath === null) {
        try {
          imagePath = await bridge.crop(rect);
        } catch (e) {
          throw new Error(`the snip wasn’t saved: ${e instanceof Error ? e.message : String(e)}`);
        }
        cropped = { rect, path: imagePath };
      }
      if (reply) {
        await api(`/api/sessions/${encodeURIComponent(reply.id)}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(replyBody(prompt, imagePath, force)),
        });
        // The dock (and the chat in the notch) opens on that session next.
        saveSession(storage(), reply.id);
        done("Sent");
        return;
      }
      await api("/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(sessionBody(to, prompt, imagePath, by)),
      });
      done("Started");
    } catch (e) {
      // The task is in the box again, to send again. A reply refused while a turn runs or an approval is
      // open says so in the runner's words; one refused as open in a terminal offers to send anyway.
      const newer = back();
      const refusal = reply && typeof e.status === "number" ? replyRefusal(e.status, e.message) : null;
      if (refusal?.anyway) offerAnyway(refusal.text);
      else say(`Couldn’t ${reply ? "send" : "start"}: ${e.message}${newer ? ". That task is back, above the new one" : ""}`, "error");
    } finally {
      clearTimeout(slow);
      busy = false;
    }
  }

  function onKey(e) {
    if (closing) return e.preventDefault();
    if (!box.hidden && commandK(e)) {
      e.preventDefault();
      if (busy) return;
      if (target.kind === "reply") toNew();
      else void toReply();
      return;
    }
    if (!box.hidden && picking()) return onPickerKey(e);
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (box.hidden) return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!e.repeat) void submit();
      return;
    }
    // A reply goes to the session's own agent, in its own workspace: Tab, ⌘1..9 and Alt+A do nothing.
    if (target.kind === "reply") {
      if (e.key === "Tab" || isAgentKey(e) || workspaceDigit(e) !== null) e.preventDefault();
      return;
    }
    if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      workspace = stepWorkspace(workspaces, workspace, e.shiftKey ? -1 : 1);
      drawWorkspace();
      task.focus();
      return;
    }
    if (isAgentKey(e)) {
      e.preventDefault();
      if (!busy) flip();
      return;
    }
    const position = workspaceDigit(e);
    if (position === null) return;
    e.preventDefault();
    const w = workspaces[position];
    if (w && w.exists) {
      workspace = w.name;
      drawWorkspace();
    }
  }

  /**
   * Closes every overlay, after the marks have faded back to the frozen screen (--dur-out). `sent`:
   * the task is on its way, and the box lets go as the pop-up's sheet does, up to where the notch is
   * (--dur-let-go, D0093); without motion it fades with the rest.
   */
  let closing = false;
  function close(sent = false) {
    if (!bridge || closing) return;
    closing = true;
    if (sent) {
      const at = box.getBoundingClientRect();
      box.style.setProperty("--go-x", `${window.innerWidth / 2 - (at.x + at.width / 2)}px`);
      box.style.setProperty("--go-y", `${-at.y}px`);
      box.dataset.leaving = "";
    }
    document.body.dataset.closing = "";
    others?.postMessage("closing");
    const ms = Math.max(...getComputedStyle(sent ? box : shade).animationDuration.split(",").map(parseFloat)) * 1000 || 0;
    setTimeout(() => bridge.close(), ms);
  }

  if (!bridge) {
    tell("The snip opens with its own keys, not in a browser", "error");
    return;
  }
  // Another display's overlay is closing: this one fades with it, and the shell closes them all.
  others?.addEventListener("message", (e) => {
    if (e.data !== "closing" || closing) return;
    closing = true;
    document.body.dataset.closing = "";
  });
  document.addEventListener("pointerdown", onDown);
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("keydown", onKey);
  task.addEventListener("input", () => {
    fit();
    guessSoon();
  });
  // Enter is the page's own (onKey): the form never submits, not even from the picker's find.
  box.addEventListener("submit", (e) => e.preventDefault());
  find.addEventListener("input", renderRows);
  agentButton.addEventListener("click", () => {
    flip();
    task.focus();
  });
  chip.addEventListener("click", () => {
    if (busy) return;
    if (target.kind === "reply") return toNew();
    workspace = stepWorkspace(workspaces, workspace, 1);
    drawWorkspace();
    task.focus();
  });
  // Another display's overlay took the focus (a press there): this one lets its selection go, so
  // only one box is up. What was typed stays in its task box.
  window.addEventListener("blur", () => {
    if (busy || closing || sel === null) return;
    clearTimeout(reading);
    sel = null;
    press = null;
    box.hidden = true;
    drawSelection();
  });
  window.addEventListener("resize", () => {
    drawSelection();
    placeBox();
  });
  tooltips(document, document.body);
  drawTarget();
  void loadWorkspaces().catch((e) => say(`Couldn’t read the workspaces: ${e.message}`, "error"));

  // The shell waits for this before it shows the window, so the screen never flashes unfrozen.
  window.snipReady = (async () => {
    let url = null;
    try {
      url = await bridge.getCapture();
    } catch {
      // Told below.
    }
    if (typeof url !== "string" || !url) {
      tell("Couldn’t capture the screen: it may be locked. Esc closes", "error");
      return false;
    }
    frozen.src = url;
    await frozen.decode().catch(() => {});
    // The dim fades in over the frozen screen (snip.css).
    document.body.dataset.ready = "";
    return true;
  })();
}

if (typeof document !== "undefined") start();
