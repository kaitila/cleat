// The built-in Codes plugin (D0076): reading mail (mime.ts), finding codes and sign-in links in it
// (extract.ts), a small IMAP client against a fake server, the inboxes file, and the view over several
// inboxes. Every mail here is made up; nothing reaches Google or a mail server.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extract, findCode, findLink, htmlLinks, htmlText } from "../../plugins/codes/extract";
import { GMAIL_URL } from "../../plugins/codes/gmail";
import { imapDate, imapRecent, internalDate, quoted } from "../../plugins/codes/imap";
import { guessServer, type Inbox, INBOXES_FILE, inboxesRead, parseServer, readInboxes, withInbox, writeInboxes } from "../../plugins/codes/inboxes";
import { decodeWords, parseFrom, parseMail, quotedPrintable } from "../../plugins/codes/mime";
import plugin, { codesLogin, codesView, forgetSeen, minutesOf, NOT_SET_UP, type Reach } from "../../plugins/codes/plugin";
import type { PluginGoogle } from "../../src/plugin";
import { GMAIL_SCOPE, GoogleAccounts, readAccounts, withGrant, writeAccounts } from "../../src/runner/google-accounts";
import { account, CALENDAR_SCOPE, fakeGoogle, loginContext, staticGoogle } from "./google-fake";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "cleat-codes-"));
  dirs.push(d);
  return d;
};

/** A plain mail as its bytes would be. */
function mail(o: { from?: string; subject: string; text?: string; html?: string; date?: string }): string {
  const head = [`From: ${o.from ?? "Example <no-reply@service.example>"}`, `Subject: ${o.subject}`, `Date: ${o.date ?? "Thu, 10 Dec 2026 12:00:00 +0000"}`, "MIME-Version: 1.0"];
  if (o.html && o.text) {
    return [
      ...head,
      'Content-Type: multipart/alternative; boundary="b1"',
      "",
      "preamble",
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      o.text.replace(/=/g, "=3D"),
      "--b1",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(o.html).toString("base64").replace(/(.{76})/g, "$1\r\n"),
      "--b1--",
      "",
    ].join("\r\n");
  }
  const html = o.html !== undefined;
  return [...head, `Content-Type: text/${html ? "html" : "plain"}; charset=utf-8`, "", html ? o.html! : (o.text ?? "")].join("\r\n");
}

describe("mime", () => {
  test("reads a multipart message: quoted-printable text, base64 HTML, the sender and subject", () => {
    const m = parseMail(mail({ subject: "Hello", text: "Your code is 482913.\r\nA=B", html: "<p>Your code is <b>482913</b></p>" }));
    expect(m.from).toBe("Example");
    expect(m.address).toBe("no-reply@service.example");
    expect(m.subject).toBe("Hello");
    expect(m.text).toContain("Your code is 482913.");
    expect(m.text).toContain("A=B");
    expect(m.html).toContain("<b>482913</b>");
    expect(m.date?.toISOString()).toBe("2026-12-10T12:00:00.000Z");
  });

  test("decodes encoded words and raw UTF-8 headers", () => {
    expect(decodeWords("=?utf-8?B?VmFodmlzdHVza29vZGk=?= =?utf-8?Q?_on_t=C3=A4ss=C3=A4?=")).toBe("Vahvistuskoodi on tässä");
    expect(parseFrom('"Palvelu Oy" <Info@Palvelu.example>')).toEqual({ name: "Palvelu Oy", address: "info@palvelu.example" });
    expect(parseFrom("bare@service.example")).toEqual({ name: "bare@service.example", address: "bare@service.example" });
    const raw = Buffer.from("From: Säätiö <a@b.example>\r\nSubject: Kirjautumiskoodi\r\n\r\nKoodi: 1234", "utf8");
    const m = parseMail(new Uint8Array(raw));
    expect(m.from).toBe("Säätiö");
    expect(m.text).toBe("Koodi: 1234");
    expect(new TextDecoder().decode(quotedPrintable("a=3Db=\r\nc"))).toBe("a=bc");
  });

  test("a part with no headers is text/plain, its first paragraph kept", () => {
    const m = parseMail(["Subject: x", 'Content-Type: multipart/alternative; boundary="b"', "", "--b", "", "Your code is: 778899", "", "thanks", "--b--"].join("\r\n"));
    expect(m.text).toBe("Your code is: 778899\r\n\r\nthanks");
  });

  test("leaves attachments out and survives a message cut short", () => {
    const raw = ["Subject: x", 'Content-Type: multipart/mixed; boundary="z"', "", "--z", "Content-Type: text/plain", "", "body 1", "--z", "Content-Type: text/plain", "Content-Disposition: attachment", "", "attached 999999", "--z", "Content-Type: text/html", "", "<p>cut"].join("\r\n");
    const m = parseMail(raw);
    expect(m.text).toBe("body 1");
    expect(m.html).toBe("<p>cut");
  });
});

