// The Settings page's Accounts → Google section (D0081), (the first run in the island draws its own rows: dock-first.js, D0085):
// the Google accounts linked to the runner, each its address, what it has given Cleat (Calendar,
// Gmail) and Remove; and Link a Google account, which opens the sign-in dialog (POST /api/logins with
// { google: true }, D0077). Remove asks once more on the button itself, then posts
// /api/accounts/google/remove: the runner revokes the account at Google and forgets it. The list
// follows the { type: "google_accounts" } messages on /ws. An address is text from the runner: set as
// text, never as markup.

/** Google's scopes by their last part (a scope is its full URL, …/auth/calendar.readonly). */
const SCOPE_WORDS = { "calendar.readonly": "Calendar", "gmail.readonly": "Gmail" };

/** Scopes in words: calendar.readonly is "Calendar", an unknown one its last part ("drive.readonly"). */
export function scopeWords(scopes) {
  const words = (Array.isArray(scopes) ? scopes : []).map((s) => {
    const last = String(s).split("/auth/").pop();
    return SCOPE_WORDS[last] ?? last;
  });
  return words.length ? words.join(", ") : "Nothing yet";
}

/** The line under an account's address: what it gives, and "own client" when linked with the person's. */
export function accountLine(account) {
  return `${scopeWords(account.scopes)}${account.ownClient ? " · own OAuth client" : ""}`;
}

/** The note beside Link a Google account: what a link asks Google for. */
export function linkNote(scopes) {
  return Array.isArray(scopes) && scopes.length ? `Asks for ${scopeWords(scopes)} in one go.` : "";
}

/**
 * The section: `list` is the <ul> the accounts go in, `link` the Link a Google account button, `note`
 * the line beside it (optional), `say(text, tone)` the page's status line, `onLink()` opens the sign-in
 * dialog. Gives back load(), set(accounts) and the removal for tests.
 */
export function googleAccounts(doc, list, { link, note = null, help = null, say = () => {}, onLink = () => {} }) {
  let accounts = [];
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
        return say(answer?.error ?? `Not removed: the runner answered ${res.status}`, "error");
      }
      set(answer.accounts);
      say(answer.revoked ? `Removed ${email}` : `Removed ${email} here; Google couldn't be told, so remove Cleat in your Google account's settings too`, answer.revoked ? "saved" : "error");
    } catch {
      button.disabled = false;
      say("Not removed: the runner is not reachable", "error");
    }
  }

  /** One account: its address and line, and Remove, which asks again on itself before it removes. */
  function row(a) {
    const item = h("li", "setting account");
    item.dataset.email = a.email;
    const text = h("span", "setting-text");
    text.append(h("span", "strong account-email", a.email), h("span", "muted small account-scopes", accountLine(a)));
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
        button.setAttribute("aria-label", `Remove ${a.email} and revoke Cleat's access at Google`);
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
    // Google's own row says what linking is for, then turns into the list's head (D0082).
    if (help) help.textContent = accounts.length ? "Calendar and Codes read these accounts." : "Not linked. Calendar and Codes read the accounts linked here.";
    link.textContent = accounts.length ? "Link another" : "Link account";
    link.classList.toggle("quiet", accounts.length > 0);
  }

  function set(next) {
    accounts = Array.isArray(next) ? next : [];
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
  return { load, set };
}

/** The plugins that are on and sign in to something of their own (not the linked Google accounts, D0082). */
export function ownLogins(plugins) {
  return (Array.isArray(plugins) ? plugins : []).filter((p) => p.enabled && !p.error && p.login && !(p.google?.length));
}

/**
 * Accounts → each plugin with a sign-in of its own (D0082): its title, Connected or not, and Connect or
 * Reconnect, in `into` (a <ul>), from `template` (the account-row <template>). `onConnect(id)` opens the
 * sign-in dialog.
 */
export function pluginAccounts(into, template, onConnect) {
  into.addEventListener("click", (e) => {
    const id = e.target.closest(".account-action")?.closest("[data-plugin]")?.dataset.plugin;
    if (id) onConnect(id);
  });
  return function render(plugins) {
    const own = ownLogins(plugins);
    while (into.children.length > own.length) into.lastElementChild.remove();
    while (into.children.length < own.length) into.append(template.content.firstElementChild.cloneNode(true));
    own.forEach((p, i) => {
      const li = into.children[i];
      const on = p.signedIn === true;
      li.dataset.plugin = p.id;
      li.dataset.tone = on ? "ok" : "off";
      li.querySelector(".account-name").textContent = p.title;
      li.querySelector(".account-line").textContent = on ? "Connected" : "Not connected";
      const button = li.querySelector(".account-action");
      button.hidden = false;
      button.textContent = on ? "Reconnect" : "Connect";
      button.classList.toggle("quiet", on);
      button.setAttribute("aria-label", `${button.textContent} ${p.title}`);
    });
  };
}
