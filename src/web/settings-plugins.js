// Settings' Plugins section (D0057, D0063; in the island: D0088): each plugin the runner found as one compact row
// (its name, a short line, its hotkey if it has one, and its switch) that opens to its own settings:
// what it may call and its hotkey. From a handful of plugins on, a filter shows over the list, so many
// plugins stay a short list of names. Saved with PUT /api/plugins/:id; Reload reads the plugin files
// again (POST /api/plugins/reload). Sign-ins are under Accounts (D0082): a plugin's row only says
// whether it has what it needs, and one that reads the linked Google accounts has Choose accounts in
// its opened row (its login, D0077, drawn under that row: loginSlot). A plugin's title, tools and error are text
// from its file: set as text, never as markup.
import { keycaps, recordKey } from "./settings-model.js";

const TOOL_WORDS = /^mcp__claude_ai_(.+?)__(.+)$/;
/** From this many plugins on, the filter shows over the list. */
export const FILTER_FROM = 6;

/** A tool's full name in words: mcp__claude_ai_Google_Calendar__list_events is "Google Calendar list events". */
export function toolWords(tool) {
  const m = TOOL_WORDS.exec(tool) ?? /^mcp__(.+?)__(.+)$/.exec(tool);
  return m ? `${m[1].replace(/_/g, " ")} ${m[2].replace(/[_-]/g, " ")}` : tool;
}

/**
 * The line under a plugin's name in its row: why it can't load; for one that is on, what it still needs
 * (a Google account, its own sign-in) or that it reads the linked Google accounts; else its own line of
 * what it gives (`about`, D0091), else "Built in", and "" for the person's own (D0065).
 */
export function pluginLine(p) {
  if (p.error) return `Can't be loaded: ${p.error}`;
  if (p.enabled && p.google?.length) return p.signedIn === false ? "Needs a Google account: link one under Accounts" : "Reads your linked Google accounts";
  if (p.enabled && p.login && p.signedIn === false) return "Not connected: connect it under Accounts";
  if (p.about) return p.about;
  return p.builtIn ? "Built in" : "";
}

/** Whether a plugin's line asks for something (drawn quietly in the warning's colour). */
export const pluginNeeds = (p) => !p.error && p.enabled && p.signedIn === false && Boolean(p.login || p.google?.length);

/** The word on a plugin's sign-in button, or null when it has no login (or can't load). */
export function connectLabel(p) {
  if (!p.login || p.error) return null;
  return p.signedIn === true ? "Reconnect" : "Connect";
}

/** What a plugin may call, in words, for its opened row; "" when nothing. */
export function pluginUses(p) {
  return p.tools?.length ? `Uses ${p.tools.map(toolWords).join(", ")}.` : "Calls no tools.";
}

/** Whether a plugin answers the filter: every word of it is in its title, its id or what it uses. */
export function matchesFilter(p, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [p.title, p.id, ...(p.tools ?? []).map(toolWords)].join(" ").toLowerCase();
  return words.every((w) => text.includes(w));
}

/** The count beside the filter: "12 plugins, 9 on", or "3 of 12" while it filters. */
export function pluginCount(plugins, shown) {
  if (shown < plugins.length) return `${shown} of ${plugins.length}`;
  const on = plugins.filter((p) => p.enabled && !p.error).length;
  return `${plugins.length} plugin${plugins.length === 1 ? "" : "s"}, ${on} on`;
}

/**
 * What a side of the notch can open (D0060): the sessions, then each plugin that has a tab. The one
 * chosen is there even when its plugin is off or gone, and says so: the sessions open meanwhile.
 */
export function sideOptions(plugins, chosen) {
  const tabs = plugins.filter((p) => p.enabled && !p.error && (p.view || p.search));
  const options = [{ value: "sessions", label: "Sessions" }, ...tabs.map((p) => ({ value: p.id, label: p.title }))];
  if (chosen && !options.some((o) => o.value === chosen)) options.push({ value: chosen, label: `${plugins.find((p) => p.id === chosen)?.title ?? chosen} (off)` });
  return options;
}

/**
 * The section: `list` (the <div> the rows go in), `filter` (the bar with the filter's input and its
 * count, shown from FILTER_FROM plugins on; optional), `mac` for the keycaps, `taken()` the shell's own
 * hotkeys (a plugin's may not be one of them), `say(text, tone)` the status line, `onPlugins(plugins)`
 * is told each new list, `onLogin(id)` that its Choose… was pressed, and `loginSlot(id)` gives the
 * element its sign-in is drawn in (the same one each time, so it outlives a new list), or null.
 */
