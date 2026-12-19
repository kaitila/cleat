// The pop-up prompt (/prompt): type a task, Enter starts the session. Under the field, one line says
// where it goes: the workspace (a click opens the list) and the agent (a click flips it).
// The shell opens it in a small window on the hotkey, so everything works from the keyboard:
// Enter starts, Shift+Enter is a new line, ⌘1..9 (Ctrl+1..9 off a Mac) picks a workspace, Alt+A flips the agent
// (Claude Code or Codex, the workspace's own until flipped), Esc closes. Started, the sheet lets go
// and drops into the notch (D0093).
// Nothing is attached by itself (D0056): what is pasted or dropped into the task goes in at the caret
// (composer.js), and the window grows with it (window.cleatPopup, the shell's preload).
// The API is docs/protocol.md; the types are src/shared/protocol.ts.
import { agentName, flipAgent, isAgentKey, pickAgent, taskPlaceholder } from "./agent.js";
import { composer, sessionBody } from "./composer.js";
import { commandAria, commandDigit, commandLabel, MAC } from "./keys.js";
import { hintLine, tip } from "./shortcuts.js";
import { renderHint, tooltips } from "./shortcuts-sheet.js";
import { slashList } from "./slash.js";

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

/** Fetches JSON from the runner. Throws an Error whose message is the line to show. */
async function api(path, init) {
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new Error(UNREACHABLE);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText(res.status, body));
  return body;
}

function start() {
  const form = document.getElementById("prompt");
  const task = document.getElementById("task");
  const status = document.getElementById("status");
  const word = document.getElementById("workspace");
  const list = document.getElementById("workspaces");
  const agentButton = document.getElementById("agent");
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
   * and the sheet simply grows on the page.
   */
  let fitQueued = false;
  const fit = () => {
    if (fitQueued || typeof shell?.fit !== "function") return;
    fitQueued = true;
    requestAnimationFrame(() => {
      fitQueued = false;
      shell.fit([...form.children].reduce((sum, part) => sum + (part === task ? (sent?.el.isConnected ? 0 : task.scrollHeight) : part === sent?.el ? part.scrollHeight : part.offsetHeight), 0));
    });
  };
  const box = composer(task, {
    changed: () => {
      // The sent task shows until there is another to show in its place.
      if (sent && !task.classList.contains("empty")) sent.el.remove();
      keep();
      fit();
    },
    upload: async (data) => {
      const { imagePath } = await api("/api/images", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data }) });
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
  const agent = () => pickAgent(listed, workspace, agentOverride);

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

  /** The workspace the task goes to: its word, its row, and the agent that follows it. */
  function choose(name) {
    workspace = name;
    for (const radio of radios()) radio.checked = radio.value === name;
    const i = listed.findIndex((w) => w.name === name);
    word.textContent = name ?? "No workspace";
    word.title = i < 0 ? "" : `${listed[i].path}\n${listed.length > 1 ? `Workspace ${i + 1} of ${listed.length}${i < 9 ? ` (${commandLabel()}${i + 1})` : ""}` : "The only workspace"}`;
    word.setAttribute("aria-label", `Workspace: ${name ?? "none"}`);
    drawAgent();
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
    word.hidden = workspaces.length === 0;
    loaded = true;
    // Read again for a task that was put away: where it goes stays, while that folder is there.
    const selected = workspaces.some((w) => w.name === workspace && w.exists) ? workspace : initialWorkspace(workspaces, lastUsed);
    choose(selected);
    if (selected === null) say(noWorkspaceText(workspaces), "needs");
    else if (said?.kind === "needs" || said?.text.startsWith(UNREAD)) say("");
    fit();
  }

  /** The list of workspaces under their word; closed, the keyboard goes back to the task (unless it went elsewhere by itself). */
  function openList() {
    if (listed.length === 0) return;
    list.hidden = false;
    word.setAttribute("aria-expanded", "true");
    const row = radios().find((r) => r.checked) ?? radios().find((r) => !r.disabled);
    row?.focus();
    row?.closest(".place").scrollIntoView({ block: "nearest" });
    escape();
    fit();
  }
  function closeList(back = true) {
    if (list.hidden) return;
    list.hidden = true;
    word.setAttribute("aria-expanded", "false");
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
    agentButton.hidden = false;
    agentButton.dataset.agent = kind;
    agentButton.textContent = agentName(kind);
    agentButton.title = `Starts on ${agentName(kind)}. ${tip(`Switch to ${agentName(flipAgent(kind))}`, "task.agent")}`;
    agentButton.setAttribute("aria-label", `Agent: ${agentName(kind)}. Switch to ${agentName(flipAgent(kind))}`);
    task.dataset.placeholder = taskPlaceholder(kind);
    drawStatus();
    // Another workspace or agent has other commands: an open list follows.
    if (document.activeElement === task) slash.update();
  }

  function flip() {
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

  async function submit() {
    if (busy || leaving || box.isEmpty()) return;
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
      const { session } = await api("/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(sessionBody(to, prompt, images, by)),
      });
      if (!box.isEmpty() || (reopened && document.visibilityState === "visible")) sayStarted(session);
      else started(session);
    } catch (e) {
      const newer = back();
      say(`Couldn’t start: ${e.message}${newer ? ". That task is back, above the new one" : ""}`, "error");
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
  word.addEventListener("click", () => (list.hidden ? openList() : closeList()));
  list.addEventListener("change", (e) => choose(e.target.value));
  // A click on a row takes it and goes back to typing. Keyboard changes (arrows) keep their focus.
  list.addEventListener("click", (e) => {
    if (e.detail > 0 && !e.target.closest(".place")?.querySelector("input").disabled) closeList();
  });
  list.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !list.contains(e.relatedTarget) && e.relatedTarget !== word) closeList(false);
  });
  agentButton.addEventListener("click", (e) => {
    flip();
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
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !(e.target instanceof HTMLAnchorElement) && e.target !== word && e.target !== agentButton) {
      e.preventDefault();
      if (list.contains(e.target)) closeList();
      else if (!e.repeat) void submit();
      return;
    }
    if (isAgentKey(e)) {
      // Swallowed: on a Mac Option+A would type a character.
      e.preventDefault();
      flip();
      return;
    }
    // On the workspace's word the arrows step through them, as they do in the list.
    if (e.target === word && /^Arrow(?:Left|Right|Up|Down)$/.test(e.key)) {
      e.preventDefault();
      if (list.hidden) choose(nextWorkspace(listed, workspace, /Right|Down/.test(e.key) ? 1 : -1));
      return;
    }
    const position = workspaceDigit(e);
    if (position === null) return;
    e.preventDefault();
    const w = listed[position];
    if (w?.exists) choose(w.name);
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
    void load();
    void askAgents();
  });

  // A status line, a font arriving, the list: the window follows.
  void document.fonts?.ready.then(fit);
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