describe("finding codes", () => {
  const code = (subject: string, text: string) => findCode(subject, text)?.copy ?? null;

  test("a code after words that say so, in the subject, or on a line of its own", () => {
    expect(code("Your sign-in code", "Hi,\nYour verification code is 482913.\nIt expires in 10 minutes.")).toBe("482913");
    expect(code("482913 is your Example code", "Don't share it.")).toBe("482913");
    expect(code("Sign in to Example", "Enter this code:\n\n  731042  \n\nThanks")).toBe("731042");
    expect(code("Security code", "Your code: 123 456")).toBe("123456");
    expect(findCode("Security code", "Your code: 123 456")?.shown).toBe("123 456");
    expect(code("Verify your email", "Your one-time code is K7Q-2PX")).toBe("K7Q2PX");
    expect(code("Kirjautuminen", "Vahvistuskoodisi on 4821")).toBe("4821");
    expect(code("Inloggning", "Din kod är 559102")).toBe("559102");
  });

  test("not years, amounts, order numbers, times, dates, phone numbers or links", () => {
    expect(code("Your order 88231944 has shipped", "Order #88231944, total €1299. Thanks for 2026!")).toBeNull();
    expect(code("Newsletter", "Save 20% on 5000 items in 2026")).toBeNull();
    expect(code("Your sign-in code", "On 2026-12-10 at 12:30 you asked for a code. Call +358 40 1234567. Visit https://service.example/a/123456\nCode: 993311")).toBe("993311");
    expect(code("Invoice 4471", "Your invoice no. 447188 for $129.00 is attached")).toBeNull();
    expect(code("Your verification code", "Your code is 2026. Your real code is 640213")).toBe("640213");
  });

  test("signing in said on the code's own line is enough; a subject about signing in alone is not", () => {
    expect(code("Sign in to Acme", "Use 123456 to sign in. Expires in 10 minutes.")).toBe("123456");
    expect(code("Verify your email", "Enter 482913 to verify your email")).toBe("482913");
    expect(code("Booking confirmed: room 4021", "See you soon.")).toBeNull();
    expect(code("Order shipped, tracking 5551234 security", "")).toBeNull();
  });

  test("a mail about nothing like signing in has none", () => {
    expect(code("Lunch?", "Meet at 1200 by gate 4411")).toBeNull();
  });
});

describe("finding sign-in links", () => {
  const html = `<html><head><style>.a{color:red}</style></head><body>
    <a href="https://service.example/">Example</a>
    <p>Click below to sign in.</p>
    <a href="https://service.example/auth/magic?token=abc&amp;u=1" class="btn">Sign in to Example</a>
    <a href="https://service.example/settings/password">Reset your password</a>
    <a href="https://service.example/unsubscribe?u=1">Unsubscribe</a>
    <a href="mailto:help@service.example">Contact</a>
  </body></html>`;

  test("the button that signs in, its address unescaped; never unsubscribe or mailto", () => {
    expect(findLink("Your magic link", "", html)).toEqual({ url: "https://service.example/auth/magic?token=abc&u=1", label: "Sign in to Example" });
    expect(htmlLinks(html).map((l) => l.label)).toEqual(["Example", "Sign in to Example", "Reset your password", "Unsubscribe", "Contact"]);
    expect(htmlText(html)).not.toContain("color:red");
  });

  test("an image button by its alt; a bare link in a text mail by its address", () => {
    expect(findLink("Log in", "", `<a href="https://t.example/c/xyz"><img alt="Log in now" src="b.png"></a>`)?.url).toBe("https://t.example/c/xyz");
    expect(findLink("Confirm your email", "Open https://service.example/verify?t=1 to confirm", "")?.url).toBe("https://service.example/verify?t=1");
  });

  test("a bare link in an HTML mail without <a>, by the words on its line, in Finnish too", () => {
    const raw = [
      "From: noreply@koti.example",
      "Subject: Kirjautuminen Koti -palveluun",
      "Mime-Version: 1.0",
      "Content-Transfer-Encoding: 7bit",
      "Content-Type: text/html; charset=ascii",
      "",
      "Olet kirjautumassa Koti -palveluun. Kirjautumislinkkisi on https://asukas.koti.example/auth/redirect?token=abc123&u=9",
      "",
    ].join("\r\n");
    expect(extract(parseMail(raw)).link?.url).toBe("https://asukas.koti.example/auth/redirect?token=abc123&u=9");
    expect(findLink("Your sign-in link", "Here is your sign-in link: https://app.example/l/xyz.", "")?.url).toBe("https://app.example/l/xyz");
    // An <a> already found is not counted twice, and a bare footer address about nothing is not a sign-in link.
    expect(findLink("Sign in", "", `<p>Visit https://shop.example/</p><a href="https://app.example/login?t=1">Sign in</a>`)?.url).toBe("https://app.example/login?t=1");
  });

  test("none in a mail that isn't about signing in, none that is a javascript: link, none that is 'not you'", () => {
    expect(findLink("Weekly news", "", `<a href="https://news.example/open">Open the article</a>`)).toBeNull();
    expect(findLink("Sign in", "", `<a href="javascript:alert(1)">Sign in</a>`)).toBeNull();
    expect(findLink("New sign-in", "", `<a href="https://service.example/security/login-alert">Wasn't you? Secure your account</a>`)).toBeNull();
  });

  test("extract gives both a code and a link when a mail has both", () => {
    const m = parseMail(mail({ subject: "Sign in to Example", text: "Your code is 112233 or use the link.", html: `<p>Your code is 112233</p><a href="https://service.example/login/confirm?t=9">Log in</a>` }));
    expect(extract(m)).toEqual({ code: "112233", copy: "112233", link: { url: "https://service.example/login/confirm?t=9", label: "Log in" } });
  });
});

