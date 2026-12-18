// The first run in the island (D0085, D0079): one step at a time (Set up, Sign in, Workspaces, Accounts,
// Shortcut, Done), each laid out at its own width in #first and measured, so the island (dock.js) takes
// its exact size. Each change saves at once, as Settings does (PUT /api/settings, the whole Settings),
// and sign-ins are Settings' own (POST /api/logins, D0077), drawn in their row (loginInline). Done takes
// the first run's mark away (POST /api/welcome/done). What the steps are and say: welcome-model.js.
// Text from the runner is set as text, never as markup.
import { DOCK_SIZES, FIRST_WIDTHS } from "./dock-state.js";
import { loginInline } from "./login-dialog.js";
import { hotkeysOf } from "./shortcuts.js";
import { keycaps, putBody } from "./settings-model.js";
import { accountsFor, agentName, doneWords, dotsOf, firstSteps, folderRows, nextStep, pluginChoices, signInRow, typedPath, withFolder, withoutFolder } from "./welcome-model.js";

/** How long "Signed in" shows before the island moves on by itself, and "You're set." before it gathers back. */
export const SIGNED_IN_MS = 900;
export const DONE_MS = 2400;
const GOOGLE = "google";

async function api(path, init) {
  try {
    const res = await fetch(path, init);
    return { ok: res.ok, body: await res.json().catch(() => null), error: `the runner answered ${res.status}` };
  } catch {
    return { ok: false, body: null, error: "the runner is not reachable" };
  }
}
const send = (method, path, body) => api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const why = (res) => res.body?.error ?? res.error;

/**
 * The first run in `layer` (#first). `show()` grows the island into it, `hide()` gathers it back into the
 * notch, `resized()` says the step's size changed, `shown()` whether the island is on it now; `pick` is
 * the OS's folder dialog, or null in a browser (then a path is typed).
 */
