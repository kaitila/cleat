// The first run in the island (D0085, D0079): it goes on from where the terminal's setup ended ("Cleat is
// ready", D0094), one step at a time, and only the steps still to answer: Sign in, Workspaces (with what
// tasks may do by themselves), Plugins with their accounts, and the first task (welcome-model.js says
// which, and what each says). Each step is laid out at its own width in #first and measured, so the island
// (dock.js) takes its exact size. Each change saves at once, as Settings does (PUT /api/settings, the whole
// Settings), and sign-ins are Settings' own (POST /api/logins, D0077), drawn in their row (loginInline).
// Where the person is is kept in this browser (KEPT), so a restart goes on there. The pop-up opening from
// the last step, or its Later, takes the first run's mark away (POST /api/welcome/done).
// Text from the runner is set as text, never as markup.
import { DOCK_SIZES, FIRST_WIDTHS } from "./dock-state.js";
import { setMove } from "./ledge.js";
import { loginInline, loginOver } from "./login-dialog.js";
import { hotkeysOf } from "./shortcuts.js";
import { keycaps, putBody } from "./settings-model.js";
import { accountsFor, accountState, agentState, doneWords, dotsOf, FIRST_ORDER, firstSteps, folderRows, modeLine, nextStep, pluginChoices, refusedWords, resumeSteps, signInAgents, signInLine, signInRow, taskNeeds, typedPath, withFolder, withoutFolder } from "./welcome-model.js";

/** How long "Signed in" shows before the island moves on by itself, and "You're set" before it gathers back. */
export const SIGNED_IN_MS = 900;
export const DONE_MS = 2400;
/** Opened by itself, the island takes the keyboard: an Enter meant for the terminal does nothing for this long. */
export const ARM_MS = 1000;
/** The mark falls onto its ledge once the island has most of its shape. */
export const GREET_MS = 320;
/** Where the person is, in this browser's storage: { steps, at }. Gone once the first run is over. */
export const KEPT = "cleat-first-run";
const GOOGLE = "google";

async function api(path, init) {
  try {
    const res = await fetch(path, init);
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => null), error: `Cleat answered ${res.status}` };
  } catch {
    return { ok: false, status: 0, body: null, error: "Cleat isn't answering. Try again in a moment" };
  }
}
const send = (method, path, body) => api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const why = (res) => res.body?.error ?? res.error;

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
function readKept() {
  try {
    return JSON.parse(storage()?.getItem(KEPT) ?? "null");
  } catch {
    return null;
  }
}
function keep(value) {
  try {
    if (value) storage()?.setItem(KEPT, JSON.stringify(value));
    else storage()?.removeItem(KEPT);
  } catch {
    // Not kept: a restart starts at the first step not answered yet.
  }
}

/**
 * The first run in `layer` (#first). `show()` grows the island into it, `hide()` gathers it back into the
 * notch, `resized()` says the step's size changed, `shown()` whether the island is on it now, `keys()`
 * opens Settings on its Keys; `pick` is the OS's folder dialog, or null in a browser (then a path is
 * typed); `browser`: the page is in a browser, where the pop-up is a page of its own.
 */
