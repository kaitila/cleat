// Failures a person can act on (D0089): each has a code, a sentence of what happened, what to try, a local
// log with everything, and a link to cleat.kaitila.dev/error/<code> that explains the code and carries the
// details in the URL's fragment (after #), so they never reach a server's logs. The page decodes them in the
// browser (site/error/error.js); nothing is sent anywhere unless the person chooses to.
//
// The fragment: "1." then base64url of the raw-deflated JSON of a Report. install.sh, which has no deflate,
// writes "0." then base64url of plain text instead. Both are capped (MAX_FRAGMENT) and scrubbed first: the
// home folder becomes ~, the user's name <user>, and anything that looks like a token, key, password or
// email address [hidden].
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { arch, homedir, platform, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { Ui } from "./ui";

/** Where the codes are explained. The page for a code is this plus the code (site/error/, built per code). */
export const ERROR_PAGE = "https://cleat.kaitila.dev/error/";

/**
 * Every code the TypeScript side prints: its headline, what to look at, and the command that tries again (setup says
 * its own: the whole of it is run again). The page's catalogue (site/error/codes.js) has an entry for each, with the
 * longer explanation; a test keeps them in step.
 */
export const CODES = {
  "claude-missing": { title: "Claude Code is missing", hint: "It comes with Cleat: the download may have been cut short.", again: "cleat update" },
  "config-read": { title: "Couldn't read your settings", hint: "Fix the file, or move it away.", again: "cleat setup" },
  "config-write": { title: "Couldn't save your settings", hint: "Make sure the settings folder can be written.", again: "cleat setup" },
  "link-failed": { title: "Couldn't link the cleat command", hint: "Move what is there away, or pick another folder on your PATH.", again: "cleat link <folder>" },
  "shell-install": { title: "Couldn't install the app", hint: "Check your connection, and that the disk has room.", again: "cleat shell install" },
  "shell-start": { title: "Couldn't start the app", hint: "The page below has the usual reasons.", again: "cleat shell start" },
  "runner-start": { title: "Couldn't start Cleat's runner", hint: "The log below has what it said.", again: "cleat start" },
  "doctor-failed": { title: "Something Cleat needs is missing", hint: "Follow the fix beside each ✗ above.", again: "cleat doctor" },
  unexpected: { title: "Cleat hit an error it didn't expect", hint: "If it happens again, open the page below.", again: null },
} as const satisfies Record<string, { title: string; hint: string; again: string | null }>;

export type ErrorCode = keyof typeof CODES;

/** What failed, as the command knows it. */
export interface Failure {
  code: ErrorCode;
  /** One sentence: what happened (the cause, in plain words where the command knows it). */
  message: string;
  /** The command and step it happened in, such as "setup: starting the runner". */
  step?: string;
  /** What to do about it, when the code's own hint isn't the one. */
  hint?: string;
  /** A command that fixes it, printed whole on a line of its own, so it can be copied. */
  run?: string;
  /** What there is to read: a command's output, a log's end, a stack. Kept whole in the local log, trimmed in the link. */
  details?: string;
}

/** A failure with where it happened: what the page shows. */
export interface Report {
  code: string;
  message: string;
  step?: string;
  /** OS and architecture, and the layout (macos, linux, windows-wsl). */
  os: string;
  bun: string;
  cleat: string;
  /** When, ISO. */
  at: string;
  details?: string;
}

/** The longest fragment a link carries: a few lines in a terminal, and well under every browser's limit. */
export const MAX_FRAGMENT = 2000;
/** The details are trimmed to their end before compressing: the last lines say the most. */
const MAX_DETAILS = 8000;

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bya29\.[0-9A-Za-z_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
];
/** `token=…`, `"password": "…"`, `Authorization: Bearer …`: the name stays, its value goes. */
const NAMED_SECRET = /\b((?:[A-Za-z_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|authorization|cookie|credential)s?)["']?\s*[:=]\s*["']?)(?:Bearer\s+|Basic\s+)?[^\s"',;}]+/gi;

/**
 * Takes out what is the person's own: the home folder (written ~, and any other /Users/<name> or /home/<name>),
 * their user name, and anything like a secret.
 */
export function scrub(text: string, home: string = homedir(), user: string = userName()): string {
  let out = hideSecrets(text);
  if (home && home !== "/") out = out.split(home).join("~");
  out = out
    .replace(/\/mnt\/([a-z])\/Users\/[^/\s'"():]+/g, "/mnt/$1/Users/<user>")
    .replace(/\b([A-Za-z]):\\Users\\[^\\\s'"():]+/g, "$1:\\Users\\<user>")
    .replace(/(?<![\w/~])\/(?:Users|home)\/[^/\s'"():]+/g, "~");
  if (user.length >= 3 && !NOT_NAMES.has(user)) out = out.replace(new RegExp(`\\b${user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), "<user>");
  return out;
}

/** User names that are words too: left alone, as taking them out would take out the word. */
const NOT_NAMES = new Set(["unknown", "root", "user", "runner", "admin", "ubuntu", "nobody"]);

/** Anything that looks like a token, key, password or email address, as [hidden]. */
export function hideSecrets(text: string): string {
  let out = text;
  for (const p of SECRET_PATTERNS) out = out.replace(p, "[hidden]");
  return out.replace(NAMED_SECRET, "$1[hidden]");
}

function userName(): string {
  try {
    return process.env.USER || process.env.LOGNAME || userInfo().username;
  } catch {
    return "";
  }
}

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64url = (text: string) => Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** The last `max` characters of a text, from a line's start where it can, marked as cut. */
export function tailOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  const nl = cut.indexOf("\n");
  return `…\n${nl >= 0 && nl < max / 4 ? cut.slice(nl + 1) : cut}`;
}

/** The fragment for a report: scrubbed, its details trimmed (to their end) until the whole is at most `max` characters. */
export function encodeReport(report: Report, max = MAX_FRAGMENT): string {
  const attempt = (r: Report) => `1.${base64url(deflateRawSync(Buffer.from(JSON.stringify(r)), { level: 9 }))}`;
  const clean: Report = { ...report, message: scrub(report.message), ...(report.step ? { step: scrub(report.step) } : {}), ...(report.details ? { details: scrub(report.details) } : {}) };
  for (let budget = MAX_DETAILS; clean.details && budget >= 200; budget = Math.floor(budget * 0.7)) {
    const fragment = attempt({ ...clean, details: tailOf(clean.details, budget) });
    if (fragment.length <= max) return fragment;
  }
  // Too long even without details: the message is cut, then the step.
  const bare: Report = { ...clean, details: undefined };
  for (let fragment = attempt(bare); ; fragment = attempt(bare)) {
    if (fragment.length <= max || (bare.message.length <= 40 && (bare.step?.length ?? 0) <= 40)) return fragment;
    if (bare.message.length > 40) bare.message = `${bare.message.slice(0, Math.floor(bare.message.length / 2))}…`;
    else bare.step = `${bare.step!.slice(0, Math.floor(bare.step!.length / 2))}…`;
  }
}

/** A fragment back into a report (what the page does): "1." deflated JSON, or "0." the install script's text. */
export function decodeReport(fragment: string): Report | null {
  const text = fragment.replace(/^#/, "");
  try {
    if (text.startsWith("1.")) return JSON.parse(inflateRawSync(fromBase64url(text.slice(2))).toString("utf8")) as Report;
    if (text.startsWith("0.")) {
      const raw = fromBase64url(text.slice(2)).toString("utf8");
      const [head = "", ...rest] = raw.split("\n\n");
      const fields: Record<string, string> = {};
      for (const line of head.split("\n")) {
        const at = line.indexOf(":");
        if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      return { code: fields.code ?? "", message: fields.message ?? "", step: fields.step, os: fields.os ?? "", bun: fields.bun ?? "", cleat: fields.cleat ?? "", at: fields.at ?? "", details: rest.join("\n\n") };
    }
  } catch {
    return null;
  }
  return null;
}

/** The page's address for a report. */
export function errorUrl(report: Report, max = MAX_FRAGMENT): string {
  return `${ERROR_PAGE}${report.code}#${encodeReport(report, max)}`;
}

let version: string | undefined;
/** package.json's version. */
export function cleatVersion(): string {
  if (version === undefined) {
    try {
      version = String((JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8")) as { version?: string }).version ?? "");
    } catch {
      version = "";
    }
  }
  return version;
}

/** A failure with where it happened. */
export function reportOf(failure: Failure, layout?: string, now = new Date()): Report {
  return {
    code: failure.code,
    message: failure.message,
    ...(failure.step ? { step: failure.step } : {}),
    os: `${platform()} ${arch()}${layout ? ` (${layout})` : ""}`,
    bun: Bun.version,
    cleat: cleatVersion(),
    at: now.toISOString(),
    ...(failure.details ? { details: failure.details } : {}),
  };
}

/**
 * Writes the whole report (secrets hidden, nothing trimmed; the paths are kept, as the file stays here) to `<dataDir>/logs/`, or the temp folder when that
 * can't be written. Returns the file's path, or null when neither could.
 */
export function writeErrorLog(report: Report, url: string, dataDir: string | undefined): string | null {
  const name = `error-${report.at.replace(/[:.]/g, "-").replace(/Z$/, "")}-${report.code}.log`;
  const text = [
    `cleat ${report.cleat}: ${report.code}`,
    `what:    ${report.message}`,
    ...(report.step ? [`step:    ${report.step}`] : []),
    `os:      ${report.os}`,
    `bun:     ${report.bun}`,
    `when:    ${report.at}`,
    `page:    ${url}`,
    "",
    report.details ?? "",
    "",
  ].join("\n");
  for (const dir of [dataDir ? join(dataDir, "logs") : null, join(tmpdir(), "cleat-logs")]) {
    if (!dir) continue;
    try {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, name);
      appendFileSync(path, hideSecrets(text), { mode: 0o600 });
      return path;
    } catch {
      // The next place.
    }
  }
  return null;
}

/** An error that carries its code, for a step to throw. */
export class CleatError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: string,
    /** What to do, when the code's own hint isn't the one. */
    readonly hint?: string,
    /** A command that fixes it. */
    readonly run?: string,
  ) {
    super(message);
  }
}

/** Plain words for an error's message, where Node's are codes: ENOENT, EACCES and the like. */
export function plainError(e: unknown, home: string = homedir()): string {
  const err = e as NodeJS.ErrnoException;
  const message = e instanceof Error ? e.message : String(e);
  const path = typeof err?.path === "string" ? err.path.split(home).join("~") : undefined;
  const at = path ? ` (${path})` : "";
  switch (err?.code) {
    case "EACCES":
    case "EPERM":
      return `permission denied${at}`;
    case "ENOENT":
      return `not found${at}`;
    case "EEXIST":
      return `something is in the way${at}`;
    case "ENOTDIR":
      return `a file is where a folder should be${at}`;
    case "ENOSPC":
      return "the disk is full";
    case "EROFS":
      return `the disk is read-only${at}`;
    case "ECONNREFUSED":
    case "ENOTFOUND":
    case "ETIMEDOUT":
    case "ECONNRESET":
      return `no connection: ${message}`;
    default:
      return message.split(home).join("~");
  }
}

/** What to do about a failure the disk gave, which no connection mends: undefined for any other. */
export function diskHint(e: unknown): string | undefined {
  switch ((e as NodeJS.ErrnoException)?.code) {
    case "EACCES":
    case "EPERM":
      return "Change who may write there (ls -ld shows it).";
    case "EROFS":
      return "Cleat needs to write there.";
    case "ENOSPC":
      return "Make some room on it.";
    default:
      return undefined;
  }
}

/** An error's whole text for the details: its stack when it has one. */
export function detailsOf(e: unknown): string {
  return e instanceof Error ? (e.stack ?? e.message) : String(e);
}

/** A sentence's first letter in upper case; a path, an address or a command's name is left as it is. */
function sentence(text: string): string {
  return /^[a-z]+('[a-z]+)?[ :,]/.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text;
}

/**
 * A failure as a step's end says it: the headline, what happened, what to do. `again`: the command that tries it
 * again is said too (setup leaves it out, as it says once how to go on).
 */
export function failureLines(f: Failure, options: { home?: string; again?: boolean; env?: Record<string, string | undefined> } = {}): { text: string; more: string[] } {
  const { title, hint, again } = CODES[f.code];
  const what = f.hint ?? hint;
  // From the install line `cleat` may not be a command in this terminal yet, and the line does it all again.
  const once = (options.env ?? process.env).CLEAT_INSTALLER ? "run the install line again" : `run ${again}`;
  return {
    text: title,
    more: [...(f.message ? [sentence(f.message.split(options.home ?? homedir()).join("~"))] : []), options.again && again ? `${what} Then ${once}` : what],
  };
}

export interface ExplainOptions {
  /** The failures are on the screen already, each as its step's end (failureLines): only the page and the log are said. */
  said?: boolean;
  /** The layout (macos, linux, windows-wsl), for the report. */
  layout?: string;
  /** The data folder: the log goes into its logs/. */
  dataDir?: string;
  home?: string;
  now?: Date;
}

/**
 * Prints failures the calm way: for each, its headline, what happened and what to do (unless `said`); then one link
 * to the page for the first one's code (carrying every failure's details) and the local log's path. Returns both.
 */
export function explain(ui: Pick<Ui, "line" | "link" | "command" | "mark" | "c">, failures: Failure[], options: ExplainOptions = {}): { url: string; log: string | null } {
  const home = options.home ?? homedir();
  const { c } = ui;
  if (!options.said) {
    for (const f of failures) {
      const { text, more } = failureLines(f, { home, again: true });
      ui.line(`${ui.mark("fail")} ${text}`);
      for (const l of more) ui.line(`  ${c.dim(l)}`);
    }
    ui.line();
  }
  for (const f of failures) if (f.run) ui.command("Run this:", f.run);
  const first = failures[0]!;
  const details = failures.map((f) => [`${f.code}${f.step ? ` (${f.step})` : ""}: ${f.message}`, f.details ?? ""].filter(Boolean).join("\n")).join("\n\n");
  const report = reportOf({ code: first.code, message: first.message, step: first.step, details }, options.layout, options.now);
  const url = errorUrl(report);
  const log = writeErrorLog(report, url, options.dataDir);
  ui.link("Why, and what else to try", url, `${ERROR_PAGE.replace(/^https:\/\//, "")}${first.code}`);
  if (log) ui.line(`${c.dim("The details:")} ${log.split(home).join("~")}`);
  return { url, log };
}
