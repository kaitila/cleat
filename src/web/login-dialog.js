// The sign-in dialog of the settings page (D0077, D0082): every sign-in under Accounts; and the same
// sign-in drawn inline, in a row of the first run in the island (loginInline, D0085), where no dialog
// pops over the island. It starts the runner's sign-in (POST /api/logins) and follows it ({ type: "login" } on
// /ws, handed in with update()): one plain sentence of what is happening, the sign-in page (opened in
// the browser once, and a link for again), the question it asks (a line, a hidden one, or a pick of
// choices), the box for the code Claude Code's page shows, and how it ended, with Try again when it
// failed. The runner's raw lines are under Details only. Cancel stops it. Everything shown is the
// runner's text: set as text, never as markup.

/** Whether a link may be opened from the page: http or https only. */
export function openable(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * What the dialog shows for a sign-in (a LoginState): its heading, a status line and its tone, the
 * link, the question, whether the code box shows, and the closing button's word.
 */
export function loginView(login) {
  const running = login.status === "running";
  const target = login.target ?? {};
  const heading = "agent" in target ? `Sign in to ${login.title}` : "google" in target ? "Link a Google account" : `Connect ${login.title}`;
  let status;
  let tone = "muted";
  if (login.status === "done") {
    status = login.result || "Done.";
    tone = "ok";
  } else if (login.status === "failed") {
    status = login.result ? `It didn't work: ${login.result}` : "It didn't work.";
    tone = "error";
  } else if (login.status === "cancelled") status = "Cancelled.";
  // A question speaks for itself.
  else if (login.question) status = "";
  else if (login.code) status = "Sign in on the page that opened, then paste the code it shows.";
  else if (login.url) status = login.open ? "Finish in your browser: the sign-in page opened there." : "Finish in your browser, on the sign-in page.";
  else status = "Starting…";
  return {
    heading,
    status,
    tone,
    link: running && login.url && openable(login.url) ? login.url : null,
    question: running ? (login.question ?? null) : null,
    code: running && login.code === true,
    lines: Array.isArray(login.lines) ? login.lines : [],
    close: running ? "Cancel" : "Close",
    retry: login.status === "failed",
  };
}

/**
 * The dialog: `dialog` is the page's <dialog id="login">. `onEnd(login)` is told when a sign-in ends
 * (the page asks the agents' status again). Gives back start(target) and update(login).
 */
export function loginDialog(doc, dialog, { onEnd = () => {}, open = (url) => window.open(url, "_blank", "noopener") } = {}) {
  const $ = (sel) => dialog.querySelector(sel);
  const title = $(".login-title");
  const statusLine = $(".login-status");
  const lines = $(".login-lines");
  const details = $(".login-details");
  const retry = $(".login-retry");
  const linkRow = $(".login-link");
  const link = $(".login-link a");
  const questionForm = $(".login-question");
  const questionText = $(".login-question-text");
  const answerInput = $(".login-answer");
  const choices = $(".login-choices");
  const codeForm = $(".login-code");
  const codeInput = $(".login-code input");
  const close = $(".login-close");
  const proceed = $(".login-continue");
  const send = $(".login-send");
  const error = $(".login-error");
  /** The sign-in shown, and the ones whose page was opened already. */
  let current = null;
  const opened = new Set();
  let askedId = null;

  async function post(path, body) {
    try {
      const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = await res.json().catch(() => null);
      return res.ok ? { login: answer?.login ?? null } : { error: answer?.error ?? `the runner answered ${res.status}` };
    } catch {
      return { error: "the runner is not reachable" };
    }
  }

  function say(text) {
    error.textContent = text ?? "";
    error.hidden = !text;
  }

  function h(tag, className, text) {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function render() {
    if (!current) return;
    const view = loginView(current);
    title.textContent = view.heading;
    statusLine.textContent = view.status;
    statusLine.dataset.tone = view.tone;
    statusLine.hidden = !view.status;
    lines.replaceChildren(...view.lines.map((l) => h("li", "", l)));
    if (details) details.hidden = view.lines.length === 0;
    else lines.hidden = view.lines.length === 0;
    lines.scrollTop = lines.scrollHeight;
    if (retry) retry.hidden = !view.retry;

    linkRow.hidden = !view.link;
    if (view.link) {
      link.href = view.link;
      link.textContent = new URL(view.link).host;
      // Once per sign-in, as soon as there is a page: in the shell it opens in the browser.
      if (current.open && current.status === "running" && !opened.has(current.id)) {
        opened.add(current.id);
        open(view.link);
      }
    }

    const q = view.question;
    questionForm.hidden = !q;
    if (q && q.id !== askedId) {
      askedId = q.id;
      questionText.textContent = q.text;
      const choice = q.kind === "choice";
      answerInput.hidden = choice;
      choices.hidden = !choice;
      choices.replaceChildren();
      if (choice) {
        q.choices.forEach((c, i) => {
          const label = h("label", "login-choice");
          const radio = h("input");
          radio.type = "radio";
          radio.name = "login-choice";
          radio.value = c.value;
          radio.checked = c.value === q.initial || (!q.initial && i === 0);
          label.append(radio, h("span", "", c.label));
          choices.append(label);
        });
        choices.querySelector("input:checked")?.focus();
      } else {
        answerInput.type = q.kind === "secret" ? "password" : "text";
        answerInput.value = q.initial ?? "";
        answerInput.focus();
      }
    }
    if (!q) askedId = null;

    const showCode = view.code;
    if (showCode && codeForm.hidden) {
      codeInput.value = "";
      codeForm.hidden = false;
      codeInput.focus();
    }
    codeForm.hidden = !showCode;
    proceed.hidden = questionForm.hidden;
    send.hidden = codeForm.hidden;
    close.textContent = view.close;
  }

  questionForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = current?.question;
    if (!q) return;
    const value = q.kind === "choice" ? (choices.querySelector("input:checked")?.value ?? "") : answerInput.value;
    const sent = await post(`/api/logins/${current.id}/answer`, { question: q.id, value });
    if (sent.error) return say(sent.error);
    say("");
    // The secret leaves the field once sent.
    answerInput.value = "";
    if (sent.login) update(sent.login);
  });

  codeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!current || !codeInput.value.trim()) return;
    const sent = await post(`/api/logins/${current.id}/code`, { code: codeInput.value });
    if (sent.error) return say(sent.error);
    say("");
    if (sent.login) update(sent.login);
  });

  link.addEventListener("click", () => {
    if (current) opened.add(current.id);
  });

  async function finish() {
    if (current?.status === "running") {
      const sent = await post(`/api/logins/${current.id}/cancel`, {});
      if (sent.login) update(sent.login);
    }
    dialog.close();
  }
  close.addEventListener("click", () => void finish());
  // A failed sign-in starts again for the same account or plugin, in the same dialog.
  retry?.addEventListener("click", () => {
    if (current?.target) void start(current.target);
  });
  // Esc cancels too: the dialog closes only through finish().
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    void finish();
  });

  /** The newest state seen of each sign-in, from the socket or an answer: they can arrive in either order. */
  const newest = new Map();

  /** A new state of a sign-in: kept, and shown when it is the dialog's and newer than what shows. */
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
    if (was === "running" && login.status !== "running") onEnd(login);
  }

  /** Starts (or rejoins) the sign-in for `target` ({ agent } or { plugin }) and shows the dialog. */
  async function start(target) {
    say("");
    const sent = await post("/api/logins", target);
    if (sent.error) return { error: sent.error };
    // Its messages may have come before this answer.
    const seen = newest.get(sent.login.id);
    current = seen && seen.version > sent.login.version ? seen : sent.login;
    askedId = null;
    codeForm.hidden = true;
    if (details) details.open = false;
    render();
    if (!dialog.open) dialog.showModal();
    return { login: current };
  }

  return { start, update };
}

