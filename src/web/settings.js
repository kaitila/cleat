// Settings in the dock's island (D0088): the island grown from the notch into a panel, one section at
// a time, chosen by the pills in its head (dock.js shows it, dock.html has its markup). Every setting of
// GET /api/settings, saved on change with PUT /api/settings (the whole Settings each time), a quiet
// "Saved", and a 400's error shown at the field it names (docs/protocol.md, "Settings"). Other
// windows' changes arrive as { type: "settings" } on the dock's /ws, handed in through onMessage. The
// theme is applied by theme.js, at once on a choice here; the notch itself stays black.
// About's status lines are GET /api/platform, followed by { type: "platform" } ("Platform"). The
// agents' lines are GET /api/agents (as `cleat doctor` checks them), asked again when Settings comes
// back into view, so a login made meanwhile shows. Every sign-in is under Accounts (D0082) and is drawn
// in its own row (loginInline, D0085): the status in the row's line, what it asks under it, Cancel
// while it runs and Try again when it failed. Text from the runner is set as text, never as markup.
import { agentSvg } from "./agent.js";
import { SETTINGS_SECTIONS, settingsSection } from "./dock-state.js";
import { loginInline } from "./login-dialog.js";
import { GLOBAL, guide, hotkeysOf } from "./shortcuts.js";
import { renderGuide, tooltips } from "./shortcuts-sheet.js";
import { agentLines, fieldKeys, isDraft, isHeld, keycaps, move, putBody, recordKey, refusedRow, refusedSetting, setupLines, usedAgents } from "./settings-model.js";
import { googleAccounts, loginRow, pluginAccounts } from "./settings-accounts.js";
import { pluginSettings, sideOptions } from "./settings-plugins.js";
import { modeLine, nameFor } from "./welcome-model.js";

const UNREACHABLE = "Cleat isn’t answering";

async function api(path, init) {
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    return { ok: false, status: 0, body: { error: UNREACHABLE } };
  }
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

/**
 * Settings in `layer` (#settings in dock.html). `resized()` says the section's size changed, `close()`
 * asks the dock to gather it back into the notch, `mac` picks the keycaps. Gives back open(section),
 * shown, size(), picking(), onMessage(message) and offline().
 */
