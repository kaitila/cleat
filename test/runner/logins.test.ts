// The sign-ins the runner runs (D0077): an agent's login as a child process (the fake one, login-fake.ts,
// which says what Claude Code's `auth login` says and signs nothing in), and a plugin's login() with
// the runner's context. Through Logins directly, and through the routes and the socket.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LoginResponse, LoginState, LoginTarget, PluginInfo, ServerMessage } from "../../src/shared/protocol";
import type { PluginLoginContext } from "../../src/plugin";
import { agentLogin, choicesOf, cleanLine, fakeAgentLogin, Logins, MAX_LINE, signInUrl, type AgentLogin, type PluginLogin } from "../../src/runner/logins";
import { connect, testRunner, type TestRunner } from "./helpers";

const runners: TestRunner[] = [];
afterAll(async () => {
  for (const r of runners) {
    await r.stop();
    rmSync(r.dir, { recursive: true, force: true });
  }
});

/** Waits until `check` holds, or fails after `ms`. */
async function until<T>(check: () => T | null | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = check();
    if (got) return got;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

/** Logins with a plugin whose login is `login`, the messages it sends, and what ended well. */
function harness(login: (ctx: PluginLoginContext) => Promise<string>, options: { agent?: AgentLogin | null; timeoutMs?: number } = {}) {
  const sent: ServerMessage[] = [];
  const done: LoginTarget[] = [];
  const contexts: PluginLoginContext[] = [];
  const plugin: PluginLogin = {
    title: "Mail",
    options: { who: "me" },
    dataDir: "/tmp/cleat-test-mail",
    login: (ctx) => {
      contexts.push(ctx);
      return login(ctx);
    },
  };
  const logins = new Logins({
    send: (m) => sent.push(m),
    agent: () => (options.agent === undefined ? fakeAgentLogin() : options.agent),
    plugin: (id) => (id === "mail" ? plugin : null),
    done: (t) => done.push(t),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
  return { logins, sent, done, contexts };
}

const started = (r: ReturnType<Logins["start"]>): LoginState => {
  if ("error" in r) throw new Error(r.error);
  return r.login;
};

describe("a plugin's login in the runner", () => {
  test("its questions wait for the page: text, secret and choice, then the link, lines and its own line at the end", async () => {
    const h = harness(async (ctx) => {
      const name = await ctx.input("Your name", { initial: "ann" });
      const secret = await ctx.input("A password", { secret: true, initial: "never shown" });
      const what = await ctx.input("Which?", { initial: "b", choices: [{ value: "a", label: "First" }, { value: "b" }] });
      await ctx.openUrl("https://accounts.example.com/auth?x=1&y=2");
      ctx.log("Waiting", 2, "seconds");
      return `signed in ${name} ${secret.length} ${what} ${ctx.options.who} ${ctx.dataDir}`;
    });
    const login = started(h.logins.start({ plugin: "mail" }));
    expect(login).toMatchObject({ title: "Mail", status: "running", target: { plugin: "mail" }, url: null, code: false });

    const q1 = await until(() => h.logins.get(login.id)?.question);
    expect(q1).toMatchObject({ text: "Your name", kind: "text", choices: [], initial: "ann" });
    expect(h.logins.answer(login.id, q1.id, "Ann")).toMatchObject({ question: null });

    const q2 = await until(() => h.logins.get(login.id)?.question);
    // A secret is offered nothing, and what is typed never shows.
    expect(q2).toMatchObject({ kind: "secret", initial: "" });
    h.logins.answer(login.id, q2.id, "hunter22");

    const q3 = await until(() => h.logins.get(login.id)?.question);
    expect(q3).toMatchObject({ kind: "choice", initial: "b", choices: [{ value: "a", label: "First" }, { value: "b", label: "b" }] });
    expect(h.logins.answer(login.id, q3.id, "c")).toEqual({ error: "that is not one of the choices", status: 400 });
    h.logins.answer(login.id, q3.id, "a");

    const end = await until(() => h.logins.get(login.id)?.status === "done" && h.logins.get(login.id));
    expect(end.result).toBe("signed in Ann 8 a me /tmp/cleat-test-mail");
    expect(end.url).toBe("https://accounts.example.com/auth?x=1&y=2");
    expect(end.open).toBe(true);
    expect(end.lines).toEqual(["Your name: Ann", "A password: given", "Which? First", "Opening the sign-in page in your browser.", "Waiting 2 seconds"]);
    expect(JSON.stringify(h.sent)).not.toContain("hunter22");
    expect(h.done).toEqual([{ plugin: "mail" }]);
    expect(h.sent.every((m) => m.type === "login")).toBe(true);
    expect((h.sent.at(-1) as { login: LoginState }).login.status).toBe("done");
  });

  test("an answer to another question, or after the end, is refused", async () => {
    const h = harness(async (ctx) => ctx.input("Name?"));
    const login = started(h.logins.start({ plugin: "mail" }));
    const q = await until(() => h.logins.get(login.id)?.question);
    expect(h.logins.answer(login.id, "not-it", "x")).toEqual({ error: "the sign-in is not asking that now", status: 409 });
    expect(h.logins.answer("nope", q.id, "x")).toEqual({ error: "no such sign-in", status: 404 });
    expect(h.logins.code(login.id, "abc")).toEqual({ error: "the sign-in is not waiting for a code", status: 409 });
    h.logins.answer(login.id, q.id, "x");
    await until(() => h.logins.get(login.id)?.status === "done");
    expect(h.logins.answer(login.id, q.id, "y")).toMatchObject({ status: 409 });
  });

  test("a login that throws fails with its reason; a link that isn't http is not taken", async () => {
    const h = harness(async (ctx) => {
      await ctx.openUrl("javascript:alert(1)");
      throw new Error("Google said no");
    });
    const login = started(h.logins.start({ plugin: "mail" }));
    const end = await until(() => h.logins.get(login.id)?.status === "failed" && h.logins.get(login.id));
    expect(end.result).toBe("Google said no");
    expect(end.url).toBeNull();
    expect(end.lines[0]).toContain("not opened");
    expect(h.done).toEqual([]);
  });

  test("cancel ends it at once and aborts its signal; a question waiting is answered with nothing", async () => {
    let answered: string | null = null;
    const h = harness(async (ctx) => {
      answered = await ctx.input("Name?");
      await new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("stopped"))));
      return "never";
    });
    const login = started(h.logins.start({ plugin: "mail" }));
    await until(() => h.logins.get(login.id)?.question);
    expect(h.logins.cancel(login.id)).toMatchObject({ status: "cancelled", question: null, result: "Cancelled." });
    expect(h.contexts[0]!.signal.aborted).toBe(true);
    await until(() => answered === "");
    // It stays cancelled, whatever the login does after.
    await Bun.sleep(20);
    expect(h.logins.get(login.id)?.status).toBe("cancelled");
    expect(h.done).toEqual([]);
  });

  test("one that waits too long is cancelled", async () => {
    const h = harness(async (ctx) => ctx.input("Name?"), { timeoutMs: 30 });
    const login = started(h.logins.start({ plugin: "mail" }));
    const end = await until(() => h.logins.get(login.id)?.status === "cancelled" && h.logins.get(login.id));
    expect(end.result).toContain("waited too long");
  });

  test("starting again while one runs gives back the same one; a plugin without a login is refused", async () => {
    const h = harness(async (ctx) => ctx.input("Name?"));
    const first = h.logins.start({ plugin: "mail" });
    const again = h.logins.start({ plugin: "mail" });
    expect("error" in first || "error" in again).toBe(false);
    if ("error" in first || "error" in again) return;
    expect(first.started).toBe(true);
    expect(again).toEqual({ login: first.login, started: false });
    expect(h.logins.start({ plugin: "other" })).toEqual({ error: "the other plugin has no sign-in" });
    h.logins.stop();
    expect(h.logins.get(first.login.id)?.status).toBe("cancelled");
  });
});

