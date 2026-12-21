// The reply box's pictures and its queue (D0066), shared by the chat view (chat.js) and the dock (dock.js).
//
// Pictures: one pasted or dropped into the reply puts "[Image #n]" at the caret and a chip, its
// thumbnail and number, in a tray above the box; it is uploaded to the runner (POST /api/images) as a
// PNG while the person goes on typing (as in the pop-up, D0056). The text is what counts: a chip's ×
// takes its "[Image #n]" out of the text, and a "[Image #n]" deleted from the text takes its chip away.
// The rest are numbered again, so "[Image #n]" always names the n-th picture sent.
//
// The queue: while a turn runs, or waits for the person's answer, Enter does not send but queues the
// reply. Queued replies are rows above the box, and each goes in as its own turn when the session is
// free again, in order. A row's × drops it; a click on it takes it back into an empty box to change.
// Stop, or a turn that failed, pauses a session's queue: nothing more goes in by itself, and its first
// row offers "Send now". The queue lives in the page (kept over its reload, kept-replies.js; a closed
// window forgets it), not in the runner.
//
// "/" first in the reply lists the session's slash commands under the box (slash.js, D0087).
// The pure part is exported for the tests; replyBox() is the pages'.
import { pngBase64 } from "./composer.js";
import { slashList } from "./slash.js";

const TOKEN = /\[Image #(\d+)\]/g;
/** The runner's 409s that only say "not yet" (sessions.ts BUSY, APPROVAL_OPEN): the reply waits on. */
const WAIT = ["a turn is running: wait for it to finish", "an approval is open: answer it first"];

/** Why a queue waits while the runner is away; once it is back, "lost" (connected). */
const UNANSWERED = "Cleat isn’t answering";

/** An Enter in the answer field this soon (ms) after one pressed elsewhere is the same press, tapped twice. */
const SAME_PRESS_MS = 600;

/**
 * Whether an Enter in the answer field is meant for it. One held since before isn't, and neither is the
 * second of two quick ones whose first was made elsewhere: on Allow, or on a row, which put the keyboard
 * here. Typing something in between makes it the field's own.
 */
export function enterFor(doc, field) {
  let elsewhere = -Infinity;
  const now = () => doc.defaultView.performance.now();
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target !== field) elsewhere = now();
  }, true);
  field.addEventListener("input", () => (elsewhere = -Infinity));
  return (e) => {
    if (e.repeat) return false;
    const same = now() - elsewhere < SAME_PRESS_MS;
    // Tapped on and on: each one is still the same.
    if (same) elsewhere = now();
    return !same;
  };
}

/** The picture numbers "[Image #n]" names in the text, each once. */
export function imageNumbers(text) {
  return new Set([...String(text).matchAll(TOKEN)].map((m) => Number(m[1])));
}

/**
 * The text with picture `n` gone: its "[Image #n]" taken out (with one space after it, when there is
 * one), and each later picture's number one less.
 */
export function withoutImage(text, n) {
  return String(text)
    .replace(new RegExp(`\\[Image #${n}\\] ?`, "g"), "")
    .replace(TOKEN, (all, k) => (Number(k) > n ? `[Image #${Number(k) - 1}]` : all));
}

/** A queued reply as one line: its text, shortened, and how many pictures go with it. */
export function queuedLabel(item, max = 140) {
  let text = String(item.prompt).replace(TOKEN, "").replace(/\s+/g, " ").trim();
  if (text.length > max) text = `${text.slice(0, max - 1)}…`;
  const n = item.images?.length ?? 0;
  const pictures = n === 0 ? "" : n === 1 ? "1 picture" : `${n} pictures`;
  return { text: text || (pictures ? "" : "(empty)"), pictures };
}

/** Whether a session can take a queued reply now: it is idle (not running, not waiting, not failed). */
export function takesQueued(session) {
  return !!session && session.status === "idle";
}

/** Whether the person may send a paused queue's first reply ("Send now"): idle, or after a failed turn. */
export function sendable(session) {
  return !!session && (session.status === "idle" || session.status === "error");
}

