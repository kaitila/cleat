// A sign-in drawn in the row it belongs to (loginInline): in the first run in the island (D0085) and in
// Settings in the island (D0088); no dialog ever pops over the island. It starts the runner's sign-in
// (POST /api/logins, D0077) and follows it ({ type: "login" } on /ws, handed in with update()): one
// plain sentence of what is happening (loginView; the row's own line, or the slot's with `own`), the
// sign-in page (opened in the browser once, and a link for again), the question it asks (a line, a
// hidden one, or a pick of choices), the box for the code Claude Code's page shows, and how it ended,
// with Try again when it failed. Cancel stops it. Everything shown is the runner's text: set as text,
// never as markup. (The file keeps the name it had when it was a dialog.)

/** Whether a link may be opened from the page: http or https only. */
export function openable(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** True for a sign-in that ended without working, though nobody cancelled it: it failed, waited too long, or Cleat stopped meanwhile. */
export function loginOver(login) {
  return login?.status === "failed" || (login?.status === "cancelled" && Boolean(login.result) && login.result !== "Cancelled.");
}

/** Why it didn't work, without what the row says already: an agent's login that ended with "OAuth error: Invalid code" says that alone. */
function loginWhy(login) {
  // The runner's two own reasons (logins.ts), in the words of a row.
  if (login.status === "cancelled") return login.result.startsWith("It waited") ? "it took too long" : "Cleat stopped meanwhile";
  return String(login.result ?? "").replace(/^.*?'s (?:sign-in ended without signing|login ended without logging) in(?:: | (?=\())?/, "").replace(/^\(exit \d+\)$/, "").replace(/\.$/, "");
}

/**
 * What is shown for a sign-in (a LoginState): its heading, a status line and its tone, the
 * link, the question, whether the code box shows, and the closing button's word.
 */
export function loginView(login) {
  const running = login.status === "running";
  const target = login.target ?? {};
  const heading = "agent" in target ? `Sign in to ${login.title}` : "google" in target ? "Link a Google account" : `Connect ${login.title}`;
  const lines = Array.isArray(login.lines) ? login.lines : [];
  const didnt = "agent" in target ? "Didn’t sign in" : "google" in target ? "Didn’t link" : "Didn’t connect";
  let status;
  let tone = "muted";
  if (login.status === "done") {
    status = login.result || "Connected";
    tone = "ok";
  } else if (loginOver(login)) {
    const why = loginWhy(login);
    status = why ? `${didnt}: ${why}` : didnt;
    tone = "error";
  } else if (login.status === "cancelled") status = "Cancelled";
  // A question speaks for itself.
  else if (login.question) status = "";
  else if (login.code) status = "Sign in on the page in your browser, then paste the code it shows.";
  // The runner's own line once a code was handed in (logins.ts): the page is done with, the answer is on its way.
  else if (lines.at(-1)?.startsWith("Code given")) status = "Checking the code…";
  else if (login.url) status = "Finish on the page in your browser.";
  else status = "Starting…";
  return {
    heading,
    status,
    tone,
    link: running && login.url && status !== "Checking the code…" && openable(login.url) ? login.url : null,
    question: running ? (login.question ?? null) : null,
    code: running && login.code === true,
    lines,
    close: running ? "Cancel" : "Close",
    retry: loginOver(login),
  };
}

/**
 * A sign-in drawn in a row (the first run in the island, D0085; Settings, D0088). What it asks goes in
 * `slot`: a question as a line to type or a pick of its choices (one small button each), the box for
 * Claude Code's code, a link to the sign-in page should the browser not have opened, and an error line.
 * `onChange(login)` is told of each new state, for the row's own line; `onEnd(login)` when it ends.
 * `own`: the row's line isn't the sign-in's, so the slot says the status sentence itself, with Try again
 * when it failed. Gives back start(target), update(login), cancel(), check() and current().
 */
export function loginInline(doc, slot, { onChange = () => {}, onEnd = () => {}, own = false, open = (url) => window.open(url, "_blank", "noopener") } = {}) {
  let current = null;
  const opened = new Set();
  const newest = new Map();
  let askedId = null;
  let codeShown = false;
  let linkShown = null;
  let error = "";

  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  async function post(path, body) {
    try {
      const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = await res.json().catch(() => null);
      return res.ok ? { login: answer?.login ?? null } : { error: answer?.error ?? `Cleat answered ${res.status}` };
    } catch {
      return { error: "Cleat isn’t answering. Try again in a moment" };
    }
  }

  function say(text) {
    error = text ?? "";
    const line = slot.querySelector(".inline-error");
    if (line) {
      line.textContent = error;
      line.hidden = !error;
    }
  }

  async function answer(value) {
    const q = current?.question;
    if (!q) return;
    const sent = await post(`/api/logins/${current.id}/answer`, { question: q.id, value });
    if (sent.error) return say(sent.error);
    say("");
    if (sent.login) update(sent.login);
  }

  /** The question: a line (hidden for a secret) with Continue, or its choices as buttons. */
  function questionForm(q) {
    const form = h("form", "inline-question");
    form.append(h("span", "small inline-question-text", q.text));
    if (q.kind === "choice") {
      const choices = h("span", "inline-choices");
      choices.setAttribute("role", "group");
      choices.setAttribute("aria-label", q.text);
      for (const c of q.choices) {
        const b = h("button", `small${c.value === q.initial ? " primary" : ""}`, c.label);
        b.type = "button";
        b.addEventListener("click", () => void answer(c.value));
        choices.append(b);
      }
      form.append(choices);
      form.addEventListener("submit", (e) => e.preventDefault());
      return form;
    }
    const line = h("span", "inline-line");
    const input = h("input", "input small inline-answer");
    input.type = q.kind === "secret" ? "password" : "text";
    input.value = q.initial ?? "";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.setAttribute("aria-label", q.text);
    const go = h("button", "primary small", "Continue");
    go.type = "submit";
    line.append(input, go);
    form.append(line);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const value = input.value;
      // The secret leaves the field once sent.
      input.value = "";
      void answer(value);
    });
    return form;
  }

  /** The box for the code the sign-in page shows (Claude Code). */
  function codeForm() {
    const form = h("form", "inline-question");
    const line = h("span", "inline-line");
    const input = h("input", "input small mono inline-code");
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = "Paste the code";
    input.setAttribute("aria-label", "The code the sign-in page shows");
    const send = h("button", "primary small", "Send");
    send.type = "submit";
    line.append(input, send);
    form.append(line);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!current || !input.value.trim()) return;
      const sent = await post(`/api/logins/${current.id}/code`, { code: input.value });
      if (sent.error) return say(sent.error);
      say("");
      if (sent.login) update(sent.login);
    });
    return form;
  }

  /** With `own`: the status sentence over what it asks, and Try again under a failed one. */
  let retryShown = false;
  function ownStatus(view) {
    let line = slot.querySelector(":scope > .inline-status");
    if (!view?.status || (current?.status === "cancelled" && !loginOver(current))) {
      line?.remove();
      return;
    }
    if (!line) {
      line = h("p", "small inline-status");
      line.setAttribute("role", "status");
      slot.prepend(line);
    }
    line.textContent = view.status;
    line.dataset.tone = view.tone;
  }

  function render() {
    const view = current ? loginView(current) : null;
    const q = view?.question ?? null;
    const code = view?.code === true;
    // Only what changed is drawn again: a field being typed in keeps its text and the keyboard.
    const link = view?.link ?? null;
    const retry = own && view?.retry === true;
    if ((q?.id ?? null) !== askedId || code !== codeShown || link !== linkShown || retry !== retryShown || !view) {
      askedId = q?.id ?? null;
      codeShown = code;
      linkShown = link;
      retryShown = retry;
      const parts = [];
      if (q) parts.push(questionForm(q));
      else if (code) parts.push(codeForm());
      if (view?.link) {
        const again = h("a", "small muted inline-link", "Page didn’t open? Open it");
        again.href = view.link;
        again.target = "_blank";
        again.rel = "noopener noreferrer";
        again.addEventListener("click", () => current && opened.add(current.id));
        parts.push(again);
      }
      if (retry) {
        const again = h("button", "small inline-retry", "Try again");
        again.type = "button";
        again.addEventListener("click", () => current?.target && void start(current.target));
        parts.push(again);
      }
      const line = h("p", "small inline-error", error);
      line.setAttribute("role", "alert");
      line.hidden = !error;
      parts.push(line);
      slot.replaceChildren(...parts);
      slot.querySelector("input, .inline-choices button")?.focus({ preventScroll: true });
    }
    if (own) ownStatus(view);
    if (view?.link && current.open && current.status === "running" && !opened.has(current.id)) {
      opened.add(current.id);
      open(view.link);
    }
  }

  function update(login) {
    if (!login?.id) return;
    const seen = newest.get(login.id);
    if (seen && seen.version >= login.version) return;
    newest.set(login.id, login);
    if (newest.size > 20) newest.delete(newest.keys().next().value);
    if (login.id !== current?.id || login.version <= current.version) return;
    const was = current.status;
    current = login;
    render();
    onChange(current);
    if (was === "running" && login.status !== "running") onEnd(login);
  }

  /** Starts (or rejoins) the sign-in for `target`. */
  async function start(target) {
    say("");
    const sent = await post("/api/logins", target);
    if (sent.error) {
      say(sent.error);
      return { error: sent.error };
    }
    const seen = newest.get(sent.login.id);
    current = seen && seen.version > sent.login.version ? seen : sent.login;
    askedId = undefined;
    render();
    onChange(current);
    return { login: current };
  }

  /** Stops a sign-in still running (the person went on without it). */
  async function cancel() {
    if (current?.status !== "running") return;
    const sent = await post(`/api/logins/${current.id}/cancel`, {});
    if (sent.login) update(sent.login);
  }

  /** After the runner was away: a sign-in it no longer knows ended with it, and says so instead of waiting for ever. */
  async function check() {
    const asked = current;
    if (asked?.status !== "running") return;
    try {
      const res = await fetch(`/api/logins/${asked.id}`);
      if (res.ok) return update((await res.json())?.login);
      if (res.status === 404) update({ ...asked, status: "failed", result: "Cleat stopped meanwhile", question: null, code: false, version: asked.version + 1 });
    } catch {
      // Away again: the next hello asks once more.
    }
  }

  return { start, update, cancel, check, current: () => current };
}
