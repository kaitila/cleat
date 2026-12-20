// Settings' Accounts section (D0081, D0082, in the island: D0088; the first run draws its own rows:
// dock-first.js, D0085): the Google accounts linked to the runner, each its address, what it has given
// Cleat (Calendar, Gmail) and Remove; Link account, whose sign-in (POST /api/logins with
// { google: true }, D0077) is drawn in Google's own row; and each plugin's own sign-in, drawn in its
// row the same way (loginRow says what such a row shows meanwhile). Remove asks once more on the button itself, then posts
// /api/accounts/google/remove: the runner revokes the account at Google and forgets it. The list
// follows the { type: "google_accounts" } messages on /ws. An address is text from the runner: set as
// text, never as markup.

/** Google's scopes by their last part (a scope is its full URL, …/auth/calendar.readonly). */
const SCOPE_WORDS = { "calendar.readonly": "Calendar", "gmail.readonly": "Gmail" };

import { loginOver, loginView } from "./login-dialog.js";

/**
 * What a row with a sign-in shows while one runs or after it ended (D0088): its line is the sign-in's
 * status sentence, its button Cancel while it runs and Try again when it failed. `base` is what the
 * row shows without one ({ line, tone, action, actionLabel }); it comes back once a sign-in was
 * cancelled, and once a good one has been seen in the row's own state (the caller forgets it then).
 */
export function loginRow(login, base) {
  if (!login || (login.status === "cancelled" && !loginOver(login))) return base;
  const view = loginView(login);
  if (login.status === "running") return { ...base, line: view.status || "Answer below.", tone: "muted", action: "cancel", actionLabel: "Cancel" };
  if (loginOver(login)) return { ...base, line: view.status, tone: "bad", action: "retry", actionLabel: "Try again" };
  return { ...base, line: view.status, tone: "ok", action: null, actionLabel: null };
}

/** Scopes in words: calendar.readonly is "Calendar", an unknown one its last part ("drive.readonly"). */
export function scopeWords(scopes) {
  const words = (Array.isArray(scopes) ? scopes : []).map((s) => {
    const last = String(s).split("/auth/").pop();
    return SCOPE_WORDS[last] ?? last;
  });
  return words.length ? words.join(", ") : "Nothing yet";
}

/** The note beside Link a Google account: what a link asks Google for. */
export function linkNote(scopes) {
  return Array.isArray(scopes) && scopes.length ? `Asks for ${scopeWords(scopes)} in one go.` : "";
}

/**
 * The section: `list` is the <ul> the accounts go in, `link` the Link a Google account button, `note`
 * the line beside it (optional), `say(text, tone)` the status line, `onLink()` its press (the sign-in in
 * Google's row), `onRender()` is told after each drawing. `box` is hidden while nothing uses Google. Gives back load(), set(accounts), use(plugins) and render().
 */
