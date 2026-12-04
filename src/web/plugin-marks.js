// A plugin's small marks (D0070): badges, a glyph with a short count ("✉ 14"), and a strength, four
// rising bars. They say at a glance what a line would spell out; their words are the tooltip and what a
// screen reader reads. Everything a plugin gives is set as text.
import { iconByKey } from "./tool-icons.js";

/** A plugin's icon name (protocol.ts, PLUGIN_ICONS) as one of the tool icons' keys. */
export function iconFor(icon) {
  return { note: "page", people: "people", message: "bubble" }[icon] ?? icon;
}

/** A strength's level as a whole number from 0 to 4. */
export function levelOf(strength) {
  const n = Math.round(Number(strength?.level));
  return Number.isFinite(n) ? Math.min(4, Math.max(0, n)) : 0;
}

/** Four bars, the first `level` of them lit. */
export function strengthEl(doc, strength) {
  const el = doc.createElement("span");
  el.className = "strength";
  const level = levelOf(strength);
  el.dataset.level = String(level);
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", strength.label);
  el.title = strength.label;
  for (let i = 1; i <= 4; i++) {
    const bar = doc.createElement("span");
    bar.className = "strength-bar";
    if (i <= level) bar.dataset.on = "";
    el.append(bar);
  }
  return el;
}

/** A glyph and its count. */
export function badgeEl(doc, badge) {
  const el = doc.createElement("span");
  el.className = "badge";
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", badge.label);
  el.title = badge.label;
  const icon = iconByKey(doc, iconFor(badge.icon));
  icon.setAttribute("aria-hidden", "true");
  el.append(icon);
  if (badge.text) {
    const text = doc.createElement("span");
    text.className = "badge-text num";
    text.textContent = badge.text;
    el.append(text);
  }
  return el;
}

/** A thing's badges and strength in one row (`className` is the box's), or null when it has neither. */
export function marksEl(doc, thing, className = "marks") {
  const badges = Array.isArray(thing?.badges) ? thing.badges : [];
  if (!thing?.strength && !badges.length) return null;
  const el = doc.createElement("span");
  el.className = className;
  for (const b of badges) el.append(badgeEl(doc, b));
  if (thing.strength) el.append(strengthEl(doc, thing.strength));
  return el;
}
