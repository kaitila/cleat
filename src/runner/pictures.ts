// What a picture in a task shows, in a few telling words (D0131), for the pop-up's guess at which
// session or workspace a task goes on with. A small model reads it as a session's name is asked for
// (naming.ts, plugin-agent.ts): no tools, no settings, no transcript. Only the words come back; the
// guess itself is made in the page, from them and the typed words, as before.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PluginAgent } from "./plugin-agent";

export const READING_MODEL = "haiku";
export const READ_TIMEOUT_MS = 30_000;
/** A picture larger than this is not sent: the model's own limit is 5 MB, and a guess isn't worth the wait. */
export const READ_MAX_BYTES = 3_500_000;
/** How many pictures' words are kept, the newest. */
export const KEPT = 40;
/** At most this much of an answer is kept. */
export const ABOUT_MAX = 800;

export const ABOUT_SCHEMA = {
  type: "object",
  properties: { about: { type: "string" } },
  required: ["about"],
  additionalProperties: false,
} as const;

export const READING_PROMPT = [
  "The picture above is a screenshot someone took to give a coding agent a task about it.",
  "Answer `about`: first, in two to four words, what kind of thing it shows (for example \"launch post draft\", \"settings page\", \"test failure\");",
  "then the text in it as it stands, at most 100 words, the most telling first: titles, headings, project, file and product names, error lines, and the words of any body of text.",
  "Leave out what every screen has (menus, buttons like OK or Cancel, dates, times, placeholder hints). Plain text, nothing else.",
].join(" ");

/** The answer's words, or "" when it has none. */
export function aboutFrom(answer: unknown): string {
  const about = (answer as { about?: unknown } | null)?.about;
  return typeof about === "string" ? about.replace(/\s+/g, " ").trim().slice(0, ABOUT_MAX) : "";
}

export class Pictures {
  private readonly kept = new Map<string, Promise<string>>();
  /** One read at a time; a read still waiting when a newer picture comes is passed over (a snip redrawn, a picture replaced). */
  private running: Promise<unknown> = Promise.resolve();
  private asked = 0;
  private readonly cwd: string;

  constructor(
    dataDir: string,
    private readonly agent: Pick<PluginAgent, "ask">,
    private readonly log: (line: string) => void = (line) => console.error(line),
  ) {
    this.cwd = join(dataDir, "reading");
  }

  /** What the picture at `path` (a checked PNG) shows; asked once, "" when it couldn't be read. */
  read(path: string): Promise<string> {
    const known = this.kept.get(path);
    if (known) return known;
    const turn = ++this.asked;
    const reading = this.running.then(() => (turn === this.asked ? this.ask(path) : this.skip(path)));
    this.running = reading;
    this.kept.set(path, reading);
    while (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!);
    return reading;
  }

  /** Passed over for a newer one: not kept, so asked again if it is wanted after all. */
  private skip(path: string): string {
    this.kept.delete(path);
    return "";
  }

  private async ask(path: string): Promise<string> {
    try {
      if (statSync(path).size > READ_MAX_BYTES) return "";
      mkdirSync(this.cwd, { recursive: true });
      const answer = await this.agent.ask({ prompt: READING_PROMPT, schema: ABOUT_SCHEMA, tools: [], model: READING_MODEL, cwd: this.cwd, signal: AbortSignal.timeout(READ_TIMEOUT_MS), images: [path] });
      return aboutFrom(answer);
    } catch (e) {
      this.log(`reading a picture: ${(e as Error).message}`);
      // Not kept: the next ask tries again.
      this.kept.delete(path);
      return "";
    }
  }
}
