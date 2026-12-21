// The pictures sent with a person's message, as thumbnails under its text: the chat view's and the
// dock's (D0056, D0067). A picture the runner keeps (a uuid .png in its images folder) is served by
// GET /api/images/<name>; any other path, or one gone from the runner, is shown as quiet text.

import { iconByKey } from "./tool-icons.js";

const SERVED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/;

/** The name GET /api/images/ serves a path by, or null when the runner does not keep it. */
export function servedName(path) {
  const name = String(path).split(/[\\/]/).at(-1) ?? "";
  return SERVED.test(name) ? name : null;
}

/** One quiet line of text, set as textContent. */
function note(text) {
  const el = document.createElement("span");
  el.className = "attachment mono muted";
  el.textContent = text;
  return el;
}

/**
 * A user event's pictures as a row of thumbnails, or null without any: its `imagePath` (a snip sent
 * from the pop-up) first, then its `images`, each titled by the "[Image #n]" its text names it with.
 */
export function messagePictures(event) {
  const list = [];
  if (typeof event.imagePath === "string" && event.imagePath) list.push({ path: event.imagePath, label: "Picture" });
  if (Array.isArray(event.images)) event.images.forEach((path, i) => list.push({ path: String(path), label: `[Image #${i + 1}]` }));
  if (list.length === 0) return null;
  const row = document.createElement("div");
  row.className = "msg-images";
  for (const { path, label } of list) {
    const name = servedName(path);
    if (!name) {
      row.append(note(`${label} ${path}`));
      continue;
    }
    const img = document.createElement("img");
    img.className = "msg-image";
    img.alt = label;
    img.title = label;
    img.loading = "lazy";
    img.src = `/api/images/${name}`;
    img.addEventListener("error", () => img.replaceWith(note(`${label} ${path}`)), { once: true });
    row.append(img);
  }
  return row;
}

// A picture's "[Image #n]", or a link (up to a space; a closing bracket or stop at its end stays outside).
const PILL = /\[Image #(\d+)\]|https?:\/\/[^\s<>"]+[^\s<>"'.,;:!?)\]}]/g;

/** A link's pill text: its site, and the first step of its path ("x.com/MaximLevoshin…"). Null when it isn't a link. */
export function linkLabel(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\./, "");
  const steps = u.pathname.split("/").filter(Boolean);
  if (steps.length === 0) return host;
  const more = steps.length > 1 || u.search || u.hash ? "…" : "";
  return `${host}/${decoded(steps[0]).slice(0, 40)}${more}`;
}

/** A path step %-decoded; as it is written when its escapes are broken ("%E0%A4%A"), which would throw. */
function decoded(step) {
  try {
    return decodeURIComponent(step);
  } catch {
    return step;
  }
}

/** A link as a pill: the site's own icon (a globe when it has none) and its short name; the whole link on hover. */
function linkPill(doc, url, label, pressable) {
  const pill = doc.createElement(pressable ? "a" : "span");
  pill.className = "said-pill said-link";
  pill.title = url;
  if (pressable) {
    pill.href = url;
    pill.target = "_blank";
    pill.rel = "noopener noreferrer";
  }
  const icon = doc.createElement("img");
  icon.className = "said-icon";
  icon.alt = "";
  icon.referrerPolicy = "no-referrer";
  icon.addEventListener?.("error", () => icon.replaceWith(iconByKey(doc, "globe")), { once: true });
  icon.src = `${new URL(url).origin}/favicon.ico`;
  const name = doc.createElement("span");
  name.className = "said-name";
  name.textContent = label;
  pill.append(icon, name);
  return pill;
}

/**
 * Sets what a person said into `el`, each "[Image #n]" in it as a small pill ("Image n") and each
 * link as a pill with its site's icon, rather than the raw text. Does nothing when `el` already says
 * it, so a redraw keeps a selection. Inside a button a link's pill is not a link of its own.
 */
export function setSaid(el, text) {
  const said = String(text ?? "");
  if (el.dataset.said === said && el.childNodes.length > 0 === said.length > 0) return;
  el.dataset.said = said;
  const doc = el.ownerDocument;
  const pressable = String(el.tagName ?? "").toUpperCase() !== "BUTTON";
  const parts = [];
  let at = 0;
  for (const m of said.matchAll(PILL)) {
    const label = m[1] ? null : linkLabel(m[0]);
    if (!m[1] && !label) continue;
    if (m.index > at) parts.push(doc.createTextNode(said.slice(at, m.index)));
    if (m[1]) {
      const pill = doc.createElement("span");
      pill.className = "said-pill";
      pill.textContent = `Image ${m[1]}`;
      parts.push(pill);
    } else parts.push(linkPill(doc, m[0], label, pressable));
    at = m.index + m[0].length;
  }
  if (at < said.length) parts.push(doc.createTextNode(said.slice(at)));
  el.replaceChildren(...parts);
}