export function firstRun(doc, layer, { show, hide, resized, shown, pick = null, mac = false }) {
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
  /** Every folder the list has shown, in the order it first did: rows never move. */
  let known = [];
  let timer = 0;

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
  const agent = () => welcome?.agent ?? "claude";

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
    const view = views.get(next);
    if (before && before !== view) leave(before);
    view.classList.remove("leaving");
    view.hidden = false;
    renderDots();
    render();
    resized();
    // The step itself, not its button: a screen reader hears it, and a key pressed for another app starts nothing.
    if (shown()) view.focus({ preventScroll: true });
  }

  function forward() {
    if (again) return end();
    go(nextStep(steps, step));
  }

  function render() {
    if (!welcome) return;
    const name = agentName(agent());
    for (const el of layer.querySelectorAll("[data-agent]")) el.textContent = name;
    for (const el of layer.querySelectorAll("[data-agent-short]")) el.textContent = name.split(" ")[0];
    if (step === "signin") renderSignIn();
    else if (step === "workspaces") renderFolders();
    else if (step === "plugins") renderPlugins();
    else if (step === "accounts") renderAccounts();
    else if (step === "done") renderDone();
    else if (step === "shortcut") renderKeys();
  }

  // ---------- a row: its name, its line, and a button, a wait or a check at its end ----------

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
        line.textContent = v.line;
        li.dataset.tone = v.tone;
        // Drawn again only when it is another thing: a button keeps its focus, a check doesn't fade in twice.
        const key = v.done ? "done" : v.button ? `${v.button}:${v.primary === true}` : v.waiting ? "wait" : "";
        if (key === drawn) return;
        drawn = key;
        if (v.done) end.replaceChildren(check());
        else if (v.button) {
          const b = h("button", v.primary ? "primary" : "", v.button);
          b.type = "button";
          b.setAttribute("aria-label", `${v.button}: ${v.name}`);
          b.addEventListener("click", () => {
            b.disabled = true;
            void Promise.resolve(onPress()).finally(() => void (b.disabled = false));
          });
          end.replaceChildren(b);
        } else if (v.waiting) {
          const dot = h("span", "dot");
          dot.dataset.status = "running";
          end.replaceChildren(dot);
        } else end.replaceChildren();
      },
    };
  }

  const check = () => $("first-check").content.firstElementChild.cloneNode(true);

  // ---------- Sign in ----------

  let login = null;
  const signInView = row($("first-signin"), () => signIn.start({ agent: agent() }));
  const signIn = loginInline(doc, signInView.slot, {
    onChange: (l) => {
      login = l;
      renderSignIn();
    },
    onEnd: async (l) => {
      if (l.status !== "done") return;
      await loadAgents();
      // It ended well and the agent still says no: the button comes back.
      if (login === l) login = null;
      renderSignIn();
    },
  });

  function renderSignIn() {
    const v = signInRow(agents, agent(), login);
    signInView.draw({ ...v, primary: true, waiting: login?.status === "running" && !login.question && !login.code });
    $("first-later").hidden = v.done;
    if (!v.done || step !== "signin" || timer) return;
    // Signed in: seen for a moment, then on by itself.
    timer = setTimeout(() => {
      timer = 0;
      if (due && step === "signin") forward();
    }, SIGNED_IN_MS);
  }
  $("first-later").addEventListener("click", () => {
    void signIn.cancel();
    forward();
  });

  async function loadAgents() {
    const res = await api("/api/agents");
    if (res.ok && Array.isArray(res.body?.agents)) agents = res.body;
  }

  // ---------- Workspaces ----------

  const folders = $("first-folders");
  const foldersError = $("first-folders-error");
  let chain = Promise.resolve();
  let saving = 0;

  /** PUTs the whole settings, one at a time: null when the runner stored them, else why not. */
  function save() {
    saving += 1;
    const run = chain.then(async () => {
      const res = await send("PUT", "/api/settings", putBody(settings).body);
      saving -= 1;
      if (!res.ok || !res.body) return why(res);
      // With another change waiting, the page's own state is the newer one.
      if (saving === 0) adopt(res.body);
      return null;
    });
    chain = run.catch(() => {});
    return run;
  }

  function adopt(stored) {
    const shell = stored.shell ? { ...stored.shell, chatHotkey: hotkeysOf(stored.shell, mac).chatHotkey } : null;
    settings = { ...stored, shell, workspaces: (stored.workspaces ?? []).map((w) => ({ ...w })) };
    for (const w of settings.workspaces) if (!known.includes(w.path)) known.push(w.path);
  }

  function renderFolders() {
    const rows = folderRows(known, settings.workspaces, welcome.home);
    while (folders.children.length > rows.length) folders.lastElementChild.remove();
    while (folders.children.length < rows.length) {
      const li = h("li");
      const label = h("label", "first-folder");
      const input = h("input", "switch");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      label.append(h("span", "mono first-folder-path"), input);
      li.append(label);
      folders.append(li);
    }
    rows.forEach((r, i) => {
      const li = folders.children[i];
      li.dataset.path = r.path;
      const path = li.querySelector(".first-folder-path");
      path.textContent = r.label;
      path.title = r.path;
      li.querySelector(".switch").checked = r.on;
    });
    // On with none: the pop-up will ask for one, so the button says what it means.
    $("first-continue").textContent = settings.workspaces.length ? "Continue" : "Continue without one";
  }

  /** Switches one folder on or off. Not stored, only that one goes back: another may have been switched meanwhile. */
  async function setFolder(path, on, undo) {
    const was = settings.workspaces.find((w) => w.path === path);
    settings.workspaces = on ? withFolder(settings.workspaces, path) : withoutFolder(settings.workspaces, path);
    renderFolders();
    const error = await save();
    if (error) {
      settings.workspaces = withoutFolder(settings.workspaces, path);
      if (was) settings.workspaces.push(was);
      undo?.();
    }
    say(foldersError, error ? `Not saved: ${error}` : "");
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
    if (picked.error) return say(foldersError, `${picked.error[0].toUpperCase()}${picked.error.slice(1)}.`);
    await addFolder(picked.path);
  });
  $("first-add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("first-path");
    const path = typedPath(input.value, welcome.home);
    if (!path) return;
    if (!path.startsWith("/")) return say(foldersError, "Type the folder's whole path, from / (or ~ for your home folder).");
    if (await addFolder(path)) input.value = "";
  });

  // ---------- Plugins (D0090) ----------

  const pluginList = $("first-plugins");
  const pluginsError = $("first-plugins-error");
  /** A switch flipped and not yet stored: the runner's next list doesn't flip it back meanwhile. */
  const flipping = new Map();

  function renderPlugins() {
    const choices = pluginChoices(plugins);
    while (pluginList.children.length > choices.length) pluginList.lastElementChild.remove();
    while (pluginList.children.length < choices.length) {
      const li = h("li", "first-row");
      const label = h("label", "first-plugin");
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
  }

  /** Turns a plugin on or off (PUT /api/plugins/:id); the runner's answer is the new list, and with it the Accounts step. */
  pluginList.addEventListener("change", async (e) => {
    const id = e.target.closest("li")?.dataset.plugin;
    if (!id) return;
    const on = e.target.checked;
    flipping.set(id, on);
    const res = await send("PUT", `/api/plugins/${encodeURIComponent(id)}`, { enabled: on });
    flipping.delete(id);
    say(pluginsError, res.ok ? "" : `Not saved: ${why(res)}`);
    if (res.ok && Array.isArray(res.body?.plugins)) setPlugins(res.body.plugins);
    else renderPlugins();
  });
  $("first-plugged").addEventListener("click", forward);

  // ---------- Accounts ----------

  const accountList = $("first-accounts");
  /** key ("google" or a plugin's id) -> its row, with a sign-in of its own. */
  const accounts = new Map();

  function accountRow(key) {
    const li = h("li", "first-row");
    li.dataset.account = key;
    const own = { li, login: null };
    own.view = row(li, () => own.signIn.start(key === GOOGLE ? { google: true } : { plugin: key }));
    own.signIn = loginInline(doc, own.view.slot, {
      onChange: (l) => {
        own.login = l;
        renderAccounts();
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
      ...(uses.google ? [{ key: GOOGLE, name: "Google", verb: "Link", idle: `${readers.join(" and ")} ${readers.length > 1 ? "read" : "reads"} it.`, ready: google.length > 0, done: google.map((a) => a.email).join(", ") }] : []),
      ...uses.own.map((p) => ({ key: p.id, name: p.title, verb: "Connect", idle: "Not connected.", ready: p.signedIn === true, done: "Connected" })),
    ];
    for (const [key, own] of accounts) {
      if (wanted.some((w) => w.key === key)) continue;
      own.li.remove();
      accounts.delete(key);
    }
    wanted.forEach((w, i) => {
      if (!accounts.has(w.key)) accounts.set(w.key, accountRow(w.key));
      const own = accounts.get(w.key);
      if (accountList.children[i] !== own.li) accountList.insertBefore(own.li, accountList.children[i] ?? null);
      const l = own.login;
      const running = l?.status === "running";
      const failed = l?.status === "failed";
      own.view.draw({
        name: w.name,
        line: running ? (l.question ? "" : "Finish in your browser.") : w.ready ? w.done : failed ? `It didn't work${l.result ? `: ${l.result}` : "."}` : l?.status === "done" ? l.result || "Connected" : w.idle,
        tone: running ? "muted" : w.ready ? "ok" : failed ? "bad" : "muted",
        button: running || w.ready || l?.status === "done" ? null : failed ? "Try again" : w.verb,
        waiting: running && !l.question && !l.code,
        done: !running && (w.ready || l?.status === "done"),
      });
    });
    // One primary button at a time (docs/design.md): while a row asks something, it is the row's.
    $("first-linked").classList.toggle("primary", ![...accounts.values()].some((o) => o.login?.status === "running" && (o.login.question || o.login.code)));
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
    steps = firstSteps(plugins, again);
    if (!due || !step) return;
    // The last plugin with an account was turned off while its step showed.
    if (!steps.includes(step)) return forward();
    renderDots();
    render();
  }

  /** On from Accounts: a sign-in that waits for an answer here can't get one any more; one in the browser may finish. */
  function leaveAccounts(all) {
    for (const own of accounts.values()) if (all || own.login?.question || own.login?.code) void own.signIn.cancel();
    forward();
  }
  $("first-skip").addEventListener("click", () => leaveAccounts(true));
  $("first-linked").addEventListener("click", () => leaveAccounts(false));

  // ---------- Shortcut and Done ----------

  /** Done says what was left for later, and where plugins are found (D0090). */
  function renderDone() {
    const words = doneWords(agents, agent(), plugins, google);
    $("first-done-title").textContent = words.title;
    $("first-done-line").textContent = words.line;
    $("first-done-plugins").textContent = words.plugins;
  }

  function renderKeys() {
    $("first-keys").replaceChildren(...keycaps(settings.shell?.hotkey, mac).map((k) => h("kbd", "", k)));
  }

  /** Takes the first run's mark away: null, or why it couldn't. */
  async function markDone() {
    await chain;
    const res = await send("POST", "/api/welcome/done", {});
    return res.ok ? null : why(res);
  }

  $("first-start").addEventListener("click", forward);
  $("first-continue").addEventListener("click", forward);
  $("first-done").addEventListener("click", async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    const error = await markDone();
    button.disabled = false;
    say($("first-done-error"), error ? `Not done: ${error}` : "");
    if (error || !due || step !== "shortcut") return;
    go("done");
    // Something left for later is read before the island gathers back.
    timer = setTimeout(end, doneWords(agents, agent(), plugins, google).later ? 2 * DONE_MS : DONE_MS);
  });

  /** Over: the island gathers back into the notch. */
  function end() {
    clearTimeout(timer);
    timer = 0;
    due = false;
    hide();
  }

  // Each step's content may grow or shrink while it shows (a question, a folder): the island follows.
  const sized = new ResizeObserver(() => shown() && resized());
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
    /** The step's size, for the island. */
    size: () => ({ width: FIRST_WIDTHS[step] ?? 0, height: views.get(step)?.offsetHeight ?? 0 }),
    /** Asks the runner whether it is due and opens into it when so. `always`: whatever it says (/welcome in a browser). */
    async start(always = false) {
      if (due) return;
      const first = await api("/api/welcome");
      if (!first.ok || (first.body?.open !== true && !always)) return;
      const [stored] = await Promise.all([api("/api/settings"), loadAgents(), loadPlugins(), loadGoogle()]);
      if (!stored.ok || !stored.body || due) return;
      welcome = first.body;
      again = !welcome.firstRun && !always;
      known = (stored.body.workspaces ?? []).map((w) => w.path);
      adopt(stored.body);
      known.push(...(welcome.suggestions ?? []).filter((p) => !known.includes(p)));
      steps = firstSteps(plugins, again);
      due = true;
      go(steps[0]);
      show();
    },
    /** Shows the step it was left on again, after it was tucked away. */
    resume() {
      views.get(step)?.focus({ preventScroll: true });
      // Signed in meanwhile, in the browser.
      void loadAgents().then(() => step === "signin" && renderSignIn());
    },
    /** The pop-up is opening. From the Shortcut step that is what it asked for, so it is over; else it waits in the notch. */
    away() {
      if (step === "shortcut") void markDone();
      if (step === "shortcut" || step === "done") end();
      else hide();
    },
    /** The runner's messages on /ws. */
    onMessage(message) {
      if (!due) return;
      if (message.type === "login" && message.login) {
        signIn.update(message.login);
        for (const own of accounts.values()) own.signIn.update(message.login);
      } else if (message.type === "plugins") setPlugins(message.plugins);
      else if (message.type === "google_accounts") {
        google = Array.isArray(message.accounts) ? message.accounts : [];
        render();
      } else if (message.type === "settings" && message.settings && saving === 0) {
        adopt(message.settings);
        render();
      }
    },
  };
}
