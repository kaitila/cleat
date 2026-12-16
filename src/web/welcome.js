// The welcome page (/welcome, D0079): the first-run window the shell opens after the install line, when
// the config is new or the agent isn't logged in. What `cleat setup` asks on a terminal, in four steps:
// log in to the agent (the sign-in dialog, D0077), pick workspaces (suggested folders, the OS's folder
// picker through the window's preload, or a typed path), keep or change the hotkeys, and turn plugins on
// and connect them, with the Google accounts Calendar and Codes use linked here as in Settings (D0081).
// Each change is saved at once, as in Settings (PUT /api/settings, the whole Settings;
// PUT /api/plugins/:id). Done (POST /api/welcome/done) takes the first run's mark away and closes it.
import { loginDialog } from "./login-dialog.js";
import { MAC } from "./keys.js";
import { GLOBAL, hotkeysOf } from "./shortcuts.js";
import { keycaps, putBody, recordKey } from "./settings-model.js";
import { googleAccounts } from "./settings-accounts.js";
import { pluginSettings } from "./settings-plugins.js";
import { folderRows, loginStep, typedPath, withFolder, withoutFolder } from "./welcome-model.js";

const $ = (id) => document.getElementById(id);
const main = document.querySelector(".welcome");
const status = $("status");
const folderList = $("folders");
const folderTemplate = $("folder-row");

/** The runner's settings as the page holds them. */
let state = null;
/** GET /api/welcome's answer: the agent, the home folder and the suggested folders. */
let welcome = null;
/** GET /api/agents' answer. */
let agents = null;
/** Every folder the list has shown, in the order it first showed it: rows never move. */
let known = [];
/** The shortcut being recorded, or null. */
let recording = null;
/** A PUT under way: a settings message meanwhile is its echo. */
let saving = false;

async function api(path, init) {
  try {
    const res = await fetch(path, init);
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, body: { error: "the runner is not reachable" } };
  }
}
const post = (path, body) => api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

let quietTimer = 0;
function showStatus(text, tone) {
  clearTimeout(quietTimer);
  status.textContent = text;
  status.dataset.tone = tone ?? "";
  status.classList.remove("gone");
  if (tone === "saved") quietTimer = setTimeout(() => status.classList.add("gone"), 1600);
}

function fieldError(key, text) {
  const slot = document.querySelector(`[data-error-for="${CSS.escape(key)}"]`);
  if (!slot) return;
  slot.textContent = text ?? "";
  slot.hidden = !text;
}

// ---------- saving ----------

let chain = Promise.resolve(true);
/** PUTs the whole settings, one at a time; true when the runner stored them. */
function save() {
  const run = chain.then(send);
  chain = run.catch(() => false);
  return run;
}

