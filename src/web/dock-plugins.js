// The plugins' tabs in the open dock (D0057, docs/plugins.md): Sessions first, then one tab per
// plugin that is on. Out of a notch the tabs sit in the notch's band, on its left wing; without one
// they are a row at the panel's top. A plugin's tab shows its view (worked out by the runner, kept,
// and shown at once while a new one loads) and, when it has a search, a find field over it.
// Everything a plugin gives is text: it reaches the page as text nodes only, never as markup.
import { iconByKey } from "./tool-icons.js";
import { relativeTime } from "./chat-format.js";
import { pluginRows } from "./plugin-rows.js";
import { timelineView } from "./timeline.js";
import { MAC } from "./keys.js";
import { capsText } from "./shortcuts.js";
import { keycaps } from "./settings-model.js";
import { iconFor } from "./plugin-marks.js";

/** The tab that is not a plugin's. */
export const SESSIONS = "sessions";
/** A live search waits this long after the last key. */
export const LIVE_SEARCH_MS = 200;
/** The dock away this long, its find fields start empty again (D0069): a moment away keeps them. */
export const RESET_AFTER_MS = 10_000;
/**
 * While the dock is open on a plugin's tab, its view is asked for this often (D0076): the runner works
 * out a new one only when the kept one is older than the plugin's refreshMs, so a quick one (sign-in
 * codes) stays fresh and a slow one costs nothing more.
 */
export const POLL_MS = 10_000;

export { iconFor };

/** The plugins that get a tab: the ones that are on and loaded. */
export function tabsOf(plugins) {
  return (Array.isArray(plugins) ? plugins : []).filter((p) => p && p.enabled === true && !p.error && (p.view || p.search));
}

/** A tab's tooltip: the plugin's title and its hotkey in the platform's keys (⌘⌥K on a Mac, Ctrl+Alt+K elsewhere). */
export function tabLabel(plugin, mac = MAC) {
  const keys = keycaps(plugin.hotkey, mac);
  return keys.length ? `${plugin.title} (${capsText(keys, mac)})` : plugin.title;
}

/** The line under a view: when it was worked out, and that a new one loads, or that the last try failed. */
export function statusLine(response, now = Date.now()) {
  if (!response) return "";
  const parts = [];
  if (response.at) parts.push(`Updated ${relativeTime(response.at, now)}`);
  if (response.loading) parts.push(response.view ? "updating…" : "Loading…");
  else if (response.error) parts.push(response.view ? "couldn’t update" : `Couldn’t load: ${response.error}`);
  return parts.join(" · ");
}

