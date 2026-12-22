// The pop-up prompt (/prompt): type a task, Enter starts the session. Over the field is where it goes,
// the workspaces side by side (a click or ⌘1..9 picks one), and under it the agent (a click flips it).
// When the task plainly goes on from a session of that workspace (continue.js), a row under the field
// offers it, "↳ Continue <session>": ⌘K (Ctrl+K off a Mac) or a click takes it and Enter then sends
// the task there. Not taken, Enter starts a new task as ever (D0099).
// When it is plainly about another workspace (whereabouts.js), the same row offers that one: "↳ Switch
// to <workspace>". The workspace picked is there the next time the pop-up opens, sent or not (D0107).
// The shell opens it in a small window on the hotkey, so everything works from the keyboard:
// Enter starts, Shift+Enter is a new line, ⌘1..9 (Ctrl+1..9 off a Mac) picks a workspace, Alt+A flips the agent
// (Claude Code or Codex, the workspace's own until flipped), Esc closes. Started, the sheet lets go
// and drops into the notch (D0093).
// Nothing is attached by itself (D0056): what is pasted or dropped into the task goes in at the caret
// (composer.js), and the window grows with it (window.cleatPopup, the shell's preload).
// The API is docs/protocol.md; the types are src/shared/protocol.ts.
import { agentName, agentOf, flipAgent, isAgentKey, pickAgent, taskPlaceholder } from "./agent.js";
import { composer, sessionBody } from "./composer.js";
import { continuable, continueBody, elsewhere as elsewhereSessions, sessionFor } from "./continue.js";
import { glances } from "./glances.js";
import { commandAria, commandDigit, commandK, commandLabel, MAC } from "./keys.js";
import { hintLine, keyText, tip } from "./shortcuts.js";
import { renderHint, tooltips } from "./shortcuts-sheet.js";
import { slashList } from "./slash.js";
import { replyRefusal, sessionTitle } from "./snip-target.js";
import { workspaceFor } from "./whereabouts.js";
import { frontWorkspace, NOTHING_SEEN, seenOf } from "./around.js";
import { savedSession } from "./dock-state.js";

export { sessionBody };

/** How the line begins when the workspaces could not be read. */
const UNREAD = "Couldn’t read the workspaces";

export const UNREACHABLE = "Cleat isn’t answering";

/**
 * The workspace selected when the page opens: the last one used if its folder is there,
 * otherwise the first whose folder is. Null when none can be picked.
 */
export function initialWorkspace(workspaces, lastUsed) {
  const usable = workspaces.filter((w) => w.exists);
  return (usable.find((w) => w.name === lastUsed) ?? usable[0])?.name ?? null;
}

/**
 * The position (from 0) that ⌘1..9 asks for (Ctrl+1..9 off a Mac), or null for any other key. Never
 * Alt+digit: on a Finnish or German Mac, Option+2 is @ (keys.js, D0040).
 */
export function workspaceDigit(event, mac = MAC) {
  const digit = commandDigit(event, mac);
  return digit === null ? null : digit - 1;
}

/** The line shown for an answer that isn't a success: the runner's own error text if it sent one. */
export function errorText(status, body) {
  const text = body && typeof body === "object" && typeof body.error === "string" ? body.error.trim() : "";
  return text || `Cleat answered ${status}. Try again, or in a terminal: cleat restart`;
}

/** Why no workspace can be picked: there are none yet, or none of their folders exists. Settings adds and fixes them. */
export function noWorkspaceText(workspaces) {
  return workspaces.length === 0 ? "No workspaces yet: add one in Settings" : "No workspace folder was found: fix the paths in Settings";
}

/**
 * Why a task on this agent can't run yet, as GET /api/agents has it, or "" when it can, or when that
 * isn't known: only a definite no is said. `agents` is null until they have been asked.
 */
export function agentNeed(agents, kind) {
  const status = agents?.find((a) => a.agent === kind);
  if (!status) return "";
  if (!status.installed) return `${agentName(kind)} isn’t installed: see Settings`;
  return status.login === "out" ? `${agentName(kind)} isn’t signed in: sign in from Settings` : "";
}

/** The next workspace whose folder exists, `step` from the current one, going round; the current one when there is no other. */
export function nextWorkspace(workspaces, current, step) {
  const usable = workspaces.filter((w) => w.exists);
  if (usable.length === 0) return null;
  const at = usable.findIndex((w) => w.name === current);
  return usable[at < 0 ? 0 : (at + step + usable.length) % usable.length].name;
}