export function settingsPanel(doc, layer, { mac = false, resized = () => {}, close = () => {}, room = () => Infinity, pick = null } = {}) {
  const $ = (id) => doc.getElementById(id);
  const all = (selector) => layer.querySelectorAll(selector);
  const status = $("status");
  const list = $("workspaces");
  const rowTemplate = $("workspace-row");
  const accountTemplate = $("account-row");
  const tabs = new Map([...all("[data-tab]")].map((el) => [el.dataset.tab, el]));
  const panes = new Map([...all(".settings-section[data-section]")].map((el) => [el.dataset.section, el]));

  /** The page's settings: what the runner stored, plus the person's edits and unsent new rows. */
  let state = null;
  /** A workspace's name to whether its folder exists, from GET /api/workspaces. */
  let exists = new Map();
  /** For each workspace in the last PUT, its row on the page. */
  let sentRows = [];
  let saving = false;
  let again = false;
  /** The shortcut being recorded ("hotkey", "snipHotkey" or "chatHotkey"), or null. */
  let recording = null;
  /** GET /api/platform's answer, or null before it; and whether the runner answers now (the dock's socket is open). */
  let platform = null;
  let reachable = true;
  /** The plugins as last listed: what a side of the notch can open (D0060). */
  let sidePlugins = [];
  /** GET /api/agents' answer, or null before it (or from a runner without the route). */
  let agents = null;
  /** The section shown, and whether everything was asked of the runner once. */
  let section = null;
  let loaded = false;

  // ---------- the sections: one at a time ----------

  /** Shows one section: its pill chosen, its rows fading in once the island has its new shape (dock.css). */
  function show(next) {
    const key = settingsSection(next, section);
    section = key;
    for (const [name, tab] of tabs) {
      const on = name === key;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    // Shown again, a section's rows play their fade anew: they come into focus after the shape (settings.css).
    for (const [name, pane] of panes) pane.hidden = name !== key;
    const width = SETTINGS_SECTIONS.find((s) => s.key === key)?.width ?? SETTINGS_SECTIONS[0].width;
    layer.style.setProperty("--settings-w", `${width}px`);
    body.scrollTo({ top: 0 });
    resized();
  }

  for (const [name, tab] of tabs) {
    tab.addEventListener("click", () => show(name));
    // The pills are a tab list: the arrows move along it, Home and End to its ends.
    tab.addEventListener("keydown", (e) => {
      const keys = [...tabs.keys()];
      const at = keys.indexOf(name);
      const to = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? keys.length - 1 : null;
      if (to === null) return;
      e.preventDefault();
      const next = keys[(to + keys.length) % keys.length];
      show(next);
      tabs.get(next).focus();
    });
  }
  // A long section goes on under the head: a hairline there while it does.
  const body = layer.querySelector(".settings-body");
  body.addEventListener("scroll", () => body.toggleAttribute("data-above", body.scrollTop > 0), { passive: true });
  $("settings-close").addEventListener("click", () => close());

  // ---------- status and errors ----------

  let quietTimer = 0;
  function showStatus(text, tone) {
    clearTimeout(quietTimer);
    status.textContent = text;
    status.dataset.tone = tone;
    status.title = text;
    status.classList.remove("gone");
    if (tone === "saved") quietTimer = setTimeout(() => status.classList.add("gone"), 1600);
  }

  function clearErrors() {
    for (const el of all(".field-error")) {
      el.hidden = true;
      el.textContent = "";
    }
    for (const el of all("[aria-invalid]")) el.removeAttribute("aria-invalid");
  }

  /** Shows a 400's error at the most precise element its field names, on its section; in the head when none matches. */
  function showFieldError(field, error, { stay = false, rows = sentRows } = {}) {
    if (!stay) clearErrors();
    const text = refusedSetting(field, error);
    for (const key of fieldKeys(field, rows)) {
      const target = layer.querySelector(`[data-field="${CSS.escape(key)}"]`);
      const slot = layer.querySelector(`[data-error-for="${CSS.escape(key)}"]`) ?? target?.closest(".workspace")?.querySelector(".field-error");
      if (!target && !slot) continue;
      if (target) target.setAttribute("aria-invalid", "true");
      if (slot) {
        slot.textContent = text;
        slot.hidden = false;
        if (!slot.id) slot.id = `error-${key.replace(/\./g, "-")}`;
        target?.setAttribute("aria-errormessage", slot.id);
      }
      // The error's own section, if another one shows.
      const pane = (target ?? slot).closest(".settings-section[data-section]");
      if (stay) return;
      if (pane && pane.dataset.section !== section) show(pane.dataset.section);
      if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
      showStatus("Not saved", "error");
      return;
    }
    showStatus(`Not saved: ${text}`, "error");
  }

  /** Each refused row's error, on its row (a render or a save clears them). Its index on the page is its own. */
  function showHeld() {
    if (!state) return;
    const rows = state.workspaces.map((_, i) => i);
    state.workspaces.forEach((w, i) => {
      if (typeof w.refused === "string") showFieldError(w.refusedField ?? `workspaces.${i}.name`, w.refused, { stay: true, rows });
    });
  }

  // ---------- saving ----------

  /** Puts the whole state; one PUT at a time, and the newest state again when edits came meanwhile. */
  async function save() {
    if (!state) return;
    if (saving) {
      again = true;
      return;
    }
    saving = true;
    const { body, rows } = putBody(state);
    sentRows = rows;
    const res = await api("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    saving = false;
    if (again) {
      again = false;
      void save();
      return;
    }
    if (res.ok && res.body) {
      adopt(res.body);
      clearErrors();
      showHeld();
      if (state.workspaces.some((w) => typeof w.refused === "string")) showStatus("Saved, but a workspace needs fixing", "error");
      else showStatus("Saved", "saved");
      void loadExists();
    } else if (res.status === 400 && res.body) {
      const row = refusedRow(res.body.field, rows);
      const w = row >= 0 ? state.workspaces[row] : null;
      if (w && !isHeld(w)) {
        // Held back until it is changed, with its error on it, and the rest saved without it.
        w.refused = res.body.error ?? "";
        w.refusedField = String(res.body.field).replace(/^workspaces[.[]\d+\]?/, `workspaces.${row}`);
        void save();
        return;
      }
      showFieldError(res.body.field, res.body.error);
    } else {
      clearErrors();
      showStatus(`Not saved: ${res.body?.error ?? `Cleat answered ${res.status}`}`, "error");
    }
  }

  /** Takes the runner's stored settings into the page. */
  function adopt(stored) {
    // Rows still being written, or refused, were not sent: they stay where they are.
    const drafts = state ? state.workspaces.map((w, i) => (isHeld(w) ? [i, w] : null)).filter(Boolean) : [];
    const workspaces = Array.isArray(stored.workspaces) ? stored.workspaces.map((w) => ({ ...w, saved: { ...w } })) : [];
    for (const [i, w] of drafts) {
      // A refused row was sent as it was saved: the runner's copy of that is where the row stays.
      const at = w.saved ? workspaces.findIndex((x) => x.name === w.saved.name && x.path === w.saved.path) : -1;
      if (at >= 0) {
        workspaces[at] = { ...w, saved: workspaces[at].saved };
        continue;
      }
      if (w.saved) delete w.saved;
      workspaces.splice(Math.min(i, workspaces.length), 0, w);
    }
    // Settings from before the chat's hotkey have none: its default, which the next save stores.
    const shell = stored.shell ? { ...stored.shell, ...(stored.shell.chatHotkey ? {} : { chatHotkey: hotkeysOf(stored.shell, mac).chatHotkey }) } : null;
    state = { theme: stored.theme, permissionMode: stored.permissionMode, agent: stored.agent, workspaces, shell, port: stored.port };
    // A runner from before the notch's sides sends none, and is sent none.
    if (stored.notchSides) state.notchSides = { ...stored.notchSides };
    window.cleatTheme?.apply(state.theme);
    render();
  }

  async function loadExists() {
    const res = await api("/api/workspaces");
    if (!res.ok || !Array.isArray(res.body?.workspaces)) return;
    exists = new Map(res.body.workspaces.map((w) => [w.name, { path: w.path, exists: w.exists }]));
    renderWorkspaces();
  }

  // ---------- drawing ----------

  function render() {
    if (!state) return;
    layer.removeAttribute("aria-busy");
    for (const input of all('input[name="theme"]')) input.checked = input.value === state.theme;
    for (const input of all('input[name="permissionMode"]')) input.checked = input.value === state.permissionMode;
    // A runner from before agents sends none: Claude Code, as it runs.
    for (const input of all('input[name="agent"]')) input.checked = input.value === (state.agent ?? "claude");
    renderWorkspaces();
    renderShell();
    renderSetup();
    renderAgents();
    renderSides();
    // What the permissions mean for the agent tasks run on, and for another one a workspace names (D0012).
    $("mode-help").textContent = usedAgents(state).map((a) => modeLine(a, state.permissionMode)).join(" ");
    $("port").textContent = String(state.port ?? "");
  }

  const setupList = $("setup");
  const setupTemplate = $("setup-row");

  function renderSetup() {
    const lines = setupLines(platform, reachable, state?.shell ?? null);
    while (setupList.children.length > lines.length) setupList.lastElementChild.remove();
    while (setupList.children.length < lines.length) setupList.append(setupTemplate.content.firstElementChild.cloneNode(true));
    lines.forEach((line, i) => {
      const li = setupList.children[i];
      li.dataset.setup = line.key;
      li.dataset.tone = line.tone;
      li.querySelector(".setup-name").textContent = line.name;
      li.querySelector(".setup-detail").textContent = line.detail;
      li.querySelector(".setup-value").textContent = line.value;
      const button = li.querySelector(".setup-action");
      button.hidden = !line.action;
      button.dataset.action = line.action ?? "";
      button.textContent = line.actionLabel ?? "";
    });
  }

  setupList.addEventListener("click", async (e) => {
    const button = e.target.closest(".setup-action");
    if (!button || button.dataset.action !== "open_screen_recording") return;
    const error = $("setup-error");
    button.disabled = true;
    const res = await api("/api/platform/open-screen-recording", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    button.disabled = false;
    if (res.ok) {
      error.hidden = true;
      showStatus("Opened System Settings", "saved");
    } else {
      error.textContent = `Couldn’t open System Settings: ${res.body?.error ?? `Cleat answered ${res.status}`}.`;
      error.hidden = false;
    }
  });

  // ---------- sign-ins, each in its row (D0077, D0085) ----------

  /** key ("agent:claude", "google", "plugin:<id>", "choose:<id>") -> the sign-in drawn in that row's slot. */
  const logins = new Map();

  /**
   * The sign-in of one row, made once for its slot. `onDone()` asks again what the row shows (the
   * agents, the accounts, the plugins), after which the row's own state says how it went. `own`: the
   * slot says the status and has Try again itself (a row whose line isn't the sign-in's).
   */
  function rowLogin(key, slot, target, onDone, own = false) {
    const had = logins.get(key);
    if (had && had.slot === slot) return had;
    const row = { slot, target, login: null };
    row.inline = loginInline(doc, slot, {
      own,
      onChange: (l) => {
        row.login = l;
        drawLogins();
      },
      onEnd: async (l) => {
        if (l.status === "done") {
          await onDone();
          if (row.login === l) row.login = null;
        }
        drawLogins();
      },
    });
    logins.set(key, row);
    return row;
  }

  /** The button of a row with a sign-in: start it, cancel it while it runs, or start it again after it failed. */
  async function press(row, action) {
    if (action === "cancel") return row.inline.cancel();
    const started = await row.inline.start(row.target);
    if (started.error) showStatus(`Didn’t start the sign-in: ${started.error}`, "error");
  }

  function drawLogins() {
    renderAgents();
    renderGoogleLogin();
    renderPluginAccounts(sidePlugins);
    resized();
  }

  const agentList = $("agents");

  /** The rows of `into`, one per item, made from the account-row template as many as needed. */
  function accountRows(into, items) {
    while (into.children.length > items.length) into.lastElementChild.remove();
    while (into.children.length < items.length) into.append(accountTemplate.content.firstElementChild.cloneNode(true));
    return [...into.children];
  }

  /** Draws one account row: its name stays, its line, tone and button follow `v` (loginRow). */
  function drawAccount(li, v, name) {
    li.dataset.tone = v.tone;
    li.querySelector(".account-line").textContent = v.line;
    const button = li.querySelector(".account-action");
    button.hidden = !v.action;
    button.dataset.action = v.action ?? "";
    button.textContent = v.actionLabel ?? "";
    button.classList.toggle("primary", v.tone === "bad" && v.action !== "cancel");
    button.classList.toggle("quiet", v.tone === "ok" || v.action === "cancel");
    button.setAttribute("aria-label", `${v.actionLabel ?? ""} ${name}`.trim());
  }

  /** Accounts → the agents (D0082): each its glyph and name, whether it is signed in, and Sign in. */
  function renderAgents() {
    const lines = agentLines(agents, reachable, usedAgents(state));
    accountRows(agentList, lines).forEach((li, i) => {
      const line = lines[i];
      li.dataset.agent = line.key;
      const name = li.querySelector(".account-name");
      if (name.dataset.agent !== line.key) {
        name.dataset.agent = line.key;
        name.replaceChildren(agentSvg(doc, line.key), line.name);
      }
      li.title = line.detail;
      const row = rowLogin(`agent:${line.key}`, li.querySelector(".account-slot"), { agent: line.key }, loadAgents);
      drawAccount(li, loginRow(row.login, line), line.name);
    });
  }

  agentList.addEventListener("click", (e) => {
    const button = e.target.closest(".account-action");
    const agent = button?.closest("[data-agent]")?.dataset.agent;
    if (!button?.dataset.action || (agent !== "claude" && agent !== "codex")) return;
    void press(logins.get(`agent:${agent}`), button.dataset.action);
  });

  // Accounts → the plugins' own sign-ins: Connect, drawn in the plugin's row.
  const drawPluginAccounts = pluginAccounts($("plugin-accounts"), accountTemplate, {
    login: (id, slot) => logins.get(`plugin:${id}`)?.login ?? rowLogin(`plugin:${id}`, slot, { plugin: id }, () => plugins.load()).login,
    onPress: (id, action) => void press(logins.get(`plugin:${id}`), action),
  });
  function renderPluginAccounts(list) {
    drawPluginAccounts(list);
  }

  async function loadAgents() {
    const res = await api("/api/agents");
    agents = res.ok && Array.isArray(res.body?.agents) ? res.body : null;
    if (res.status === 0) reachable = false;
    renderAgents();
  }

  async function loadPlatform() {
    const res = await api("/api/platform");
    // An older runner has no such route: the section says it can't tell.
    platform = res.ok && res.body?.runner ? res.body : null;
    reachable = res.status !== 0;
    renderSetup();
  }

  // ---------- workspaces ----------

  function renderWorkspaces() {
    if (!state) return;
    const rows = state.workspaces;
    while (list.children.length > rows.length) list.lastElementChild.remove();
    while (list.children.length < rows.length) list.append(rowTemplate.content.firstElementChild.cloneNode(true));
    rows.forEach((w, i) => {
      const li = list.children[i];
      li.dataset.field = `workspaces.${i}`;
      const name = li.querySelector(".name");
      const path = li.querySelector(".path");
      const mode = li.querySelector(".mode");
      const error = li.querySelector(".field-error");
      name.dataset.field = `workspaces.${i}.name`;
      path.dataset.field = `workspaces.${i}.path`;
      mode.dataset.field = `workspaces.${i}.permissionMode`;
      error.id = `workspace-error-${i}`;
      // Rows are reused by place: a row's error is drawn again from its own state (showHeld, below).
      error.hidden = true;
      error.textContent = "";
      for (const el of li.querySelectorAll("[aria-invalid]")) el.removeAttribute("aria-invalid");
      // Never overwrite what the person is typing in.
      if (doc.activeElement !== name) name.value = w.name;
      if (doc.activeElement !== path) path.value = w.path;
      mode.value = w.permissionMode ?? "";
      const agent = li.querySelector(".agent");
      agent.dataset.field = `workspaces.${i}.agent`;
      agent.value = w.agent ?? "";
      li.querySelector(".up").disabled = i === 0;
      li.querySelector(".down").disabled = i === rows.length - 1;
      const mark = li.querySelector(".exists");
      const known = exists.get(w.name.trim());
      if (known && known.path === w.path.trim()) {
        mark.textContent = known.exists ? "" : "Not found";
        mark.dataset.exists = String(known.exists);
      } else {
        mark.textContent = "";
        delete mark.dataset.exists;
      }
    });
    $("workspaces-empty").hidden = rows.length > 0;
    showHeld();
  }

  function renderShell() {
    const shell = state.shell;
    for (const button of all("[data-shortcut]")) {
      const key = button.dataset.shortcut;
      button.disabled = !shell;
      button.dataset.recording = String(recording === key);
      const caps = button.querySelector(".keycaps");
      if (recording === key) caps.replaceChildren(Object.assign(doc.createElement("span"), { className: "muted", textContent: "Press the keys…" }));
      else drawCaps(caps, shell ? keycaps(shell[key], mac) : []);
    }
    for (const input of all("[data-switch]")) {
      input.disabled = !shell;
      input.checked = Boolean(shell?.[input.dataset.switch]);
    }
    // The tray's words (shell/src/dock.ts, showDockLabel): only a screen with a notch has one to show it in.
    $("show-dock").textContent = doc.querySelector(".island[data-notch]") ? "Show Cleat in the notch" : "Show Cleat at the top of the screen";
    const missing = $("shell-missing");
    missing.hidden = Boolean(shell);
    missing.replaceChildren("The app isn’t running, so its keys, the notch and starting at login can’t be changed. In a terminal: ", Object.assign(doc.createElement("span"), { className: "mono", textContent: "cleat up" }));
  }

  /** What each side of the notch opens. The options follow the plugins; the select's own button stays (its shown choice). */
  function renderSides() {
    for (const select of all("[data-side]")) {
      const chosen = state?.notchSides?.[select.dataset.side];
      select.disabled = !chosen;
      const options = sideOptions(sidePlugins, chosen);
      const key = JSON.stringify(options);
      if (select.dataset.options !== key) {
        select.dataset.options = key;
        for (const old of select.querySelectorAll("option")) old.remove();
        select.append(...options.map((o) => Object.assign(doc.createElement("option"), { value: o.value, textContent: o.label })));
      }
      select.value = chosen ?? "sessions";
      // A side that opens a plugin's tab is drawn a little stronger than one left on the sessions.
      const tile = select.closest(".side-tile");
      if (tile) tile.dataset.opens = select.value === "sessions" ? "sessions" : "plugin";
    }
  }

  function drawCaps(into, caps) {
    if (caps.length === 0) {
      into.replaceChildren(Object.assign(doc.createElement("span"), { className: "muted", textContent: "None" }));
      return;
    }
    into.replaceChildren(...caps.map((cap) => Object.assign(doc.createElement("kbd"), { textContent: cap })));
  }

  // ---------- the controls ----------

  for (const input of all('input[name="theme"]')) {
    input.addEventListener("change", () => {
      if (!state) return;
      state.theme = input.value;
      // The pages take the theme before the runner answers; the notch stays black.
      window.cleatTheme?.apply(state.theme);
      void save();
    });
  }
  for (const input of all('input[name="permissionMode"]')) {
    input.addEventListener("change", () => {
      if (!state) return;
      state.permissionMode = input.value;
      void save();
    });
  }
  for (const input of all('input[name="agent"]')) {
    input.addEventListener("change", () => {
      if (!state) return;
      state.agent = input.value;
      renderAgents();
      void save();
    });
  }

  const rowIndex = (el) => [...list.children].indexOf(el.closest(".workspace"));
  list.addEventListener("input", (e) => {
    if (!state) return;
    const i = rowIndex(e.target);
    if (i < 0) return;
    if (e.target.classList.contains("name")) state.workspaces[i].name = e.target.value;
    else if (e.target.classList.contains("path")) state.workspaces[i].path = e.target.value;
    else return;
    delete state.workspaces[i].refused;
    delete state.workspaces[i].refusedField;
    // The folder check was for the saved path: it comes back once this one is saved.
    renderWorkspaces();
  });
  list.addEventListener("change", (e) => {
    const i = rowIndex(e.target);
    if (i < 0) return;
    // What the field shows is what is saved, even if a message from elsewhere came in while typing.
    const li = list.children[i];
    state.workspaces[i].name = li.querySelector(".name").value;
    state.workspaces[i].path = li.querySelector(".path").value;
    delete state.workspaces[i].refused;
    delete state.workspaces[i].refusedField;
    if (e.target.classList.contains("mode")) {
      if (e.target.value) state.workspaces[i].permissionMode = e.target.value;
      else delete state.workspaces[i].permissionMode;
    }
    if (e.target.classList.contains("agent")) {
      if (e.target.value) state.workspaces[i].agent = e.target.value;
      else delete state.workspaces[i].agent;
      renderAgents();
    }
    // A new row is sent once it has a name and a folder: until then there is nothing to save.
    if (isDraft(state.workspaces[i])) return;
    void save();
  });
  list.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    const i = rowIndex(button);
    if (button.classList.contains("remove")) {
      const draft = isHeld(state.workspaces[i]);
      state.workspaces.splice(i, 1);
      renderWorkspaces();
      (list.children[Math.min(i, list.children.length - 1)]?.querySelector(".remove") ?? $("add-workspace")).focus();
      if (!draft) void save();
      return;
    }
    const to = button.classList.contains("up") ? i - 1 : button.classList.contains("down") ? i + 1 : -1;
    if (to < 0 || to >= state.workspaces.length) return;
    state.workspaces = move(state.workspaces, i, to);
    renderWorkspaces();
    // The focus goes with the row; at the end of the list it moves to the other arrow.
    const moved = list.children[to];
    const same = moved.querySelector(button.classList.contains("up") ? ".up" : ".down");
    (same.disabled ? moved.querySelector(button.classList.contains("up") ? ".down" : ".up") : same).focus();
    void save();
  });
  /** A blank row to type a name and a path into. */
  function addTypedRow() {
    if (!state) return;
    state.workspaces.push({ name: "", path: "", fresh: true });
    renderWorkspaces();
    list.lastElementChild.querySelector(".name").focus();
  }
  // With the shell's folder dialog (D0136), Add workspace is one pick: the folder, named after itself and
  // saved at once. Typing a path stays a click away; in a browser it is the only way.
  $("type-workspace").hidden = !pick;
  $("type-workspace").addEventListener("click", addTypedRow);
  $("add-workspace").addEventListener("click", async () => {
    if (!state) return;
    if (!pick) return addTypedRow();
    const picked = await pick().catch(() => null);
    if (!picked || !state) return;
    if (picked.error) return showFieldError("workspaces", picked.error);
    const at = state.workspaces.findIndex((w) => w.path === picked.path);
    if (at >= 0) {
      list.children[at]?.querySelector(".name").focus();
      return showStatus(`Already a workspace: ${state.workspaces[at].name}`, "saved");
    }
    state.workspaces.push({ name: nameFor(picked.path, state.workspaces.map((w) => w.name)), path: picked.path });
    renderWorkspaces();
    list.lastElementChild.querySelector(".name").focus();
    void save();
  });

  for (const input of all("[data-switch]")) {
    input.addEventListener("change", () => {
      if (!state?.shell) return;
      state.shell[input.dataset.switch] = input.checked;
      void save();
    });
  }

  function stopRecording() {
    recording = null;
    if (state) renderShell();
  }
  for (const button of all("[data-shortcut]")) {
    const key = button.dataset.shortcut;
    const error = layer.querySelector(`[data-error-for="shell.${key}"]`);
    button.addEventListener("click", () => {
      if (!state?.shell || recording === key) return;
      recording = key;
      renderShell();
    });
    button.addEventListener("blur", () => {
      if (recording === key) stopRecording();
    });
    button.addEventListener("keydown", (e) => {
      if (recording !== key) return;
      // Every key goes to the recording, Tab, Enter and Esc too (Esc alone keeps the old shortcut, and leaves Settings open).
      e.preventDefault();
      e.stopPropagation();
      const got = recordKey(e, mac);
      if (got.cancel) return stopRecording();
      if (got.pending) return;
      if (got.invalid) {
        error.textContent = got.invalid;
        error.hidden = false;
        return;
      }
      // Two the same: the shell could register only one. Said here at once; the runner refuses it too.
      const same = GLOBAL.find((g) => g.key !== key && state.shell[g.key]?.toLowerCase() === got.accelerator.toLowerCase());
      if (same) {
        error.textContent = `${same.name} already has these keys.`;
        error.hidden = false;
        button.setAttribute("aria-invalid", "true");
        showStatus("Not saved", "error");
        stopRecording();
        return;
      }
      error.hidden = true;
      state.shell[key] = got.accelerator;
      stopRecording();
      void save();
    });
  }

  // The plugins (D0057): a switch and a hotkey each, saved on their own route (PUT /api/plugins/:id).
  // A plugin that reads the linked Google accounts chooses them in its own row (D0081).
  let google = null;
  const plugins = pluginSettings(doc, $("plugins"), {
    filter: $("plugin-filter"),
    mac,
    taken: () => GLOBAL.map((g) => state?.shell?.[g.key]),
    say: (text, tone) => showStatus(text, tone),
    loginSlot: (id) => {
      const key = `choose:${id}`;
      const slot = logins.get(key)?.slot ?? doc.createElement("div");
      slot.className = "account-slot";
      return rowLogin(key, slot, { plugin: id }, () => plugins.load(), true).slot;
    },
    onLogin: (id) => void press(logins.get(`choose:${id}`), "start"),
    onPlugins: (next) => {
      sidePlugins = next;
      renderSides();
      renderPluginAccounts(next);
      google?.use(next);
      resized();
    },
  });
  for (const select of all("[data-side]")) {
    select.addEventListener("change", () => {
      if (!state?.notchSides) return;
      state.notchSides[select.dataset.side] = select.value;
      renderSides();
      void save();
    });
    // The whole tile picks (D0063): a click on it, away from its select, opens the select's list.
    select.closest(".side-tile")?.addEventListener("click", (e) => {
      if (select.disabled || select.contains(e.target)) return;
      e.preventDefault();
      select.focus();
      try {
        select.showPicker();
      } catch {
        // A browser that won't open it from here: the select has the focus, and the keys open it.
      }
    });
  }
  $("reload-plugins").addEventListener("click", () => void plugins.reload());

  // The Google accounts (D0081): linked in Google's row, removed on their own route.
  /** Whether Google's row shows a link's state now, rather than its own. */
  let googleLogin = false;
  const googleRow = rowLogin("google", $("google-slot"), { google: true }, () => google.load());
  google = googleAccounts(doc, $("google-accounts"), {
    link: $("link-google"),
    box: $("google-row"),
    help: $("google-help"),
    say: (text, tone) => showStatus(text, tone),
    onLink: () => void press(googleRow, googleRow.login?.status === "running" ? "cancel" : "start"),
    onRender: () => renderGoogleLogin(),
  });

  /** Google's row while a link runs: the sign-in's status in its line, Cancel or Try again on its button. */
  function renderGoogleLogin() {
    if (!google) return;
    const v = loginRow(googleRow.login, null);
    if (!v) {
      if (!googleLogin) return;
      googleLogin = false;
      delete $("link-google").closest(".google").dataset.tone;
      return google.render();
    }
    googleLogin = true;
    $("google-help").textContent = v.line;
    const link = $("link-google");
    link.textContent = v.actionLabel;
    link.classList.toggle("quiet", v.action === "cancel");
    $("link-google").closest(".google").dataset.tone = v.tone;
  }

  // The pages' keys, read-only under the recordable ones: the guide's list less its global part.
  $("page-keys").replaceChildren(renderGuide(doc, guide({ mac, global: false })));
  tooltips(doc, layer, { id: "settings-tip", enabled: () => !layer.hidden });

  // A sign-in's question, a plugin opened, a section's rows arriving: the island follows the shown section's size.
  const sized = new ResizeObserver(() => resized());
  sized.observe(layer);
  for (const pane of panes.values()) sized.observe(pane);

  // ---------- loading and following ----------

  async function load() {
    const res = await api("/api/settings");
    const failed = $("load-error");
    if (!res.ok || !res.body) {
      failed.textContent = `Couldn’t load your settings: ${res.body?.error ?? `Cleat answered ${res.status}`}. It tries again by itself.`;
      failed.hidden = false;
      return;
    }
    failed.hidden = true;
    adopt(res.body);
    void loadExists();
  }

  async function loadVersion() {
    const res = await api("/health");
    $("version").textContent = res.ok && res.body?.version ? res.body.version : "unknown";
  }

  function loadAll() {
    loaded = true;
    void load();
    void plugins.load();
    void google.load();
    void loadVersion();
    void loadPlatform();
    void loadAgents();
  }

  return {
    /** The section shown, or null before Settings was first opened. */
    get section() {
      return section;
    },
    /** Opens on `asked` (a section's key), else on the section shown last, else Accounts; the first time, everything is asked of the runner. */
    open(asked = null) {
      if (!loaded) loadAll();
      // Back from a terminal or the browser (a login, say): the agents' lines are asked again.
      else void loadAgents();
      show(asked);
    },
    /** The size the island takes for the section shown: its width, and the panel's height up to its most. */
    // The section's width, never wider than the page (a narrow browser at /settings: the shell's window is wider).
    size: () => ({ width: Math.min(SETTINGS_SECTIONS.find((s) => s.key === section)?.width ?? 0, room()), height: layer.offsetHeight }),
    /** True while a select's list is open: it may hang past the island, so the shell takes the mouse on all of it. */
    picking() {
      try {
        return [...all("select")].some((s) => s.matches(":open"));
      } catch {
        return false;
      }
    },
    /** True while a shortcut is being recorded: Esc is the recording's. */
    get recording() {
      return recording !== null;
    },
    /** The runner's messages on the dock's /ws. */
    onMessage(message) {
      if (!loaded || !message) return;
      if (message.type === "hello") {
        // Connected again: what changed while the dock was away.
        reachable = true;
        loadAll();
        return;
      }
      if (message.type === "plugins") {
        plugins.set(message.plugins);
        // What a link asks for follows the plugins that are on.
        void google.load();
        return;
      }
      if (message.type === "google_accounts") {
        google.set(message.accounts);
        return;
      }
      if (message.type === "login" && message.login) {
        for (const row of logins.values()) row.inline.update(message.login);
        return;
      }
      if (message.type === "platform" && message.platform) {
        platform = message.platform;
        reachable = true;
        renderSetup();
        return;
      }
      // An echo of a PUT still under way is taken from its answer instead.
      if (message.type !== "settings" || !message.settings || saving) return;
      adopt(message.settings);
      void loadExists();
    },
    /** The dock's socket closed (the runner stopped, or restarted): About says so until it is back. */
    offline() {
      if (!loaded) return;
      reachable = false;
      renderSetup();
      renderAgents();
    },
  };
}