/** Only http and https links are opened. */
export function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * The tabs and the plugin view, inside the dock's panel. `onTab(id)` is told each change of tab,
 * `onTask(prompt)` starts a session (a row's Ask). Returns what dock.js drives it with.
 */
export function pluginDeck(doc, panel, { onTab, onTask }) {
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const tabs = h("nav", "tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Tabs");
  tabs.hidden = true;
  const view = h("section", "plugin");
  view.hidden = true;
  view.setAttribute("role", "tabpanel");
  const top = h("form", "plugin-top");
  const find = h("input", "input find small");
  find.type = "search";
  find.autocomplete = "off";
  find.spellcheck = false;
  const title = h("span", "plugin-title strong");
  const refresh = h("button", "quiet small plugin-refresh", "Refresh");
  refresh.type = "button";
  top.append(title, find, refresh);
  const scroller = h("div", "plugin-scroll scroller");
  const body = h("div", "plugin-body");
  scroller.append(body);
  const status = h("p", "plugin-status muted small");
  status.setAttribute("role", "status");
  view.append(top, scroller, status);
  panel.prepend(tabs);
  // More tabs than the wing holds scroll inside it: a mouse's wheel scrolls them sideways too.
  tabs.addEventListener("wheel", (e) => {
    if (tabs.scrollWidth <= tabs.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    tabs.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  panel.append(view);

  let plugins = [];
  let current = SESSIONS;
  /** Each plugin's last GET /api/plugins/:id/view answer. */
  const views = new Map();
  /** When each plugin's view here was asked for or sent, in order (`clock`): an answer asked for before it is older, and dropped. */
  const viewAt = new Map();
  let clock = 0;
  /**
   * Each plugin's last search: its query and answer (or error), and the one under way (`running`, its
   * query, and `ticket`, so an answer for an older search of the same words isn't taken for it).
   */
  const searches = new Map();
  let liveTimer = 0;
  let tickets = 0;
  /** Started when the dock goes away: when it runs out, the searches are forgotten (D0069). */
  let resetTimer = 0;
  /** The dock is not open: nothing is asked for. */
  let away = true;
  const timeline = timelineView(doc, scroller, { safeUrl, onTask });
  const rows = pluginRows(doc, { safeUrl, onTask, load: loadDetails });
  /** The view drawn now, and whose: drawn again only when it changes, so the focus and an open event stay. */
  let drawn = "";
  let drawnFor = "";
  /** The tab was just shown: its timeline scrolls to now once it is drawn. */
  let wantNow = false;
  /** The row the arrow keys picked while the keyboard stays in the find field (D0070), or null. */
  let picked = null;
  let rowIds = 0;

  /** The rows the arrow keys go through: the ones that open or have a link. */
  const pickable = () => [...body.querySelectorAll(".plugin-item > .plugin-row")].filter((el) => el.tagName === "BUTTON" || el.tagName === "A");

  /** Picks a row (null: none), and tells the find field which, for a screen reader. */
  function pick(el) {
    picked?.removeAttribute("data-picked");
    picked = el;
    if (!el) {
      find.removeAttribute("aria-activedescendant");
      return;
    }
    el.id ||= `plugin-row-${++rowIds}`;
    el.dataset.picked = "";
    find.setAttribute("aria-activedescendant", el.id);
    el.scrollIntoView({ block: "nearest" });
  }

  const plugin = () => plugins.find((p) => p.id === current) ?? null;

  function tabButton(id, label, icon) {
    const b = h("button", "tab quiet small");
    b.type = "button";
    b.dataset.tab = id;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-label", label);
    b.title = label;
    b.append(iconByKey(doc, icon));
    b.addEventListener("click", () => show(id, true));
    return b;
  }

  function renderTabs() {
    tabs.replaceChildren();
    tabs.hidden = plugins.length === 0;
    if (tabs.hidden) return;
    tabs.append(tabButton(SESSIONS, "Sessions", "bubble"));
    for (const p of plugins) {
      const b = tabButton(p.id, tabLabel(p), iconFor(p.icon));
      tabs.append(b);
    }
    for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === current));
    selectedInView();
  }

  /** The selected tab is scrolled into the wing, when there are more than it holds. */
  function selectedInView() {
    const b = tabs.querySelector('[aria-selected="true"]');
    if (!b || tabs.scrollWidth <= tabs.clientWidth) return;
    // By hand, not scrollIntoView, which would scroll the panel under the tabs as well.
    if (b.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = b.offsetLeft;
    else if (b.offsetLeft + b.offsetWidth > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = b.offsetLeft + b.offsetWidth - tabs.clientWidth;
  }

  function renderView(v) {
    const next = JSON.stringify(v ?? null);
    if (next !== drawn || drawnFor !== current) {
      // Another tab, or this one shown again: none of its events is open yet.
      if (drawnFor !== current) timeline.draw(null);
      drawn = next;
      drawnFor = current;
      const top = scroller.scrollTop;
      drawView(v);
      scroller.scrollTop = top;
    } else timeline.tick();
    if (wantNow && v?.timeline) {
      wantNow = false;
      // Drawn afresh: the hours shown reach to now, however long ago it was drawn.
      timeline.draw(v.timeline);
      timeline.toNow();
    }
  }

  function drawView(v) {
    // The open row's details go with the rows they were under, and so does the picked row.
    rows.close();
    pick(null);
    body.replaceChildren();
    // With no timeline to show, none of its events is open: Esc is the dock's again.
    timeline.draw(v?.timeline ?? null);
    if (!v) return;
    if (v.timeline) body.append(timeline.el);
    for (const section of v.sections ?? []) {
      const block = h("div", "plugin-section");
      if (section.title) block.append(h("h3", "plugin-section-title muted small", section.title));
      if (section.rows?.length) {
        const list = h("ul", "plugin-rows");
        for (const row of section.rows) list.append(rows.rowEl(plugin(), row));
        block.append(list);
      } else if (section.empty) block.append(h("p", "plugin-empty muted small", section.empty));
      body.append(block);
    }
    if (v.note) body.append(h("p", "plugin-note muted small", v.note));
  }

  function render() {
    const p = plugin();
    panel.dataset.tab = p ? "plugin" : SESSIONS;
    view.hidden = !p;
    for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === current));
    selectedInView();
    if (!p) return;
    title.textContent = p.title;
    find.hidden = !p.search;
    find.placeholder = p.placeholder ?? `Search ${p.title}`;
    find.setAttribute("aria-label", find.placeholder);
    refresh.hidden = !p.view;
    const s = searches.get(p.id);
    const query = find.value.trim();
    // A plugin with no view shows its search's answer to "" while the field is empty (its own hint).
    if (p.search && (query || !p.view)) {
      // The last answer stays until the next one comes, so the list doesn't blink empty as the person types (D0069).
      renderView(s?.view ?? null);
      body.toggleAttribute("aria-busy", s?.running === query);
      if (s?.running === query) status.textContent = "Searching…";
      else if (s?.query === query) status.textContent = s.error ? `Couldn’t search: ${s.error}` : "";
      else status.textContent = p.live || !query ? "" : "Enter to search";
      return;
    }
    body.removeAttribute("aria-busy");
    const v = views.get(p.id);
    renderView(v?.view ?? null);
    status.textContent = p.view ? statusLine(v) : "";
  }

  async function loadView(id, fresh = false) {
    const asked = ++clock;
    let answer;
    let error = null;
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(id)}/view${fresh ? "?fresh=1" : ""}`);
      answer = await res.json();
      if (!res.ok) error = answer?.error ?? `Cleat answered ${res.status}. Try again, or in a terminal: cleat restart`;
    } catch {
      error = "Cleat isn't answering";
    }
    // A quick plugin's finished view comes on the socket before this answer, which still says "loading".
    if ((viewAt.get(id) ?? 0) > asked) return;
    viewAt.set(id, asked);
    views.set(id, error === null ? answer : { ...(views.get(id) ?? { view: null, at: null }), loading: false, error });
    if (current === id) render();
  }

  /** A row's details, for plugin-rows.js to show while the row is open: kept nowhere else. */
  async function loadDetails(id, key, signal) {
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(id)}/details`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key }),
        cache: "no-store",
        signal,
      });
      const answer = await res.json();
      return res.ok ? { details: answer.details } : { error: answer?.error ?? `Cleat answered ${res.status}. Try again, or in a terminal: cleat restart` };
    } catch {
      return { error: "Cleat isn't answering" };
    }
  }

  /** Searches the plugin shown. `submitted`: the person pressed Enter, rather than a live search following their typing (D0069). */
  async function search(query, submitted = false) {
    const p = plugin();
    if (!p?.search) return;
    const id = p.id;
    const ticket = ++tickets;
    const s = searches.get(id) ?? {};
    searches.set(id, { ...s, running: query, ticket });
    render();
    let answer;
    let error = null;
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(id)}/search`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, submitted }),
      });
      answer = await res.json();
      if (!res.ok) error = answer?.error ?? `Cleat answered ${res.status}. Try again, or in a terminal: cleat restart`;
    } catch {
      error = "Cleat isn't answering";
    }
    // A newer search took its place (the runner stopped this one): that one's answer is the one shown.
    if (searches.get(id)?.ticket !== ticket) return;
    searches.set(id, { query, view: error ? null : answer.view, error, running: null, ticket: 0 });
    if (current === id) render();
  }

  /** The find field is empty again: a plugin without a view shows its answer to "" (its hint) again. */
  function emptied() {
    const p = plugin();
    if (p?.search && !p.view && searches.get(p.id)?.query !== "") void search("");
  }

  /** Forgets every search and empties the find field: the dock was away a while (D0069). */
  function reset() {
    clearTimeout(liveTimer);
    rows.close();
    searches.clear();
    find.value = "";
    scroller.scrollTop = 0;
    drawnFor = "";
  }

  top.addEventListener("submit", (e) => {
    e.preventDefault();
    clearTimeout(liveTimer);
    const query = find.value.trim();
    if (query) void search(query, true);
  });
  find.addEventListener("input", () => {
    clearTimeout(liveTimer);
    rows.close();
    pick(null);
    const p = plugin();
    const query = find.value.trim();
    if (p?.live && query) liveTimer = setTimeout(() => void search(query), LIVE_SEARCH_MS);
    else if (!query) emptied();
    render();
  });
  // The arrow keys (D0070): from the find field they pick a row and Enter opens it, the keyboard staying
  // in the field so typing goes on; on a row itself they move to the next one, and up from the first
  // goes back to the field. With no row picked, Enter searches.
  view.addEventListener("keydown", (e) => {
    if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
    const list = pickable();
    const onFind = e.target === find;
    const onRow = list.includes(e.target);
    if (!onFind && !onRow) return;
    if (e.key === "Enter") {
      if (onFind && picked && list.includes(picked)) {
        e.preventDefault();
        picked.click();
      }
      return;
    }
    if (!list.length) return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    if (onRow) {
      const i = list.indexOf(e.target) + step;
      if (i < 0) find.focus({ preventScroll: true });
      else list[Math.min(i, list.length - 1)].focus();
      return;
    }
    const i = (picked ? list.indexOf(picked) : -1) + step;
    pick(i < 0 ? null : list[Math.min(i, list.length - 1)]);
    if (i < 0) scroller.scrollTop = 0;
  });
  refresh.addEventListener("click", () => {
    const p = plugin();
    if (p?.view) void loadView(p.id, true);
  });

  /** Shows a tab: a plugin's, loading its view, or the sessions'. `focus`: the keyboard goes to its find field. */
  function show(id, focus = false) {
    clearTimeout(resetTimer);
    resetTimer = 0;
    away = false;
    const next = id === SESSIONS || plugins.some((p) => p.id === id) ? id : SESSIONS;
    const changed = next !== current;
    current = next;
    if (changed) {
      rows.close();
      find.value = searches.get(next)?.query ?? "";
      scroller.scrollTop = 0;
      drawnFor = "";
      wantNow = true;
    }
    render();
    const p = plugin();
    if (p?.view) void loadView(p.id);
    else if (p?.search && !find.value.trim() && searches.get(p.id)?.query !== "") void search("");
    if (focus && p?.search) find.focus({ preventScroll: true });
    if (changed) onTab(current);
  }

  return {
    get current() {
      return current;
    },
    /** The plugin list from GET /api/plugins or a 'plugins' message. */
    setPlugins(list) {
      plugins = tabsOf(list);
      renderTabs();
      if (current !== SESSIONS && !plugin()) show(SESSIONS);
      else render();
    },
    has: (id) => plugins.some((p) => p.id === id),
    show,
    /** A 'plugin_view' message: the plugin's new view. */
    onView(id, response) {
      if (!response) return;
      viewAt.set(id, ++clock);
      views.set(id, response);
      if (current === id) render();
    },
    /** The dock opened: a plugin's tab shown gets its view again (the runner works out a new one only when it is old). */
    opened() {
      away = false;
      const p = plugin();
      if (p?.view) void loadView(p.id);
    },
    /** The find field, when the plugin shown has one. */
    focus() {
      const p = plugin();
      if (p?.search) find.focus({ preventScroll: true });
      return Boolean(p?.search);
    },
    /** Whether it holds the dock open as a focused reply would: text typed in the find field while the dock has the keyboard. */
    holds() {
      return current !== SESSIONS && doc.hasFocus() && doc.activeElement === find && find.value !== "";
    },
    /**
     * Esc: closes the open row or the timeline's open event, else empties the find field (D0069). False
     * when there was none of these, and Esc is the dock's.
     */
    escape() {
      if (current === SESSIONS) return false;
      // An open row closes; the keyboard stays in the find field if it was there, else goes to the row.
      if (rows.close(doc.activeElement !== find) || timeline.close()) return true;
      if (picked) {
        pick(null);
        return true;
      }
      if (!plugin()?.search || find.value === "") return false;
      clearTimeout(liveTimer);
      find.value = "";
      find.focus({ preventScroll: true });
      scroller.scrollTop = 0;
      emptied();
      render();
      return true;
    },
    /**
     * The dock is no longer open: its page lives on, but an open row's details don't (D0062), and after
     * RESET_AFTER_MS away neither do the searches (D0069).
     */
    closed() {
      away = true;
      rows.close();
      if (!resetTimer && plugins.length > 0) resetTimer = setTimeout(() => {
        resetTimer = 0;
        reset();
        render();
      }, RESET_AFTER_MS);
    },
    /**
     * Asks for the view of the plugin shown again (every POLL_MS): only while the dock is open on its
     * tab and the find field is empty. The runner decides whether that works out a new one.
     */
    poll() {
      const p = plugin();
      if (away || !p?.view || (p.search && find.value.trim())) return false;
      void loadView(p.id);
      return true;
    },
    /** Ticks the "Updated … ago" line, and a timeline's now. */
    tick() {
      if (current !== SESSIONS) render();
    },
  };
}
