// Sign-ins the runner runs for the person (D0077), so none needs a terminal: an agent's own login (the
// bundled Claude Code's `auth login`, Codex's `login`) as a child process, a plugin's login() with a
// PluginLoginContext of the runner's, or linking a Google account to the runner's store (D0081). Each
// is a session the pages follow (POST /api/logins, then { type: "login" } on /ws): the page to sign in
// on, a question to answer, a code to paste, lines, its end. Nothing is answered without the person: a
// question waits for the page, and a sign-in nobody finishes is cancelled after a while.
import type { PluginInputOptions, PluginLoginContext, PluginLoginGoogle } from "../plugin";
import { join } from "node:path";
import type { AgentKind, Layout, LoginChoice, LoginQuestion, LoginState, LoginTarget, ServerMessage } from "../shared/protocol";
import { claudeBinary } from "./agent-claude";
import { codexBinary } from "./agent-codex";
import type { LinkIo } from "./google-accounts";

/** A sign-in that hasn't ended after this long is cancelled. */
export const LOGIN_TIMEOUT_MS = 15 * 60_000;
/** The lines a sign-in keeps (the last ones), and the longest line. */
export const MAX_LINES = 60;
export const MAX_LINE = 500;
/** The longest answer or pasted code taken. */
export const MAX_ANSWER = 2000;
/** The ended sign-ins kept for GET /api/logins/:id. */
export const ENDED_KEPT = 20;
/** The most choices a question offers. */
export const MAX_CHOICES = 20;

/** What the agent program needs: the command line of its login, and whether it opens the browser itself. */
export interface AgentLogin {
  cmd: string[];
  /** The program opens the sign-in page itself (Codex on macOS and Linux): the page shows the link only. */
  opensBrowser: boolean;
}

/**
 * The agent's own login, as `cleat login` runs it: the binaries the runner runs, else the one on the
 * PATH. Claude Code prints its link and waits for the code; Codex opens the browser itself and waits for
 * its callback on localhost, except from WSL, where the page opens its link on Windows' side.
 */
export function agentLogin(agent: AgentKind, layout: Layout | null, claude = claudeBinary(), codex = codexBinary()): AgentLogin {
  if (agent === "claude") return { cmd: [claude ?? "claude", "auth", "login"], opensBrowser: false };
  return { cmd: [codex ?? "codex", "login"], opensBrowser: layout !== "windows-wsl" };
}

/** The fake agent's login (login-fake.ts): Claude Code's prompts, nothing signed in. */
export function fakeAgentLogin(): AgentLogin {
  return { cmd: [process.execPath, join(import.meta.dir, "login-fake.ts")], opensBrowser: false };
}

/** A plugin's sign-in, as Plugins.loginOf gives it. */
export interface PluginLogin {
  title: string;
  login: (ctx: PluginLoginContext) => Promise<string>;
  options: Record<string, unknown>;
  dataDir: string;
  /** The login's ctx.google, linking through this sign-in's dialog (D0081). Left out: it says Google isn't there. */
  google?: (io: LinkIo) => PluginLoginGoogle;
}

/** The title of linking a Google account, as the dialog's heading shows it ("Connect Google account"). */
export const GOOGLE_TITLE = "Google account";

/** A Google account linked through this sign-in's io; gives back its line. */
export type GoogleLink = (io: LinkIo) => Promise<string>;

const noGoogle = (): PluginLoginGoogle => {
  const missing = async (): Promise<never> => {
    throw new Error("Google accounts are not available here");
  };
  return { accounts: missing, token: missing, link: missing };
};

export interface LoginsOptions {
  send(message: ServerMessage): void;
  /** The agent's login command, or null when the agent isn't there. */
  agent(agent: AgentKind): AgentLogin | null;
  /** The plugin's sign-in, or null when it has none (or isn't loaded). */
  plugin(id: string): PluginLogin | null;
  /** Links a Google account (D0081); left out, or null: there is no store to link to. */
  google?(): GoogleLink | null;
  /** Told when a sign-in ended well: the agents' status is asked again, the plugin's view worked out again. */
  done(target: LoginTarget): void;
  timeoutMs?: number;
  /** The environment the agent's login runs in (tests). Default: the runner's, with BROWSER set to do nothing. */
  env?: Record<string, string | undefined>;
}

