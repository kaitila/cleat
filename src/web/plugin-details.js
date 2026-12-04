// What a plugin's row or a timeline's event opens to (D0062, D0060, docs/plugins.md): labelled fields,
// people, text, links and Ask. One drawing for both. Everything a plugin gives is set as text.
import { avatarEl } from "./avatar.js";
import { marksEl } from "./plugin-marks.js";

/** How long a Copy button says what came of it (ms). */
export const COPIED_MS = 1500;

/** Fields in runs of the same group (D0068), in their order: [{ group, fields }]. */
export function fieldGroups(fields) {
  const runs = [];
  for (const f of fields ?? []) {
    const group = f.group ?? "";
    const last = runs[runs.length - 1];
    if (last && last.group === group) last.fields.push(f);
    else runs.push({ group, fields: [f] });
  }
  return runs;
}

/**
 * The details as an element. `safeUrl` checks a link before it becomes one, `onTask` starts a session,
 * `copy(text)` puts text on the clipboard (a promise), `picture(key)` gives an avatar's picture's address (or null).
 */
export function detailsEl(doc, details, { safeUrl, onTask, copy = (text) => navigator.clipboard.writeText(text), picture = () => null }) {
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  function copyButton(field) {
    const button = h("button", "quiet small event-copy", "Copy");
    button.type = "button";
    button.setAttribute("aria-label", `Copy ${field.label}: ${field.text}`);
    let timer = 0;
    button.addEventListener("click", async () => {
      clearTimeout(timer);
      try {
        await copy(field.text);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Not copied";
      }
      timer = setTimeout(() => (button.textContent = "Copy"), COPIED_MS);
    });
    return button;
  }

  const box = h("div", "event-details");

  // What to do with it comes first, under its head (D0069): its links, then Ask.
  const actions = h("div", "event-actions");
  for (const l of details.links ?? []) {
    const url = safeUrl(l.url);
    if (!url) continue;
    const a = h("a", "button small", l.label);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    actions.append(a);
  }
  if (details.task) {
    const ask = h("button", "quiet small", "Ask");
    ask.type = "button";
    ask.title = "Start a session on this";
    ask.addEventListener("click", () => onTask(details.task));
    actions.append(ask);
  }
  if (actions.children.length) box.append(actions);

  /** The people, under their own muted line when they have one. */
  function peopleEls() {
    const els = [];
    if (details.peopleTitle) els.push(h("h4", "event-people-title muted small", details.peopleTitle));
    const list = h("ul", "event-people small");
    for (const p of details.people) {
      const person = h("li", "event-person");
      if (p.avatar) {
        // A picture, then the name over its detail.
        person.dataset.avatar = "";
        const text = h("span", "event-person-text");
        text.append(h("span", "event-name", p.name));
        if (p.detail) text.append(h("span", "event-answer muted", p.detail));
        person.append(avatarEl(doc, p.avatar, { name: p.name, src: picture(p.avatar.picture), tone: p.tone }), text);
        const marks = marksEl(doc, p);
        if (marks) person.append(marks);
      } else {
        const dot = h("span", "dot plugin-dot");
        if (p.tone) dot.dataset.tone = p.tone;
        person.append(dot, h("span", "event-name", p.name));
        if (p.detail) person.append(h("span", "event-answer muted", p.detail));
        const marks = marksEl(doc, p);
        if (marks) person.append(marks);
      }
      list.append(person);
    }
    els.push(list);
    return els;
  }
  const hasPeople = Boolean(details.people?.length);
  const runs = fieldGroups(details.fields);
  // The people go in their group, after its fields; with none named, or none of that name, after all of them.
  const peopleIn = hasPeople && details.peopleGroup && runs.some((r) => r.group === details.peopleGroup) ? details.peopleGroup : null;
  let placed = false;

  for (const run of runs) {
    const list = h("dl", "event-fields small");
    for (const f of run.fields) {
      const value = h("dd");
      const marks = marksEl(doc, f);
      // A field that is only its marks has no text to take the line's width.
      if (f.text || !marks) value.append(h("span", "event-value", f.text));
      if (marks) value.append(marks);
      if (f.copy) value.append(copyButton(f));
      list.append(h("dt", "muted", f.label), value);
    }
    if (run.group) {
      const group = h("section", "event-group");
      group.append(h("h4", "label event-group-title", run.group), list);
      if (!placed && run.group === peopleIn) {
        placed = true;
        group.append(...peopleEls());
      }
      box.append(group);
    } else box.append(list);
  }
  if (hasPeople && !placed) {
    if (details.peopleTitle) {
      // The title and its people are one group, as the fields' groups are.
      const group = h("section", "event-group");
      const [title, list] = peopleEls();
      title.className = "label event-group-title";
      group.append(title, list);
      box.append(group);
    } else box.append(...peopleEls());
  }
  if (details.text) box.append(h("p", "event-text small", details.text));
  if (!box.children.length) box.append(h("p", "event-label muted small", "Nothing more."));
  return box;
}
