// What a sign-in mail is for: its one-time code and its sign-in link, found with plain rules (D0076).
// No model reads the mail. Each candidate is scored by what is around it ("Your code is", a line of
// its own, the subject), and what looks like a year, an amount or an order number loses.

import type { Mail } from "./mime";

export interface Found {
  /** The code as the mail shows it ("123 456"). */
  code?: string;
  /** The code to paste: its digits and letters only ("123456"). */
  copy?: string;
  /** The sign-in link and the words on it ("Sign in to Example"). */
  link?: { url: string; label: string };
}

/** Words that make a mail one about signing in or verifying, in English, Finnish, Swedish, German and a few more. */
const ABOUT =
  /\b(?:codes?|passcode|otp|pin|one[- ]time|verif(?:y|ication)|security|sign(?:ing)?[- ]?in|log(?:ging)?[- ]?in|login|2fa|two[- ](?:factor|step)|authenticat\w*|confirm\w*|magic link)\b|koodi|tunnusluku|vahvist|kertakäyt|kirjau|tunnistau|\bkod(?:en)?\b|verifier|bekräft|logga in|inloggning|bestätig|anmeld|código|codice|connexion/i;
/** Words that say a code follows (or comes before). */
const CODE_WORD = /\bcodes?\b|passcode|\botp\b|\bpin\b|koodi|tunnusluku|\bkod(?:en)?\b|código|codice/i;
/** Before an amount, an order or an invoice number. */
const NOT_BEFORE = /(?:[$€£¥]|\b(?:eur|usd|gbp|sek|kr|nr|no|order|invoice|tilaus|lasku|ref|reference|id|ticket|case|account|tili|phone|tel|puh)\b[^\w]{0,3}|#)\s*$/i;
/** After an amount or a share. */
const NOT_AFTER = /^\s*(?:[$€£¥%]|(?:eur|usd|gbp|sek|kr)\b)/i;

/** Words on a link that signs in. */
const LINK_WORDS =
  /\b(?:sign(?:ing)?[\s-]?(?:me\s)?in|log(?:ging)?[\s-]?(?:me\s)?in|login|log[\s-]?on|magic[\s-]?link|verify|confirm|continue|access|open|join|accept|activate|approve)\b|kirjau|vahvist|jatka|hyväksy|logga in|inloggning|bekräfta|anmeld|bestätig|connexion|connecter/i;
/** A link's address that signs in. */
const LINK_PATH = /login|log-in|signin|sign-in|sign_in|magic|verify|verification|confirm|auth|token|session|otp|passwordless|callback|activate/i;
/** A link that is never the sign-in one. */
const NOT_LINK =
  /unsubscribe|opt-?out|preferences|privacy|terms|policy|\bhelp\b|support|faq|view (?:it |this )?(?:in|on) (?:your |a )?(?:browser|web)|view online|manage (?:your )?(?:email|notification)|not you|wasn.?t you|didn.?t (?:request|ask)|report|secure your account|block/i;
/** A link that is about a password, not signing in. */
const PASSWORD = /password|reset|salasana/i;

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", amp: "&", zwnj: "", zwj: "", shy: "" };

/** HTML entities decoded, in one pass ("&amp;lt;" is "&lt;"). */
export function entities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** HTML as plain text: blocks on lines of their own, no styles or scripts. */
export function htmlText(html: string): string {
  return entities(
    html
      .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>|<\/?(?:p|div|tr|td|th|table|li|ul|ol|h[1-6]|center|blockquote)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[​-‍⁠﻿­͏]/g, "")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** The links of an HTML body, with their words (an image's alt when it has no words). */
export function htmlLinks(html: string): { url: string; label: string }[] {
  const links: { url: string; label: string }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = m[1]!.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!href) continue;
    const url = entities((href[1] ?? href[2] ?? href[3] ?? "").trim());
    const alt = m[2]!.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const label = htmlText(m[2]!) || entities(alt?.[1] ?? alt?.[2] ?? "").trim();
    links.push({ url, label: label.replace(/\s+/g, " ") });
  }
  return links;
}

const isWeb = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
};