/**
 * A sign-in drawn in a row instead of a dialog (the first run in the island, D0085): the same sign-in
 * sessions (POST /api/logins, { type: "login" } on /ws through update()). What it asks goes in `slot`:
 * a question as a line to type or a pick of its choices (one small button each), the box for Claude
 * Code's code, a link to the sign-in page should the browser not have opened, and an error line.
 * `onChange(login)` is told of each new state, for the row's own line; `onEnd(login)` when it ends.
 * Gives back start(target), update(login), cancel() and current().
 */
export function loginInline(doc, slot, { onChange = () => {}, onEnd = () => {}, open = (url) => window.open(url, "_blank", "noopener") } = {}) {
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
      return res.ok ? { login: answer?.login ?? null } : { error: answer?.error ?? `the runner answered ${res.status}` };
    } catch {
      return { error: "the runner is not reachable" };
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

  function render() {
    const view = current ? loginView(current) : null;
    const q = view?.question ?? null;
    const code = view?.code === true;
    // Only what changed is drawn again: a field being typed in keeps its text and the keyboard.
    const link = view?.link ?? null;
    if ((q?.id ?? null) !== askedId || code !== codeShown || link !== linkShown || !view) {
      askedId = q?.id ?? null;
      codeShown = code;
      linkShown = link;
      const parts = [];
      if (q) parts.push(questionForm(q));
      else if (code) parts.push(codeForm());
      if (view?.link) {
        const again = h("a", "small muted inline-link", "Open the sign-in page again");
        again.href = view.link;
        again.target = "_blank";
        again.rel = "noopener noreferrer";
        again.addEventListener("click", () => current && opened.add(current.id));
        parts.push(again);
      }
      const line = h("p", "small inline-error", error);
      line.setAttribute("role", "alert");
      line.hidden = !error;
      parts.push(line);
      slot.replaceChildren(...parts);
      slot.querySelector("input, .inline-choices button")?.focus({ preventScroll: true });
    }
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

  return { start, update, cancel, current: () => current };
}