const AGENT_TITLES: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex" };

/** Terminal colours and cursor moves, which the pages don't draw. */
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const URL_IN_TEXT = /https?:\/\/[^\s"'<>`]+/g;
/** Claude Code's prompt for the code its sign-in page shows. */
const PASTE_PROMPT = /paste (the )?code/i;

/** A link the page may open: http or https, not a local address (an agent's own callback server), else null. */
export function signInUrl(text: string): string | null {
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const raw = m[0].replace(/[.,;:)\]]+$/, "");
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" && u.protocol !== "http:") continue;
      if (u.username || u.password) continue;
      if (["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) continue;
      return u.href;
    } catch {
      // Not a URL after all.
    }
  }
  return null;
}

/** A plugin's openUrl argument as a link the page may open (http or https, no user name), else null. */
function pluginUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** One line for the page: colours gone, cut to MAX_LINE. */
export function cleanLine(text: string): string {
  const plain = text.replace(ANSI, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trimEnd();
  return plain.length > MAX_LINE ? plain.slice(0, MAX_LINE - 1) + "…" : plain;
}

/** input()'s choices as the question's: each a value and a label; empty when none (or none usable). */
export function choicesOf(options: PluginInputOptions | undefined): LoginChoice[] {
  const raw = Array.isArray(options?.choices) ? options.choices : [];
  const out: LoginChoice[] = [];
  for (const c of raw.slice(0, MAX_CHOICES)) {
    const value = typeof c === "string" ? c : typeof c?.value === "string" ? c.value : null;
    if (value === null || !value || out.some((o) => o.value === value)) continue;
    const label = typeof c === "object" && typeof c.label === "string" && c.label.trim() ? c.label.trim() : value;
    out.push({ value, label: cleanLine(label) });
  }
  return out;
}

interface Running {
  state: LoginState;
  stop: AbortController;
  /** Writes the pasted code to the agent's stdin (agent logins only). */
  write?: (text: string) => void;
  /** The question waiting for the page: answered with its value. */
  answer?: (value: string) => void;
  /** Questions after the one on the page wait their turn. */
  queue: Promise<unknown>;
  timer: ReturnType<typeof setTimeout>;
}

export class Logins {
  private readonly all = new Map<string, Running>();
  private readonly ended: string[] = [];

  constructor(private readonly options: LoginsOptions) {}

  get(id: string): LoginState | null {
    return this.all.get(id)?.state ?? null;
  }

  /**
   * Starts the target's sign-in, or gives back the one running for it already (`started` false).
   * An error says why it can't start: the agent isn't there, the plugin has no login.
   */
  start(target: LoginTarget): { login: LoginState; started: boolean } | { error: string } {
    const key = targetKey(target);
    for (const r of this.all.values()) if (r.state.status === "running" && targetKey(r.state.target) === key) return { login: r.state, started: false };
    if ("agent" in target) {
      const how = this.options.agent(target.agent);
      if (!how) return { error: `${AGENT_TITLES[target.agent]} is not installed here: cleat update installs it again with the app` };
      const r = this.make(target, AGENT_TITLES[target.agent], !how.opensBrowser);
      this.runAgent(r, how);
      return { login: r.state, started: true };
    }
    if ("google" in target) {
      const link = this.options.google?.() ?? null;
      if (!link) return { error: "Google accounts can't be linked here" };
      const r = this.make(target, GOOGLE_TITLE, true);
      this.runAsked(r, async (io) => link(io), `Linked a ${GOOGLE_TITLE}.`);
      return { login: r.state, started: true };
    }
    const plugin = this.options.plugin(target.plugin);
    if (!plugin) return { error: `the ${target.plugin} plugin has no sign-in` };
    const r = this.make(target, plugin.title, true);
    this.runPlugin(r, target.plugin, plugin);
    return { login: r.state, started: true };
  }

  /** The person's answer to the question on the page. An error when it isn't the question asked now, or not one of its choices. */
  answer(id: string, question: string, value: string): LoginState | { error: string; status: number } {
    const r = this.all.get(id);
    if (!r) return { error: "no such sign-in", status: 404 };
    const q = r.state.question;
    if (r.state.status !== "running" || !q || q.id !== question || !r.answer) return { error: "the sign-in is not asking that now", status: 409 };
    if (value.length > MAX_ANSWER) return { error: `an answer is at most ${MAX_ANSWER} characters`, status: 400 };
    if (q.kind === "choice" && !q.choices.some((c) => c.value === value)) return { error: "that is not one of the choices", status: 400 };
    const answer = r.answer;
    r.answer = undefined;
    r.state.question = null;
    // What was answered shows among the steps, a secret never.
    const shown = q.kind === "secret" ? "given" : q.kind === "choice" ? q.choices.find((c) => c.value === value)!.label : value || "(nothing)";
    this.line(r, `${q.text}${/[?:]$/.test(q.text) ? "" : ":"} ${shown}`, false);
    this.changed(r);
    answer(value);
    return r.state;
  }

  /** The code the sign-in page showed, written to the agent's input. */
  code(id: string, code: string): LoginState | { error: string; status: number } {
    const r = this.all.get(id);
    if (!r) return { error: "no such sign-in", status: 404 };
    if (r.state.status !== "running" || !r.state.code || !r.write) return { error: "the sign-in is not waiting for a code", status: 409 };
    const trimmed = code.trim();
    if (!trimmed || trimmed.length > MAX_ANSWER || /[\r\n]/.test(trimmed)) return { error: "the code is one line", status: 400 };
    r.state.code = false;
    this.line(r, "Code given: checking it…", false);
    this.changed(r);
    r.write(`${trimmed}\n`);
    return r.state;
  }

  /** Stops a sign-in. One that has ended stays as it was. */
  cancel(id: string): LoginState | { error: string; status: number } {
    const r = this.all.get(id);
    if (!r) return { error: "no such sign-in", status: 404 };
    if (r.state.status === "running") this.end(r, "cancelled", "Cancelled.");
    return r.state;
  }

  /** Cancels every running sign-in (the runner stopping). */
  stop(): void {
    for (const r of this.all.values()) if (r.state.status === "running") this.end(r, "cancelled", "The runner stopped.");
  }

  private make(target: LoginTarget, title: string, open: boolean): Running {
    const state: LoginState = { id: crypto.randomUUID(), target, title, status: "running", url: null, open, question: null, code: false, lines: [], result: null, startedAt: new Date().toISOString(), version: 0 };
    const r: Running = {
      state,
      stop: new AbortController(),
      queue: Promise.resolve(),
      timer: setTimeout(() => {
        if (r.state.status === "running") this.end(r, "cancelled", "It waited too long: start it again.");
      }, this.options.timeoutMs ?? LOGIN_TIMEOUT_MS),
    };
    this.all.set(state.id, r);
    this.changed(r);
    return r;
  }

  private changed(r: Running): void {
    r.state.version += 1;
    this.options.send({ type: "login", login: r.state });
  }

  private line(r: Running, text: string, send = true): void {
    const clean = cleanLine(text);
    if (!clean.trim()) return;
    r.state.lines.push(clean);
    if (r.state.lines.length > MAX_LINES) r.state.lines.splice(0, r.state.lines.length - MAX_LINES);
    if (send) this.changed(r);
  }

  private end(r: Running, status: "done" | "failed" | "cancelled", result: string): void {
    if (r.state.status !== "running") return;
    clearTimeout(r.timer);
    r.state.status = status;
    r.state.result = cleanLine(result);
    r.state.question = null;
    r.state.code = false;
    r.answer?.("");
    r.answer = undefined;
    r.stop.abort();
    this.changed(r);
    this.ended.push(r.state.id);
    while (this.ended.length > ENDED_KEPT) this.all.delete(this.ended.shift()!);
    if (status === "done") this.options.done(r.state.target);
  }

  /** The agent's login as a child process: its output becomes lines, the link and the code box. */
  private runAgent(r: Running, how: AgentLogin): void {
    let proc: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">>;
    try {
      // BROWSER that does nothing: Claude Code then only prints its link, and the page opens it, on the
      // person's side (Windows' browser for windows-wsl). Codex ignores it and opens its own.
      const env = this.options.env ?? { ...process.env, BROWSER: "true" };
      proc = Bun.spawn(how.cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe", env });
    } catch (e) {
      this.end(r, "failed", `${r.state.title}'s login could not start: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    r.write = (text) => {
      try {
        proc.stdin.write(text);
        void proc.stdin.flush();
      } catch {
        // It has gone: its exit says how it ended.
      }
    };
    r.stop.signal.addEventListener("abort", () => proc.kill(), { once: true });
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      let pending = "";
      for await (const chunk of stream) {
        pending += decoder.decode(chunk, { stream: true });
        const parts = pending.split(/\r?\n|\r/);
        pending = parts.pop() ?? "";
        let changed = false;
        for (const part of parts) changed = this.agentText(r, part) || changed;
        // A prompt has no line end: "Paste code here if prompted > " is taken as it stands.
        if (pending && PASTE_PROMPT.test(pending.replace(ANSI, ""))) {
          changed = this.agentText(r, pending) || changed;
          pending = "";
        }
        if (changed) this.changed(r);
      }
      if (pending && this.agentText(r, pending)) this.changed(r);
    };
    void Promise.all([read(proc.stdout), read(proc.stderr), proc.exited]).then(
      ([, , exit]) => {
        if (r.state.status !== "running") return;
        if (exit === 0) this.end(r, "done", `Logged in to ${r.state.title}.`);
        else {
          const last = r.state.lines.at(-1);
          this.end(r, "failed", `${r.state.title}'s login ended without logging in${last ? `: ${last}` : ` (exit ${exit})`}`);
        }
      },
      (e) => this.end(r, "failed", e instanceof Error ? e.message : String(e)),
    );
  }

  /** One piece of the agent's output: a line, maybe the link, maybe the code prompt. Whether anything changed. */
  private agentText(r: Running, text: string): boolean {
    const clean = cleanLine(text);
    if (!clean.trim()) return false;
    if (r.state.url === null) {
      const url = signInUrl(clean);
      if (url) r.state.url = url;
    }
    if (PASTE_PROMPT.test(clean)) r.state.code = true;
    this.line(r, clean, false);
    return true;
  }

  /** A plugin's login() with the runner's context: openUrl, input and log reach the page. */
  private runPlugin(r: Running, id: string, plugin: PluginLogin): void {
    this.runAsked(
      r,
      (io) => plugin.login({ id, options: plugin.options, dataDir: plugin.dataDir, ...io, google: (plugin.google ?? noGoogle)(io) }),
      `Connected ${plugin.title}.`,
    );
  }

  /** Runs `work` with an io whose openUrl, input and log reach the page; its line ends the sign-in. */
  private runAsked(r: Running, work: (io: LinkIo) => Promise<string>, fallback: string): void {
    const ask = (question: string, options?: PluginInputOptions): Promise<string> => {
      const asked = r.queue.then(
        () =>
          new Promise<string>((resolve) => {
            if (r.state.status !== "running") return resolve("");
            const choices = choicesOf(options);
            const kind: LoginQuestion["kind"] = choices.length ? "choice" : options?.secret ? "secret" : "text";
            const initial = typeof options?.initial === "string" ? options.initial : "";
            r.state.question = { id: crypto.randomUUID(), text: cleanLine(String(question)) || "Your answer", kind, choices, initial: kind === "secret" ? "" : kind === "choice" && !choices.some((c) => c.value === initial) ? "" : initial };
            r.answer = resolve;
            this.changed(r);
          }),
      );
      r.queue = asked.catch(() => {});
      return asked;
    };
    const io: LinkIo = {
      signal: r.stop.signal,
      openUrl: async (url) => {
        if (r.state.status !== "running") return;
        const link = pluginUrl(url);
        if (!link) {
          this.line(r, "The plugin gave a link that isn't http or https: not opened.");
          return;
        }
        r.state.url = link;
        r.state.open = true;
        this.line(r, "Opening the sign-in page in your browser.", false);
        this.changed(r);
      },
      input: ask,
      log: (...parts) => {
        if (r.state.status === "running") this.line(r, parts.map((p) => (typeof p === "string" ? p : String(p))).join(" "));
      },
    };
    void (async () => {
      try {
        const done = await work(io);
        this.end(r, "done", typeof done === "string" && done.trim() ? done : fallback);
      } catch (e) {
        this.end(r, "failed", e instanceof Error ? e.message : String(e));
      }
    })();
  }
}

const targetKey = (t: LoginTarget) => ("agent" in t ? `agent:${t.agent}` : "google" in t ? "google" : `plugin:${t.plugin}`);
