// Answering and typing in the dock, in headless Chromium (D0093): `bun test/web/dock-answers-ui.ts`.
// One element per request, whatever the connection does; no press or key meant for something else
// allows a command; what is typed lands where the person is; the menus fit; the wings are as wide as
// their words. This machine only, as dock-ui.ts: skipped where there is no global playwright and in CI.
// The runner is real, on a free port with temp folders, with a driver of its own that asks what the
// script says. It goes on after a check that fails, and lists them all at the end.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDriver } from "../../src/runner/agent";
import { testRunner } from "../runner/helpers";

const PLAYWRIGHT = join(homedir(), ".bun", "install", "global", "node_modules", "playwright");
function skip(why: string): never {
  console.log(`dock-answers-ui: skipped (${why})`);
  process.exit(0);
}
// Playwright isn't a dependency of this project, so it has no types here.
type Any = any;
async function launch(): Promise<Any> {
  if (process.env.CI) skip("CI is set: no browser there");
  if (!existsSync(PLAYWRIGHT)) skip(`no playwright at ${PLAYWRIGHT}`);
  try {
    const playwright: Any = await import(PLAYWRIGHT);
    return await (playwright.chromium ?? playwright.default.chromium).launch();
  } catch (e) {
    skip(`no browser available: ${String((e as Error).message ?? e).split("\n")[0]}`);
  }
}
let passed = 0;
const failures: string[] = [];
function check(ok: unknown, what: string): void {
  console.log(`  ${ok ? "ok " : "NO "} ${what}`);
  if (ok) passed += 1;
  else failures.push(what);
}

const LONG = Array.from({ length: 61 }, (_, i) => `echo step ${i + 1}`).join("\n");
const CALLS: Record<string, { toolName: string; input: unknown; reason?: string }> = {
  push: { toolName: "Bash", input: { command: "git push" }, reason: "It opens the pull request" },
  wide: { toolName: "Bash", input: { command: "wwwwwwwww" } },
  long: { toolName: "Bash", input: { command: LONG }, reason: "It is the first command of its kind" },
  ask: { toolName: "AskUserQuestion", input: { mood: "unshown field", questions: Array.from({ length: 4 }, (_, q) => ({ question: `Question ${q + 1}?`, header: "x", options: ["One", "Two", "Three"].map((label) => ({ label, description: "What it means" })) })) } },
};
const sleep = (ms: number) => Bun.sleep(ms);
const driver: AgentDriver = {
  commands: async () => [],
  async *run(input) {
    yield { type: "session_id", id: input.resume ?? `fake-${crypto.randomUUID()}` };
    const word = input.prompt.split(" ")[0]!;
    if (word === "slow") {
      await sleep(1200);
      for (let i = 0; i < 2; i++) {
        yield { type: "event", event: { kind: "tool_use", toolUseId: `s${i}`, name: "Read", input: { file_path: `/tmp/s${i}.ts` } } };
        await sleep(300);
        yield { type: "event", event: { kind: "tool_result", toolUseId: `s${i}`, content: "read", isError: false } };
        for (const piece of ["It ", "goes ", "on "]) yield { type: "delta", text: piece };
      }
    }
    const ask = CALLS[word === "slow" ? input.prompt.split(" ")[1]! : word];
    if (ask) {
      const decision = await input.approve({ toolUseId: crypto.randomUUID(), ...ask });
      if (input.interrupt?.aborted) return;
      yield { type: "event", event: { kind: "assistant_text", text: `It was ${String(decision)}.` } };
    } else if (word === "busy") {
      // A turn that keeps saying something until it is stopped.
      for (let i = 0; i < 4000 && !input.interrupt?.aborted; i++) {
        yield { type: "event", event: { kind: "tool_use", toolUseId: `b${i}`, name: "Read", input: { file_path: `/tmp/__init__${i}.py` } } };
        yield { type: "event", event: { kind: "tool_result", toolUseId: `b${i}`, content: "read", isError: false } };
        await sleep(150);
      }
      if (input.interrupt?.aborted) return;
    } else {
      for (let i = 0; i < 3; i++) {
        yield { type: "event", event: { kind: "tool_use", toolUseId: `t${i}`, name: "Read", input: { file_path: `/tmp/a${i}.ts` } } };
        yield { type: "event", event: { kind: "tool_result", toolUseId: `t${i}`, content: "read", isError: false } };
      }
      yield { type: "event", event: { kind: "assistant_text", text: "Changed `__init__.py` and **two** others" } };
    }
    yield { type: "event", event: { kind: "result", ok: true } };
  },
} as AgentDriver;

const NOTCH = { width: 180, height: 38 };
const browser = await launch();
const shots = mkdtempSync(join(tmpdir(), "cleat-dock-answers-"));
const api = testRunner({ driver });
const start = async (prompt: string) => (await api.startSession(prompt)).id;
const list = async () => ((await (await api.get("/api/sessions")).json()) as { sessions: Any[] }).sessions;
async function until(id: string, status: string): Promise<void> {
  for (let i = 0; i < 150; i++) {
    if ((await list()).find((s) => s.id === id)?.status === status) return;
    await sleep(20);
  }
  throw new Error(`${id} did not become ${status}`);
}
const end = async (id: string) => {
  await api.post(`/api/sessions/${id}/stop`, {});
  await until(id, "idle");
};
const pageErrors: string[] = [];