/** Why a session's queue waits, under its rows: nothing (""), or the words that say so. */
export function queuePausedNote(reason) {
  if (reason === "stopped") return "Paused after Stop.";
  if (reason === "failed") return "Paused: the last turn didn’t finish.";
  if (reason === "lost") return "Paused: Cleat didn’t answer, so the first one may not have gone in.";
  if (reason === "away") return "Paused while this page was closed.";
  if (reason) return `Paused: ${reason}`;
  return "";
}

/** The server's error words, else its status. */
async function errorText(res) {
  try {
    const body = await res.json();
    if (typeof body?.error === "string" && body.error) return body.error;
  } catch {
    // Not JSON: the status says enough.
  }
  return `Cleat answered ${res.status}. Try again, or in a terminal: cleat restart`;
}

/** A picture's file name, when the runner saved it (and serves it at /api/images/<name>). */
function savedName(path) {
  const name = String(path).split("/").at(-1) ?? "";
  return /^[0-9a-f-]{36}\.png$/.test(name) ? name : null;
}

/**
 * Makes the reply form's textarea take pictures, and gives it a queue.
 * `form` holds `text` (the textarea); the tray and the queue's rows go in above the text.
 * `session(id)` is the page's session by id; `changed()` after anything that changes the box's size or
 * what can be sent; `sent(id)` after a queued reply went in. Returns the page's handles.
 */
