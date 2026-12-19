// The one button of a session that didn't finish (D0109): "Continue", over the answer field. Unlike
// what next-steps.js offers it sends at once: there is nothing to choose or change.
// cutOff() and goOnBody() have no DOM and are unit tested (test/web/go-on.test.ts).
import { stateOf } from "./states.js";

/** What the agent is told: its conversation has all the rest. */
export const GO_ON = "Continue from where you left off.";

/**
 * Whether the session's last turn was cut off: it failed (an error, a restart), the person stopped
 * it, or, read from a terminal's transcript, it did something and never came to an end. One at work,
 * waiting for an answer or finished was not.
 */
export function cutOff(session, glance = null) {
  const state = stateOf(session, glance);
  if (state === "failed" || state === "stopped") return true;
  return state === "tied" && !!glance && glance.end === null && (glance.steps > 0 || glance.outcome !== "");
}

async function eventsOf(id) {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/events`);
  if (!res.ok) throw new Error(`Cleat answered ${res.status}`);
  return (await res.json()).events;
}

/**
 * The body of POST /api/sessions/:id/messages that has it go on. One that failed before the agent had
 * a conversation has nothing to go on from: it is given the person's last message again.
 * `load(id)`: the session's events, given for tests.
 */
export async function goOnBody(session, force = false, load = eventsOf) {
  const more = force ? { force: true } : {};
  const asked = session.claudeSessionId ? null : (await load(session.id)).findLast((e) => e.kind === "user" && e.text?.trim());
  if (!asked) return { prompt: GO_ON, ...more };
  return { prompt: asked.text, ...(asked.imagePath ? { imagePath: asked.imagePath } : {}), ...(asked.images?.length ? { images: asked.images } : {}), ...more };
}

/** The button, hidden until the page shows it. */
export function goOnButton(doc, press) {
  const b = doc.createElement("button");
  b.type = "button";
  b.className = "go-on";
  b.textContent = "Continue";
  b.title = "Go on from where it was cut off";
  b.hidden = true;
  b.addEventListener("click", press);
  return b;
}