/** Only a start that takes longer than this says "Starting…". */
const STARTING_AFTER_MS = 400;
/** The agents are asked after the page is up and quiet: the answer runs their own commands, and opening never waits for it. */
const AGENTS_AFTER_MS = 300;
/** A session is looked for once the typing rests this long. */
const LOOK_AFTER_MS = 180;

/** Fetches JSON from the runner. Throws an Error whose message is the line to show. */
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

function start() {
  const form = document.getElementById("prompt");
  const task = document.getElementById("task");
  const status = document.getElementById("status");
  const where = document.getElementById("where");
  const pills = document.getElementById("pills");
  const more = document.getElementById("more");
  const list = document.getElementById("workspaces");
  const agentButton = document.getElementById("agent");
  const route = document.getElementById("route");
  const onward = document.getElementById("onward");
  /** The shell's bridge: { fit(height), leave(moves), ownEscape(on), keep(on), hide() }. None in a browser tab; an older shell has only fit. */
  const shell = window.cleatPopup;
  // Where it is shown (prompt.css): a see-through window with room for the shadow, one the sheet's own size, or a tab.
  document.body.dataset.in = typeof shell?.fit !== "function" ? "tab" : new URLSearchParams(location.search).has("float") ? "float" : "flush";
  let loaded = false;
  let busy = false;
  /** Started: the sheet is on its way out, and takes no more keys. */
  let leaving = false;
  /** The task on its way to the runner (composer.js, take()): fixed at Enter. What is typed after is the next one's. */
  let sent = null;
  /** The pop-up was opened again while that one was starting: for another task, so it stays when the first has started. */
  let reopened = false;

  /**
   * A task not yet started is never lost (D0093): while the page holds one, or one is on its way to
   * the runner, the shell keeps the page as it is when the pop-up is put away, and shows it again.
   */
  let keeping = false;
  const keep = () => {
    const on = busy || !box.isEmpty();
    if (on === keeping || leaving) return;
    keeping = on;
    shell?.keep?.(on);
  };
  /** Puts the pop-up away. A browser tab, or an older shell, closes the window. */
  const away = () => (typeof shell?.hide === "function" ? shell.hide() : window.close());

  /**
   * The window's height follows what the sheet needs (D0056): each of its parts, the task with its
   * whole content, asked of the shell once a frame at most. In a browser tab there is no bridge,
   * and the sheet simply grows on the page. The row of the session it goes on with opens and closes
   * over a moment: opening, the window takes the whole of it at once, and closing, only when it has closed.
   */
  let fitQueued = false;
  /** The row and the space under it, as tall as they are open. */
  let rowHeight = 0;
  const fit = () => {
    if (fitQueued || typeof shell?.fit !== "function") return;
    fitQueued = true;
    requestAnimationFrame(() => {
      fitQueued = false;
      const needs = (part) => {
        if (part === task) return sent?.el.isConnected ? 0 : task.scrollHeight;
        if (part === sent?.el) return part.scrollHeight;
        if (part === onward) {
          if (!route.hidden) rowHeight = onward.firstElementChild.offsetHeight;
          return route.hidden && onward.getAnimations().length === 0 ? 0 : rowHeight;
        }
        return part.offsetHeight;
      };
      shell.fit([...form.children].reduce((sum, part) => sum + needs(part), 0));
    });
  };
  const box = composer(task, {
    changed: () => {
      // The sent task shows until there is another to show in its place.
      if (sent && !task.classList.contains("empty")) sent.el.remove();
      keep();
      lookSoon();
      fit();
    },
    upload: async (data) => {
      const { imagePath } = await api("/api/images", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data }) });
      readPicture(imagePath);
      return imagePath;
    },
  });
  /** The workspaces as the runner sent them, and the one the task goes to. */
  let listed = [];
  let workspace = null;
  /** The agent the person flipped to, or null to follow the workspace's. */
  let agentOverride = null;
  /** Whether each agent can run, once asked. */
  let agents = null;
  /** The session the row offers, and whether the person took it: the task then goes there, to the agent it runs on. */
  let offered = null;
  let taken = false;
  /** Or the workspace the row offers instead (D0107). */
  let elsewhere = null;
  /** The person picked the workspace with the task before them: no other is offered for it. */
  let settled = false;
  const agent = () => (taken ? agentOf(offered) : pickAgent(listed, workspace, agentOverride));

  /** The hint line: the box's own keys, or the list's while it is open. */
  const ownKeys = () => renderHint(document, document.getElementById("keys"), hintLine("prompt", MAC));
  /** "/" first in the task: the chosen workspace's commands, under it (slash.js, D0087). */
  const slash = slashList({
    field: task,
    read: () => box.text(),
    fill: (text) => box.fill(text),
    url: () => (workspace === null ? null : `/api/commands?workspace=${encodeURIComponent(workspace)}&agent=${agent()}`),
    changed: () => {
      escape();
      fit();
    },
    keys: document.getElementById("keys"),
    restore: ownKeys,
  });
  /** Esc closes an open list first, the pop-up after: the shell, which closes it on Esc by itself, is told whose the key is. */
  let escapeIsOurs = false;
  const escape = () => {
    const ours = !list.hidden || !slash.el.hidden;
    if (ours === escapeIsOurs) return;
    escapeIsOurs = ours;
    shell?.ownEscape?.(ours);
  };

  /** What was last said: { text, kind }, or null. Under it, what the agent needs shows while there is nothing else. */
  let said = null;
  function drawStatus() {
    const need = said === null ? agentNeed(agents, agent()) : "";
    const { text, kind } = said ?? { text: need, kind: need ? "needs" : "" };
    status.dataset.kind = kind;
    // "Settings" in the line opens it: in the notch, from the shell's window.
    const at = kind === "needs" ? text.indexOf("Settings") : -1;
    if (at < 0) return status.replaceChildren(text);
    const link = document.createElement("a");
    link.href = "/settings";
    link.target = "_blank";
    link.textContent = "Settings";
    status.replaceChildren(text.slice(0, at), link, text.slice(at + "Settings".length));
  }
  const say = (text, kind = "") => {
    said = text ? { text, kind } : null;
    drawStatus();
  };

  const radios = () => [...list.querySelectorAll("input")];

  // ---------- the session the task goes on with (D0099) ----------

  /** The sessions as the runner sent them, once something is typed; null before, and to ask again. */
  let sessions = null;
  let asking = false;
  let looking = 0;
  /** What came of the newest ones: a title alone often says too little. */
  const came = glances({ onChange: () => lookSoon() });

  // ---------- what is around the task (D0131) ----------

  /** The titles of the windows on screen as the pop-up opened, the front one first; [] until the shell says, or where it can't. */
  let windows = [];
  /** What each picture pasted into this task shows, by its path, "" while it is read. */
  const pictures = new Map();
  /** What was seen, as the matchers take it. */
  let seen = NOTHING_SEEN;
  const see = () => {
    const inBox = new Set(typeof box.pictures === "function" ? box.pictures() : []);
    seen = seenOf(windows, [...pictures].filter(([path]) => inBox.has(path)).map(([, about]) => about));
  };
  /** Asks the shell what was on screen as the pop-up opened. */
  async function lookAround() {
    if (typeof shell?.seen !== "function") return;
    try {
      windows = await shell.seen();
    } catch {
      windows = [];
    }
    see();
    if (!box.isEmpty()) lookSoon();
  }
  /** Has the runner read a pasted picture: what it shows helps tell where the task goes. */
  function readPicture(imagePath) {
    if (typeof imagePath !== "string" || pictures.has(imagePath)) return;
    pictures.set(imagePath, "");
    void api("/api/images/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ imagePath }) })
      .then(({ about }) => {
        if (!pictures.has(imagePath) || typeof about !== "string" || !about) return;
        pictures.set(imagePath, about);
        see();
        lookSoon();
      })
      .catch(() => {
        // Not read: the typed words and the windows still tell.
      });
  }
  /** The dock's session, from its storage on this origin: the one the person last had open. */
  const lastOpen = () => {
    try {
      return savedSession(localStorage);
    } catch {
      return null;
    }
  };
  void lookAround();

  /** Draws the row: a session to go on with, or (`place`) a workspace to switch to; neither, and it goes. */
  function offer(session, take = false, place = null) {
    const other = session?.id !== offered?.id || place !== elsewhere;
    const change = other || take !== taken;
    offered = session;
    elsewhere = place;
    taken = session !== null && take;
    if (!change) return;
    route.hidden = session === null && place === null;
    if (!route.hidden) {
      const part = (className, ...text) => {
        const el = document.createElement("span");
        el.className = className;
        el.append(...text);
        return el;
      };
      const verb = session ? "Continue" : "Switch to";
      const title = session ? sessionTitle(session) : place;
      // Another workspace's session says where it is (D0133).
      const where = session && session.workspace !== workspace ? ` in ${session.workspace}` : "";
      const keys = part("route-keys", taken ? "Enter sends it there" : keyText("task.reply"));
      // Only what changed comes in anew: taking it leaves its name as it stands.
      if (other) {
        const arrow = part("route-arrow", "\u21b3");
        arrow.setAttribute("aria-hidden", "true");
        route.replaceChildren(arrow, part("route-words", `${verb} `, part("route-title", title), ...(where ? [part("route-where", where)] : [])), keys);
      } else route.lastElementChild.replaceWith(keys);
      // Taking a session is on or off; switching is done at once.
      if (session) route.setAttribute("aria-pressed", String(taken));
      else route.removeAttribute("aria-pressed");
      route.setAttribute("aria-label", `${verb} ${title}${where}`);
      route.setAttribute("aria-keyshortcuts", `${commandAria()}+K`);
      route.title = title;
    }
    drawAgent();
    fit();
  }
  /** Takes the session offered, or goes back to a new task; or switches to the workspace offered. */
  function take() {
    if ((!offered && elsewhere === null) || busy) return;
    if (said?.kind === "error") say("");
    if (elsewhere !== null) return pick(elsewhere);
    offer(offered, !taken);
  }

  function lookSoon() {
    clearTimeout(looking);
    // Emptied, or sent: the row goes at once, what was taken with it.
    if (box.isEmpty()) {
      settled = false;
      // A new task: the pictures were the last one's.
      pictures.clear();
      see();
      return offer(null);
    }
    looking = setTimeout(look, LOOK_AFTER_MS);
  }
  async function look() {
    if (leaving || box.isEmpty()) return;
    if (sessions === null) {
      if (asking) return;
      asking = true;
      try {
        sessions = (await api("/api/sessions")).sessions;
      } catch {
        // Not known: nothing is offered, and the next word asks again.
        return;
      } finally {
        asking = false;
      }
      if (leaving || box.isEmpty()) return;
    }
    came.want([...continuable(sessions, workspace), ...elsewhereSessions(sessions, workspace)]);
    // Taken, it stays until the person lets it go: Enter never goes somewhere else by itself.
    if (taken) return;
    const text = box.typed();
    // A picture taken out of the task no longer tells.
    see();
    const here = listed.filter((w) => w.exists);
    const front = frontWorkspace(seen, here);
    const place = settled ? null : workspaceFor(text, sessions, { workspaces: here.map((w) => w.name), workspace, shown: elsewhere, front, picture: seen.picture, pictureText: seen.pictureText });
    // Said outright ("in cleat"), the place comes first; else a session here that plainly matches does.
    // The window the person was in tells of a session only when it is in this workspace's folder, or in none.
    const around = front === null || front === workspace ? seen : { ...seen, front: new Set() };
    const session = place?.told ? null : sessionFor(text, sessions, { workspace, outcome: (id) => came.get(id)?.outcome ?? "", shown: offered?.id, seen: around, now: Date.now(), last: lastOpen() });
    offer(session, false, session ? null : (place?.name ?? null));
  }

  /** The person's own pick: kept by the runner, so the next pop-up opens on it, started or not. */
  function pick(name) {
    if (name === null || name === workspace) return;
    settled = !box.isEmpty();
    choose(name);
    void api("/api/workspaces/last", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace: name }), keepalive: true }).catch(() => {
      // Not kept: the next one opens on the workspace last started in.
    });
  }

  /** The workspace the task goes to: its pill, its row, and the agent that follows it. */
  function choose(name) {
    if (name !== workspace) {
      workspace = name;
      offer(null);
      // Known already, what it offers here is in the same frame: the row changes its words, not its place.
      if (sessions !== null && !box.isEmpty()) void look();
      else lookSoon();
    }
    for (const radio of radios()) radio.checked = radio.value === name;
    for (const pill of pills.children) {
      const on = pill.value === name;
      pill.setAttribute("aria-checked", String(on));
      // One stop for Tab, as radio buttons have; the arrows go on from there.
      pill.tabIndex = on ? 0 : -1;
    }
    fillRow();
    drawAgent();
  }

  /** A workspace's pill: its name, and its key when there is another to switch to. */
  function pillFor(w, i) {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "aim-pill";
    pill.value = w.name;
    pill.title = w.path;
    pill.setAttribute("role", "radio");
    pill.setAttribute("aria-label", w.name);
    pill.append(Object.assign(document.createElement("span"), { className: "pill-name", textContent: w.name }));
    if (i < 9 && listed.length > 1) {
      pill.setAttribute("aria-keyshortcuts", `${commandAria()}+${i + 1}`);
      pill.append(Object.assign(document.createElement("span"), { className: "pill-key", textContent: `${commandLabel()}${i + 1}` }));
    }
    return pill;
  }

  /** As many pills as the line has room for, in their order, the chosen one always among them; the rest are behind "2 more". */
  function fillRow() {
    const all = [...pills.children];
    const chosen = all.find((p) => p.value === workspace);
    const count = (shown) => {
      more.hidden = shown === listed.length;
      more.textContent = shown === 0 ? "Workspaces" : `${listed.length - shown} more`;
    };
    const style = getComputedStyle(where);
    const room = where.clientWidth - parseFloat(style.paddingRight);
    const fits = () => {
      const last = more.hidden ? all.findLast((p) => !p.hidden) : more;
      return !last || last.offsetLeft + last.offsetWidth <= room;
    };
    // Those with a key, and the chosen one: past nine there is nothing to press.
    let shown = all.filter((p) => p === chosen || p.querySelector(".pill-key") || listed.length === 1);
    for (const p of all) p.hidden = !shown.includes(p);
    count(shown.length);
    while (shown.length > 1 && !fits()) {
      const out = shown.findLast((p) => p !== chosen);
      out.hidden = true;
      shown = shown.filter((p) => p !== out);
      count(shown.length);
    }
  }

  function draw({ workspaces, lastUsed }) {
    listed = workspaces;
    list.replaceChildren(
      ...workspaces.map((w, i) => {
        const row = document.createElement("label");
        row.className = "place row";
        row.title = w.path;
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "workspace";
        radio.value = w.name;
        radio.disabled = !w.exists;
        const name = document.createElement("span");
        name.className = "place-name";
        name.textContent = w.name;
        const path = document.createElement("span");
        path.className = "place-path muted small";
        path.textContent = w.exists ? w.path : "The folder is missing";
        row.append(radio, name, path);
        if (i < 9) {
          const keys = document.createElement("span");
          keys.className = "combo";
          keys.append(...[commandLabel().replace(/\+$/, ""), String(i + 1)].map((cap) => Object.assign(document.createElement("kbd"), { textContent: cap })));
          radio.setAttribute("aria-keyshortcuts", `${commandAria()}+${i + 1}`);
          row.append(keys);
        }
        return row;
      }),
    );
    // One whose folder is missing can't be picked: the list says so.
    pills.replaceChildren(...workspaces.map((w, i) => (w.exists ? pillFor(w, i) : null)).filter(Boolean));
    where.hidden = workspaces.length === 0;
    loaded = true;
    // Read again for a task that was put away: where it goes stays, while that folder is there.
    const selected = workspaces.some((w) => w.name === workspace && w.exists) ? workspace : initialWorkspace(workspaces, lastUsed);
    choose(selected);
    if (selected === null) say(noWorkspaceText(workspaces), "needs");
    else if (said?.kind === "needs" || said?.text.startsWith(UNREAD)) say("");
    fit();
  }

  /** The list of all the workspaces, under the pills; closed, the keyboard goes back to the task (unless it went elsewhere by itself). */
  function openList() {
    if (listed.length === 0) return;
    list.hidden = false;
    more.setAttribute("aria-expanded", "true");
    const row = radios().find((r) => r.checked) ?? radios().find((r) => !r.disabled);
    row?.focus();
    row?.closest(".place").scrollIntoView({ block: "nearest" });
    escape();
    fit();
  }
  function closeList(back = true) {
    if (list.hidden) return;
    list.hidden = true;
    more.setAttribute("aria-expanded", "false");
    escape();
    fit();
    if (back) box.focus();
  }

  async function load() {
    try {
      draw(await api("/api/workspaces"));
    } catch (e) {
      // Read before, they are still good, and what the line says is worth more.
      if (!loaded && said === null) say(`${UNREAD}: ${e.message}`, "error");
    }
  }

  /** The word for the agent the task starts on; the task box asks who does it. */
  function drawAgent() {
    const kind = agent();
    // A session goes on with the agent it runs on.
    agentButton.disabled = taken;
    agentButton.dataset.agent = kind;
    agentButton.textContent = agentName(kind);
    agentButton.hidden = false;
    agentButton.title = taken ? `The session runs on ${agentName(kind)}` : `Starts on ${agentName(kind)}. ${tip(`Switch to ${agentName(flipAgent(kind))}`, "task.agent")}`;
    agentButton.setAttribute("aria-label", taken ? `Agent: ${agentName(kind)}` : `Agent: ${agentName(kind)}. Switch to ${agentName(flipAgent(kind))}`);
    task.dataset.placeholder = taskPlaceholder(kind);
    drawStatus();
    // Another workspace or agent has other commands: an open list follows.
    if (document.activeElement === task) slash.update();
  }

  function flip() {
    if (taken) return;
    agentOverride = flipAgent(agent());
    drawAgent();
  }

  /** Whether the agents can run is asked quietly, after the page is up; not known, nothing is said. */
  async function askAgents() {
    try {
      ({ agents } = await api("/api/agents"));
      drawStatus();
      fit();
    } catch {
      // Starting the task says what is wrong, if anything is.
    }
  }

  /**
   * Started, with the next task begun: the sheet stays for that one, and the line has the way to the first.
   */
  function sayStarted(session) {
    sent?.drop();
    sent = null;
    said = { text: "", kind: "" };
    const link = document.createElement("a");
    link.href = `/?session=${encodeURIComponent(session.id)}`;
    // Never in this window: a task may be in it.
    link.target = "_blank";
    link.textContent = "open the session";
    status.dataset.kind = "";
    status.replaceChildren("Started: ", link);
  }

  /** The session is open in a terminal: say so, and offer to send it all the same. */
  function offerAnyway(text) {
    say(text, "error");
    const send = document.createElement("button");
    send.type = "button";
    send.className = "quiet small";
    send.textContent = "Send anyway";
    send.addEventListener("click", () => void submit(true));
    status.append(" ", send);
  }

  /**
   * Started: the sheet lets go (prompt.css), the shell carries its window up to the notch meanwhile,
   * and the window closes. In a browser tab, which can't close itself, the sheet comes back empty
   * with the way to the session.
   */
  function started(session) {
    leaving = true;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    form.dataset.leaving = "";
    shell?.leave?.(!calm);
    const ms = parseFloat(getComputedStyle(form).animationDuration) * 1000 || 0;
    setTimeout(() => {
      window.close();
      // Still here a moment later: the browser refused to close a window it didn't open.
      setTimeout(() => {
        leaving = false;
        delete form.dataset.leaving;
        sayStarted(session);
        keep();
        fit();
        box.focus();
      }, 150);
    }, ms);
  }

  /** `anyway`: to a session open in a terminal, once the person said so. */
  async function submit(anyway = false) {
    if (busy || leaving || box.isEmpty()) return;
    const onto = taken ? offered : null;
    busy = true;
    reopened = false;
    // Drawn where it was, over the emptied box, so nothing is seen to change.
    const scrolled = task.scrollTop;
    sent = box.take();
    task.before(sent.el);
    sent.el.scrollTop = scrolled;
    /** Not started: the task is in the box again, to send again, above what was typed since. */
    const back = () => {
      const newer = sent.back();
      sent = null;
      // Where it was going too, unless it now holds a newer task as well.
      if (onto && !newer) offer(onto, true);
      return newer;
    };
    keep();
    if (said?.kind === "error") say("");
    const slow = setTimeout(() => say("Starting…"), STARTING_AFTER_MS);
    try {
      if (!loaded) draw(await api("/api/workspaces"));
      // Where it goes is fixed too: the words under the field are the next task's from here.
      const to = workspace;
      const by = agent();
      if (to === null) {
        back();
        say(noWorkspaceText(listed), "needs");
        return;
      }
      // Pictures still on their way up are waited for; one that failed stops the send and says so.
      const { prompt, images } = await sent.read();
      if (!prompt.trim()) {
        back();
        return say("");
      }
      const { session } = await api(onto ? `/api/sessions/${encodeURIComponent(onto.id)}/messages` : "/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(onto ? continueBody(prompt, images, anyway) : sessionBody(to, prompt, images, by)),
      });
      // That one is at work now, and there may be a new one.
      sessions = null;
      if (!box.isEmpty() || (reopened && document.visibilityState === "visible")) sayStarted(session);
      else started(session);
    } catch (e) {
      const newer = back();
      const refusal = onto ? replyRefusal(e.status, e.message) : null;
      if (refusal?.anyway && !newer) offerAnyway(refusal.text);
      else say(`${onto ? "Couldn’t send it" : "Couldn’t start"}: ${refusal?.text ?? e.message}${newer ? ". That task is back, above the new one" : ""}`, "error");
    } finally {
      clearTimeout(slow);
      busy = false;
      keep();
      fit();
    }
  }

  form.addEventListener("submit", (e) => e.preventDefault());
  // What went wrong has been read once the task is changed; that there is no workspace stays true.
  task.addEventListener("input", () => {
    if (!busy && said !== null && said.kind !== "needs") {
      say("");
      fit();
    }
  });
  more.addEventListener("click", () => (list.hidden ? openList() : closeList()));
  pills.addEventListener("click", (e) => {
    const pill = e.target.closest(".aim-pill");
    if (!pill) return;
    pick(pill.value);
    closeList(false);
    box.focus();
  });
  list.addEventListener("change", (e) => pick(e.target.value));
  // A click on a row takes it and goes back to typing. Keyboard changes (arrows) keep their focus.
  list.addEventListener("click", (e) => {
    if (e.detail > 0 && !e.target.closest(".place")?.querySelector("input").disabled) closeList();
  });
  list.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !list.contains(e.relatedTarget) && e.relatedTarget !== more) closeList(false);
  });
  agentButton.addEventListener("click", (e) => {
    flip();
    if (e.detail > 0) box.focus();
  });
  onward.addEventListener("transitionend", (e) => {
    if (e.target === onward) fit();
  });
  route.addEventListener("click", (e) => {
    take();
    if (e.detail > 0) box.focus();
  });
  // The window is larger than the sheet, for its shadow: a click beside the sheet is a click beside the pop-up.
  document.addEventListener("pointerdown", (e) => {
    if (document.body.dataset.in === "float" && !form.contains(e.target)) away();
  });
  document.addEventListener("keydown", (e) => {
    if (leaving) return e.preventDefault();
    if (e.key === "Escape") {
      e.preventDefault();
      if (list.hidden) away();
      else closeList();
      return;
    }
    // Enter on a link or a word of the line does what that one does; in the list it takes the workspace.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !(e.target instanceof HTMLAnchorElement) && !where.contains(e.target) && e.target !== agentButton && e.target !== route && !status.contains(e.target)) {
      e.preventDefault();
      if (list.contains(e.target)) closeList();
      else if (!e.repeat) void submit();
      return;
    }
    if (commandK(e)) {
      e.preventDefault();
      if (!e.repeat) take();
      return;
    }
    if (isAgentKey(e)) {
      // Swallowed: on a Mac Option+A would type a character.
      e.preventDefault();
      flip();
      return;
    }
    // On a pill the arrows step through the workspaces, as they do in the list.
    if (pills.contains(e.target) && /^Arrow(?:Left|Right|Up|Down)$/.test(e.key)) {
      e.preventDefault();
      pick(nextWorkspace(listed, workspace, /Right|Down/.test(e.key) ? 1 : -1));
      [...pills.children].find((p) => p.value === workspace)?.focus();
      return;
    }
    const position = workspaceDigit(e);
    if (position === null) return;
    e.preventDefault();
    const w = listed[position];
    if (w?.exists) pick(w.name);
  });

  // Shown again with the task it was put away with: the caret is back in it, and what may have changed is asked again.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || leaving || !keeping) return;
    closeList(false);
    box.focus();
    if (busy) {
      reopened = true;
      sent?.el.remove();
    }
    fit();
    if (busy) return;
    sessions = null;
    came.reset();
    void lookAround();
    lookSoon();
    void load();
    void askAgents();
  });

  // A status line, a font arriving, the list: the window follows.
  void document.fonts?.ready.then(() => {
    if (loaded) fillRow();
    fit();
  });
  new ResizeObserver(fit).observe(form);
  new ResizeObserver(fit).observe(task);
  ownKeys();
  tooltips(document, document.body);
  box.focus();
  fit();
  void load();
  setTimeout(askAgents, AGENTS_AFTER_MS);
}

if (typeof document !== "undefined") start();
