// A new version of Cleat (D0098), drawn in two places: Settings → About (its line and its one button), and the foot of
// the open notch's list, which asks once per version: Update or Later. Both follow GET /api/update and the
// { type: "update" } messages. Nothing is installed without a press here (src/runner/updates.ts).

/** Where Later is kept (localStorage): the version the person put off. Settings goes on offering it. */
export const LATER = "cleat-update-later";

const post = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };

/**
 * What About says of `info` (an UpdateInfo, or null before there is one): its line, its tone, and the button
 * ("check" or "install"; null while something is under way).
 */
export function updateView(info) {
  if (!info) return { line: "", tone: "quiet", action: null, label: "Check for updates", notes: null };
  if (info.status === "installing") return { line: `Updating to ${info.latest}. Cleat restarts when it’s ready.`, tone: "quiet", action: null, label: "Updating…", notes: null };
  if (info.status === "checking") return { line: "Asking GitHub for the newest version.", tone: "quiet", action: null, label: "Checking…", notes: null };
  const offer = info.available ? { action: "install", label: `Update to ${info.latest}`, notes: info.notesUrl } : { action: "check", label: "Check for updates", notes: null };
  if (info.error) return { line: info.error, tone: "bad", ...offer };
  if (info.available) return { line: `Cleat ${info.latest} is out.`, tone: "new", ...offer };
  return { line: info.checkedAt ? "You have the newest version." : "", tone: "quiet", ...offer };
}

/** What the notch's list asks at its foot, or null: a new version the person hasn't put off, or one on its way in. */
export function updatePrompt(info, later) {
  if (!info?.available) return null;
  if (info.status === "installing") return { text: `Updating to ${info.latest}…`, ask: false };
  if (info.latest === later) return null;
  return { text: info.error ?? `Cleat ${info.latest} is out`, ask: true };
}

/** Asks the runner: null path for what it knows, "check" or "install" to do it. Answers { info } or { error }. */
async function ask(action = null) {
  try {
    const res = await fetch(action ? `/api/update/${action}` : "/api/update", action ? post : undefined);
    const body = await res.json().catch(() => null);
    if (res.ok && body) return { info: body };
    return { error: body?.error ?? `Cleat answered ${res.status}` };
  } catch {
    return { error: "Cleat isn’t answering" };
  }
}

/** The update's two places in dock.html. `resized()`: one of them changed its size. Gives back load() and set(info). */
export function updates(doc, { storage = null, resized = () => {} } = {}) {
  const $ = (id) => doc.getElementById(id);
  const line = $("update-line");
  const button = $("update-action");
  const notes = $("update-notes");
  const prompt = $("update-prompt");
  const promptText = $("update-prompt-text");
  let info = null;
  let later = null;
  try {
    later = storage?.getItem(LATER) ?? null;
  } catch {
    // No storage: it asks again next time.
  }

  function render() {
    const v = updateView(info);
    line.textContent = v.line;
    line.hidden = v.line === "";
    line.dataset.tone = v.tone;
    button.textContent = v.label;
    button.disabled = v.action === null;
    button.dataset.action = v.action ?? "";
    button.classList.toggle("primary", v.action === "install");
    notes.hidden = !v.notes;
    if (v.notes) notes.href = v.notes;
    const p = updatePrompt(info, later);
    prompt.hidden = p === null;
    promptText.textContent = p?.text ?? "";
    for (const b of prompt.querySelectorAll("button")) b.hidden = !p?.ask;
    resized();
  }

  function set(next) {
    info = next;
    render();
  }

  async function act(action) {
    const got = await ask(action);
    if (got.info) set(got.info);
    else if (info) set({ ...info, error: got.error });
  }

  button.addEventListener("click", () => button.dataset.action && void act(button.dataset.action));
  $("update-now").addEventListener("click", () => void act("install"));
  $("update-later").addEventListener("click", () => {
    later = info?.latest ?? null;
    try {
      storage?.setItem(LATER, later);
    } catch {
      // Put off until the page loads again.
    }
    render();
  });

  return {
    set,
    /** Asks what the runner knows; one from before updates has no such route, and nothing is shown. */
    async load() {
      const got = await ask();
      if (got.info) set(got.info);
    },
  };
}