export function replyBox({ form, text, session, changed = () => {}, sent = () => {} }) {
  const doc = form.ownerDocument;
  const h = (tag, className, content) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (content !== undefined) el.textContent = content;
    return el;
  };

  const queueEl = h("div", "queue");
  queueEl.hidden = true;
  queueEl.setAttribute("aria-label", "Queued replies");
  const tray = h("div", "reply-pictures");
  tray.hidden = true;
  // Above the box, or above the sheet's answer field (.tell) it is in.
  (text.closest(".tell") ?? text).before(queueEl, tray);

  /** The slash commands of the session shown. Here, before the page's own keydown on the box: it takes its keys first. */
  const slash = slashList({
    field: text,
    read: () => text.value,
    fill: (words) => {
      text.focus();
      text.select();
      if (doc.execCommand?.("insertText", false, words)) return;
      text.value = words;
      text.dispatchEvent(new Event("input", { bubbles: true }));
    },
    url: () => (shown === null ? null : `/api/commands?session=${encodeURIComponent(shown)}`),
    changed: () => changed(),
  });

  // ---------- pictures ----------

  /** The chips in the tray, in number order: { el, label, info: { path, pending, failed, url } }. */
  let chips = [];
  /** sessionId -> its chips, while another session is shown. */
  const stashed = new Map();

  function renumber() {
    chips.forEach((chip, i) => {
      const name = `Image ${i + 1}`;
      chip.label.textContent = name;
      const state = chip.info.pending && chip.info.path === null && !chip.info.failed ? ", uploading" : chip.info.failed ? ", didn’t upload" : "";
      chip.el.setAttribute("aria-label", `${name}${state}`);
    });
    tray.hidden = chips.length === 0;
    changed();
  }

  function chipFor(info, src) {
    const el = h("span", "chip");
    el.dataset.kind = "image";
    el.setAttribute("role", "img");
    const thumb = h("img", "chip-thumb");
    thumb.alt = "";
    thumb.src = src;
    thumb.addEventListener("load", changed);
    const label = h("span", "chip-label");
    const remove = h("button", "chip-remove", "×");
    remove.type = "button";
    remove.tabIndex = -1;
    remove.setAttribute("aria-label", "Remove the picture");
    remove.addEventListener("mousedown", (e) => e.preventDefault());
    const chip = { el, label, info };
    remove.addEventListener("click", (e) => {
      e.preventDefault();
      dropPicture(chip, true);
      text.focus();
    });
    el.append(thumb, label, remove);
    return chip;
  }

  /** Takes a picture out of the tray; `fromText`: and its "[Image #n]" out of the text. The rest are renumbered. */
  function dropPicture(chip, fromText) {
    const n = chips.indexOf(chip) + 1;
    if (n === 0) return;
    chips.splice(n - 1, 1);
    chip.el.remove();
    if (chip.info.url) URL.revokeObjectURL(chip.info.url);
    setText(fromText ? withoutImage(text.value, n) : renumberedAfter(text.value, n));
    renumber();
  }

  /** The text with the numbers after n one less (n itself already gone from it). */
  function renumberedAfter(value, n) {
    return value.replace(TOKEN, (all, k) => (Number(k) > n ? `[Image #${Number(k) - 1}]` : all));
  }

  /** Changes the text, keeping the caret where it stood as far as it can (undo starts again). */
  function setText(value) {
    if (value === text.value) return;
    const at = text.selectionStart ?? value.length;
    const shift = value.length - text.value.length;
    text.value = value;
    const caret = Math.max(0, Math.min(value.length, at + shift));
    text.setSelectionRange(caret, caret);
    text.dispatchEvent(new Event("input", { bubbles: true }));
  }

  /** Puts "[Image #n]" at the caret, as typing would (so undo takes it back). */
  function insertToken(n) {
    const before = text.value.slice(0, text.selectionStart ?? text.value.length);
    const token = `${before && !/\s$/.test(before) ? " " : ""}[Image #${n}] `;
    text.focus();
    if (!doc.execCommand?.("insertText", false, token)) text.setRangeText(token, text.selectionStart, text.selectionEnd, "end");
  }

  async function upload(blob) {
    const data = await pngBase64(blob);
    const res = await fetch("/api/images", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data }) });
    if (!res.ok) throw new Error(await errorText(res));
    const { imagePath } = await res.json();
    return imagePath;
  }

  function addPicture(blob) {
    const url = URL.createObjectURL(blob);
    const info = { path: null, failed: false, pending: null, url };
    const chip = chipFor(info, url);
    chip.el.dataset.state = "uploading";
    info.pending = upload(blob)
      .then((path) => {
        info.path = path;
        delete chip.el.dataset.state;
      })
      .catch((e) => {
        info.failed = true;
        chip.el.dataset.state = "failed";
        chip.el.title = `This picture didn’t upload: ${e?.message ?? e}. Remove it, or paste it again.`;
      })
      .finally(renumber);
    chips.push(chip);
    tray.append(chip.el);
    insertToken(chips.length);
    renumber();
  }

  /** A picture the runner already has (a queued reply taken back into the box). */
  function savedChip(path) {
    const name = savedName(path);
    return chipFor({ path, failed: false, pending: null, url: null }, name ? `/api/images/${name}` : "");
  }

  function addSaved(path) {
    const chip = savedChip(path);
    chips.push(chip);
    tray.append(chip.el);
  }

  const images = (files) => [...(files ?? [])].filter((f) => f.type.startsWith("image/"));

  text.addEventListener("paste", (e) => {
    const pictures = images(e.clipboardData?.files);
    if (pictures.length === 0 || text.disabled) return;
    e.preventDefault();
    for (const picture of pictures) addPicture(picture);
  });

  // A picture dragged over the reply: the box says it can take it, and it goes in at the caret.
  let dragDepth = 0;
  const carries = (e) => !text.disabled && [...(e.dataTransfer?.items ?? [])].some((i) => i.kind === "file" && i.type.startsWith("image/"));
  form.addEventListener("dragenter", (e) => {
    if (!carries(e)) return;
    e.preventDefault();
    dragDepth += 1;
    form.dataset.drop = "";
  });
  form.addEventListener("dragover", (e) => {
    if (!carries(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  form.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) delete form.dataset.drop;
  });
  form.addEventListener("drop", (e) => {
    dragDepth = 0;
    delete form.dataset.drop;
    const pictures = images(e.dataTransfer?.files);
    if (pictures.length === 0 || text.disabled) return;
    e.preventDefault();
    for (const picture of pictures) addPicture(picture);
  });

  // A "[Image #n]" deleted from the text takes its picture with it.
  let syncing = false;
  text.addEventListener("input", () => {
    if (syncing || chips.length === 0) return;
    syncing = true;
    try {
      for (let n = chips.length; n >= 1; n -= 1) {
        if (!imageNumbers(text.value).has(n)) dropPicture(chips[n - 1], false);
      }
    } finally {
      syncing = false;
    }
  });

  function clearPictures() {
    for (const chip of chips) {
      chip.el.remove();
      if (chip.info.url) URL.revokeObjectURL(chip.info.url);
    }
    chips = [];
    renumber();
  }

  // ---------- pills in the text ----------
  // A textarea holds plain text only, so each "[Image #n]" is drawn as a pill by a copy of the text laid
  // over it (pointer-events: none): the same words in the same place, the token's letters see-through on
  // a pill that says "Image n". The textarea's own letters are see-through while there is a pill; its
  // caret and selection still show. The text sent is the textarea's, unchanged.
  const overlay = h("div", "reply-pills");
  overlay.setAttribute("aria-hidden", "true");
  overlay.hidden = true;
  text.before(overlay);
  text.parentElement.classList.add("reply-pills-host");

  /** Each "[Image #n]" in the text that has its picture: where it starts and ends. One typed by hand, or left by an undo, is text. */
  function pillRanges(value = text.value) {
    const out = [];
    for (const m of value.matchAll(TOKEN)) {
      const n = Number(m[1]);
      if (n >= 1 && n <= chips.length) out.push({ start: m.index, end: m.index + m[0].length, n });
    }
    return out;
  }

  function drawPills() {
    const value = text.value;
    const ranges = pillRanges(value);
    const has = ranges.length > 0;
    text.classList.toggle("pill-text", has);
    overlay.hidden = !has;
    if (!has) {
      overlay.replaceChildren();
      return;
    }
    const cs = doc.defaultView.getComputedStyle(text);
    for (const key of ["font", "letterSpacing", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "textIndent", "tabSize"]) overlay.style[key] = cs[key];
    overlay.style.left = `${text.offsetLeft + text.clientLeft}px`;
    overlay.style.top = `${text.offsetTop + text.clientTop}px`;
    overlay.style.width = `${text.clientWidth}px`;
    overlay.style.height = `${text.clientHeight}px`;
    const parts = [];
    let at = 0;
    const pills = [];
    for (const r of ranges) {
      if (r.start > at) parts.push(doc.createTextNode(value.slice(at, r.start)));
      const pill = h("span", "reply-pill", value.slice(r.start, r.end));
      pill.dataset.label = `Image ${r.n}`;
      parts.push(pill);
      pills.push(pill);
      at = r.end;
    }
    // A last new line takes a line of its own in the textarea; here too.
    parts.push(doc.createTextNode(`${value.slice(at)}​`));
    overlay.replaceChildren(...parts);
    overlay.scrollTop = text.scrollTop;
    // The textarea broke a token over two lines: there it is shown as its words, not as two halves of a pill.
    for (const pill of pills) if (pill.getClientRects().length > 1) pill.dataset.split = "";
  }

  // A pill is one thing to the keys: Backspace and Delete take all of it (as an edit, so undo brings
  // it back), and the arrows step over it instead of through its letters under the pill.
  text.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const { selectionStart: from, selectionEnd: to } = text;
    if (from !== to && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const ranges = pillRanges();
    if (ranges.length === 0) return;
    if (e.key === "Backspace" || e.key === "Delete") {
      const r = ranges.find((x) => (e.key === "Backspace" ? from > x.start && from <= x.end : from >= x.start && from < x.end));
      if (!r) return;
      e.preventDefault();
      text.setSelectionRange(r.start, r.end);
      if (!doc.execCommand?.("delete")) {
        text.setRangeText("", r.start, r.end, "end");
        text.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const left = e.key === "ArrowLeft";
    const caret = e.shiftKey ? (text.selectionDirection === "backward" ? from : to) : left ? from : to;
    // Without Shift, a selection collapses to its side first, as the textarea does.
    if (!e.shiftKey && from !== to) return;
    const r = ranges.find((x) => (left ? caret > x.start && caret <= x.end : caret >= x.start && caret < x.end));
    if (!r) return;
    e.preventDefault();
    const next = left ? r.start : r.end;
    if (!e.shiftKey) text.setSelectionRange(next, next);
    else {
      const anchor = text.selectionDirection === "backward" ? to : from;
      if (next < anchor) text.setSelectionRange(next, anchor, "backward");
      else text.setSelectionRange(anchor, next, "forward");
    }
  });
  // The pages also set the text by hand (a send empties it, a session switch fills it): drawn then too.
  const native = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(text), "value");
  if (native?.get && native.set) {
    Object.defineProperty(text, "value", {
      configurable: true,
      get: () => native.get.call(text),
      set: (v) => {
        native.set.call(text, v);
        drawPills();
      },
    });
  }
  text.addEventListener("input", drawPills);
  text.addEventListener("scroll", () => (overlay.scrollTop = text.scrollTop));
  if (doc.defaultView.ResizeObserver) new doc.defaultView.ResizeObserver(drawPills).observe(text);

  // ---------- the queue ----------

  /** sessionId -> { items: [{ key, prompt, images }], paused: "" | "stopped" | "failed" | words, busy } */
  const queues = new Map();
  let shown = null;
  let nextKey = 1;

  function queueOf(id) {
    let q = queues.get(id);
    if (!q) {
      q = { items: [], paused: "", busy: false };
      queues.set(id, q);
    }
    return q;
  }

  function renderQueue() {
    const q = shown ? queues.get(shown) : undefined;
    const items = q?.items ?? [];
    queueEl.hidden = items.length === 0;
    if (items.length === 0) {
      queueEl.replaceChildren();
      changed();
      return;
    }
    const rows = items.map((item, i) => {
      const row = h("div", "queued");
      row.dataset.key = String(item.key);
      const mark = h("span", "queued-mark label", i === 0 && q.busy ? "Sending" : "Queued");
      const { text: words, pictures } = queuedLabel(item);
      const body = h("button", "queued-text", words);
      body.type = "button";
      body.title = "Back into the box, to change it";
      body.addEventListener("click", () => takeBack(shown, item.key));
      if (pictures) body.append(h("span", "muted", `${words ? " · " : ""}${pictures}`));
      row.append(mark, body);
      if (i === 0 && q.paused && !q.busy && sendable(session(shown))) {
        const now = h("button", "quiet small queued-send", "Send now");
        now.type = "button";
        now.addEventListener("click", () => {
          q.paused = "";
          void drain(shown, true);
          text.focus();
        });
        row.append(now);
      }
      const remove = h("button", "quiet small queued-remove", "×");
      remove.type = "button";
      remove.setAttribute("aria-label", "Remove from the queue");
      remove.title = "Remove from the queue";
      remove.addEventListener("click", () => {
        const at = q.items.findIndex((x) => x.key === item.key);
        if (at < 0 || (at === 0 && q.busy)) return;
        q.items.splice(at, 1);
        if (q.items.length === 0) q.paused = "";
        renderQueue();
        // Its button went with it: the keyboard goes on in the field.
        text.focus();
      });
      row.append(remove);
      return row;
    });
    const note = queuePausedNote(q.paused);
    queueEl.replaceChildren(...rows, ...(note ? [h("p", "queue-note muted small", note)] : []));
    changed();
  }

  /** A queued reply back into the box, when the box holds nothing: to change it, then send it again. */
  function takeBack(id, key) {
    const q = queues.get(id);
    const at = q?.items.findIndex((x) => x.key === key) ?? -1;
    if (!q || at < 0 || (at === 0 && q.busy) || text.disabled) return;
    if (text.value.trim() !== "" || chips.length > 0) {
      text.focus();
      return;
    }
    const [item] = q.items.splice(at, 1);
    if (q.items.length === 0) q.paused = "";
    for (const path of item.images) addSaved(path);
    renumber();
    text.value = item.prompt;
    text.dispatchEvent(new Event("input", { bubbles: true }));
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
    renderQueue();
  }

  /** Sends the session's first queued reply, if it can take one now. `now`: the person's "Send now". */
  async function drain(id, now = false) {
    const q = queues.get(id);
    if (!q || q.busy || q.items.length === 0 || (now ? !sendable(session(id)) : q.paused || !takesQueued(session(id)))) return;
    const item = q.items[0];
    q.busy = true;
    if (id === shown) renderQueue();
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(item.images.length ? { prompt: item.prompt, images: item.images } : { prompt: item.prompt }),
      });
      if (res.ok) {
        q.items = q.items.filter((x) => x !== item);
        sent(id);
      } else {
        const error = await errorText(res);
        // Busy after all (a turn started elsewhere): it waits for the next time the session is free.
        if (!(res.status === 409 && WAIT.includes(error))) q.paused = error;
      }
    } catch (e) {
      q.paused = e instanceof TypeError ? UNANSWERED : String(e?.message ?? e);
    } finally {
      q.busy = false;
      if (q.items.length === 0) queues.delete(id);
      if (id === shown) renderQueue();
    }
  }

  return {
    /** What is in the box to send: the text, and the pictures' paths once uploaded. Throws the line to show. */
    async read() {
      await Promise.all(chips.map((c) => c.info.pending));
      if (chips.some((c) => c.info.failed)) throw new Error("a picture didn’t upload: remove it, or paste it again");
      return { prompt: text.value, images: chips.map((c) => c.info.path) };
    },
    /** The box emptied after a send: its pictures go too. */
    clear() {
      clearPictures();
      slash.reset();
    },
    hasPictures: () => chips.length > 0,
    /** Shows another session's box: this one's pictures are kept for when it comes back. */
    show(id) {
      if (shown !== null && chips.length > 0) {
        for (const chip of chips) chip.el.remove();
        stashed.set(shown, chips);
      } else if (shown !== null) stashed.delete(shown);
      chips = (id !== null && stashed.get(id)) || [];
      if (id !== null) stashed.delete(id);
      for (const chip of chips) tray.append(chip.el);
      shown = id;
      slash.reset();
      renumber();
      renderQueue();
    },
    /** A session gone: its pictures and its queue too. */
    forget(id) {
      for (const chip of stashed.get(id) ?? []) if (chip.info.url) URL.revokeObjectURL(chip.info.url);
      stashed.delete(id);
      queues.delete(id);
      if (id === shown) renderQueue();
    },
    /** Queues a reply for when the session is free. */
    enqueue(id, item) {
      queueOf(id).items.push({ key: nextKey++, prompt: item.prompt, images: item.images ?? [] });
      if (id === shown) renderQueue();
      void drain(id);
    },
    /** The runner answers again: a reply it didn't answer may have gone in or not, and the queues that can go on. */
    connected(all) {
      for (const q of queues.values()) if (q.paused === UNANSWERED) q.paused = "lost";
      for (const s of all) this.update(s);
    },
    /** A picture or a queued reply is on its way to the runner. */
    busy: () => [...queues.values()].some((q) => q.busy) || chips.some((c) => c.info.path === null && !c.info.failed),
    /** What it holds, for the page to keep over a reload (kept-replies.js): the pictures' paths (null for one not uploaded) and the queues. */
    keep() {
      const all = [...stashed, ...(shown !== null && chips.length ? [[shown, chips]] : [])];
      return {
        pictures: Object.fromEntries(all.map(([id, list]) => [id, list.map((c) => c.info.path)])),
        // One on its way now may have gone in: it waits for the person, and is never sent twice.
        queues: Object.fromEntries([...queues].filter(([, q]) => q.items.length).map(([id, q]) => [id, { paused: q.busy || q.paused === UNANSWERED ? "lost" : q.paused, items: q.items.map(({ prompt, images }) => ({ prompt, images })) }])),
      };
    },
    /** Puts back what keep() gave, before a session is shown. */
    restore({ pictures, queues: kept }) {
      for (const [id, paths] of Object.entries(pictures)) stashed.set(id, paths.map(savedChip));
      for (const [id, q] of Object.entries(kept)) queues.set(id, { items: q.items.map((item) => ({ key: nextKey++, ...item })), paused: q.paused, busy: false });
    },
    queued: (id) => queues.get(id)?.items.length ?? 0,
    paused: (id) => !!queues.get(id)?.paused,
    /** Nothing more goes in by itself until the person says so ("Send now"). */
    pause(id, reason) {
      const q = queues.get(id);
      if (!q || q.items.length === 0) return;
      q.paused = reason;
      if (id === shown) renderQueue();
    },
    /** The person had the turn that failed or was stopped go on (go-on.js): the queue follows it again. */
    resume(id) {
      const q = queues.get(id);
      if (!q || (q.paused !== "failed" && q.paused !== "stopped")) return;
      q.paused = "";
      if (id === shown) renderQueue();
    },
    /** The session changed (a WebSocket "session" message): a failed turn pauses, a free one takes the next. */
    update(s) {
      if (!s?.id) return;
      const q = queues.get(s.id);
      if (!q || q.items.length === 0) return;
      if (s.status === "error" && !q.paused && !q.busy) q.paused = "failed";
      if (s.id === shown) renderQueue();
      void drain(s.id);
    },
  };
}