async function send() {
  if (!state) return false;
  saving = true;
  const res = await api("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(putBody(state).body) });
  saving = false;
  if (res.ok && res.body) {
    adopt(res.body);
    fieldError("workspaces", "");
    showStatus("Saved", "saved");
    return true;
  }
  const why = res.body?.error ?? `the runner answered ${res.status}`;
  if (String(res.body?.field ?? "").startsWith("workspaces")) fieldError("workspaces", why);
  showStatus(`Not saved: ${why}`, "error");
  return false;
}

function adopt(stored) {
  const shell = stored.shell ? { ...stored.shell, chatHotkey: hotkeysOf(stored.shell, MAC).chatHotkey } : null;
  state = { theme: stored.theme, permissionMode: stored.permissionMode, agent: stored.agent, workspaces: (stored.workspaces ?? []).map((w) => ({ ...w })), shell, port: stored.port };
  if (stored.notchSides) state.notchSides = { ...stored.notchSides };
  for (const w of state.workspaces) if (!known.includes(w.path)) known.push(w.path);
  render();
}

// ---------- drawing ----------

function render() {
  if (!state) return;
  main.removeAttribute("aria-busy");
  renderLogin();
  renderFolders();
  renderShell();
}

function renderLogin() {
  const step = loginStep(agents, welcome?.agent ?? state?.agent ?? "claude");
  const row = $("login-step");
  row.dataset.tone = step.done ? "ok" : agents ? "bad" : "unknown";
  $("agent-name").textContent = step.done ? `${step.name}: logged in` : `Log in to ${step.name}`;
  $("agent-detail").textContent = step.detail;
  const button = $("agent-login");
  button.hidden = !step.action;
}

function renderFolders() {
  const rows = folderRows(known, state.workspaces, welcome?.home ?? "");
  while (folderList.children.length > rows.length) folderList.lastElementChild.remove();
  while (folderList.children.length < rows.length) folderList.append(folderTemplate.content.firstElementChild.cloneNode(true));
  rows.forEach((row, i) => {
    const li = folderList.children[i];
    li.dataset.path = row.path;
    // On, a folder shows its workspace's name; off, its own.
    li.querySelector(".folder-name").textContent = row.on ? row.name : (row.path.split("/").filter(Boolean).pop() ?? row.label);
    li.querySelector(".folder-path").textContent = row.label;
    const input = li.querySelector(".switch");
    input.checked = row.on;
    input.setAttribute("aria-label", `Use ${row.label} as a workspace`);
  });
  $("folders-empty").hidden = rows.length > 0;
}

function renderShell() {
  const shell = state.shell;
  for (const button of document.querySelectorAll("[data-shortcut]")) {
    const key = button.dataset.shortcut;
    button.disabled = !shell;
    button.dataset.recording = String(recording === key);
    const caps = button.querySelector(".keycaps");
    if (recording === key) caps.replaceChildren(Object.assign(document.createElement("span"), { className: "muted", textContent: "Press the keys…" }));
    else {
      const keys = shell ? keycaps(shell[key], MAC) : [];
      caps.replaceChildren(...(keys.length ? keys.map((k) => Object.assign(document.createElement("kbd"), { textContent: k })) : [Object.assign(document.createElement("span"), { className: "muted", textContent: "None" })]));
    }
  }
  $("shell-missing").hidden = Boolean(shell);
}

// ---------- 1. Log in ----------

const login = loginDialog(document, $("login"), {
  onEnd: (l) => {
    if ("agent" in l.target) void loadAgents();
  },
});

async function signIn(target) {
  const started = await login.start(target);
  if (started.error) showStatus(`Can't start the sign-in: ${started.error}`, "error");
}

$("agent-login").addEventListener("click", () => void signIn({ agent: welcome?.agent ?? state?.agent ?? "claude" }));

async function loadAgents() {
  const res = await api("/api/agents");
  agents = res.ok && Array.isArray(res.body?.agents) ? res.body : agents;
  if (state) renderLogin();
}

// ---------- 2. Workspaces ----------

folderList.addEventListener("change", (e) => {
  const input = e.target.closest(".switch");
  const path = input?.closest(".folder")?.dataset.path;
  if (!state || !path) return;
  state.workspaces = input.checked ? withFolder(state.workspaces, path) : withoutFolder(state.workspaces, path);
  renderFolders();
  void save();
});

/** Adds a folder to the list, on: saved at once; a folder the runner refuses (not there, say) goes again. */
async function addFolder(path) {
  if (!state || !path) return false;
  const wasKnown = known.includes(path);
  if (!wasKnown) known.push(path);
  const before = state.workspaces;
  state.workspaces = withFolder(state.workspaces, path);
  renderFolders();
  if (await save()) return true;
  if (!wasKnown) known = known.filter((p) => p !== path);
  state.workspaces = before;
  renderFolders();
  return false;
}

$("add-folder").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("folder-path");
  const path = typedPath(input.value, welcome?.home ?? "");
  if (!path) return input.focus();
  if (!path.startsWith("/")) return fieldError("workspaces", "Type the folder's whole path, from / (or ~ for your home folder).");
  if (await addFolder(path)) input.value = "";
});