export function pluginSettings(doc, list, { filter = null, mac, taken, say, onPlugins = () => {}, onLogin = () => {}, loginSlot = () => null }) {
  let plugins = [];
  let recording = null;
  /** The plugins whose rows are open; kept over a new list. */
  const open = new Set();
  const query = filter?.querySelector("input");
  const counter = filter?.querySelector("[data-count]");
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  async function put(id, body) {
    say("Saving…");
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(id)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = await res.json();
      if (!res.ok) return say(answer?.error ?? `Not saved: the runner answered ${res.status}`, "error");
      set(answer.plugins);
      say("Saved", "saved");
    } catch {
      say("Not saved: the runner is not reachable", "error");
    }
  }

  function caps(into, accelerator) {
    const keys = keycaps(accelerator, mac);
    if (keys.length === 0) into.replaceChildren(h("span", "muted", "None"));
    else into.replaceChildren(...keys.map((k) => h("kbd", "", k)));
  }

  /** The hotkey's row inside an opened plugin: its keycaps on a button that records new ones, and Clear. */
  function hotkeyRow(p) {
    const keys = h("div", "setting");
    const name = h("span", "setting-text");
    name.append(h("span", "", "Hotkey"));
    const button = h("button", "shortcut quiet");
    button.type = "button";
    button.dataset.focus = "hotkey";
    button.setAttribute("aria-label", `${p.title} hotkey`);
    const shown = h("span", "keycaps");
    button.append(shown);
    caps(shown, p.hotkey);
    const clear = h("button", "quiet small", "Clear");
    clear.type = "button";
    clear.dataset.focus = "clear";
    clear.hidden = !p.hotkey;
    clear.addEventListener("click", () => void put(p.id, { hotkey: null }));
    const error = h("p", "field-error small");
    error.hidden = true;
    // Recording is drawn in place: the button keeps the keyboard.
    const stop = () => {
      recording = null;
      button.dataset.recording = "false";
      caps(shown, p.hotkey);
    };
    button.addEventListener("click", () => {
      recording = p.id;
      button.dataset.recording = "true";
      shown.replaceChildren(h("span", "muted", "Press the keys…"));
    });
    button.addEventListener("blur", () => {
      if (recording === p.id) stop();
    });
    button.addEventListener("keydown", (e) => {
      if (recording !== p.id) return;
      e.preventDefault();
      e.stopPropagation();
      const got = recordKey(e, mac);
      if (got.pending) return;
      if (got.cancel) return stop();
      if (got.invalid) {
        error.textContent = got.invalid;
        error.hidden = false;
        return;
      }
      const lower = got.accelerator.toLowerCase();
      const clash = taken().some((k) => k?.toLowerCase() === lower) ? "one of Cleat's own shortcuts" : plugins.find((o) => o.id !== p.id && o.hotkey?.toLowerCase() === lower)?.title;
      if (clash) {
        error.textContent = `This is already ${clash.startsWith("one of") ? clash : `the ${clash} plugin's`}.`;
        error.hidden = false;
        return;
      }
      stop();
      void put(p.id, { hotkey: got.accelerator });
    });
    const controls = h("span", "plugin-keys");
    controls.append(button, clear);
    keys.append(name, controls);
    return [keys, error];
  }

  /**
   * One plugin: a head that opens and closes it (its name, its line, the chevron) beside its hotkey
   * and its switch, and a body with what it uses and its hotkey's row. One that can't load has only
   * its head, saying why, and its switch off.
   */
  function row(p, i) {
    const item = h("div", "plugin");
    item.dataset.plugin = p.id;
    const head = h("div", "setting plugin-head");
    const text = h("span", "setting-text");
    text.append(h("span", "strong plugin-name", p.title));
    const line = pluginLine(p);
    if (line) text.append(h("span", p.error ? "plugin-error small" : pluginNeeds(p) ? "plugin-needs small" : "muted small", line));
    const end = h("span", "plugin-end");
    if (p.hotkey && !p.error) {
      const shortcut = h("span", "keycaps plugin-hotkey");
      shortcut.setAttribute("aria-hidden", "true");
      caps(shortcut, p.hotkey);
      end.append(shortcut);
    }
    const sw = h("input", "switch");
    sw.type = "checkbox";
    sw.dataset.focus = "switch";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-label", `${p.title} on`);
    sw.checked = p.enabled && !p.error;
    sw.disabled = Boolean(p.error);
    sw.addEventListener("change", () => void put(p.id, { enabled: sw.checked }));
    end.append(sw);
    if (p.error) {
      const lead = h("span", "plugin-lead");
      lead.append(h("span", "plugin-chevron-space"), text);
      head.append(lead, end);
      item.append(head);
      return item;
    }
    const body = h("div", "plugin-body");
    body.id = `plugin-body-${i}`;
    const toggle = h("button", "plugin-toggle");
    toggle.type = "button";
    toggle.dataset.focus = "toggle";
    toggle.setAttribute("aria-controls", body.id);
    toggle.append(h("span", "plugin-chevron"), text);
    const shut = () => {
      const isOpen = open.has(p.id);
      toggle.setAttribute("aria-expanded", String(isOpen));
      item.dataset.open = String(isOpen);
      body.hidden = !isOpen;
    };
    toggle.addEventListener("click", () => {
      if (open.has(p.id)) open.delete(p.id);
      else open.add(p.id);
      shut();
    });
    body.append(h("p", "muted small plugin-uses", pluginUses(p)), ...hotkeyRow(p));
    // A plugin that reads the linked Google accounts: which of them, and anything else it reads (Codes' IMAP).
    if (p.login && p.google?.length) {
      const manage = h("div", "setting");
      const what = h("span", "setting-text");
      what.append(h("span", "", "Accounts"));
      const button = h("button", "small quiet plugin-manage", "Choose…");
      button.type = "button";
      button.dataset.focus = "manage";
      button.setAttribute("aria-label", `Choose ${p.title}'s accounts`);
      button.addEventListener("click", () => onLogin(p.id));
      manage.append(what, button);
      body.append(manage);
      const slot = loginSlot(p.id);
      if (slot) body.append(slot);
    }
    shut();
    head.append(toggle, end);
    item.append(head, body);
    return item;
  }

  /** Shows the rows the filter lets through, the count, and a line when none is left. */
  function applyFilter() {
    const q = query?.value ?? "";
    let shown = 0;
    for (const el of list.querySelectorAll(":scope > .plugin")) {
      const p = plugins.find((o) => o.id === el.dataset.plugin);
      el.hidden = !p || !matchesFilter(p, q);
      if (!el.hidden) shown++;
    }
    let none = list.querySelector(":scope > .plugins-none");
    if (shown === 0 && plugins.length > 0) {
      if (!none) list.append((none = h("p", "empty muted small plugins-none")));
      none.textContent = `No plugin matches “${q.trim()}”.`;
    } else none?.remove();
    if (counter) counter.textContent = plugins.length ? pluginCount(plugins, shown) : "";
  }

  function render() {
    // A new list (a switch turned, a hotkey saved, a reload) keeps the focus on the same control.
    const active = doc.activeElement;
    const was = list.contains(active) ? { id: active.closest("[data-plugin]")?.dataset.plugin, key: active.dataset?.focus } : null;
    list.replaceChildren();
    if (filter) filter.hidden = plugins.length < FILTER_FROM;
    if (plugins.length === 0) {
      list.append(h("p", "empty muted small", "No plugins found."));
      if (counter) counter.textContent = "";
      return;
    }
    plugins.forEach((p, i) => list.append(row(p, i)));
    for (const id of open) if (!plugins.some((p) => p.id === id)) open.delete(id);
    applyFilter();
    if (was?.id && was.key) {
      const again = [...list.querySelectorAll("[data-plugin]")].find((el) => el.dataset.plugin === was.id)?.querySelector(`[data-focus="${was.key}"]`);
      again?.focus();
    }
  }

  query?.addEventListener("input", applyFilter);
  // Esc in a filter that has text empties it, rather than leaving the page's focus.
  query?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && query.value) {
      e.preventDefault();
      query.value = "";
      applyFilter();
    }
  });

  function set(next) {
    plugins = Array.isArray(next) ? next : [];
    render();
    onPlugins(plugins);
  }

  async function load() {
    try {
      const res = await fetch("/api/plugins");
      if (res.ok) set((await res.json()).plugins);
    } catch {
      // The socket's next 'plugins' message has them.
    }
  }

  async function reload() {
    say("Reloading the plugins…");
    try {
      const res = await fetch("/api/plugins/reload", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (!res.ok) return say(`Not reloaded: the runner answered ${res.status}`, "error");
      set((await res.json()).plugins);
      say("Reloaded", "saved");
    } catch {
      say("Not reloaded: the runner is not reachable", "error");
    }
  }

  return { load, reload, set };
}