export function googleAccounts(doc, list, { link, box = null, note = null, help = null, say = () => {}, onLink = () => {}, onRender = () => {} }) {
  let accounts = [];
  /** Whether a plugin that is on reads Google accounts. */
  let wanted = false;
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  async function remove(email, button) {
    button.disabled = true;
    say(`Removing ${email}…`);
    try {
      const res = await fetch("/api/accounts/google/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
      const answer = await res.json().catch(() => null);
      if (!res.ok) {
        button.disabled = false;
        return say(answer?.error ?? `Not removed: Cleat answered ${res.status}`, "error");
      }
      set(answer.accounts);
      say(answer.revoked ? `Removed ${email}` : `Removed ${email} here; Google couldn’t be told, so remove Cleat in your Google account’s settings too`, answer.revoked ? "saved" : "error");
    } catch {
      button.disabled = false;
      say("Not removed: Cleat isn’t answering", "error");
    }
  }

  /** One account: its address and line, and Remove, which asks again on itself before it removes. */
  function row(a) {
    const item = h("li", "setting account");
    item.dataset.email = a.email;
    const text = h("span", "setting-text");
    text.append(h("span", "strong account-email", a.email), h("span", "muted small account-scopes", scopeWords(a.scopes)));
    const button = h("button", "quiet small account-remove", "Remove");
    button.type = "button";
    button.setAttribute("aria-label", `Remove ${a.email}`);
    const calm = () => {
      delete button.dataset.confirm;
      button.textContent = "Remove";
      button.setAttribute("aria-label", `Remove ${a.email}`);
    };
    button.addEventListener("click", () => {
      if (button.dataset.confirm !== "true") {
        button.dataset.confirm = "true";
        button.textContent = "Remove and revoke";
        button.setAttribute("aria-label", `Remove ${a.email} and revoke Cleat’s access at Google`);
        return;
      }
      void remove(a.email, button);
    });
    button.addEventListener("blur", calm);
    item.append(text, button);
    return item;
  }

  function render() {
    list.replaceChildren(...accounts.map(row));
    // Nothing reads a Google account and none is linked: Accounts says nothing of Google (D0114).
    if (box) box.hidden = !wanted && accounts.length === 0;
    // Google's own row says what linking is for, then turns into the list's head (D0082).
    if (help) help.textContent = accounts.length ? "Your plugins read these accounts." : "Not linked. Your plugins read the accounts linked here.";
    link.textContent = accounts.length ? "Link another" : "Link account";
    link.classList.toggle("quiet", accounts.length > 0);
    onRender();
  }

  function set(next) {
    accounts = Array.isArray(next) ? next : [];
    render();
  }

  /** The plugins as they are now: the row is there when one that is on uses Google. */
  function use(plugins) {
    wanted = (Array.isArray(plugins) ? plugins : []).some((p) => p.enabled && !p.error && p.google?.length > 0);
    render();
  }

  async function load() {
    try {
      const res = await fetch("/api/accounts/google");
      if (!res.ok) return;
      const body = await res.json();
      set(body.accounts);
      if (note) note.textContent = linkNote(body.scopes);
    } catch {
      // The socket's next message has them.
    }
  }

  link.addEventListener("click", () => onLink());
  render();
  return { load, set, use, render };
}

/** The plugins that are on and sign in to something of their own (not the linked Google accounts, D0082). */
export function ownLogins(plugins) {
  return (Array.isArray(plugins) ? plugins : []).filter((p) => p.enabled && !p.error && p.login && !(p.google?.length));
}

/** A plugin's own row under Accounts, without a sign-in under way: Connected or not, and Connect or Reconnect. */
export function pluginAccountLine(p) {
  const on = p.signedIn === true;
  return { line: on ? "Connected" : "Not connected", tone: on ? "ok" : "off", action: "connect", actionLabel: on ? "Reconnect" : "Connect" };
}

/**
 * Accounts → each plugin with a sign-in of its own (D0082): its title, Connected or not, and Connect or
 * Reconnect, in `into` (a <ul>), one row per plugin made from `template` (the account-row <template>)
 * and kept while the plugin is listed, so a sign-in drawn in its slot stays. `login(id, slot)` is the
 * row's sign-in now (or null), `onPress(id, action)` its button: connect, cancel or retry.
 */
export function pluginAccounts(into, template, { login = () => null, onPress = () => {} } = {}) {
  /** id -> its row. */
  const rows = new Map();
  into.addEventListener("click", (e) => {
    const button = e.target.closest(".account-action");
    const id = button?.closest("[data-plugin]")?.dataset.plugin;
    if (id && button.dataset.action) onPress(id, button.dataset.action);
  });
  return function render(plugins) {
    const own = ownLogins(plugins);
    for (const [id, li] of rows) {
      if (own.some((p) => p.id === id)) continue;
      li.remove();
      rows.delete(id);
    }
    own.forEach((p, i) => {
      let li = rows.get(p.id);
      if (!li) {
        li = template.content.firstElementChild.cloneNode(true);
        li.dataset.plugin = p.id;
        rows.set(p.id, li);
      }
      if (into.children[i] !== li) into.insertBefore(li, into.children[i] ?? null);
      const v = loginRow(login(p.id, li.querySelector(".account-slot")), pluginAccountLine(p));
      li.dataset.tone = v.tone;
      li.querySelector(".account-name").textContent = p.title;
      li.querySelector(".account-line").textContent = v.line;
      const button = li.querySelector(".account-action");
      button.hidden = !v.action;
      button.dataset.action = v.action ?? "";
      button.textContent = v.actionLabel ?? "";
      button.classList.toggle("quiet", v.tone === "ok" || v.action === "cancel");
      button.setAttribute("aria-label", `${v.actionLabel ?? ""} ${p.title}`.trim());
    });
  };
}