// The OS's folder dialog, when the shell's window gives the page one (welcome-preload.ts).
const picker = window.cleatWelcome?.pickFolder;
$("pick-folder").hidden = typeof picker !== "function";
$("pick-folder").addEventListener("click", async () => {
  const picked = await picker().catch(() => null);
  if (!picked) return;
  if (picked.error) return fieldError("workspaces", `${picked.error[0].toUpperCase()}${picked.error.slice(1)}.`);
  await addFolder(picked.path);
});

// ---------- 3. Hotkeys ----------

function stopRecording() {
  recording = null;
  if (state) renderShell();
}
for (const button of document.querySelectorAll("[data-shortcut]")) {
  const key = button.dataset.shortcut;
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
    // Every key goes to the recording; Esc alone keeps the old one.
    e.preventDefault();
    e.stopPropagation();
    const got = recordKey(e, MAC);
    if (got.cancel) return stopRecording();
    if (got.pending) return;
    if (got.invalid) return fieldError(`shell.${key}`, got.invalid);
    const same = GLOBAL.find((g) => g.key !== key && state.shell[g.key]?.toLowerCase() === got.accelerator.toLowerCase());
    if (same) {
      fieldError(`shell.${key}`, `This is already the ${same.name} shortcut.`);
      return stopRecording();
    }
    fieldError(`shell.${key}`, "");
    state.shell[key] = got.accelerator;
    stopRecording();
    void save();
  });
}

// ---------- 4. Plugins ----------

const plugins = pluginSettings(document, $("plugins"), {
  mac: MAC,
  taken: () => GLOBAL.map((g) => state?.shell?.[g.key]),
  say: (text, tone) => showStatus(text, tone),
  onLogin: (id) => void signIn({ plugin: id }),
});

// The Google accounts, as Settings → Accounts has them (D0081).
const google = googleAccounts(document, $("google-accounts"), {
  link: $("link-google"),
  note: $("google-asks"),
  say: (text, tone) => showStatus(text, tone),
  onLink: () => void signIn({ google: true }),
});

// ---------- Done ----------

$("done").addEventListener("click", async () => {
  const button = $("done");
  button.disabled = true;
  await chain;
  const res = await post("/api/welcome/done", {});
  button.disabled = false;
  if (!res.ok) return showStatus(`Not done: ${res.body?.error ?? `the runner answered ${res.status}`}`, "error");
  // The shell's window closes; a browser's tab may not let a page close it.
  window.close();
  $("done-note").hidden = false;
});

// ---------- loading and following ----------

async function load() {
  const [settings, first] = await Promise.all([api("/api/settings"), api("/api/welcome")]);
  if (!settings.ok || !settings.body) {
    $("load-error").textContent = `Cleat's settings can't be loaded: ${settings.body?.error ?? `the runner answered ${settings.status}`}.`;
    $("load-error").hidden = false;
    return;
  }
  $("load-error").hidden = true;
  if (first.ok && first.body) {
    welcome = first.body;
    // The workspaces first, then the suggestions: the order they keep.
    known = [...(settings.body.workspaces ?? []).map((w) => w.path), ...welcome.suggestions.filter((p) => !known.includes(p))];
  }
  adopt(settings.body);
}

let attempt = 0;
function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.addEventListener("open", () => {
    if (attempt > 0) {
      void load();
      void loadAgents();
      void plugins.load();
      void google.load();
    }
    attempt = 0;
  });
  ws.addEventListener("message", (e) => {
    let message;
    try {
      message = JSON.parse(e.data);
    } catch {
      return;
    }
    if (message?.type === "plugins") {
      plugins.set(message.plugins);
      void google.load();
    } else if (message?.type === "google_accounts") google.set(message.accounts);
    else if (message?.type === "login" && message.login) login.update(message.login);
    else if (message?.type === "settings" && message.settings && !saving) adopt(message.settings);
  });
  ws.addEventListener("close", () => {
    setTimeout(connect, Math.min(5000, 500 * 2 ** attempt));
    attempt += 1;
  });
}

void load();
void loadAgents();
void plugins.load();
void google.load();
// Back from the browser's sign-in page: the agent's line is asked again.
window.addEventListener("focus", () => void loadAgents());
connect();
