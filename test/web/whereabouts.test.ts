// Which workspace a task typed in the pop-up is about (D0107).
import { describe, expect, test } from "bun:test";
import { naming, workspaceFor } from "../../src/web/whereabouts.js";

let n = 0;
const session = (workspace: string, title: string) => ({ id: String(++n), workspace, title, updatedAt: new Date(1_700_000_000_000 + n * 1000).toISOString() });
const ALL = [
  ...["Notch colour in light mode", "Pop-up window grows too late", "Notch peek stays too long", "Tray icon on Linux", "Installer: calm output", "Pop-up shadow is cut off"].map((t) => session("cleat", t)),
  ...["Reminder to reschedule the meeting", "Prepare the board meeting notes", "Invoice for the december trip", "Summarise the investor update", "Reply to the invoice from the bank", "Cleat the boat"].map((t) => session("agents", t)),
];
const find = (text: string, workspace = "agents", options: object = {}, all = ALL) => workspaceFor(text, all, { workspaces: ["agents", "cleat", "my-app"], workspace, ...options });

describe("naming", () => {
  test("a workspace said as the place", () => {
    for (const text of ["fix the footer in cleat", "cleat: fix the footer", "Cleat, fix the footer", "add it to the cleat repo", "@cleat fix it"]) expect([text, naming(text, "cleat")]).toEqual([text, "told"]);
    for (const text of ["look in my app", "look in the my-app project"]) expect(naming(text, "my-app")).toBe("told");
  });
  test("named in passing, or not at all", () => {
    expect(naming("cleat's icon is blurred", "cleat")).toBe("named");
    expect(naming("write to cleat users", "cleat")).toBe("named");
    for (const text of ["cleats for the boat", "a cleat-like thing", ""]) expect(naming(text, "cleat")).toBeNull();
    // A name is text, never a pattern.
    expect(naming("anything", ".*")).toBeNull();
    expect(naming("in c++ now", "c++")).toBe("told");
  });
});

describe("workspaceFor", () => {
  test("said as the place it decides alone, also with no sessions at all", () => {
    expect(find("fix the footer in cleat", "agents", {}, [])).toEqual({ name: "cleat", told: true });
    expect(find("fix the footer in cleat", "cleat")).toBeNull();
    expect(find("move it from agents: in cleat, in agents", "my-app")).toBeNull();
  });
  test("two words its sessions have and the chosen one's don't are enough", () => {
    expect(find("the notch is grey when the pop-up opens")).toEqual({ name: "cleat", told: false });
    expect(find("send the invoice before the meeting", "cleat")).toEqual({ name: "agents", told: false });
  });
  test("one is not, nor words nobody has used, nor those of the chosen one", () => {
    expect(find("something about the installer")).toBeNull();
    expect(find("write a haiku about spring")).toBeNull();
    expect(find("the notch is grey when the pop-up opens", "cleat")).toBeNull();
    expect(find("", "cleat")).toBeNull();
  });
  test("the name in passing needs another word with it", () => {
    expect(find("cleat's fonts look off")).toBeNull();
    expect(find("cleat's notch looks off")).toEqual({ name: "cleat", told: false });
  });
  test("with one workspace there is nowhere else", () => {
    expect(workspaceFor("in cleat", ALL, { workspaces: ["cleat"], workspace: "cleat" })).toBeNull();
  });
});

// D0131: the window the person was in, and a picture in the task.
describe("workspaceFor with what was seen", () => {
  test("the front window's workspace is offered, unless the words say the chosen one", () => {
    expect(find("make the colours calmer", "agents", { front: "cleat" })).toEqual({ name: "cleat", told: false });
    expect(find("make the colours calmer", "agents", { front: "agents" })).toBeNull();
    expect(find("prepare the board meeting notes and the investor update", "agents", { front: "cleat" })).toBeNull();
  });
  test("a picture's words count for less than typed ones; its naming a workspace is a name in passing", () => {
    const picture = (text: string) => ({ picture: new Set(text.toLowerCase().split(" ")), pictureText: text });
    expect(find("why", "agents", picture("notch peek popup shadow"))).toBeNull();
    expect(find("the notch is off here", "agents", picture("notch peek popup shadow"))).toEqual({ name: "cleat", told: false });
    expect(find("the notch is off here", "agents", picture("cleat notch"))).toEqual({ name: "cleat", told: false });
  });
});