describe("inboxes", () => {
  test("saved readable by the person only, read back, one replaced by address and kind", () => {
    const dir = tempDir();
    expect(readInboxes(dir)).toEqual([]);
    const a: Inbox = { kind: "imap", email: "a@mail.example", host: "imap.mail.example", port: 993, user: "a@mail.example", password: "pw" };
    const b: Inbox = { kind: "gmail", email: "b@gmail.example" };
    writeInboxes(dir, withInbox(withInbox([], a), b));
    expect(statSync(join(dir, INBOXES_FILE)).mode & 0o777).toBe(0o600);
    expect(readInboxes(dir)).toEqual([a, b]);
    expect(withInbox([a, b], { ...a, password: "new" })).toEqual([{ ...a, password: "new" }, b]);
    writeFileSync(join(dir, INBOXES_FILE), JSON.stringify([a, { kind: "imap", email: "x" }, 5]));
    expect(readInboxes(dir)).toEqual([a]);
    // An old Gmail entry's grant is never read by the plugin: only its address (the runner imports the rest, D0081).
    writeFileSync(join(dir, INBOXES_FILE), JSON.stringify([{ kind: "gmail", email: "Old@Gmail.example", clientId: "c", clientSecret: "s", refreshToken: "r" }]));
    expect(readInboxes(dir)).toEqual([{ kind: "gmail", email: "old@gmail.example" }]);
    // A Gmail inbox the person took out keeps its mark (D0082); anything but true is not one.
    writeFileSync(join(dir, INBOXES_FILE), JSON.stringify([{ kind: "gmail", email: "Off@Gmail.example", off: true }, { kind: "gmail", email: "on@gmail.example", off: "yes" }]));
    expect(readInboxes(dir)).toEqual([{ kind: "gmail", email: "off@gmail.example", off: true }, { kind: "gmail", email: "on@gmail.example" }]);
  });

  test("read (D0082): every linked account's Gmail with Gmail access, save the ones taken out, then the IMAP ones", () => {
    const imap: Inbox = { kind: "imap", email: "a@mail.example", host: "imap.mail.example", port: 993, user: "a", password: "pw" };
    const linked = [account("me@gmail.example"), account("off@gmail.example"), account("cal@gmail.example", [CALENDAR_SCOPE])];
    const saved: Inbox[] = [imap, { kind: "gmail", email: "off@gmail.example", off: true }, { kind: "gmail", email: "unlinked@gmail.example" }];
    // Not linked (removed in Settings → Accounts): not read, whatever the file says.
    expect(inboxesRead(saved, linked, GMAIL_SCOPE)).toEqual([{ kind: "gmail", email: "me@gmail.example" }, imap]);
    expect(inboxesRead([], [], GMAIL_SCOPE)).toEqual([]);
  });

  test("guesses a known service's IMAP server, else imap.<domain>; reads host:port", () => {
    expect(guessServer("me@icloud.com")).toBe("imap.mail.me.com");
    expect(guessServer("me@fastmail.com")).toBe("imap.fastmail.com");
    expect(guessServer("me@company.example")).toBe("imap.company.example");
    expect(parseServer("imap.example.com")).toEqual({ host: "imap.example.com", port: 993 });
    expect(parseServer("Imap.Example.com:1993")).toEqual({ host: "imap.example.com", port: 1993 });
    expect(parseServer("not a host")).toBeNull();
  });
});

/** A fake IMAP server on 127.0.0.1 (no TLS) with these messages in INBOX, and what it was sent. */
function fakeImap(messages: { uid: number; date: string; raw: string }[], o: { password?: string } = {}) {
  const sent: string[] = [];
  const server = Bun.listen<{ buf: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(s) {
        s.data = { buf: "" };
        s.write("* OK fake IMAP ready\r\n");
      },
      data(s, chunk) {
        s.data.buf += Buffer.from(chunk).toString("latin1");
        let nl: number;
        while ((nl = s.data.buf.indexOf("\r\n")) >= 0) {
          const line = s.data.buf.slice(0, nl);
          s.data.buf = s.data.buf.slice(nl + 2);
          sent.push(line);
          const [tag, ...rest] = line.split(" ");
          const cmd = rest.join(" ");
          if (/^LOGIN /i.test(cmd)) {
            if (o.password && !cmd.endsWith(quoted(o.password))) s.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
            else s.write(`${tag} OK logged in\r\n`);
          } else if (/^EXAMINE INBOX/i.test(cmd)) s.write(`* ${messages.length} EXISTS\r\n${tag} OK [READ-ONLY] EXAMINE done\r\n`);
          else if (/^UID SEARCH/i.test(cmd)) s.write(`* SEARCH ${messages.map((m) => m.uid).join(" ")}\r\n${tag} OK done\r\n`);
          else if (/^UID FETCH [\d,]+ \(UID INTERNALDATE\)/i.test(cmd)) {
            const want = cmd.split(" ")[2]!.split(",").map(Number);
            for (const m of messages.filter((x) => want.includes(x.uid))) s.write(`* ${m.uid} FETCH (UID ${m.uid} INTERNALDATE "${m.date}")\r\n`);
            s.write(`${tag} OK done\r\n`);
          } else if (/^UID FETCH [\d,]+ \(UID BODY\.PEEK\[\]/i.test(cmd)) {
            const want = cmd.split(" ")[2]!.split(",").map(Number);
            for (const m of messages.filter((x) => want.includes(x.uid))) {
              const bytes = Buffer.from(m.raw, "utf8");
              s.write(`* ${m.uid} FETCH (UID ${m.uid} BODY[]<0> {${bytes.length}}\r\n`);
              s.write(bytes);
              s.write(")\r\n");
            }
            s.write(`${tag} OK done\r\n`);
          } else if (/^LOGOUT/i.test(cmd)) {
            s.write(`* BYE\r\n${tag} OK bye\r\n`);
            s.end();
          } else s.write(`${tag} BAD unknown\r\n`);
        }
      },
    },
  });
  return { port: server.port, sent, stop: () => server.stop(true) };
}

