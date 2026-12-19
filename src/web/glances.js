// A glance of each session for a page that lists them (D0093): the line under a title needs what the
// events say. Feed it the page's WebSocket messages; for a session whose events the page never saw it
// asks for the newest few, a couple at a time, only for the rows the page shows. Lines come from
// states.js (stateLine).
import { glance, glanceOf } from "./states.js";

/** The newest events asked for: enough for what a row says, without reading a long session whole. */
export const TAIL = 60;
/** How many are asked for at once. */
const AT_ONCE = 2;
/** A read that failed for a session that waits is tried again after this long (ms), then twice as long each time, at most RETRY_MAX. */
const RETRY_MS = 1000;
const RETRY_MAX = 30_000;

/**
 * A page's glances: {
 *   get(id): the glance, or null,
 *   event(sessionId, event): one `event` message,
 *   events(sessionId, list): events the page loaded anyway,
 *   want(sessions): the rows on show: those that have no glance yet are asked for,
 *   drop(id): a session removed,
 *   reset(): a reconnect: what is kept may have missed events, so it is asked for again when wanted
 * }
 * `onChange(id)` runs after each change. `load(id, after)` answers a session's events after a seq
 * (GET /api/sessions/:id/events?after=); it and `retryMs` are given for tests.
 * A read that fails is asked for again only for a session that waits for the person: without it the
 * page couldn't say what is asked.
 */
export function glances({ onChange = () => {}, load = loadEvents, retryMs = RETRY_MS } = {}) {
  const kept = new Map();
  /** The lastSeq each was asked for at: asked again only once there is more. */
  const asked = new Map();
  let queue = [];
  let busy = 0;
  /** The request under way for each, with the events that come by the socket meanwhile. */
  const pending = new Map();
  /** id -> the read that failed: { tries, timer }, its timer running while the session waits. */
  const failed = new Map();

  function forget(id) {
    clearTimeout(failed.get(id)?.timer);
    failed.delete(id);
  }
  function ask(session) {
    asked.set(session.id, session.lastSeq);
    const request = { id: session.id, session, after: Math.max(0, (session.lastSeq ?? 0) - TAIL), late: [] };
    pending.set(session.id, request);
    queue.push(request);
  }
  const waits = (session) => session.status === "waiting_approval";
  function again(session) {
    const before = failed.get(session.id);
    const tries = (before?.tries ?? 0) + 1;
    const timer = waits(session)
      ? setTimeout(() => {
          failed.get(session.id).timer = null;
          ask(session);
          void run();
        }, Math.min(RETRY_MAX, retryMs * 2 ** (tries - 1)))
      : null;
    failed.set(session.id, { tries, timer });
  }

  function put(id, next) {
    if (next === (kept.get(id) ?? null)) return;
    kept.set(id, next);
    onChange(id);
  }
  async function run() {
    if (busy >= AT_ONCE || queue.length === 0) return;
    const request = queue.shift();
    const { id, after, late } = request;
    busy += 1;
    try {
      const events = await load(id, after);
      // Not one given up meanwhile: dropped, or asked for anew after a reconnect.
      if (pending.get(id) === request) {
        forget(id);
        put(id, glanceOf([...events, ...late]));
      }
    } catch {
      // Not reachable now: the row keeps its title. One that waits is tried again, any other by a reconnect.
      if (pending.get(id) === request) again(request.session);
    } finally {
      if (pending.get(id) === request) pending.delete(id);
      busy -= 1;
      void run();
    }
  }
  return {
    get: (id) => kept.get(id) ?? null,
    event(id, event) {
      const had = kept.get(id);
      pending.get(id)?.late.push(event);
      // A session not read yet, mid-turn: one event alone would say too little.
      if (!had && event.kind !== "user") return;
      put(id, glance(had ?? null, event));
    },
    events(id, list) {
      asked.set(id, list.at(-1)?.seq ?? 0);
      forget(id);
      pending.delete(id);
      put(id, glanceOf(list));
    },
    want(sessions) {
      for (const s of sessions) {
        if (kept.has(s.id)) continue;
        // It may have begun to wait since it was asked for: a read that fails then is worth another.
        if (pending.has(s.id)) pending.get(s.id).session = s;
        // One whose read failed while it didn't wait, and that waits now.
        const late = failed.has(s.id) && !failed.get(s.id).timer && !pending.has(s.id) && waits(s);
        if (asked.has(s.id) && !late) continue;
        ask(s);
      }
      for (let i = 0; i < AT_ONCE; i++) void run();
    },
    drop(id) {
      kept.delete(id);
      asked.delete(id);
      pending.delete(id);
      forget(id);
      queue = queue.filter((q) => q.id !== id);
    },
    reset() {
      kept.clear();
      asked.clear();
      pending.clear();
      for (const id of [...failed.keys()]) forget(id);
      queue = [];
    },
  };
}

async function loadEvents(id, after) {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/events?after=${after}`);
  if (!res.ok) throw new Error(`Cleat answered ${res.status}. Try again, or in a terminal: cleat restart`);
  return (await res.json()).events;
}