describe("an agent's login in the runner", () => {
  test("the link and the code box come from its output; the pasted code goes to its input; done is told", async () => {
    const h = harness(async () => "", {});
    const login = started(h.logins.start({ agent: "claude" }));
    expect(login).toMatchObject({ title: "Claude Code", open: true });
    const waiting = await until(() => h.logins.get(login.id)?.code && h.logins.get(login.id));
    expect(waiting.url).toBe("https://example.invalid/oauth/authorize?code=true&state=fake");
    expect(waiting.lines).toContain("Paste code here if prompted >");
    expect(h.logins.code(login.id, "two\nlines")).toEqual({ error: "the code is one line", status: 400 });
    expect(h.logins.code(login.id, "  good-code  ")).toMatchObject({ code: false });
    const end = await until(() => h.logins.get(login.id)?.status === "done" && h.logins.get(login.id));
    expect(end.result).toBe("Signed in to Claude Code.");
    expect(end.lines).toContain("Login successful.");
    expect(h.done).toEqual([{ agent: "claude" }]);
  });

  test("a code it refuses fails with its last line", async () => {
    const h = harness(async () => "");
    const login = started(h.logins.start({ agent: "codex" }));
    expect(login.title).toBe("Codex");
    await until(() => h.logins.get(login.id)?.code);
    h.logins.code(login.id, "bad");
    const end = await until(() => h.logins.get(login.id)?.status === "failed" && h.logins.get(login.id));
    expect(end.result).toBe("Codex's sign-in ended without signing in: OAuth error: Invalid code");
    expect(h.done).toEqual([]);
  });

  test("cancel kills it", async () => {
    const h = harness(async () => "");
    const login = started(h.logins.start({ agent: "claude" }));
    await until(() => h.logins.get(login.id)?.code);
    h.logins.cancel(login.id);
    await Bun.sleep(50);
    expect(h.logins.get(login.id)).toMatchObject({ status: "cancelled", code: false });
  });

  test("an agent that isn't there, or a program that can't start, says so", async () => {
    expect(harness(async () => "", { agent: null }).logins.start({ agent: "codex" })).toMatchObject({ error: expect.stringContaining("Codex is not installed") });
    const h = harness(async () => "", { agent: { cmd: ["/nonexistent/cleat-no-such-program"], opensBrowser: false } });
    const login = started(h.logins.start({ agent: "claude" }));
    const end = await until(() => h.logins.get(login.id)?.status === "failed" && h.logins.get(login.id));
    expect(end.result).toContain("could not start");
  });

  test("the commands: Claude Code's auth login; Codex's login, which opens the browser itself except from WSL", () => {
    expect(agentLogin("claude", "macos", "/x/claude", "/x/codex")).toEqual({ cmd: ["/x/claude", "auth", "login"], opensBrowser: false });
    expect(agentLogin("claude", "linux", null, null).cmd[0]).toBe("claude");
    expect(agentLogin("codex", "macos", "/x/claude", "/x/codex")).toEqual({ cmd: ["/x/codex", "login"], opensBrowser: true });
    expect(agentLogin("codex", "windows-wsl", null, "/x/codex").opensBrowser).toBe(false);
  });
});