describe("imap", () => {
  test("dates and quoting", () => {
    expect(imapDate(new Date("2026-12-09T23:00:00Z"))).toBe("9-Dec-2026");
    expect(internalDate("10-Dec-2026 14:02:11 +0200")?.toISOString()).toBe("2026-12-10T12:02:11.000Z");
    expect(internalDate("nonsense")).toBeNull();
    expect(quoted('pa"ss\\word')).toBe('"pa\\"ss\\\\word"');
    expect(() => quoted("line\r\nbreak")).toThrow();
  });

  test("signs in, looks read-only, and fetches the recent messages whole, newest first", async () => {
    const now = new Date("2026-12-10T12:10:00Z");
    const server = fakeImap(
      [
        { uid: 7, date: "10-Dec-2026 11:00:00 +0000", raw: mail({ subject: "old", text: "Your code is 111111" }) },
        { uid: 8, date: "10-Dec-2026 12:05:00 +0000", raw: mail({ subject: "Your code", text: "Your code is 222222 ✓" }) },
        { uid: 9, date: "10-Dec-2026 14:08:00 +0200", raw: mail({ subject: "Your code", text: "Your code is 333333" }) },
      ],
      { password: 'p"w' },
    );
    try {
      const got = await imapRecent({ host: "127.0.0.1", port: server.port, tls: false }, { user: "a@mail.example", password: 'p"w' }, { since: new Date(now.getTime() - 15 * 60_000) });
      expect(got.map((m) => m.id)).toEqual(["9", "8"]);
      expect(parseMail(got[1]!.raw!).text).toBe("Your code is 222222 ✓");
      expect(server.sent.some((l) => /EXAMINE INBOX/.test(l))).toBe(true);
      expect(server.sent.some((l) => /BODY\.PEEK\[\]<0\.\d+>/.test(l))).toBe(true);
      expect(server.sent.some((l) => /\bSELECT\b|\bSTORE\b|BODY\[\]/.test(l.replace(/BODY\.PEEK\[\]/, "")))).toBe(false);

      // Read before: only their ids and times, no bodies fetched again.
      const before = server.sent.length;
      const again = await imapRecent({ host: "127.0.0.1", port: server.port, tls: false }, { user: "a@mail.example", password: 'p"w' }, { since: new Date(now.getTime() - 15 * 60_000), known: () => now });
      expect(again.map((m) => [m.id, m.raw])).toEqual([["9", null], ["8", null]]);
      expect(server.sent.slice(before).some((l) => /BODY\.PEEK/.test(l))).toBe(false);
    } finally {
      server.stop();
    }
  });

  test("a wrong password is the server's words, without the password", async () => {
    const server = fakeImap([], { password: "right" });
    try {
      const work = imapRecent({ host: "127.0.0.1", port: server.port, tls: false }, { user: "u", password: "wrong" }, { since: new Date() });
      expect(work).rejects.toThrow("the mail server said: Invalid credentials");
      await work.catch((e: Error) => expect(e.message).not.toContain("wrong"));
    } finally {
      server.stop();
    }
  });
});

/** A fake Google: the token endpoint and Gmail's list and get, with these raw messages. */
/** A fake Gmail API: the token is ctx.google's ("access-1"), never the plugin's. */
function fakeGmail(messages: { id: string; at: number; raw: string }[]) {
  const calls: string[] = [];
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (new Headers(init?.headers).get("authorization") !== "Bearer access-1") return json({ error: { message: "no auth" } }, 401);
    if (url.startsWith(`${GMAIL_URL}/messages?`)) {
      const after = Number(new URL(url).searchParams.get("q")!.match(/after:(\d+)/)![1]) * 1000;
      return json({ messages: messages.filter((m) => m.at >= after).map((m) => ({ id: m.id })) });
    }
    const one = url.match(/\/messages\/([\w-]+)\?format=raw$/);
    if (one) {
      const m = messages.find((x) => x.id === one[1])!;
      return json({ id: m.id, internalDate: String(m.at), raw: Buffer.from(m.raw).toString("base64url") });
    }
    if (url === `${GMAIL_URL}/profile`) return json({ emailAddress: "Me@Gmail.example" });
    return json({ error: { message: "unknown" } }, 404);
  };
  return { fetcher, calls };
}