/** A dock's page in the shell's window, and what the tests do on it. */
async function dock(notch: { width: number; height: number } | null = null) {
  const context = await browser.newContext({ viewport: { width: 960, height: 680 }, colorScheme: "dark", deviceScaleFactor: 2 });
  await context.addInitScript(() => {
    const w = window as Any;
    const Real = WebSocket;
    w.sockets = [];
    w.WebSocket = class extends Real { constructor(...a: [string]) { super(...a); w.sockets.push(this); } };
    if (w.top !== w) return;
    w.calls = [];
    w.cleatDock = { setState: (state: string, wings: boolean, size: Any) => void w.calls.push({ state, wings, size, at: performance.now() }), onChatKey: (f: unknown) => void (w.chatKey = f) };
    w.said = [];
    document.addEventListener("DOMContentLoaded", () => new MutationObserver(() => {
      const t = document.getElementById("pill-said")?.textContent ?? "";
      if (w.said.at(-1) !== t) w.said.push(t);
    }).observe(document.body, { childList: true, subtree: true, characterData: true }));
  });
  const page = await context.newPage();
  page.on("pageerror", (e: Error) => pageErrors.push(e.message));
  /** What was answered from this page: the decisions sent. */
  const sent: string[] = [];
  page.on("request", (r: Any) => r.method() === "POST" && /\/approvals\//.test(r.url()) && sent.push(JSON.parse(r.postData()).decision));
  await page.goto(`${api.url}/dock${notch ? `?notch=${notch.width}x${notch.height}` : ""}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  const state = () => page.locator("#island").getAttribute("data-state") as Promise<string>;
  const hover = async () => {
    await page.mouse.move(480, 60);
    await page.mouse.move(480, 8, { steps: 3 });
    await page.locator("#panel:not([hidden]):not(.leaving)").waitFor();
  };
  const leave = () => page.mouse.move(-40, 720);
  const closed = async () => {
    if ((await state()) === "open") {
      await leave();
      for (let i = 0; i < 4 && (await state()) === "open"; i++) await page.keyboard.press("Escape");
    }
    await page.waitForTimeout(700);
  };
  const reconnect = async () => {
    const n = await page.evaluate(() => {
      const w = window as Any;
      w.sockets.at(-1).close();
      return w.sockets.length;
    });
    await page.waitForFunction((n: number) => (window as Any).sockets.length > n && (window as Any).sockets.at(-1).readyState === 1, n);
    await page.waitForTimeout(500);
  };
  const row = (id: string) => page.locator(`.session-item[data-id="${id}"] > .session-row`);
  /** Lists the earlier ones too (D0100). */
  const unfold = async () => {
    await page.locator(".session-item, #sunk").first().waitFor();
    for (let i = 0; i < 2 && (await page.locator("#sunk").isVisible()); i++) await page.locator("#sunk").click();
  };
  /** Presses a row, from under the line of the earlier ones if it is there (D0100). */
  const press = async (id: string, options?: Any) => {
    if ((await row(id).count()) === 0) await unfold();
    await row(id).click(options);
  };
  const view = () => page.locator("#panel").getAttribute("data-view") as Promise<string>;
  const focus = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName) as Promise<string>;
  const shot = (name: string) => page.screenshot({ path: join(shots, `${name}.png`) });
  const box = (sel: string) => page.locator(sel).first().boundingBox() as Promise<{ x: number; y: number; width: number; height: number }>;
  return { context, page, sent, state, hover, leave, closed, reconnect, row, press, unfold, view, focus, shot, box };
}

async function part(name: string, run: () => Promise<void>): Promise<void> {
  console.log(name);
  try {
    await run();
  } catch (e) {
    check(false, `${name}: ${String((e as Error).message).split("\n").slice(0, 4).join(" ")}`);
  }
}

try {
  const calm = await start("just words");
  await until(calm, "idle");

  await part("One element per request, whatever the connection does", async () => {
    const d = await dock();
    const push = await start("push it");
    await until(push, "waiting_approval");
    await d.hover();
    const asks = d.page.locator("#sessions .ask");
    await asks.first().waitFor();
    for (let i = 0; i < 3; i++) await d.reconnect();
    check((await asks.count()) === 1 && (await d.page.locator("#sessions .ask button.primary").count()) === 1, `after three reconnects the row has one Allow (${await asks.count()})`);
    await d.page.waitForTimeout(700);
    await asks.first().locator("button.primary").click();
    await until(push, "idle");
    await d.page.waitForTimeout(400);
    check((await asks.count()) === 0 && d.sent.join() === "allow", `answered, none is left (${await asks.count()})`);
    await d.context.close();
  });

  await part("A half-filled form", async () => {
    for (const where of ["list", "sheet"]) {
      const d = await dock(NOTCH);
      const ask = await start("ask me");
      await until(ask, "waiting_approval");
      await d.hover();
      await d.page.locator("#sessions .questions").waitFor();
      if (where === "sheet") {
        await d.press(ask);
        await d.page.locator("#ask .questions").waitFor();
      }
      const form = d.page.locator(".ask-questions");
      await d.page.waitForTimeout(700);
      check((await form.locator(".ask-rest").count()) === 0 && !(await form.innerText()).includes("unshown field"), `${where}: no raw fields are listed (D0101)`);
      check((await form.locator(".question:visible").count()) === 1 && (await form.locator(".question-at:visible").textContent()) === "1 of 4", `${where}: one question of four is shown`);
      const fits = await d.page.evaluate(() => {
        const a = [...document.querySelectorAll(".ask-questions button.primary, .ask-questions .ask-deny, .ask-questions .ask-more")].filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => e.getBoundingClientRect().bottom);
        return { a, panel: document.getElementById("panel")!.getBoundingClientRect().bottom };
      });
      check(fits.a.every((b: number) => b > 0 && b <= fits.panel), `${where}: its buttons are in view (${JSON.stringify(fits)})`);
      await d.shot(`form-${where}`);
      await form.locator("input[type=radio]").nth(1).check();
      await form.locator(".option-own").first().fill("Half an answer");
      await d.reconnect();
      check((await form.count()) === 1 && (await form.locator(".option-own").first().inputValue()) === "Half an answer", `${where}: after a reconnect the half-filled form is there, once`);
      await d.context.close();
      await end(ask);
    }
  });

  await part("A long command", async () => {
    const d = await dock(NOTCH);
    const long = await start("long one");
    await until(long, "waiting_approval");
    await d.hover();
    for (const where of ["list", "sheet"]) {
      if (where === "sheet") await d.press(long);
      const ask = d.page.locator(where === "list" ? "#sessions .ask" : "#ask .ask");
      await ask.waitFor();
      await d.page.waitForTimeout(900);
      const more = await ask.locator(".ask-more").textContent();
      const at = await d.page.evaluate((q: string) => {
        const b = (s: string) => document.querySelector(`${q} ${s}`)!.getBoundingClientRect();
        return { panel: document.getElementById("panel")!.getBoundingClientRect().bottom, allow: b("button.primary").bottom, deny: b(".ask-deny").bottom, more: b(".ask-more").bottom, body: b(".ask-body").height };
      }, where === "list" ? "#sessions" : "#ask");
      check(/^61 lines, \d+ below$/.test(more), `${where}: it says how much is below (${more})`);
      check(at.allow <= at.panel && at.deny <= at.panel && at.more <= at.panel && at.body > 60, `${where}: the command, its count and both buttons are in view (${JSON.stringify(at)})`);
      await d.shot(`long-${where}`);
    }
    await d.context.close();
    await end(long);
  });

  await part("No press meant for something else allows a command", async () => {
    const d = await dock();
    const push = await start("push it");
    await until(push, "waiting_approval");
    const inList = d.page.locator("#sessions .ask button.primary");
    const onSheet = d.page.locator("#ask .ask button.primary");
    // Every point of the row, pressed twice, however the sheet lays itself out.
    await d.hover();
    await inList.waitFor();
    await d.page.waitForTimeout(900);
    const b = (await d.row(push).boundingBox())!;
    let over = 0;
    for (const fx of [0.5, 0.72, 0.76, 0.8, 0.84, 0.9, 0.96]) {
      for (const fy of [0.2, 0.6, 0.95]) {
        const [x, y] = [b.x + b.width * fx, b.y + b.height * fy];
        await d.page.mouse.dblclick(x, y);
        await d.page.waitForTimeout(40);
        if ((await d.view()) === "session") {
          const a = (await onSheet.count()) ? await onSheet.boundingBox() : null;
          if (a && x >= a.x && x <= a.x + a.width && y >= a.y && y <= a.y + a.height) over += 1;
          await d.page.keyboard.press("Escape");
          await d.page.waitForTimeout(40);
        }
      }
    }
    check((await d.state()) === "open" && (await list()).find((s) => s.id === push)?.status === "waiting_approval", "nor does it stop the session or grow the chat");
    check(d.sent.length === 0, `a double click on its row sends nothing, wherever it lands (${d.sent.join()})`);
    check(over === 0, `and Allow is never laid where the row was pressed (${over})`);
    await d.page.waitForTimeout(700);

    // Where Allow does lie on the sheet: a press that opened it there, then one straight after.
    const presses = async (what: string, lead: () => Promise<unknown>, target: Any) => {
      const before = d.sent.length;
      await lead();
      await target.waitFor();
      await target.evaluate((el: HTMLElement) => el.click());
      check(d.sent.length === before, `${what}: a press at once is not taken`);
      await d.page.waitForTimeout(120);
    };
    await presses("stepping in", () => d.row(push).click(), onSheet);
    await d.page.waitForTimeout(700);
    await presses("back to the list", () => d.page.locator("#back").click(), inList);
    await d.page.waitForTimeout(700);
    await d.closed();
    await presses("reopening", () => d.hover(), inList);
    await d.page.waitForTimeout(900);
    const moved = await d.page.evaluate(async () => {
      const top = document.getElementById("sessions-top")!;
      top.hidden = false;
      top.style.height = "60px";
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      (document.querySelector("#sessions .ask button.primary") as HTMLElement).click();
      top.style.height = "";
      top.hidden = true;
      return true;
    });
    await d.page.waitForTimeout(100);
    check(moved && d.sent.length === 0, `a layout that shifts: a press at once is not taken (${d.sent.join()})`);
    await d.page.waitForTimeout(900);

    // The keyboard: Enter on the row, held down.
    await d.row(push).focus();
    await d.page.keyboard.down("Enter");
    for (let i = 0; i < 30; i++) {
      await d.page.keyboard.down("Enter");
      await d.page.waitForTimeout(30);
    }
    await d.page.keyboard.up("Enter");
    check(d.sent.length === 0, "Enter held on the row allows nothing");
    await d.page.waitForTimeout(700);
    await onSheet.focus();
    await d.page.evaluate(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true })));
    await d.page.keyboard.down("Enter");
    await d.page.keyboard.up("Enter");
    await until(push, "idle");
    check(d.sent.join() === "allow", `and Enter pressed on Allow itself allows, once (${d.sent.join()})`);
    await d.context.close();
  });

  await part("A second session starts waiting", async () => {
    const d = await dock();
    const first = await start("push first");
    await until(first, "waiting_approval");
    await d.hover();
    const asks = d.page.locator("#sessions .ask");
    await asks.first().waitFor();
    await d.page.mouse.move(300, 300);
    await d.page.mouse.move(480, 10);
    const second = await start("push second");
    await until(second, "waiting_approval");
    await d.page.waitForTimeout(400);
    check((await asks.count()) === 0, `with the pointer elsewhere the first row's buttons go (${await asks.count()})`);
    await end(second);
    await asks.first().waitFor({ timeout: 2000 });
    await d.page.waitForTimeout(700);
    await asks.first().locator("button.primary").hover();
    const was = (await asks.first().locator("button.primary").boundingBox())!;
    const third = await start("push third");
    await until(third, "waiting_approval");
    await d.page.waitForTimeout(500);
    const is = await asks.first().locator("button.primary").boundingBox();
    check(is && is.x === was.x && is.y === was.y, `with the pointer on them they hold still (${JSON.stringify([was, is])})`);
    await d.page.mouse.move(480, 10);
    await d.page.waitForTimeout(300);
    check((await asks.count()) === 0, "and go once it has left");
    await d.shot("two-wait");
    await end(third);
    await asks.first().waitFor({ timeout: 2000 });
    await asks.first().locator(".ask-deny").focus();
    const fourth = await start("push fourth");
    await until(fourth, "waiting_approval");
    await d.page.waitForTimeout(400);
    check((await asks.count()) === 1 && (await d.focus()).includes("ask-deny"), "with the keyboard on them they stay too");
    await end(fourth);
    await end(first);
    await d.context.close();
  });

  await part("The menus fit a short sheet", async () => {
    for (const notch of [NOTCH, null]) {
      const name = notch ? "out of the notch" : "without a notch";
      const d = await dock(notch);
      await d.hover();
      const measure = async (what: string) => {
        await d.page.waitForTimeout(900);
        const at = await d.page.evaluate(() => {
          const items = [...document.querySelectorAll(".menu .menu-item")].map((e) => e.getBoundingClientRect());
          const hit = [...document.querySelectorAll(".menu .menu-item")].every((e) => {
            const r = e.getBoundingClientRect();
            return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e;
          });
          return { top: Math.min(...items.map((r) => r.top)), bottom: Math.max(...items.map((r) => r.bottom)), right: Math.max(...items.map((r) => r.right)), panel: document.getElementById("panel")!.getBoundingClientRect(), hit };
        });
        check(at.hit && at.bottom <= at.panel.bottom && at.right <= at.panel.right && (!notch || at.top >= notch.height), `${name}, ${what}: every item is on the island and can be pressed (${JSON.stringify(at)})`);
        await d.shot(`menu-${what}-${notch ? "notch" : "plain"}`);
        await d.page.keyboard.press("Escape");
        await d.page.waitForTimeout(100);
      };
      await d.page.locator("#more").click();
      await measure("the list's menu");
      await d.press(calm, { button: "right" });
      await measure("a row's menu");
      await d.press(calm);
      await d.page.locator("#more").click();
      await measure("the sheet's menu");
      for (const id of ["#more", "#expand", "#back"]) {
        const b = await d.box(id);
        check(b.width >= 24 && b.height >= 24, `${name}: ${id} is ${b.width}x${b.height}, at least 24`);
      }
      await d.context.close();
    }
  });

  await part("Esc on a plugin's tab", async () => {
    const d = await dock();
    const tabs = async () => d.page.locator("#panel [role=tab]").count();
    for (const id of ["calendar", "codes"]) {
      mkdirSync(join(api.config.pluginsDir, id), { recursive: true });
      writeFileSync(join(api.config.pluginsDir, id, "plugin.ts"), `export default { title: "${id}", view: async () => ({ sections: [] }) };`);
    }
    await api.post("/api/plugins/reload", {});
    await d.page.waitForTimeout(400);
    await d.hover();
    await d.press(calm);
    check((await tabs()) >= 2, `there is a plugin's tab (${await tabs()})`);
    await d.page.locator("#panel [role=tab]").nth(1).click();
    await d.page.waitForTimeout(400);
    check((await d.page.locator("#panel").getAttribute("data-tab")) === "plugin", "a plugin's tab is shown");
    await d.page.keyboard.press("Escape");
    await d.page.waitForTimeout(200);
    check((await d.state()) === "idle", `the first Esc closes the dock (${await d.state()})`);
    await d.context.close();
  });

  await part("A busy session's sheet", async () => {
    const d = await dock();
    const busy = await start("busy work");
    await until(busy, "running");
    await d.hover();
    await d.press(busy);
    await d.page.waitForTimeout(600);
    check((await d.page.locator(".working [role=status], .working[role=status]").evaluateAll((all: Element[]) => all.every((e) => !e.querySelector(".working-time") && !e.matches(".working-time")))) === true, "the working line's clock is not read out");
    await d.leave();
    await d.page.waitForTimeout(1500);
    check((await d.state()) === "idle", `the dock closes when the pointer has left (${await d.state()})`);
    await d.context.close();
    await end(busy);
  });

  await part("What is typed goes to the answer field", async () => {
    const d = await dock();
    await d.hover();
    await d.press(calm);
    await d.page.locator("#stream summary, #stream .fold-line, #stream button:not(.asked)").first().click();
    await d.page.waitForTimeout(200);
    await d.page.keyboard.type("and then?");
    check((await d.page.locator("#reply-text").inputValue()) === "and then?", `after the steps are opened (${await d.page.locator("#reply-text").inputValue()}, on ${await d.focus()})`);
    await d.page.locator("#reply-text").fill("");
    await d.closed();
    const push = await start("push it");
    await until(push, "waiting_approval");
    await d.hover();
    await d.press(push);
    await d.page.locator("#ask button.primary").waitFor();
    await d.page.waitForTimeout(900);
    await d.page.mouse.move(480, 12);
    await d.page.locator("#ask button.primary").click();
    await until(push, "idle");
    await d.page.waitForTimeout(200);
    await d.page.keyboard.type("thanks");
    check((await d.page.locator("#reply-text").inputValue()) === "thanks", `after Allow (${await d.page.locator("#reply-text").inputValue()})`);
    await d.context.close();
  });

  await part("A task started elsewhere", async () => {
    const d = await dock();
    await d.hover();
    await d.press(calm);
    const title = await d.page.locator("#title").textContent();
    await d.page.waitForTimeout(200);
    await d.page.keyboard.type("to the first ");
    await start("other one");
    await d.page.waitForTimeout(300);
    await d.page.keyboard.type("session");
    check((await d.page.locator("#title").textContent()) === title && (await d.page.locator("#reply-text").inputValue()) === "to the first session", "doesn't take the sheet while a reply is typed");
    await d.page.locator("#stop, #back").last().evaluate((el: HTMLElement) => el.focus());
    await start("other two");
    await d.page.waitForTimeout(300);
    check((await d.page.locator("#title").textContent()) === title, "nor while there is a draft in it");
    await d.page.locator("#reply-text").fill("");
    await start("other three");
    await d.page.waitForTimeout(300);
    check((await d.page.locator("#title").textContent()) === title, "nor while the keyboard is in the empty field");
    await d.page.locator("#back").evaluate((el: HTMLElement) => el.focus());
    const four = await start("other four");
    await d.page.waitForTimeout(400);
    check((await d.page.locator("#title").textContent()) === "other four", `with neither, it is shown at once (${await d.page.locator("#title").textContent()})`);
    await until(four, "idle");
    await d.context.close();
  });

  await part("What a screen reader hears of the sheet", async () => {
    const d = await dock();
    await d.page.evaluate(() => {
      const w = window as Any;
      w.heard = [];
      new MutationObserver(() => w.heard.push(document.getElementById("said")!.textContent)).observe(document.getElementById("said")!, { childList: true, characterData: true, subtree: true });
    });
    const heard = () => d.page.evaluate(() => (window as Any).heard.filter(Boolean)) as Promise<string[]>;
    const slow = await start("slow push");
    await until(slow, "running");
    await d.hover();
    await d.press(slow);
    check((await d.page.locator('#session [role=log], #session [aria-live]:not([aria-live="off"])').count()) === 0 && (await d.page.locator("#session [role=status]:not(:empty)").count()) === 0, "no live log; opened, the sheet says nothing of what was there");
    await until(slow, "waiting_approval");
    await d.page.waitForTimeout(300);
    await d.page.waitForTimeout(600);
    await d.page.locator("#ask button.primary").click();
    await until(slow, "idle");
    await d.page.waitForTimeout(400);
    const all = await heard();
    const steps = all.filter((t) => t.startsWith("Reading"));
    check(new Set(steps).size === steps.length && steps.length >= 1, `each step is said once (${JSON.stringify(all)})`);
    check(all.filter((t) => t === "Needs you").length === 1 && all.at(-1) === "It was allow." && all.filter((t) => t === "It was allow.").length === 1, "that it needs the person, and what came of it, once each");
    await d.context.close();
  });

  await part("Typed and queued replies over a reload", async () => {
    const d = await dock();
    const busy = await start("busy keeping");
    await until(busy, "running");
    const field = d.page.locator("#reply-text");
    await d.hover();
    await d.press(busy);
    await field.fill("and after that");
    await d.page.keyboard.press("Enter");
    // Sent to the runner at once (D0117): it waits there, shown as Queued under the working line.
    await d.page.locator(".queued-replies", { hasText: "and after that" }).waitFor();
    await field.fill("half a tho");
    await d.page.keyboard.press("Escape");
    await d.press(calm);
    await field.fill("another draft");
    const before = (await list()).find((s) => s.id === busy).lastSeq;
    await d.page.reload();
    await d.page.waitForTimeout(700);
    check(before > 0 && (await d.page.evaluate(() => sessionStorage.getItem("cleat.kept.dock"))) === null, "taken out of the window's storage as it comes back");
    await d.hover();
    if ((await d.view()) === "session") await d.page.keyboard.press("Escape");
    await d.press(busy);
    await d.page.locator(".queued-replies", { hasText: "and after that" }).waitFor();
    check((await field.inputValue()) === "half a tho", `the sheet has its draft, and its queued reply under the working line (${await field.inputValue()})`);
    await d.page.waitForTimeout(700);
    await d.shot("kept");
    await d.page.keyboard.press("Escape");
    await d.press(calm);
    check((await field.inputValue()) === "another draft", "and the other session its own");
    await field.fill("");
    // The turn ends, and the queued one goes in by itself, once.
    const texts = async () => (((await (await api.get(`/api/sessions/${busy}/events`)).json()) as { events: Any[] }).events.filter((e) => e.kind === "user").map((e) => e.text));
    check((await texts()).length === 1, "nothing was sent by the reload");
    await end(busy);
    await d.page.waitForTimeout(500);
    await d.page.reload();
    await d.page.waitForTimeout(500);
    check((await texts()).filter((t: string) => t === "and after that").length <= 1, `and never twice (${JSON.stringify(await texts())})`);
    await d.context.close();
  });

  await part("The wings are as wide as their words", async () => {
    const d = await dock(NOTCH);
    const told = () => d.page.evaluate(() => (window as Any).calls.filter((c: Any) => c.state === "idle").at(-1)) as Promise<Any>;
    const drawn = () => d.page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.getElementById("island")!).getPropertyValue("--island-w")))) as Promise<number>;
    const look = async (what: string) => {
      await d.page.waitForTimeout(900);
      const call = await told();
      const width = await drawn();
      const at = await d.page.evaluate(() => {
        const r = (q: string) => document.querySelector(q)!.getBoundingClientRect();
        const t = document.getElementById("pill-text")!;
        return { mark: r("#pill .state-mark"), text: r("#pill-text"), cut: t.scrollWidth > t.clientWidth + 1, words: t.textContent };
      });
      const half = width / 2;
      check(call.wings === true && call.size?.width === width && call.size?.height === NOTCH.height, `${what}: the shell is told the width drawn (${JSON.stringify(call)}, ${width})`);
      check(!at.cut && at.mark.left >= 480 - half && at.mark.right <= 480 - 90 && at.text.left >= 480 + 90 && at.text.right <= 480 + half, `${what}: its mark and words are whole, beside the notch (${JSON.stringify(at)})`);
      await d.page.screenshot({ path: join(shots, `wings-${what.replace(/\W+/g, "-")}.png`), clip: { x: 200, y: 0, width: 560, height: 60 } });
      return { width, words: at.words as string };
    };
    const busy = await start("busy wings");
    await until(busy, "running");
    await d.page.locator('#pill[data-tone="running"]').waitFor();
    const run = await look("running");
    const wordsWide = (text: string) => d.page.evaluate((t: string) => {
      const el = document.getElementById("pill-size")!;
      const was = el.textContent;
      el.textContent = t;
      const width = Math.ceil(el.getBoundingClientRect().width);
      el.textContent = was;
      return width;
    }, text) as Promise<number>;
    check(run.width === Math.min(448, 180 + 2 * ((await wordsWide(run.words)) + 24)), `the wings are its words and their air: ${run.width}px for '${run.words}'`);
    const short = 180 + 2 * ((await wordsWide("Casting off…")) + 24);
    check(Math.abs(short - 362) <= 6, `a short one takes about 362px (${short})`);
    const before = await d.page.evaluate(() => (window as Any).calls.length);
    await d.page.waitForTimeout(1500);
    check((await d.page.evaluate(() => (window as Any).calls.length)) === before && (await drawn()) === run.width, "they don't move while the words are the same");
    const push = await start("push it");
    await until(push, "waiting_approval");
    await d.page.locator('#pill[data-tone="needs"]').waitFor({ state: "attached" });
    // Opened and closed again, the peek is gone and the pill asks.
    await d.hover();
    await d.closed();
    const asks = await look("asking");
    check(asks.words === "Allow git push?" && asks.width <= 448, `a question that fits is said whole: '${asks.words}', ${asks.width}px`);
    check((await d.page.evaluate(() => (window as Any).said as string[])).includes("Needs you: Allow git push?"), `and it is announced (${JSON.stringify(await d.page.evaluate(() => (window as Any).said))})`);
    await end(push);
    const wide = await start("wide one");
    await until(wide, "waiting_approval");
    await d.page.waitForTimeout(400);
    await d.hover();
    await d.closed();
    const not = await look("too wide");
    check(not.words === "Needs you", `16 characters, but too wide for a wing: '${not.words}'`);
    await end(wide);
    await end(busy);
    await d.page.waitForTimeout(700);
    await d.context.close();
  });

  await part("What is typed goes to the session the keyboard is on", async () => {
    const d = await dock();
    const alpha = await start("alpha words");
    await until(alpha, "idle");
    const beta = await start("beta words");
    await until(beta, "idle");
    const texts = async (id: string) => (((await (await api.get(`/api/sessions/${id}/events`)).json()) as { events: Any[] }).events.filter((e) => e.kind === "user").map((e) => e.text)) as string[];
    const current = () => d.page.locator(".session-row[aria-current=true]").evaluateAll((all: HTMLElement[]) => all.map((e) => e.parentElement!.dataset.id).join()) as Promise<string>;
    await d.hover();
    await d.page.waitForTimeout(300);
    if ((await d.view()) === "session") await d.page.keyboard.press("Escape");
    await d.page.mouse.move(480, 10);
    await d.press(beta);
    await d.page.keyboard.press("Escape");
    await d.page.mouse.move(480, 10);
    check((await current()) === beta, "beta is the active row");
    await d.row(beta).focus();
    await d.page.keyboard.press("Tab");
    check((await current()) === alpha, "Tab onto alpha's row makes it the active one");
    await d.page.keyboard.type("for alpha");
    await d.page.keyboard.press("Enter");
    await d.page.waitForTimeout(500);
    check((await texts(alpha)).includes("for alpha") && !(await texts(beta)).includes("for alpha"), `what is typed there goes to alpha (${JSON.stringify([await texts(alpha), await texts(beta)])})`);

    // The arrows go on from where the keyboard is, and the pointer takes the row it moves on.
    await d.page.keyboard.press("Escape");
    await d.page.waitForTimeout(200);
    await d.unfold();
    const order = (await d.page.locator(".sessions .session-item").evaluateAll((all: HTMLElement[]) => all.map((e) => e.dataset.id))) as string[];
    await d.row(order[2]!).focus();
    await d.page.keyboard.press("ArrowUp");
    check((await current()) === order[1], "Up goes to the row above the one with the keyboard");
    await d.row(order[0]!).hover();
    check((await current()) === order[0] && (await d.focus()).includes("session-row"), "the row the pointer moves onto is the active one, the keyboard with it");
    await d.page.keyboard.type("x");
    check((await d.page.locator("#title").textContent()) === (await list()).find((s) => s.id === order[0])!.title, "and typing goes to it");
    await d.page.locator("#reply-text").fill("");
    await d.page.keyboard.press("Escape");

    // From a row's own Allow too.
    const push = await start("push typed");
    await until(push, "waiting_approval");
    const allow = d.page.locator("#sessions .ask button.primary");
    await allow.waitFor();
    await d.page.mouse.move(480, 10);
    await d.row(alpha).focus();
    await allow.focus();
    check((await current()) === push, "the keyboard on a row's Allow makes that row the active one");
    await end(push);

    // ---- a held Enter: one press ----
    await d.press(alpha);
    await d.page.locator("#reply-text").fill("a kept draft");
    await d.page.keyboard.press("Escape");
    await d.row(alpha).focus();
    for (let i = 0; i < 12; i++) {
      await d.page.keyboard.down("Enter");
      await d.page.waitForTimeout(30);
    }
    await d.page.keyboard.up("Enter");
    await d.page.waitForTimeout(300);
    check((await d.view()) === "session" && (await d.page.locator("#reply-text").inputValue()) === "a kept draft" && !(await texts(alpha)).includes("a kept draft"), "Enter held on a row opens its sheet and doesn't send the draft there");
    // Tapped twice, the second lands in the sheet's field.
    for (const gap of [80, 200]) {
      await d.page.keyboard.press("Escape");
      await d.page.waitForTimeout(700);
      await d.row(alpha).focus();
      await d.page.keyboard.press("Enter");
      await d.page.waitForTimeout(gap);
      await d.page.keyboard.press("Enter");
      await d.page.waitForTimeout(300);
      check((await d.view()) === "session" && (await d.page.locator("#reply-text").inputValue()) === "a kept draft" && !(await texts(alpha)).includes("a kept draft"), `nor does Enter tapped twice, ${gap} ms apart`);
    }
    await d.page.locator("#reply-text").fill("");

    // A session started elsewhere while the keyboard is on a row.
    await d.page.keyboard.press("Escape");
    await d.row(alpha).focus();
    const news = await start("news words");
    await until(news, "idle");
    await d.row(news).waitFor();
    await d.page.waitForTimeout(300);
    check((await current()) === alpha, "a session that starts meanwhile doesn't take the active row from the keyboard");
    await d.page.keyboard.type("still alpha");
    await d.page.keyboard.press("Enter");
    await d.page.waitForTimeout(500);
    check((await texts(alpha)).includes("still alpha") && !(await texts(news)).includes("still alpha"), "and what is typed still goes to the row it was on");
    await d.context.close();
  });

  await part("A press that is meant is taken", async () => {
    const d = await dock();
    const allow = d.page.locator("#sessions .ask button.primary");
    const early = () => d.page.locator("#sessions .ask[data-early]").count();
    const fresh = async () => {
      await d.closed();
      const id = await start("push meant");
      await until(id, "waiting_approval");
      await d.page.waitForTimeout(200);
      d.sent.length = 0;
      await d.hover();
      await allow.waitFor();
      return id;
    };
    // Nobody presses: nothing shows that they aren't live yet.
    let id = await fresh();
    let flicker = 0;
    for (let i = 0; i < 10; i++) {
      flicker += await early();
      await d.page.waitForTimeout(60);
    }
    check(flicker === 0, "unpressed, the buttons look the same while they become live");
    await end(id);

    // Impatient: eight clicks in two seconds, one every 250 ms, as the browser counts them (1 to 8).
    id = await fresh();
    // The first one not in the opening's first frames, where the pointer is not over the row yet.
    await d.page.waitForTimeout(120);
    const b = (await allow.boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await d.page.mouse.move(x, y);
    let seen = 0;
    let at = 0;
    for (let i = 1; i <= 8 && d.sent.length === 0; i++) {
      await d.page.mouse.down({ clickCount: i });
      await d.page.mouse.up({ clickCount: i });
      await d.page.waitForTimeout(60);
      if (i === 1) {
        seen = await early();
        await d.shot("early");
      }
      await d.page.waitForTimeout(190);
      at = i;
    }
    check(d.sent.join() === "allow" && at > 2, `impatient clicks are taken once the buttons are live (${d.sent.join()}, at the ${at}th)`);
    check(seen === 1, "and the first one shows that they weren't yet");
    await end(id);

    // A run of clicks that began on something else never allows.
    id = await fresh();
    await d.page.waitForTimeout(900);
    await d.page.mouse.move(480, 10);
    await d.page.mouse.down({ clickCount: 1 });
    await d.page.mouse.move(x, y);
    await d.page.mouse.up({ clickCount: 1 });
    for (let i = 2; i <= 5; i++) {
      await d.page.mouse.down({ clickCount: i });
      await d.page.mouse.up({ clickCount: i });
      await d.page.waitForTimeout(150);
    }
    check(d.sent.length === 0, "a run of clicks that began elsewhere doesn't");
    await end(id);

    // A screen reader's or voice control's press: a click with no pointer before it.
    id = await fresh();
    const bare = () => allow.evaluate((el: HTMLElement) => el.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true })));
    await bare();
    check(d.sent.length === 0, "a click without a pointer waits for the buttons too");
    await d.page.waitForTimeout(900);
    await bare();
    await d.page.waitForTimeout(150);
    check(d.sent.join() === "allow", `and counts once they have stood still (${d.sent.join()})`);
    await end(id);
    await d.context.close();
  });

  await part("The seams between the notch, the sheet and the chat", async () => {
    const d = await dock(NOTCH);
    // ---- the sheet: the answer before the work, as in the chat, and one left edge ----
    const slow = await start("slow push");
    await until(slow, "waiting_approval");
    await d.hover();
    await d.press(slow);
    await d.page.locator("#stream .outcome").waitFor();
    await d.page.waitForTimeout(700);
    const sheet = await d.page.evaluate(() => {
      const r = (q: string) => document.querySelector(q)!.getBoundingClientRect();
      return { title: r("#title").left, outcome: r("#stream .outcome").left, outcomeTop: r("#stream .outcome").top, workTop: r("#stream .trail").top };
    });
    check(sheet.outcomeTop < sheet.workTop, `a working sheet has its answer above its steps (${JSON.stringify(sheet)})`);
    check(Math.abs(sheet.title - sheet.outcome) < 0.5, `the title starts where everything under it does (${sheet.title}, ${sheet.outcome})`);
    await d.shot("seams-sheet");
    await d.page.locator("#ask button.primary").click();
    await until(slow, "idle");

    // ---- the list: one ground, the pointer's or the keys' ----
    if ((await d.view()) === "session") await d.page.keyboard.press("Escape");
    const grounds = () => d.page.evaluate(() => [...document.querySelectorAll(".sessions .session-row")].filter((e) => getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)").map((e) => (e.parentElement as HTMLElement).dataset.id)) as Promise<string[]>;
    await d.unfold();
    const rows = (await d.page.locator(".sessions .session-item").evaluateAll((all: HTMLElement[]) => all.map((e) => e.dataset.id))) as string[];
    await d.row(rows[1]!).hover();
    await d.page.waitForTimeout(400);
    check((await grounds()).join() === rows[1], "with the pointer on a row, only that row has a ground");
    await d.page.keyboard.press("ArrowDown");
    await d.page.waitForTimeout(400);
    const keyed = await grounds();
    const active = await d.page.locator(".session-row[aria-current=true]").evaluate((e: HTMLElement) => e.parentElement!.dataset.id);
    check(keyed.join() === active, `after a key, only the keys' row (${keyed.length})`);
    await d.page.mouse.move(480, 12);

    // ---- into the chat: something is always in the shape; and back into the notch: never less than it ----
    const faintest = await d.page.evaluate(async () => {
      const seen: number[] = [];
      let on = true;
      const tick = () => {
        const panel = document.getElementById("panel")!;
        const chat = document.querySelector<HTMLElement>(".chat")!;
        const of = (e: HTMLElement) => (getComputedStyle(e).visibility === "hidden" || e.hidden ? 0 : Number(getComputedStyle(e).opacity));
        seen.push(Math.max(of(panel), of(chat)));
        if (on) requestAnimationFrame(tick);
      };
      document.getElementById("expand")!.click();
      tick();
      await new Promise((r) => setTimeout(r, 700));
      on = false;
      return Math.min(...seen);
    });
    check(faintest > 0.1, `growing into the chat, the shape is never empty (${faintest.toFixed(2)})`);
    await d.leave();
    await d.page.waitForTimeout(500);
    const least = await d.page.evaluate(async (notch: { width: number; height: number }) => {
      const island = document.getElementById("island")!;
      const mid = innerWidth / 2;
      const on = (x: number, y: number) => island.contains(document.elementFromPoint(x, y));
      let short = 0;
      let frames = 0;
      let run = true;
      const tick = () => {
        frames += 1;
        if (!on(mid, notch.height - 0.75) || !on(mid - notch.width / 2 + 0.75, 1) || !on(mid + notch.width / 2 - 0.75, 1)) short += 1;
        if (run) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const raw: number[] = [];
      const read = setInterval(() => raw.push(parseFloat(getComputedStyle(island).getPropertyValue("--island-h"))), 8);
      (window as Any).chatKey();
      await new Promise((r) => setTimeout(r, 1200));
      run = false;
      clearInterval(read);
      return { frames, short, state: island.dataset.state, spring: Math.min(...raw) };
    }, NOTCH);
    check(least.short === 0 && least.state === "idle", `closing the chat, no frame is drawn smaller than the notch (${JSON.stringify(least)})`);
    await d.context.close();
  });

  await part("What a row says", async () => {
    const d = await dock();
    const stopped = await start("push that is stopped");
    await until(stopped, "waiting_approval");
    await end(stopped);
    await d.hover();
    if ((await d.view()) === "session") await d.page.keyboard.press("Escape");
    await d.unfold();
    await d.page.locator("#sessions .entry-line").first().waitFor();
    const lines = (await d.page.locator("#sessions .entry-line").allTextContents()) as string[];
    const all = (await d.page.evaluate(async () => ((await import("/assets/states.js" as string)) as Any).firstLine("Changed __init__.py, **two** and __bold__ ones"))) as string;
    check(all === "Changed __init__.py, two and bold ones", `a file's own underscores stay (${all}; ${lines[0]})`);
    await d.context.close();
  });
  check(pageErrors.length === 0, `the pages logged no errors of their own ${pageErrors.join("; ")}`);
} catch (e) {
  failures.push(String((e as Error).message));
} finally {
  await browser.close();
  await api.stop();
}
console.log(`screenshots: ${shots}`);
if (failures.length) {
  console.error(`dock-answers-ui: FAILED, ${failures.length} of ${passed + failures.length}:`);
  for (const f of failures) console.error(`  ${f}`);
} else console.log(`dock-answers-ui: passed (${passed} checks)`);
process.exit(failures.length ? 1 : 0);
