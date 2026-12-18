// A glance of each session for a page that lists them (D0093): the line under a title needs what the
// events say. Feed it the page's WebSocket messages; for a session whose events the page never saw it
// asks for the newest few, a couple at a time, only for the rows the page shows. Lines come from
// states.js (stateLine).
import { glance, glanceOf } from "./states.js";

/** The newest events asked for: enough for what a row says, without reading a long session whole. */
export const TAIL = 60;
/** How many are asked for at once. */
const AT_ONCE = 2;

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
 * (GET /api/sessions/:id/events?after=); it is given for tests.
 */
export function glances({ onChange = () => {}, load = loadEvents } = {}) {
  const kept = new Map();
  /** The lastSeq each was asked for at: asked again only once there is more. */
  const asked = new Map();
  let queue = [];
  let busy = 0;
  /** The request under way for each, with the events that come by the socket meanwhile. */
  const pending = new Map();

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
      if (pending.get(id) === request) put(id, glanceOf([...events, ...late]));
    } catch {
      // Not reachable now: the row keeps its title, and a reconnect asks again.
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
      put(id, glanceOf(list));
    },
    want(sessions) {
      for (const s of sessions) {
        if (kept.has(s.id) || asked.has(s.id)) continue;
        asked.set(s.id, s.lastSeq);
        const request = { id: s.id, after: Math.max(0, (s.lastSeq ?? 0) - TAIL), late: [] };
        pending.set(s.id, request);
        queue.push(request);
      }
      for (let i = 0; i < AT_ONCE; i++) void run();
    },
    drop(id) {
      kept.delete(id);
      asked.delete(id);
      pending.delete(id);
      queue = queue.filter((q) => q.id !== id);
    },
    reset() {
      kept.clear();
      asked.clear();
      pending.clear();
      queue = [];
    },
  };
}

async function loadEvents(id, after) {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/events?after=${after}`);
  if (!res.ok) throw new Error(`the runner answered ${res.status}`);
  return (await res.json()).events;
}
