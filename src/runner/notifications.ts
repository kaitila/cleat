// The notifications the dock shows as peeks: the newest 200, in memory only, with a global seq that
// starts at 1 each time the runner starts (docs/protocol.md, "Notifications"). Each one is handed to
// `onAdd` as it is recorded (the server pushes it to the WebSocket clients) and kept for the polling route.
import { askText } from "../web/ask.js";
import { failure } from "../web/states.js";
import type { Notification, NotificationsResponse } from "../shared/protocol";

export const KEEP_NOTIFICATIONS = 200;
export const BODY_MAX = 140;
/** The body of a `finished` notification whose turn said nothing. */
export const NO_TEXT = "Tied up";

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A notification's body: one line, at most 140 characters. */
export function bodyOf(text: string): string {
  return oneLine(text).slice(0, BODY_MAX);
}

/**
 * A tool call in one line, as the chat view shows it: the command for Bash, the path for file
 * tools, otherwise the start of the input as JSON.
 */
export function toolSummary(toolName: string, input: unknown): string {
  const fields = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  if (toolName === "Bash" && typeof fields.command === "string") return oneLine(fields.command);
  // An agent's questions: the first one's text.
  const first = toolName === "AskUserQuestion" && Array.isArray(fields.questions) ? (fields.questions[0] as { question?: unknown } | undefined)?.question : undefined;
  if (typeof first === "string") return oneLine(first);
  for (const key of ["file_path", "path", "notebook_path"]) {
    const value = fields[key];
    if (typeof value === "string" && value) return value;
  }
  if (typeof input === "string") return oneLine(input);
  try {
    return oneLine(JSON.stringify(input) ?? "");
  } catch {
    return "";
  }
}

/**
 * The body of a `needs_approval` notification: the pages' question in its short form ("Allow git
 * push?"), since nothing can be allowed from it. An agent's own question is its own. `cwd`: the
 * session's folder, to say when a file is outside it.
 */
export function approvalBody(toolName: string, input: unknown, cwd = ""): string {
  if (toolName === "AskUserQuestion") return bodyOf(toolSummary(toolName, input)) || "It has a question";
  return bodyOf(askText(toolName, input, { cwd }).short);
}

/** The body of an `error` notification: the line the pages say, with why when it is known. */
export function failureBody(error: string): string {
  return bodyOf(failure(error).line);
}

export class Notifications {
  private readonly kept: Notification[] = [];
  private seq = 0;

  constructor(private readonly onAdd?: (notification: Notification) => void) {}

  add(n: Omit<Notification, "seq" | "ts">): Notification {
    const stored: Notification = { seq: ++this.seq, ts: new Date().toISOString(), ...n };
    this.kept.push(stored);
    if (this.kept.length > KEEP_NOTIFICATIONS) this.kept.splice(0, this.kept.length - KEEP_NOTIFICATIONS);
    this.onAdd?.(stored);
    return stored;
  }

  /** The kept notifications with a higher seq, oldest first, and the newest seq given out (0 before the first). */
  after(seq: number): NotificationsResponse {
    return { notifications: this.kept.filter((n) => n.seq > seq), latest: this.seq };
  }
}
