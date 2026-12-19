// A plugin's rows in the dock (D0057), and the ones that open to details (D0062). Details are asked for
// when a row opens and are only ever in the page, under that row: closing it takes them out again.
// Everything a plugin gives is set as text.
import { detailsEl } from "./plugin-details.js";
import { avatarEl, pictureUrl } from "./avatar.js";
import { marksEl } from "./plugin-marks.js";

/** Whether a row opens: it has a key for its details, and its plugin gives details. */
export function opens(plugin, row) {
  return plugin?.details === true && typeof row?.more === "string" && row.more !== "";
}

/** A row's details with its own link and Ask, which a row that opens doesn't have on itself. */
export function withRow(details, row) {
  const links = [...(details.links ?? []), ...(row.url ? [{ label: "Open link", url: row.url }] : [])];
  return { ...details, links, ...(row.task ? { task: row.task } : {}) };
}

/** How long a row says "Copied" before its own words come back. */
export const COPIED_MS = 1500;

/**
 * Makes rows. `load(id, key, signal)` gives { details } or { error }; `safeUrl` checks a link before
 * it becomes one; `onTask` starts a session; `copy(text)` puts text on the clipboard (a promise).
 */
export function pluginRows(doc, { safeUrl, onTask, load, copy = (text) => navigator.clipboard.writeText(text) }) {
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  /** The open row: its element, its button, the box its details are in and what stops their loading; or null. */
  let open = null;
  let made = 0;
  /** What a row's meta or Copy button said before "Copied", and the timer that brings it back. */
  const saying = new WeakMap();

  /** Closes the open row and takes its details out of the page. `focus`: its button keeps the keyboard. False when none was open. */
  function close(focus = false) {
    if (!open) return false;
    const { item, button, box, stop } = open;
    open = null;
    stop.abort();
    box.remove();
    item.removeAttribute("data-open");
    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-controls");
    if (focus) button.focus({ preventScroll: true });
    return true;
  }

  async function openRow(plugin, row, item, button) {
    close();
    const box = h("div", "plugin-details");
    box.id = `plugin-details-${++made}`;
    const status = h("p", "plugin-details-status muted small", "Loading…");
    status.setAttribute("role", "status");
    box.append(status);
    const stop = new AbortController();
    const mine = { item, button, box, stop };
    open = mine;
    item.append(box);
    item.setAttribute("data-open", "");
    button.setAttribute("aria-expanded", "true");
    button.setAttribute("aria-controls", box.id);
    item.scrollIntoView({ block: "nearest" });
    const answer = await load(plugin.id, row.more, stop.signal);
    // Closed, or another row opened, meanwhile: these details are nobody's to see.
    if (open !== mine) return;
    if (answer.error) {
      status.textContent = `Couldn’t load: ${answer.error}`;
      return;
    }
    box.replaceChildren(detailsEl(doc, withRow(answer.details, row), { safeUrl, onTask, picture: (key) => pictureUrl(plugin, key) }));
    item.scrollIntoView({ block: "nearest" });
  }

  function fill(plugin, main, row) {
    if (row.avatar) {
      main.append(avatarEl(doc, row.avatar, { name: row.title, src: pictureUrl(plugin, row.avatar.picture), tone: row.tone }));
      main.dataset.avatar = "";
    } else {
      const dot = h("span", "dot plugin-dot");
      if (row.tone) dot.dataset.tone = row.tone;
      main.append(dot);
    }
    const text = h("span", "plugin-text");
    text.append(h("span", "plugin-row-title", row.title));
    if (row.detail) text.append(h("span", "plugin-row-detail muted small", row.detail));
    main.append(text);
    const marks = marksEl(doc, row, "marks plugin-marks");
    if (marks) main.append(marks);
    if (row.meta) main.append(h("span", "plugin-meta muted small", row.meta));
  }

  /**
   * Copies a row's `copy` (D0076) and says so for a moment in `say`'s place (its meta, or the button's
   * own words), where a screen reader hears it too.
   */
  async function copyRow(row, say) {
    // Its own words, kept from the first click: a second one while it says "Copied" brings them back still.
    if (!saying.has(say)) saying.set(say, { words: say.textContent, timer: 0 });
    const s = saying.get(say);
    clearTimeout(s.timer);
    try {
      await copy(row.copy);
      say.textContent = "Copied";
    } catch {
      say.textContent = "Couldn’t copy";
    }
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      say.textContent = s.words;
      saying.delete(say);
    }, COPIED_MS);
  }

  /** A row of a plugin's view. */
  function rowEl(plugin, row) {
    if (opens(plugin, row)) {
      const item = h("li", "plugin-item plugin-more");
      const button = h("button", "row plugin-row");
      button.type = "button";
      button.setAttribute("aria-expanded", "false");
      fill(plugin, button, row);
      button.addEventListener("click", () => {
        if (open?.item === item) close();
        else void openRow(plugin, row, item, button);
      });
      item.append(button);
      return item;
    }
    const item = h("li", "plugin-item");
    const url = row.url ? safeUrl(row.url) : null;
    // A row with only text to copy is a button that copies it (D0076).
    const copies = !url && typeof row.copy === "string" && row.copy !== "";
    const main = h(url ? "a" : copies ? "button" : "div", "row plugin-row");
    if (url) {
      main.href = url;
      main.target = "_blank";
      main.rel = "noopener noreferrer";
    }
    fill(plugin, main, row);
    if (copies) {
      main.type = "button";
      main.title = "Copy";
      main.dataset.copy = "";
      let say = main.querySelector(".plugin-meta");
      if (!say) {
        say = h("span", "plugin-meta muted small");
        main.append(say);
      }
      say.setAttribute("aria-live", "polite");
      main.addEventListener("click", () => void copyRow(row, say));
    }
    item.append(main);
    if (url && row.copy) {
      const button = h("button", "quiet small plugin-ask", "Copy");
      button.type = "button";
      button.title = "Copy the link";
      button.setAttribute("aria-live", "polite");
      button.addEventListener("click", () => void copyRow(row, button));
      item.append(button);
    }
    if (row.task) {
      const ask = h("button", "quiet small plugin-ask", "Ask");
      ask.type = "button";
      ask.title = "Start a session on this";
      ask.addEventListener("click", () => onTask(row.task));
      item.append(ask);
    }
    return item;
  }

  return { rowEl, close };
}
