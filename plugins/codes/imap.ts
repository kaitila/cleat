// A small IMAP client (RFC 9051, and the IMAP4rev1 servers still are), only what the codes plugin needs
// (D0076): sign in with an app password over TLS, look at INBOX read-only (EXAMINE, BODY.PEEK, so
// nothing is marked read), and fetch the last few minutes' messages whole. No dependency: bun's TLS.
import { connect as plain, type Socket } from "node:net";
import { connect as secure } from "node:tls";
import type { RawMessage } from "./gmail";

export interface ImapServer {
  host: string;
  port: number;
  /** TLS from the start (port 993). Only tests turn it off. */
  tls: boolean;
}

/** The most of a message fetched: a sign-in mail is far smaller, and attachments come last. */
export const MAX_MESSAGE_BYTES = 256 * 1024;

interface Response {
  /** The response's lines, each literal's place kept as its `{n}`. */
  text: string;
  /** Its literals' bytes, in order. */
  literals: Buffer[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** An IMAP date ("9-Dec-2026") for SEARCH SINCE. */
export function imapDate(d: Date): string {
  return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

/** An INTERNALDATE ("10-Dec-2026 14:02:11 +0200") as a Date, or null. */
export function internalDate(s: string): Date | null {
  const m = s.match(/(\d{1,2})-(\w{3})-(\d{4}) (\d\d:\d\d:\d\d) ([+-]\d{4})/);
  if (!m) return null;
  const t = Date.parse(`${m[1]} ${m[2]} ${m[3]} ${m[4]} ${m[5]}`);
  return Number.isNaN(t) ? null : new Date(t);
}

/** A string as an IMAP quoted string; one that can't be quoted (a line break, a non-ASCII character) throws. */
export function quoted(s: string): string {
  if (/[\r\n\0]/.test(s) || /[^\x20-\x7e]/.test(s)) throw new Error("the user name or password has a character IMAP can't send");
  return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

class Connection {
  private buf = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private ended: Error | null = null;
  private tags = 0;

  constructor(private readonly socket: Socket) {
    socket.on("data", (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.wake?.();
    });
    socket.on("error", (e) => {
      this.ended ??= e;
      this.wake?.();
    });
    socket.on("close", () => {
      this.ended ??= new Error("the mail server closed the connection");
      this.wake?.();
    });
  }

  private async more(): Promise<void> {
    if (this.ended) throw this.ended;
    await new Promise<void>((resolve) => (this.wake = resolve));
    this.wake = null;
    if (this.ended && this.buf.length === 0) throw this.ended;
  }

  /** One response: a line, and the literals ("{n}" then n bytes) it carries, whole. */
  async read(): Promise<Response> {
    let text = "";
    const literals: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const nl = this.buf.indexOf("\r\n", offset);
      if (nl < 0) {
        await this.more();
        continue;
      }
      const line = this.buf.subarray(offset, nl).toString("latin1");
      const literal = line.match(/\{(\d+)\+?\}$/);
      if (literal) {
        const start = nl + 2;
        const end = start + Number(literal[1]);
        if (this.buf.length < end) {
          await this.more();
          continue;
        }
        text += `${line}\r\n`;
        literals.push(Buffer.from(this.buf.subarray(start, end)));
        offset = end;
        continue;
      }
      text += line;
      this.buf = this.buf.subarray(nl + 2);
      return { text, literals };
    }
  }

  /** Sends a command and gives back its untagged responses; one that ends NO or BAD throws with the server's words. */
  async command(command: string): Promise<Response[]> {
    const tag = `c${++this.tags}`;
    this.socket.write(`${tag} ${command}\r\n`);
    const untagged: Response[] = [];
    for (;;) {
      const r = await this.read();
      if (r.text.startsWith(`${tag} `)) {
        const status = r.text.slice(tag.length + 1);
        if (!/^OK\b/i.test(status)) throw new Error(`the mail server said: ${status.replace(/^(?:NO|BAD)\s*/i, "").replace(/^\[[^\]]*\]\s*/, "") || status}`);
        return untagged;
      }
      untagged.push(r);
    }
  }

  close(): void {
    try {
      this.socket.write(`c${++this.tags} LOGOUT\r\n`);
    } catch {
      // Gone already.
    }
    this.socket.end();
    this.socket.destroy();
  }
}

/**
 * The INBOX's messages the server got since `since`, newest first, at most `max`, read-only: the ones
 * `known` has (read before, by UID) without their content, the others whole (to MAX_MESSAGE_BYTES).
 */
export async function imapRecent(
  server: ImapServer,
  login: { user: string; password: string },
  o: { since: Date; max?: number; known?: (id: string) => Date | undefined; signal?: AbortSignal },
): Promise<RawMessage[]> {
  o.signal?.throwIfAborted();
  const socket = server.tls ? secure({ host: server.host, port: server.port, servername: server.host }) : plain({ host: server.host, port: server.port });
  const imap = new Connection(socket);
  const stop = () => socket.destroy(new Error("stopped"));
  o.signal?.addEventListener("abort", stop, { once: true });
  try {
    const hello = await imap.read();
    if (!/^\* (?:OK|PREAUTH)\b/i.test(hello.text)) throw new Error(`the mail server would not talk: ${hello.text.slice(0, 120)}`);
    if (!/^\* PREAUTH\b/i.test(hello.text)) await imap.command(`LOGIN ${quoted(login.user)} ${quoted(login.password)}`);
    await imap.command("EXAMINE INBOX");
    // SINCE goes by the server's day: from the day before, and INTERNALDATE decides.
    const found = await imap.command(`UID SEARCH SINCE ${imapDate(new Date(o.since.getTime() - 86_400_000))}`);
    const uids = found
      .flatMap((r) => (/^\* SEARCH\b/i.test(r.text) ? r.text.replace(/^\* SEARCH/i, "").trim().split(/\s+/) : []))
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
      .sort((a, b) => a - b)
      .slice(-50);
    if (!uids.length) return [];
    const dated = (await imap.command(`UID FETCH ${uids.join(",")} (UID INTERNALDATE)`))
      .map((r) => ({ uid: r.text.match(/\bUID (\d+)/i)?.[1], at: internalDate(r.text.match(/INTERNALDATE "([^"]+)"/i)?.[1] ?? "") }))
      .filter((m): m is { uid: string; at: Date } => Boolean(m.uid) && m.at !== null && m.at.getTime() >= o.since.getTime())
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, o.max ?? 20);
    const fresh = dated.filter((m) => !o.known?.(m.uid));
    const bodies = new Map<string, Uint8Array>();
    if (fresh.length) {
      for (const r of await imap.command(`UID FETCH ${fresh.map((m) => m.uid).join(",")} (UID BODY.PEEK[]<0.${MAX_MESSAGE_BYTES}>)`)) {
        const uid = r.text.match(/\bUID (\d+)/i)?.[1];
        if (uid && r.literals[0]) bodies.set(uid, new Uint8Array(r.literals[0]));
      }
    }
    return dated.flatMap((m) => {
      const raw = bodies.get(m.uid) ?? null;
      if (!raw && !o.known?.(m.uid)) return [];
      return [{ id: m.uid, at: m.at, raw }];
    });
  } finally {
    o.signal?.removeEventListener("abort", stop);
    imap.close();
  }
}