describe("reading the output", () => {
  test("signInUrl takes the first http(s) link that isn't a local callback, trailing punctuation off", () => {
    expect(signInUrl("Starting local login server on http://localhost:1455. Go to https://auth.openai.com/oauth?x=1.")).toBe("https://auth.openai.com/oauth?x=1");
    expect(signInUrl("visit: https://claude.com/cai/oauth/authorize?code=true&a=b")).toBe("https://claude.com/cai/oauth/authorize?code=true&a=b");
    expect(signInUrl("http://127.0.0.1:9/ and nothing else")).toBeNull();
    expect(signInUrl("https://user:pw@example.com/")).toBeNull();
    expect(signInUrl("no link")).toBeNull();
  });

  test("cleanLine drops colours and control characters, and cuts long lines", () => {
    expect(cleanLine("\x1b[1mBold\x1b[0m and \x1b]8;;https://x\x07link\x1b]8;;\x07\x07  ")).toBe("Bold and link");
    expect(cleanLine("x".repeat(MAX_LINE + 10))).toHaveLength(MAX_LINE);
  });

  test("choicesOf keeps usable choices once each, a label or the value", () => {
    expect(choicesOf(undefined)).toEqual([]);
    expect(choicesOf({ choices: [{ value: "a" }, { value: "a", label: "again" }, { value: "" }, { value: "b", label: " B " }] })).toEqual([
      { value: "a", label: "a" },
      { value: "b", label: "B" },
    ]);
  });
});