describe("the view", () => {
  beforeEach(() => {
    forgetSeen();
  });
  const now = Date.parse("2026-12-10T12:10:00Z");
  const ctx = (dataDir: string, options: Record<string, unknown> = {}, google: PluginGoogle = staticGoogle([account("me@gmail.example")])) => ({ options, dataDir, signal: new AbortController().signal, google });

  test("is in memory only, with a hotkey and a quick refresh", () => {
    expect(plugin.keep).toBe(false);
    expect(plugin.refreshMs).toBe(15_000);
    expect(plugin.enabled).toBeUndefined();
  });

  test("with no inbox it says how to add one", async () => {
    expect(await codesView(ctx(tempDir(), {}, staticGoogle([])))).toEqual({ sections: [], note: NOT_SET_UP });
    expect(NOT_SET_UP).toBe("No inbox yet: link a Google account in Settings → Accounts, or add an IMAP inbox with Connect beside Codes.");
    // A linked account without Gmail access, or one taken out, is no inbox either.
    expect(await codesView(ctx(tempDir(), {}, staticGoogle([account("me@gmail.example", [CALENDAR_SCOPE])])))).toEqual({ sections: [], note: NOT_SET_UP });
    const off = tempDir();
    writeInboxes(off, [{ kind: "gmail", email: "me@gmail.example", off: true }]);
    const google = staticGoogle([account("me@gmail.example")]);
    expect(await codesView(ctx(off, {}, google))).toEqual({ sections: [], note: NOT_SET_UP });
    expect(google.asked).toEqual([]);
  });

  test("every inbox's codes and links together, newest first, and a line for an inbox that failed", async () => {
    const dir = tempDir();
    writeInboxes(dir, [
      { kind: "gmail", email: "me@gmail.example" },
      { kind: "imap", email: "me@icloud.example", host: "imap.icloud.example", port: 993, user: "me", password: "pw" },
      { kind: "imap", email: "broken@mail.example", host: "imap.mail.example", port: 993, user: "b", password: "pw" },
    ]);
    const google = fakeGmail([
      { id: "g1", at: now - 60_000, raw: mail({ from: "Shop <no-reply@shop.example>", subject: "Your Shop code", text: "Your code is 445566" }) },
      { id: "g2", at: now - 12 * 60_000, raw: mail({ from: "Forum <hi@forum.example>", subject: "Sign in to Forum", html: `<a href="https://forum.example/session/magic?t=1">Sign in</a>` }) },
      { id: "g3", at: now - 3 * 60_000, raw: mail({ subject: "Lunch?", text: "See you at 1200" }) },
    ]);
    const imapCalls: string[] = [];
    const reach: Reach = {
      fetcher: google.fetcher,
      imap: async (server) => {
        imapCalls.push(server.host);
        if (server.host === "imap.mail.example") throw new Error("the mail server said: Invalid credentials");
        return [{ id: "5", at: new Date(now - 5 * 60_000), raw: new Uint8Array(Buffer.from(mail({ from: "Bank <id@bank.example>", subject: "Kirjautumiskoodi", text: "Koodi:\n\n918273" }))) }];
      },
    };
    const view = await codesView(ctx(dir), reach, now);
    const rows = view.sections[0]!.rows;
    expect(rows.map((r) => [r.title, r.copy ?? null, r.tone ?? null])).toEqual([
      ["445566", "445566", "accent"],
      ["918273", "918273", null],
      ["Forum: Sign in", "https://forum.example/session/magic?t=1", "muted"],
    ]);
    expect(rows[0]!.detail).toBe("Shop · me@gmail.example");
    expect(rows[2]!.url).toBe("https://forum.example/session/magic?t=1");
    expect(rows.every((r) => r.task === undefined)).toBe(true);
    expect(view.sections[1]).toEqual({ title: "Couldn't read", rows: [{ title: "broken@mail.example", detail: "the mail server said: Invalid credentials", tone: "error" }] });
    expect(view.note).toContain("3 inboxes");
    expect(imapCalls).toEqual(["imap.icloud.example", "imap.mail.example"]);

    // Asked again, a message read before is not fetched again.
    const before = google.calls.filter((u) => u.includes("format=raw")).length;
    await codesView(ctx(dir), reach, now + 5_000);
    expect(google.calls.filter((u) => u.includes("format=raw")).length).toBe(before);
  });

  test("IMAP is signed in to at most every 30 s, and an inbox refused waits 15 minutes, unless added again with a new password", async () => {
    const dir = tempDir();
    const good: Inbox = { kind: "imap", email: "ok@mail.example", host: "imap.ok.example", port: 993, user: "ok", password: "pw" };
    const bad: Inbox = { kind: "imap", email: "bad@mail.example", host: "imap.bad.example", port: 993, user: "bad", password: "old" };
    writeInboxes(dir, [good, bad]);
    const calls: string[] = [];
    const reach: Reach = {
      fetcher: fakeGmail([]).fetcher,
      imap: async (server, login) => {
        calls.push(server.host);
        if (login.password === "old") throw new Error("the mail server said: Invalid credentials");
        return [{ id: "1", at: new Date(now - 60_000), raw: new Uint8Array(Buffer.from(mail({ subject: "Your code", text: "Your code is 246810" }))) }];
      },
    };
    expect((await codesView(ctx(dir), reach, now)).sections[0]!.rows.map((r) => r.copy)).toEqual(["246810"]);
    expect(calls).toEqual(["imap.ok.example", "imap.bad.example"]);

    // 15 s on: neither is asked; the code is still shown, the failure still said.
    const later = await codesView(ctx(dir), reach, now + 15_000);
    expect(calls).toHaveLength(2);
    expect(later.sections[0]!.rows.map((r) => r.copy)).toEqual(["246810"]);
    expect(later.sections[1]!.rows[0]!.detail).toBe("the mail server said: Invalid credentials (trying again in 15 min)");

    // 40 s on: the good one again, the refused one not.
    await codesView(ctx(dir), reach, now + 40_000);
    expect(calls).toEqual(["imap.ok.example", "imap.bad.example", "imap.ok.example"]);

    // Added again with a new password: tried at once.
    writeInboxes(dir, [good, { ...bad, password: "new" }]);
    await codesView(ctx(dir), reach, now + 45_000);
    expect(calls.at(-1)).toBe("imap.bad.example");
  });

  test("a Gmail inbox's token is the runner's for its address and Gmail's scope; one whose account was removed is not read", async () => {
    const dir = tempDir();
    // gone@ is in the file from before (D0081), but no longer linked: it isn't read, and nothing fails.
    writeInboxes(dir, [{ kind: "gmail", email: "me@gmail.example" }, { kind: "gmail", email: "gone@gmail.example" }]);
    const g = fakeGmail([{ id: "g1", at: now - 60_000, raw: mail({ subject: "Your code", text: "Your code is 112233" }) }]);
    const google = staticGoogle([account("me@gmail.example")]);
    const view = await codesView(ctx(dir, {}, google), { fetcher: g.fetcher, imap: async () => [] }, now);
    expect(google.asked).toEqual([["me@gmail.example", GMAIL_SCOPE]]);
    expect(view.sections.map((x) => x.rows.map((r) => r.copy))).toEqual([["112233"]]);
    expect(JSON.stringify(view)).not.toContain("gone@gmail.example");
    expect(g.calls.every((u) => !u.includes("gone"))).toBe(true);
  });

  test("minutes from the options, within bounds", () => {
    expect(minutesOf({})).toBe(15);
    expect(minutesOf({ minutes: 5 })).toBe(5);
    expect(minutesOf({ minutes: 0 })).toBe(1);
    expect(minutesOf({ minutes: 1e9 })).toBe(1440);
    expect(minutesOf({ minutes: "x" })).toBe(15);
  });
});

