// A small reader of mail messages (RFC 5322 and MIME): what the codes plugin needs of one, its sender,
// subject, date and its text and HTML, from the whole message as Gmail (format=raw) and IMAP give it.
// Lenient: a message cut short, or with parts it doesn't know, still gives what it has.

export interface Mail {
  /** The sender's name ("GitHub"), else their address. */
  from: string;
  /** The sender's address, lower-cased ("noreply@github.com"), or "". */
  address: string;
  subject: string;
  /** When it was sent (its Date header), or null. */
  date: Date | null;
  /** Its text/plain parts, joined. */
  text: string;
  /** Its text/html parts, joined. */
  html: string;
}

/** Bytes as a string of one character per byte (latin1): how the structure is read before charsets apply. */
const binary = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const bytesOf = (s: string) => Buffer.from(s, "latin1");

/** Text of bytes in a charset; an unknown charset is read as UTF-8. */
export function decodeText(bytes: Uint8Array, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset.trim().toLowerCase() || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** Quoted-printable (RFC 2045) as bytes. */
export function quotedPrintable(s: string): Uint8Array {
  const out: number[] = [];
  const text = s.replace(/=\r?\n/g, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "=" && /^[0-9a-f]{2}$/i.test(text.slice(i + 1, i + 3))) {
      out.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(text.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

/** A header's encoded words (RFC 2047, "=?utf-8?B?...?="), decoded. */
export function decodeWords(value: string): string {
  return (
    value
      // Whitespace between two encoded words is not part of the text.
      .replace(/(=\?[^?]+\?[bq]\?[^?]*\?=)\s+(?==\?[^?]+\?[bq]\?[^?]*\?=)/gi, "$1")
      .replace(/=\?([^?*]+)(?:\*[^?]+)?\?([bq])\?([^?]*)\?=/gi, (_all, charset: string, how: string, data: string) => {
        const bytes = how.toLowerCase() === "b" ? Buffer.from(data, "base64") : quotedPrintable(data.replace(/_/g, " "));
        return decodeText(bytes, charset);
      })
  );
}

/** The headers of a header block, unfolded, by lower-cased name (the first of each). */
export function parseHeaders(block: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of block.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return headers;
}

/** A header's value and its parameters: `text/plain; charset="utf-8"` is "text/plain" and { charset: "utf-8" }. */
export function parseParams(value: string): { value: string; params: Record<string, string> } {
  const [first = "", ...rest] = value.split(";");
  const params: Record<string, string> = {};
  for (const part of rest) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    params[part.slice(0, eq).trim().toLowerCase()] = part
      .slice(eq + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
  }
  return { value: first.trim().toLowerCase(), params };
}

/** "GitHub <noreply@github.com>": the name (else the address) and the address. */
export function parseFrom(value: string): { name: string; address: string } {
  const decoded = decodeWords(value);
  const angle = decoded.match(/^\s*"?(.*?)"?\s*<([^>]+)>/);
  if (angle) {
    const address = angle[2]!.trim().toLowerCase();
    return { name: angle[1]!.trim() || address, address };
  }
  const bare = decoded.match(/[^\s<>"]+@[^\s<>"]+/)?.[0]?.toLowerCase() ?? "";
  return { name: bare || decoded.trim(), address: bare };
}

interface Leaves {
  text: string[];
  html: string[];
}

/** Collects the text and HTML of a part (a whole message, or one of a multipart's), at most `depth` deep. */
function walk(part: string, into: Leaves, depth: number): void {
  // A part may have no headers at all (RFC 2046: then it is text/plain): its first line is empty.
  const bare = /^\r?\n/.test(part);
  const split = bare ? 0 : part.search(/\r?\n\r?\n/);
  const head = bare ? "" : split < 0 ? part : part.slice(0, split);
  const body = bare ? part.replace(/^\r?\n/, "") : split < 0 ? "" : part.slice(split).replace(/^\r?\n\r?\n/, "");
  const headers = parseHeaders(head);
  const type = parseParams(headers.get("content-type") ?? "text/plain");
  if (type.value.startsWith("multipart/")) {
    const boundary = type.params.boundary;
    if (!boundary || depth <= 0) return;
    const pieces = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:--)?[ \\t]*(?:\\r?\\n|$)`));
    // The preamble before the first boundary is not a part.
    for (const piece of pieces.slice(1)) if (piece.trim()) walk(piece, into, depth - 1);
    return;
  }
  if (type.value === "message/rfc822") return walk(body, into, depth - 1);
  if (type.value !== "text/plain" && type.value !== "text/html") return;
  if (/attachment/i.test(headers.get("content-disposition") ?? "")) return;
  const encoding = (headers.get("content-transfer-encoding") ?? "").trim().toLowerCase();
  const bytes = encoding === "base64" ? Buffer.from(body.replace(/[^a-z0-9+/=]/gi, ""), "base64") : encoding === "quoted-printable" ? quotedPrintable(body) : bytesOf(body);
  const text = decodeText(bytes, type.params.charset ?? "utf-8");
  (type.value === "text/html" ? into.html : into.text).push(text);
}

/** A whole message, as its bytes (or a string of them), read. */
export function parseMail(raw: Uint8Array | string): Mail {
  const s = typeof raw === "string" ? raw : binary(raw);
  const split = s.search(/\r?\n\r?\n/);
  const headers = parseHeaders(split < 0 ? s : s.slice(0, split));
  const leaves: Leaves = { text: [], html: [] };
  walk(s, leaves, 8);
  // A header may hold UTF-8 as it is (RFC 6532), read here a byte a character so far.
  const header = (name: string) => {
    const v = headers.get(name) ?? "";
    return /[\x80-\xff]/.test(v) ? decodeText(bytesOf(v)) : v;
  };
  const from = parseFrom(header("from"));
  const sent = Date.parse(headers.get("date") ?? "");
  return {
    from: from.name,
    address: from.address,
    subject: decodeWords(header("subject")).replace(/\s+/g, " ").trim(),
    date: Number.isNaN(sent) ? null : new Date(sent),
    text: leaves.text.join("\n"),
    html: leaves.html.join("\n"),
  };
}