describe("the routes", () => {
  async function runner(): Promise<TestRunner> {
    const r = testRunner();
    runners.push(r);
    await r.pluginsLoaded;
    return r;
  }

  async function postJson(r: TestRunner, path: string, body: unknown): Promise<{ status: number; body: { login?: LoginState; error?: string } }> {
    const res = await r.post(path, body);
    return { status: res.status, body: (await res.json()) as { login?: LoginState; error?: string } };
  }

  test("an agent's login with the fake agent: started, followed on the socket, and given its code", async () => {
    const r = await runner();
    const ws = await connect(r);
    const first = await postJson(r, "/api/logins", { agent: "claude" });
    expect(first.status).toBe(201);
    const id = first.body.login!.id;
    expect((await postJson(r, "/api/logins", { agent: "claude" })).status).toBe(200);
    await ws.waitFor((m) => m.type === "login" && m.login.id === id && m.login.code);
    const got = (await (await r.get(`/api/logins/${id}`)).json()) as LoginResponse;
    expect(got.login.url).toContain("https://example.invalid/");
    expect((await postJson(r, `/api/logins/${id}/code`, { code: "abc" })).status).toBe(200);
    await ws.waitFor((m) => m.type === "login" && m.login.id === id && m.login.status === "done");
    ws.close();
  });

  test("a plugin's login: Connect beside it, its question answered, the list says it signed in", async () => {
    const r = await runner();
    const dir = join(r.config.pluginsDir, "mail");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "plugin.ts"),
      `import { existsSync, writeFileSync } from "node:fs";
export default {
  title: "Mail",
  view: async () => ({ sections: [] }),
  login: async (ctx) => { const pick = await ctx.input("Which?", { choices: [{ value: "x", label: "X" }] }); writeFileSync(ctx.dataDir + "/ok", pick); return "connected " + pick; },
  signedIn: (ctx) => existsSync(ctx.dataDir + "/ok"),
};`,
    );
    await r.post("/api/plugins/reload", {});
    const listed = ((await (await r.get("/api/plugins")).json()) as { plugins: PluginInfo[] }).plugins.find((p) => p.id === "mail");
    expect(listed).toMatchObject({ login: true, signedIn: false });
    const ws = await connect(r);
    const start = await postJson(r, "/api/logins", { plugin: "mail" });
    expect(start.status).toBe(201);
    const id = start.body.login!.id;
    const asked = (await ws.waitFor((m) => m.type === "login" && m.login.question !== null)) as { login: LoginState };
    expect((await postJson(r, `/api/logins/${id}/answer`, { question: asked.login.question!.id, value: "nope" })).status).toBe(400);
    expect((await postJson(r, `/api/logins/${id}/answer`, { question: asked.login.question!.id, value: "x" })).status).toBe(200);
    const end = (await ws.waitFor((m) => m.type === "login" && m.login.status === "done")) as { login: LoginState };
    expect(end.login.result).toBe("connected x");
    // The list is sent again, signed in now.
    await ws.waitFor((m) => m.type === "plugins" && m.plugins.some((p) => p.id === "mail" && p.signedIn === true));
    ws.close();
  });

  test("cancel through the route; bad bodies and unknown ones are refused", async () => {
    const r = await runner();
    const start = await postJson(r, "/api/logins", { agent: "codex" });
    const id = start.body.login!.id;
    expect((await postJson(r, `/api/logins/${id}/cancel`, {})).body.login?.status).toBe("cancelled");
    expect((await postJson(r, "/api/logins", {})).status).toBe(400);
    expect((await postJson(r, "/api/logins", { agent: "gpt" })).status).toBe(400);
    expect((await postJson(r, "/api/logins", { agent: "claude", plugin: "calendar" })).status).toBe(400);
    expect((await postJson(r, "/api/logins", { plugin: "nope" })).status).toBe(404);
    expect((await r.get("/api/logins/00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await postJson(r, "/api/logins/00000000-0000-0000-0000-000000000000/cancel", {})).status).toBe(404);
    expect((await postJson(r, `/api/logins/${id}/answer`, { question: 1 })).status).toBe(400);
    // The built-in Calendar has a login, and is listed so, not signed in.
    const calendar = ((await (await r.get("/api/plugins")).json()) as { plugins: PluginInfo[] }).plugins.find((p) => p.id === "calendar");
    expect(calendar).toMatchObject({ login: true, signedIn: false });
  });

  test("a request from another site is refused, as every route's is", async () => {
    const r = await runner();
    const res = await fetch(`${r.url}/api/logins`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ agent: "claude" }) });
    expect(res.status).toBe(403);
  });
});