describe("adding inboxes", () => {
  /** A runner's store in a data folder, with Codes' folder in it, and a login over it. */
  function setup(answers: string[], g = fakeGoogle({ email: "me@gmail.example" })) {
    const data = tempDir();
    const dir = join(data, "plugins", "codes");
    const accounts = new GoogleAccounts({ dataDir: data, fetcher: g.fetcher, wanted: () => [CALENDAR_SCOPE, GMAIL_SCOPE], log: () => {} });
    const l = loginContext(accounts, g, { id: "codes", dataDir: dir, scopes: [GMAIL_SCOPE], answers });
    return { data, dir, g, accounts, ...l };
  }
  const noImap: Reach = { fetcher: fakeGmail([]).fetcher, imap: async () => [] };

  test("an IMAP inbox is tried, then saved beside the ones already there", async () => {
    const s = setup(["imap", "Me@iCloud.com", "", "", "app-pass"]);
    writeAccounts(s.data, withGrant([], "me@gmail.example", { clientId: "c", clientSecret: "s", refreshToken: "r", scopes: [GMAIL_SCOPE] }));
    writeInboxes(s.dir, [{ kind: "imap", email: "other@mail.example", host: "imap.mail.example", port: 993, user: "o", password: "p" }]);
    const tried: unknown[] = [];
    const reach: Reach = { fetcher: fakeGmail([]).fetcher, imap: async (server, login) => (tried.push({ server, login }), []) };
    const done = await codesLogin(s.ctx, reach);
    expect(s.asked[0]!.q).toBe("Codes reads me@gmail.example (Gmail), other@mail.example (IMAP).");
    // Empty answers take the server and user name offered.
    expect(tried).toEqual([{ server: { host: "imap.mail.me.com", port: 993, tls: true }, login: { user: "me@icloud.com", password: "app-pass" } }]);
    expect(done).toBe("Codes reads me@gmail.example (Gmail), other@mail.example (IMAP), me@icloud.com (IMAP).");
    // The linked account's Gmail is read without an entry: only the IMAP ones are saved.
    expect(readInboxes(s.dir).map((i) => `${i.kind}:${i.email}`)).toEqual(["imap:other@mail.example", "imap:me@icloud.com"]);
  });

  test("a Gmail account with none linked yet: linked inline, one consent for Calendar and Gmail; only the address is kept", async () => {
    const s = setup(["gmail"]);
    expect(await codesLogin(s.ctx, noImap)).toBe("Codes reads me@gmail.example (Gmail).");
    expect(s.asked.map((a) => a.q)).toEqual(["Codes reads no inbox yet.", "How should Cleat sign in to Google?"]);
    const consent = new URL(s.opened[0]!).searchParams;
    expect(consent.get("scope")!.split(" ").sort()).toEqual(["email", "openid", CALENDAR_SCOPE, GMAIL_SCOPE].sort());
    // Nothing is saved for it: a linked account with Gmail access is read as it is.
    expect(readInboxes(s.dir)).toEqual([]);
    expect(plugin.signedIn!({ id: "codes", options: {}, dataDir: s.dir, googleAccounts: s.accounts.list() })).toBe(true);
    expect(readFileSync(join(s.dir, INBOXES_FILE), "utf8")).not.toMatch(/refresh|secret|clientId/);
    // The grant is the runner's.
    expect(readAccounts(s.data).map((a) => [a.email, a.grants[0]!.refreshToken])).toEqual([["me@gmail.example", "refresh-1"]]);
  });

  test("a linked account is picked without a consent; one without Gmail access is asked for it on a yes", async () => {
    const s = setup(["gmail", "", "yes"]);
    writeAccounts(s.data, withGrant(withGrant([], "a@gmail.example", { clientId: "c", clientSecret: "s", refreshToken: "ra", scopes: [GMAIL_SCOPE] }), "b@gmail.example", { clientId: "c", clientSecret: "s", refreshToken: "rb", scopes: [CALENDAR_SCOPE] }));
    // a@ has Gmail but was taken out: offered first, picked, nothing opened.
    writeInboxes(s.dir, [{ kind: "gmail", email: "a@gmail.example", off: true }]);
    expect(await codesLogin(s.ctx, noImap)).toBe("Codes reads a@gmail.example (Gmail).");
    expect(s.asked[1]).toEqual({ q: "Which Google account's Gmail?", initial: "a@gmail.example", choices: ["a@gmail.example", "b@gmail.example", "link"] });
    expect(s.opened).toEqual([]);
    expect(readInboxes(s.dir)).toEqual([]);
    // b@ lacks Gmail: asked, then the consent for that account, its client again. a@, read now, isn't offered.
    s.g.state.email = "b@gmail.example";
    const again = loginContext(s.accounts, s.g, { id: "codes", dataDir: s.dir, scopes: [GMAIL_SCOPE], answers: ["gmail", "b@gmail.example", "yes"] });
    expect(await codesLogin(again.ctx, noImap)).toBe("Codes reads a@gmail.example (Gmail), b@gmail.example (Gmail).");
    expect(again.asked[1]!.choices).toEqual(["b@gmail.example", "link"]);
    expect(again.asked[2]!.q).toBe("b@gmail.example hasn't given Cleat access to its Gmail. Ask Google for it now?");
    expect(new URL(again.opened[0]!).searchParams.get("login_hint")).toBe("b@gmail.example");
    expect(readInboxes(s.dir)).toEqual([]);
  });

  test("an own OAuth client from the options is used without asking which", async () => {
    const g = fakeGoogle({ email: "me@gmail.example" });
    const data = tempDir();
    const dir = join(data, "plugins", "codes");
    const accounts = new GoogleAccounts({ dataDir: data, fetcher: g.fetcher, log: () => {} });
    const l = loginContext(accounts, g, { id: "codes", dataDir: dir, scopes: [GMAIL_SCOPE], answers: ["gmail"], options: { clientId: "opt-client", clientSecret: "opt-secret" } });
    await codesLogin(l.ctx, noImap);
    expect(l.asked.map((a) => a.q)).toEqual(["Codes reads no inbox yet."]);
    expect(new URL(l.opened[0]!).searchParams.get("client_id")).toBe("opt-client");
    expect(g.tokenPosts()[0]!.get("client_secret")).toBe("opt-secret");
    expect(accounts.list()).toEqual([expect.objectContaining({ email: "me@gmail.example", ownClient: true })]);
  });

  test("a failed try saves nothing, and remove takes one out", async () => {
    const reach: Reach = {
      fetcher: fakeGmail([]).fetcher,
      imap: async () => {
        throw new Error("the mail server said: Invalid credentials");
      },
    };
    const s = setup(["imap", "a@mail.example", "imap.mail.example", "a", "bad"]);
    expect(codesLogin(s.ctx, reach)).rejects.toThrow("Invalid credentials");
    expect(readInboxes(s.dir)).toEqual([]);
    writeInboxes(s.dir, [{ kind: "imap", email: "a@mail.example", host: "h", port: 993, user: "a", password: "p" }]);
    const r = setup(["remove", "imap:a@mail.example"]);
    writeInboxes(r.dir, [{ kind: "imap", email: "a@mail.example", host: "h", port: 993, user: "a", password: "p" }]);
    expect(await codesLogin(r.ctx, reach)).toBe("Codes reads no inbox now.");
    expect(readInboxes(r.dir)).toEqual([]);
    expect(JSON.parse(readFileSync(join(r.dir, INBOXES_FILE), "utf8"))).toEqual([]);
  });

  test("its questions are choices for Settings' dialog (D0077): what to do (stop reading only with an inbox), which inbox; signedIn follows the inboxes and linked accounts", async () => {
    const s = setup([]);
    const asked: { question: string; choices?: unknown }[] = [];
    const ctx = { ...s.ctx, input: async (question: string, o: { choices?: unknown } = {}) => (asked.push({ question, choices: o.choices }), asked.length === 1 ? "remove" : "imap:a@mail.example") };
    const signedIn = (googleAccounts = [account("me@gmail.example")]) => plugin.signedIn!({ id: "codes", options: {}, dataDir: s.dir, googleAccounts });
    // Nothing linked, nothing saved.
    expect(signedIn([])).toBe(false);
    expect(await codesLogin(ctx, noImap)).toBe("Codes reads no inbox.");
    expect(asked[0]!.question).toBe("Codes reads no inbox yet.");
    expect(asked[0]!.choices).toEqual([
      { value: "gmail", label: "Add a Gmail account" },
      { value: "imap", label: "Add an inbox over IMAP (iCloud, Fastmail, Yahoo…)" },
    ]);
    // A linked account with Gmail access is enough; one removed in Settings → Accounts, or without Gmail access, isn't.
    expect(signedIn()).toBe(true);
    expect(signedIn([account("me@gmail.example", [CALENDAR_SCOPE])])).toBe(false);
    writeInboxes(s.dir, [{ kind: "gmail", email: "me@gmail.example", off: true }]);
    expect(signedIn()).toBe(false);
    writeInboxes(s.dir, [{ kind: "imap", email: "a@mail.example", host: "h", port: 993, user: "a", password: "p" }]);
    expect(signedIn([])).toBe(true);
    asked.length = 0;
    expect(await codesLogin(ctx, noImap)).toBe("Codes reads no inbox now.");
    expect(asked[0]!.question).toBe("Codes reads a@mail.example (IMAP).");
    expect((asked[0]!.choices as { value: string; label: string }[]).at(-1)).toEqual({ value: "remove", label: "Stop reading an inbox" });
    expect(asked[1]).toEqual({ question: "Which inbox should Codes stop reading?", choices: [{ value: "imap:a@mail.example", label: "a@mail.example (IMAP)" }] });
    expect(signedIn([])).toBe(false);
  });

  test("a linked account's Gmail is read without Connect (D0082); stopping it marks it off, the account stays linked; adding it again reads it again", async () => {
    const s = setup(["remove", "gmail:me@gmail.example"]);
    writeAccounts(s.data, withGrant([], "me@gmail.example", { clientId: "c", clientSecret: "s", refreshToken: "r", scopes: [GMAIL_SCOPE] }));
    const signedIn = () => plugin.signedIn!({ id: "codes", options: {}, dataDir: s.dir, googleAccounts: s.accounts.list() });
    const g = fakeGmail([{ id: "g1", at: Date.parse("2026-12-10T12:09:00Z"), raw: mail({ subject: "Your code", text: "Your code is 556677" }) }]);
    const view = (google = staticGoogle(s.accounts.list())) => codesView({ options: {}, dataDir: s.dir, signal: new AbortController().signal, google }, { fetcher: g.fetcher, imap: async () => [] }, Date.parse("2026-12-10T12:10:00Z"));
    // No inboxes.json: signed in, and the view reads its Gmail.
    expect(signedIn()).toBe(true);
    forgetSeen();
    const reading = staticGoogle(s.accounts.list());
    expect((await view(reading)).sections[0]!.rows.map((r) => r.copy)).toEqual(["556677"]);
    expect(reading.asked).toEqual([["me@gmail.example", GMAIL_SCOPE]]);
    // Stop reading it: an off entry, not read any more, still linked.
    expect(await codesLogin(s.ctx, noImap)).toBe("Codes reads no inbox now.");
    expect(s.asked[1]).toEqual({ q: "Which inbox should Codes stop reading?", choices: ["gmail:me@gmail.example"] });
    expect(readInboxes(s.dir)).toEqual([{ kind: "gmail", email: "me@gmail.example", off: true }]);
    expect(signedIn()).toBe(false);
    const stopped = staticGoogle(s.accounts.list());
    expect(await view(stopped)).toEqual({ sections: [], note: NOT_SET_UP });
    expect(stopped.asked).toEqual([]);
    expect(s.accounts.list().map((a) => a.email)).toEqual(["me@gmail.example"]);
    // Added again: the off entry goes, no consent asked, read again.
    const again = loginContext(s.accounts, s.g, { id: "codes", dataDir: s.dir, scopes: [GMAIL_SCOPE], answers: ["gmail", "me@gmail.example"] });
    expect(await codesLogin(again.ctx, noImap)).toBe("Codes reads me@gmail.example (Gmail).");
    expect(again.opened).toEqual([]);
    expect(readInboxes(s.dir)).toEqual([]);
    expect(signedIn()).toBe(true);
  });
});
