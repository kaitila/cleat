// What a plugin's row or a timeline's event opens to (D0062, D0060, docs/plugins.md): labelled fields,
// people, text, links and Ask. One drawing for both. Everything a plugin gives is set as text.

/** How long a Copy button says what came of it (ms). */
export const COPIED_MS = 1500;

/**
 * The details as an element. `safeUrl` checks a link before it becomes one, `onTask` starts a session,
 * `copy(text)` puts text on the clipboard (a promise).
 */
export function detailsEl(doc, details, { safeUrl, onTask, copy = (text) => navigator.clipboard.writeText(text) }) {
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
  if (details.fields?.length) {
    const list = h("dl", "event-fields small");
    for (const f of details.fields) {
      const value = h("dd");
      value.append(h("span", "event-value", f.text));
      if (f.copy) value.append(copyButton(f));
      list.append(h("dt", "muted", f.label), value);
    }
    box.append(list);
  }
  if (details.people?.length) {
    if (details.peopleTitle) box.append(h("p", "event-label muted small", details.peopleTitle));
    const list = h("ul", "event-people small");
    for (const p of details.people) {
      const person = h("li", "event-person");
      const dot = h("span", "dot plugin-dot");
      if (p.tone) dot.dataset.tone = p.tone;
      person.append(dot, h("span", "event-name", p.name));
      if (p.detail) person.append(h("span", "event-answer muted", p.detail));
      list.append(person);
    }
    box.append(list);
  }
  if (details.text) box.append(h("p", "event-text small", details.text));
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
  if (!box.children.length) box.append(h("p", "event-label muted small", "Nothing more."));
  return box;
}