const URLS = /\bhttps?:\/\/[^\s<>"')\]]+/gi;

interface Candidate {
  shown: string;
  copy: string;
  score: number;
  at: number;
}

/** The one-time code of a mail's subject and text, or null. */
export function findCode(subject: string, text: string): { shown: string; copy: string } | null {
  if (!ABOUT.test(subject) && !ABOUT.test(text)) return null;
  // Links and addresses hold numbers that are no codes.
  const clean = (s: string) => s.replace(URLS, " ").replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ");
  const lines = [clean(subject), ...clean(text).split(/\r?\n/)].map((l) => l.trim());
  const candidates: Candidate[] = [];
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    // The line before, skipping empty ones: "Your code:" then the code on its own.
    let prev = "";
    for (let j = i - 1; j >= 1 && !prev; j--) prev = lines[j]!;
    const near = `${prev}\n${line}`;
    const patterns: [RegExp, (m: RegExpMatchArray) => string][] = [
      [/(?<![\w.,/:+#-])(\d{4,8})(?![\w%€$£]|[.,/:-]\d)/g, (m) => m[1]!],
      [/(?<![\w.,/:+#-])(\d{3})[ -](\d{3})(?![\w%€$£]|[ .,/:-]?\d)/g, (m) => m[1]! + m[2]!],
      [/(?<![\w-])((?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{3,4}-?[A-Z0-9]{3,4})(?![\w-])/g, (m) => m[1]!.replace(/-/g, "")],
    ];
    for (const [re, copyOf] of patterns) {
      for (const m of line.matchAll(re)) {
        const shown = m[0]!;
        const copy = copyOf(m);
        if (copy.length < 4 || copy.length > 8) continue;
        let score = 0;
        // "Your code is", on its line or the one before; else signing in said on its own line ("Use 123456 to sign in").
        if (CODE_WORD.test(near)) score += 3;
        else if (ABOUT.test(line)) score += 2;
        else if (ABOUT.test(prev)) score += 1;
        if (line === shown) score += 2;
        // The subject counts only when it says code: "Booking confirmed: room 4021" has none.
        if (i === 0 && CODE_WORD.test(line)) score += 2;
        if (/^\d{6}$/.test(copy)) score += 1;
        if (/^(?:19|20)\d\d$/.test(copy)) score -= 4;
        if (NOT_BEFORE.test(line.slice(0, m.index))) score -= 4;
        if (NOT_AFTER.test(line.slice(m.index! + shown.length))) score -= 4;
        // A time ("12:30") or a date is caught by the patterns' edges; a word of letters alone is no code.
        candidates.push({ shown, copy, score, at: at++ });
      }
    }
  }
  const best = candidates.filter((c) => c.score >= 3).sort((a, b) => b.score - a.score || a.at - b.at)[0];
  return best ? { shown: best.shown, copy: best.copy } : null;
}

/** The sign-in link of a mail, or null. */
export function findLink(subject: string, text: string, html: string): { url: string; label: string } | null {
  if (!ABOUT.test(subject) && !ABOUT.test(text) && !ABOUT.test(htmlText(html))) return null;
  // A bare address has no words of its own: the words on its line stand for them. HTML mail can have
  // them too, written as text without an <a> ("Your sign-in link is https://…").
  const anchors = html ? htmlLinks(html) : [];
  const bare = [text, html ? htmlText(html) : ""].flatMap((body) =>
    body.split(/\r?\n/).flatMap((line) => [...line.matchAll(URLS)].map((m) => ({ url: m[0].replace(/[.,;:!?]+$/, ""), label: line.replace(URLS, " ").replace(/\s+/g, " ").trim() }))),
  );
  const links = [...anchors, ...bare.filter((b) => !anchors.some((a) => a.url === b.url))];
  let best: { url: string; label: string; score: number } | null = null;
  for (const { url, label } of links) {
    if (!isWeb(url) || NOT_LINK.test(label) || NOT_LINK.test(url)) continue;
    let score = 0;
    if (LINK_WORDS.test(label)) score += 3;
    if (LINK_PATH.test(new URL(url).pathname + new URL(url).search)) score += 2;
    if (PASSWORD.test(label)) score -= 3;
    if (score >= 3 && (!best || score > best.score)) best = { url, label, score };
  }
  return best ? { url: best.url, label: best.label } : null;
}

/** A mail's code and sign-in link, whichever it has. */
export function extract(mail: Mail): Found {
  const text = mail.text.trim() || htmlText(mail.html);
  const code = findCode(mail.subject, text);
  const link = findLink(mail.subject, text, mail.html);
  return {
    ...(code ? { code: code.shown, copy: code.copy } : {}),
    ...(link ? { link } : {}),
  };
}