export function firstRun(doc, layer, { show, hide, resized, shown, keys = () => {}, pick = null, browser = false, mac = false }) {
  const $ = (id) => doc.getElementById(id);
  const dots = $("first-dots");
  const views = new Map([...layer.querySelectorAll(".first-step")].map((el) => [el.dataset.step, el]));

  /** True while the first run isn't over: tucked away, the notch opens on it again. */
  let due = false;
  let step = null;
  let steps = [];
  /** Only the agent is signed out: the config isn't new, and Sign in is the one step. */
  let again = false;
  let welcome = null;
  let settings = null;
  let agents = null;
  let plugins = [];
  let google = [];
  /** GET /api/platform: whether the app runs, and whether its keys are its own. */
  let platform = null;
  /** Every folder the list has shown, in the order it first did: rows never move. */
  let known = [];
  /** The folder switched on for the person, the one last worked in, until they change or pass the step: not stored yet. */
  let proposed = null;
  /** Sent back to a step from the last one: it goes there again, not through the steps between. */
  let backTo = null;
  let timer = 0;
  let armedAt = 0;

  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const say = (el, text) => {
    el.textContent = text ?? "";
    el.hidden = !text;
  };
  const agent = () => settings?.agent ?? welcome?.agent ?? "claude";
  const word = (button, text) => void (button.querySelector("[data-word]").textContent = text);

  /** The runner can't be reached (setAway). */
  let away = false;
  /** A row's sign-in, as the row says it: one lost with the runner only once the runner is back. */
  const said = (login) => (away && loginOver(login) ? null : login);

  // ---------- the steps ----------

  function renderDots() {
    const wanted = dotsOf(steps, step);
    dots.hidden = wanted.length === 0;
    if (!wanted.length) return dots.replaceChildren();
    dots.setAttribute("aria-label", `Step ${wanted.findIndex((d) => d.current) + 1} of ${wanted.length}`);
    // The same dots from step to step, so the pill slides along them.
    while (dots.children.length > wanted.length) dots.lastElementChild.remove();
    while (dots.children.length < wanted.length) dots.append(h("span", "first-dot"));
    wanted.forEach((d, i) => {
      dots.children[i].toggleAttribute("data-current", d.current);
      dots.children[i].toggleAttribute("data-past", d.past);
    });
  }

  /** The step before goes out of sight quickly, over the one that comes in. */
  function leave(el) {
    el.classList.add("leaving");
    void Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => {
      if (!el.classList.contains("leaving")) return;
      el.classList.remove("leaving");
      el.hidden = true;
    });
  }

  function go(next) {
    clearTimeout(timer);
    timer = 0;
    const before = views.get(step);
    step = next;
    if (!steps.includes(next)) steps = FIRST_ORDER.filter((s) => s === next || steps.includes(s));
    place();
    const view = views.get(next);
    if (before && before !== view) leave(before);
    view.classList.remove("leaving");
    view.hidden = false;
    layer.style.setProperty("--first-half", `${FIRST_WIDTHS[next] / 2}px`);
    renderDots();
    render();
    resized();
    // The step itself, not its button: a screen reader hears it. Enter is its primary button's (below).
    if (shown()) view.focus({ preventScroll: true });
    if (next === "task") void refresh();
  }

  /** Keeps where the person is, and a path half typed, for a page that starts over. */
  function place() {
    if (welcome?.firstRun && step !== "done") keep({ steps, at: step, typed: typed.value });
  }

  function forward() {
    if (again) return end();
    const next = backTo ?? nextStep(steps, step);
    backTo = null;
    go(next);
  }

  function render() {
    if (!welcome || !settings) return;
    if (step === "signin") renderSignIn();
    else if (step === "workspaces") renderFolders();
    else if (step === "plugins") renderPlugins();
    else if (step === "task") renderTask();
    else if (step === "done") renderDone();
  }

  // The keyboard alone gets through: Enter presses the step's primary button from anywhere that isn't a
  // control of its own, and the arrows go along a list's switches.
  doc.addEventListener("keydown", (e) => {
    if (!shown() || away || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const on = e.target instanceof Element ? e.target : null;
    const view = views.get(step);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (on?.matches("input:not([type=checkbox])")) return;
      const switches = [...view.querySelectorAll(".switch")].filter((el) => el.offsetParent);
      const to = switches[switches.indexOf(on) + (e.key === "ArrowDown" ? 1 : -1)];
      if (!to) return;
      e.preventDefault();
      return to.focus();
    }
    if (e.key !== "Enter" || e.repeat || Date.now() < armedAt || on?.closest("button, a, input:not([type=checkbox]), select")) return;
    const primary = [...view.querySelectorAll(".primary")].find((el) => el.offsetParent && !el.disabled);
    if (!primary) return;
    e.preventDefault();
    primary.click();
  });

  // ---------- a row: its name, its line, and a button or a check at its end ----------

  function row(li, onPress) {
    const text = h("span", "first-text");
    const name = h("span", "strong first-row-name");
    const line = h("span", "first-row-line");
    line.setAttribute("role", "status");
    text.append(name, line);
    const end = h("span", "first-end");
    const head = h("div", "first-head");
    head.append(text, end);
    const slot = h("div", "first-slot");
    li.append(head, slot);
    let drawn = null;
    return {
      slot,
      draw(v) {
        name.textContent = v.name;
        if (line.textContent !== v.line) line.textContent = v.line;
        li.dataset.tone = v.tone;
        // Drawn again only when it is another thing: a button keeps its focus, a check doesn't fade in twice.
        const key = v.done ? "done" : v.button ? `${v.button}:${v.primary === true}` : "";
        if (key === drawn) return;
        drawn = key;
        const held = end.contains(doc.activeElement);
        if (v.done) end.replaceChildren($("first-check").content.firstElementChild.cloneNode(true));
        else if (v.button) {
          const b = h("button", v.primary ? "primary" : v.button === "Cancel" ? "quiet" : "", v.button);
          b.type = "button";
          b.setAttribute("aria-label", `${v.button}: ${v.name}`);
          b.addEventListener("click", () => {
            b.disabled = true;
            void Promise.resolve(onPress(v.action)).finally(() => void (b.disabled = false));
          });
          end.replaceChildren(b);
        } else end.replaceChildren();
        // The button that had the keyboard is gone: the step has it, so Enter and Esc still work.
        if (held && shown() && !slot.contains(doc.activeElement)) (end.querySelector("button") ?? views.get(step))?.focus({ preventScroll: true });
      },
    };
  }

  /** The rows of `list`, one per item by its key, each made once (`make(key)` gives { li }) and kept in order. */
  function rows(list, kept, keys, make) {
    for (const [key, own] of kept) {
      if (keys.includes(key)) continue;
      own.li.remove();
      kept.delete(key);
    }
    keys.forEach((key, i) => {
      if (!kept.has(key)) kept.set(key, make(key));
      const { li } = kept.get(key);
      if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null);
    });
  }

  // ---------- Sign in ----------

  const agentList = $("first-agents");
  /** agent -> its row, with a sign-in of its own. */
  const signIns = new Map();

  function agentRow(kind) {
    const li = h("li", "first-row");
    li.dataset.agent = kind;
    const own = { li, login: null };
    own.view = row(li, (action) => pressAgent(kind, own, action));
    own.signIn = loginInline(doc, own.view.slot, {
      onChange: (l) => {
        own.login = l;
        renderSignIn();
      },
      onEnd: async (l) => {
        if (l.status !== "done") return;
        // Signed in to the other one: tasks run on it from now on.
        if (await useAgent(kind)) await loadAgents();
        // It ended well and the agent still says no: the button comes back.
        if (own.login === l) own.login = null;
        render();
      },
    });
    return own;
  }

  async function pressAgent(kind, own, action) {
    if (action === "cancel") return own.signIn.cancel();
    if (action === "check") return checkAgents();
    if (action === "use") {
      if (await useAgent(kind)) render();
      return;
    }
    // One sign-in at a time: two pages in the browser would be one too many.
    for (const other of signIns.values()) if (other !== own) void other.signIn.cancel();
    await own.signIn.start({ agent: kind });
  }

  /** Tasks run on this agent from now on: stored in the settings. False when that didn't save. */
  async function useAgent(kind) {
    if (agent() === kind) return true;
    const was = settings.agent;
    settings.agent = kind;
    const error = await save();
    if (error) settings.agent = was;
    return error === null;
  }

  function renderSignIn() {
    const offered = signInAgents(agents, welcome.agent, again);
    $("first-signin-line").textContent = signInLine(offered, again);
    rows(agentList, signIns, offered, agentRow);
    const busy = [...signIns.values()].some((o) => o.login?.status === "running");
    const ready = agentState(agents, agent()).state === "in";
    let primary = busy || ready;
    for (const [kind, own] of signIns) {
      const v = signInRow(agents, kind, said(own.login), kind === agent());
      // One primary button at a time; while a row asks for something, it is that row's own.
      const mine = !primary && v.button !== null && v.action !== "cancel";
      primary ||= mine;
      own.view.draw({ ...v, primary: mine });
    }
    $("first-later").hidden = ready;
    if (!ready || step !== "signin" || timer) return;
    // Signed in: seen for a moment, then on by itself.
    timer = setTimeout(() => {
      timer = 0;
      if (due && step === "signin") forward();
    }, SIGNED_IN_MS);
  }
  $("first-later").addEventListener("click", () => {
    for (const own of signIns.values()) void own.signIn.cancel();
    forward();
  });

  async function loadAgents() {
    const res = await api("/api/agents");
    if (res.ok && Array.isArray(res.body?.agents)) agents = res.body;
  }
  async function checkAgents() {
    await loadAgents();
    render();
  }

  // ---------- Workspaces, and what tasks may do by themselves ----------

  const folders = $("first-folders");
  const foldersError = $("first-folders-error");
  const typed = $("first-path");
  let chain = Promise.resolve();
  let saving = 0;

  let refused = 0;

  /**
   * PUTs the whole settings, one at a time: null when the runner stored them, else why not. `folders`: the
   * one proposed goes with them, and stays proposed until the runner has it.
   */
  function save(folders = false) {
    saving += 1;
    const run = chain.then(async () => {
      const sent = folders ? proposed : null;
      const res = await send("PUT", "/api/settings", putBody({ ...settings, workspaces: sent ? chosen() : settings.workspaces }).body);
      saving -= 1;
      if (!res.ok || !res.body) {
        refused += 1;
        return why(res);
      }
      if (sent && proposed === sent) {
        settings.workspaces = chosen();
        proposed = null;
      }
      // With another change waiting, the page's own state is the newer one.
      if (saving === 0) adopt(res.body);
      return null;
    });
    chain = run.catch(() => {});
    return run;
  }

  /** What the runner has stored, over the page's copy: after a refusal, after the runner was away, and before the last word on what is missing. */
  async function refresh() {
    const res = await api("/api/settings");
    if (res.ok && res.body && saving === 0) adopt(res.body);
    render();
  }

  function adopt(stored) {
    const shell = stored.shell ? { ...stored.shell, chatHotkey: hotkeysOf(stored.shell, mac).chatHotkey } : null;
    settings = { ...stored, shell, workspaces: (stored.workspaces ?? []).map((w) => ({ ...w })) };
    for (const w of settings.workspaces) if (!known.includes(w.path)) known.push(w.path);
    if (settings.workspaces.length) proposed = null;
  }

  /** The folders that are on: the one proposed, first, and the person's. */
  const chosen = () => (proposed ? [proposed, ...settings.workspaces] : settings.workspaces);

  function renderFolders() {
    const list = folderRows(known, chosen(), welcome.home);
    while (folders.children.length > list.length) folders.lastElementChild.remove();
    while (folders.children.length < list.length) {
      const li = h("li");
      const label = h("label", "first-folder");
      const input = h("input", "switch");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      label.append(h("span", "mono first-folder-path"), input);
      li.append(label);
      folders.append(li);
    }
    list.forEach((r, i) => {
      const li = folders.children[i];
      li.dataset.path = r.path;
      const path = li.querySelector(".first-folder-path");
      path.textContent = r.label;
      path.title = r.path;
      li.querySelector(".switch").checked = r.on;
    });
    $("first-folders-line").textContent = list.length ? "Tasks run in the folders you switch on. Add more any time." : `No projects found in your home folder. ${pick ? "Choose a folder" : "Type the path of a folder"} you work in.`;
    const auto = settings.permissionMode === "auto";
    $("first-auto").checked = auto;
    $("first-mode-line").textContent = modeLine(agent(), settings.permissionMode);
    // With none on, choosing one is what to do, and going on without is for later.
    const any = chosen().length > 0;
    const ready = any || typed.value.trim() !== "";
    const next = $("first-continue");
    word(next, ready ? "Continue" : "Later");
    next.classList.toggle("primary", ready);
    next.classList.toggle("quiet", !ready);
    $("first-pick").classList.toggle("primary", !ready);
  }

  /** Switches one folder on or off. Not stored, only that one goes back: another may have been switched meanwhile. */
  async function setFolder(path, on, undo) {
    const own = proposed?.path === path;
    const at = settings.workspaces.findIndex((w) => w.path === path);
    const was = settings.workspaces[at];
    if (own && !on) proposed = null;
    else if (!own) settings.workspaces = on ? withFolder(chosen(), path).filter((w) => w !== proposed) : withoutFolder(settings.workspaces, path);
    renderFolders();
    // The one proposed was never stored, unless a change under way takes it along.
    if (own && !on && saving === 0) {
      say(foldersError, "");
      return true;
    }
    const error = await save(true);
    if (error && !own) {
      settings.workspaces = withoutFolder(settings.workspaces, path);
      if (was) settings.workspaces.splice(at, 0, was);
      undo?.();
    }
    say(foldersError, error && !away ? refusedWords(error, welcome.home) : "");
    if (error) void refresh();
    renderFolders();
    return error === null;
  }

  folders.addEventListener("change", (e) => {
    const path = e.target.closest("li")?.dataset.path;
    if (path) void setFolder(path, e.target.checked);
  });

  /** Adds a folder, on; one the runner refuses (not there, say) goes from the list again. */
  async function addFolder(path) {
    const fresh = !known.includes(path);
    if (fresh) known.push(path);
    const ok = await setFolder(path, true, () => {
      if (fresh) known = known.filter((p) => p !== path);
    });
    if (ok) [...folders.children].find((li) => li.dataset.path === path)?.scrollIntoView({ block: "nearest" });
    return ok;
  }

  $("first-pick").hidden = !pick;
  $("first-add").hidden = Boolean(pick);
  $("first-pick").addEventListener("click", async () => {
    const picked = await pick().catch(() => null);
    if (!picked) return;
    if (picked.error) return say(foldersError, refusedWords(picked.error, welcome.home));
    await addFolder(picked.path);
  });
  /** The path in the field, added: false when it can't be. Nothing typed is fine. */
  async function addTyped() {
    const path = typedPath(typed.value, welcome.home);
    if (!path) return true;
    if (!path.startsWith("/")) {
      say(foldersError, "Type the folder's whole path, from / or from ~, your home folder");
      return false;
    }
    if (!(await addFolder(path))) return false;
    typed.value = "";
    place();
    renderFolders();
    return true;
  }
  $("first-add").addEventListener("submit", (e) => {
    e.preventDefault();
    void addTyped();
  });
  typed.addEventListener("input", () => {
    place();
    renderFolders();
  });

  $("first-auto").addEventListener("change", async (e) => {
    const was = settings.permissionMode;
    settings.permissionMode = e.target.checked ? "auto" : "default";
    renderFolders();
    const error = await save();
    if (error) settings.permissionMode = was;
    say(foldersError, error ? refusedWords(error, welcome.home) : "");
    renderFolders();
  });

  $("first-continue").addEventListener("click", async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    // On only with what is on stored: a switch still on its way too. A path still in the field is meant,
    // and the folder proposed is now the person's.
    const before = refused;
    const ok = (await addTyped()) && (!proposed || (await setFolder(proposed.path, true))) && (await chain, refused === before);
    button.disabled = false;
    if (ok && step === "workspaces") forward();
  });

  // ---------- Plugins (D0091), and the accounts the ones that are on use ----------

  const pluginList = $("first-plugins");
  const pluginsError = $("first-plugins-error");
  /** A switch flipped and not yet stored: the runner's next list doesn't flip it back meanwhile. */
  const flipping = new Map();

  function renderPlugins() {
    const choices = pluginChoices(plugins);
    while (pluginList.children.length > choices.length) pluginList.lastElementChild.remove();
    while (pluginList.children.length < choices.length) {
      const li = h("li");
      const label = h("label", "first-choice");
      const text = h("span", "first-text");
      text.append(h("span", "strong first-row-name"), h("span", "first-row-line"));
      const input = h("input", "switch");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      label.append(text, input);
      li.append(label);
      pluginList.append(li);
    }
    choices.forEach((c, i) => {
      const li = pluginList.children[i];
      li.dataset.plugin = c.id;
      li.querySelector(".first-row-name").textContent = c.title;
      li.querySelector(".first-row-line").textContent = c.about;
      const input = li.querySelector(".switch");
      input.checked = flipping.has(c.id) ? flipping.get(c.id) : c.on;
      input.setAttribute("aria-label", c.title);
    });
    word($("first-plugged"), choices.some((c) => c.on) ? "Continue" : "Continue without");
    renderAccounts();
  }

  /** Turns a plugin on or off (PUT /api/plugins/:id); the runner's answer is the new list, and with it the accounts under it. */
  pluginList.addEventListener("change", async (e) => {
    const id = e.target.closest("li")?.dataset.plugin;
    if (!id) return;
    const on = e.target.checked;
    flipping.set(id, on);
    const res = await send("PUT", `/api/plugins/${encodeURIComponent(id)}`, { enabled: on });
    flipping.delete(id);
    say(pluginsError, res.ok ? "" : refusedWords(why(res), welcome.home));
    const had = accounts.size;
    if (res.ok && Array.isArray(res.body?.plugins)) setPlugins(res.body.plugins);
    else renderPlugins();
    // What it needs comes into sight, under a long list too.
    if (on && accounts.size > had) accountList.lastElementChild?.scrollIntoView({ block: "nearest" });
  });

  const accountList = $("first-accounts");
  /** key ("google" or a plugin's id) -> its row, with a sign-in of its own. */
  const accounts = new Map();

  function accountRow(key) {
    const li = h("li", "first-row");
    li.dataset.account = key;
    const own = { li, login: null };
    own.view = row(li, async (action) => {
      if (action === "cancel") return own.signIn.cancel();
      await own.signIn.start(key === GOOGLE ? { google: true } : { plugin: key });
    });
    own.signIn = loginInline(doc, own.view.slot, {
      onChange: (l) => {
        own.login = l;
        renderAccounts();
        // What it asks, all of it, under a list that scrolls.
        if (l.question || l.code) li.scrollIntoView({ block: "nearest" });
      },
      onEnd: (l) => {
        if (l.status === "done") void Promise.all([loadPlugins(), loadGoogle()]).then(renderAccounts);
      },
    });
    return own;
  }

  function renderAccounts() {
    const uses = accountsFor(plugins);
    const readers = plugins.filter((p) => p.enabled && !p.error && p.google?.length).map((p) => p.title);
    const wanted = [
      ...(uses.google ? [{ key: GOOGLE, name: "Google account", verb: "Connect", idle: `${readers.join(" and ")} ${readers.length > 1 ? "read" : "reads"} it`, ready: google.length > 0, done: google.map((a) => a.email).join(", ") }] : []),
      ...uses.own.map((p) => ({ key: p.id, name: `${p.title} account`, verb: "Connect", idle: "Not connected", ready: p.signedIn === true, done: "Connected" })),
    ];
    rows(accountList, accounts, wanted.map((w) => w.key), accountRow);
    let asks = false;
    for (const w of wanted) {
      const { view, login } = accounts.get(w.key);
      const v = accountState(said(login), w);
      asks ||= login?.status === "running" && Boolean(login.question || login.code);
      view.draw({ name: w.name, ...v });
    }
    // One primary button at a time: while a row asks something, it is the row's.
    $("first-plugged").classList.toggle("primary", !asks);
  }

  async function loadPlugins() {
    const res = await api("/api/plugins");
    if (res.ok) setPlugins(res.body?.plugins);
  }
  async function loadGoogle() {
    const res = await api("/api/accounts/google");
    if (res.ok && Array.isArray(res.body?.accounts)) google = res.body.accounts;
  }

  function setPlugins(next) {
    plugins = Array.isArray(next) ? next : [];
    if (due) render();
  }

  $("first-plugged").addEventListener("click", () => {
    // A sign-in that waits for an answer here can't get one any more; one in the browser may finish.
    for (const own of accounts.values()) if (own.login?.question || own.login?.code) void own.signIn.cancel();
    forward();
  });

  // ---------- the first task, and the last word ----------

  const needList = $("first-needs");
  const needs = new Map();
  const appRuns = () => (platform ? platform.shell?.connected === true : !browser);
  const keysTaken = () => platform?.shell?.connected === true && platform.shell.report?.hotkeys?.hotkey === false;
  const wanting = () => taskNeeds(agents, agent(), settings.workspaces, keysTaken());

  async function loadPlatform() {
    const res = await api("/api/platform");
    if (res.ok && res.body?.shell) platform = res.body;
  }

  function renderTask() {
    const list = wanting();
    const stopped = list.some((n) => n.stops);
    rows(needList, needs, list.map((n) => n.key), (key) => {
      const li = h("li", "first-row");
      li.dataset.need = key;
      return { li, view: row(li, () => (key === "check" ? checkAgents() : key === "keys" ? keys() : sendBack(key))) };
    });
    list.forEach((n, i) => needs.get(n.key).view.draw({ ...n, tone: "muted", primary: stopped && i === 0 }));
    const caps = appRuns();
    $("first-keys").hidden = !caps;
    $("first-keys").replaceChildren(...keycaps(settings.shell?.hotkey, mac).map((k) => {
      // A symbol alone is no name to everyone: the modifiers say theirs beside it, this once.
      const name = { "⌃": "control", "^": "control", "⌥": "option", "⇧": "shift", "⌘": "command" }[k];
      return h("kbd", "", name ? `${k} ${name}` : k);
    }));
    $("first-task-line").textContent = `${caps ? "Press these keys in any app, type what you want done, then Enter." : "Type what you want done, then Enter."} “What does this project do?” is a good first one.`;
    $("first-try").hidden = stopped;
  }

  /** Back to a step that was left for later, and from it here again. */
  function sendBack(to) {
    backTo = "task";
    go(to);
  }

  function renderDone() {
    const words = doneWords(agents, agent(), plugins, google, settings.workspaces);
    $("first-done-title").textContent = words.title;
    $("first-done-line").textContent = words.line;
  }

  /** Takes the first run's mark away: null, or why it couldn't. */
  async function markDone() {
    await chain;
    const res = await send("POST", "/api/welcome/done", {});
    if (res.ok) keep(null);
    return res.ok ? null : why(res);
  }

  $("first-try").addEventListener("click", async (e) => {
    // In the island the shell opens the pop-up for the link, and away() ends this. In a browser the task is written on its own page, here.
    if (!browser || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    await refresh();
    if (wanting().some((n) => n.stops)) return;
    const error = await markDone();
    if (error) return say($("first-done-error"), refusedWords(error, welcome.home));
    doc.defaultView.location.href = "/prompt";
  });

  $("first-done").addEventListener("click", async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    const error = await markDone();
    button.disabled = false;
    say($("first-done-error"), error ? refusedWords(error, welcome.home) : "");
    if (error || !due || step !== "task") return;
    go("done");
    // Something left for later is read before the island gathers back; a pointer on it holds it.
    const last = () => (layer.matches(":hover") ? (timer = setTimeout(last, DONE_MS / 2)) : end());
    timer = setTimeout(last, doneWords(agents, agent(), plugins, google, settings.workspaces).later ? 2 * DONE_MS : DONE_MS);
  });

  /** Over: the island gathers back into the notch; in a browser, where there is no notch, the chat's page is next. */
  function end() {
    clearTimeout(timer);
    timer = 0;
    due = false;
    if (browser) doc.defaultView.location.href = "/";
    else hide();
  }

  /**
   * The runner is away, or back. Away, the mark's line is the one place that says so: the step waits,
   * nothing on it can be pressed, and no row says it again. Back, what was lost is said in its row.
   */
  function setAway(on) {
    if (away === on) return;
    away = on;
    $("first-brand-text").textContent = on ? "Reconnecting…" : "Cleat";
    for (const view of views.values()) view.inert = on;
    if (on) for (const id of ["first-folders-error", "first-plugins-error", "first-done-error"]) say($(id), "");
    render();
    if (!on && shown() && doc.activeElement === doc.body) views.get(step)?.focus({ preventScroll: true });
  }

  // Each step's content may grow or shrink while it shows (a question, a folder): the island follows.
  // A list longer than its room ends inside a row, never at a row's edge, so it shows that it goes on.
  const lists = [$("first-folders"), $("first-plugins").parentElement];
  const cut = (list) => {
    list.style.maxHeight = "";
    const room = list.clientHeight;
    if (list.scrollHeight - room <= 1) return;
    // Measured by offsets: the step may still be growing into place.
    const first = list.querySelector(":scope > li, :scope > ul > li").offsetTop;
    const cuts = [...list.querySelectorAll(":scope > li, :scope > ul > li")].map((li) => li.offsetTop - first + li.offsetHeight * 0.6);
    const end = cuts.filter((m) => m <= room).at(-1);
    if (end) list.style.maxHeight = `${Math.round(end) + list.offsetHeight - room}px`;
  };
  const cutAll = () => lists.filter((l) => l.offsetParent).forEach((l) => {
    const at = l.scrollTop;
    cut(l);
    l.scrollTop = at;
  });
  for (const list of lists) new MutationObserver(cutAll).observe(list, { childList: true, subtree: true, characterData: true });
  const sized = new ResizeObserver(() => {
    cutAll();
    if (shown()) resized();
  });
  for (const [name, el] of views) {
    el.style.setProperty("--first-w", `${FIRST_WIDTHS[name]}px`);
    el.style.setProperty("--first-h", `${DOCK_SIZES.first.height}px`);
    sized.observe(el);
  }

  return {
    /** Whether it is still to be finished: the notch opens on it. */
    get due() {
      return due;
    },
    /** The step's size, for the island: as it is drawn, so a window narrower than the step is followed too. */
    size: () => ({ width: views.get(step)?.offsetWidth ?? 0, height: views.get(step)?.offsetHeight ?? 0 }),
    /** Asks the runner whether it is due and opens into it when so. `always`: whatever it says (/welcome in a browser). */
    async start(always = false) {
      if (due) return;
      const first = await api("/api/welcome");
      if (!first.ok || (first.body?.open !== true && !always)) return;
      const [stored] = await Promise.all([api("/api/settings"), loadAgents(), loadPlugins(), loadGoogle(), loadPlatform()]);
      if (!stored.ok || !stored.body || due) return;
      welcome = first.body;
      again = !welcome.firstRun && !always;
      known = (stored.body.workspaces ?? []).map((w) => w.path);
      adopt(stored.body);
      const suggested = (welcome.suggestions ?? []).filter((p) => !known.includes(p));
      known.push(...suggested);
      // The project worked in last is the likeliest first one: on already, and stored only once the person goes on with it.
      if (welcome.firstRun && !settings.workspaces.length) proposed = suggested.length ? withFolder([], suggested[0])[0] : null;
      const kept = welcome.firstRun ? readKept() : null;
      typed.value = typeof kept?.typed === "string" ? kept.typed : "";
      const begin = resumeSteps(firstSteps({ agents, agent: agent(), workspaces: settings.workspaces, plugins, again }), kept);
      steps = begin.steps;
      due = true;
      armedAt = Date.now() + ARM_MS;
      // The ledge alone, until the dot falls onto it.
      const mark = $("first-brand").querySelector(".ledge");
      $("first-brand").toggleAttribute("data-bare", Boolean(mark));
      go(begin.at);
      show();
      if (mark) setTimeout(() => {
        $("first-brand").removeAttribute("data-bare");
        setMove(mark, "drop", true);
      }, GREET_MS);
    },
    /** Shows the step it was left on again, after it was tucked away. */
    resume() {
      views.get(step)?.focus({ preventScroll: true });
      // Signed in meanwhile, in the browser or a terminal; the keys changed in Settings.
      void Promise.all([loadAgents(), loadPlatform()]).then(refresh);
    },
    /** The pop-up is opening. From the last step that is what it asked for, so it is over; else it waits in the notch. */
    away() {
      const over = step === "task" && !wanting().some((n) => n.stops);
      if (over) void markDone();
      if (over || step === "done") end();
      else hide();
    },
    /** The runner went away. */
    offline: () => setAway(true),
    /** The runner's messages on /ws. */
    onMessage(message) {
      if (message.type === "hello") setAway(false);
      if (!due) return;
      if (message.type === "hello") {
        for (const own of [...signIns.values(), ...accounts.values()]) void own.signIn.check();
        void Promise.all([loadAgents(), loadPlugins(), loadGoogle(), loadPlatform()]).then(refresh);
      } else if (message.type === "login" && message.login) {
        for (const own of [...signIns.values(), ...accounts.values()]) own.signIn.update(message.login);
      } else if (message.type === "plugins") setPlugins(message.plugins);
      else if (message.type === "platform" && message.platform) {
        platform = message.platform;
        render();
      } else if (message.type === "google_accounts") {
        google = Array.isArray(message.accounts) ? message.accounts : [];
        render();
      } else if (message.type === "settings" && message.settings && saving === 0) {
        adopt(message.settings);
        render();
      }
    },
  };
}
