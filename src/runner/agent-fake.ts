// The fake agent, used when CLEAT_FAKE_AGENT=1 (tests and CI, which have no Claude Code login).
// It never starts Claude Code and never touches the workspace. One turn is scripted from the prompt:
//
//   1. It reports a made-up Claude Code session id, `fake-<uuid>` (or the id it was asked to resume),
//      then the permission mode in effect: the one it was asked for, or "default" when the prompt
//      contains "no auto mode" (as Claude Code does where auto mode is unavailable).
//   1b. A prompt containing "auto deny" gets a `tool_use` (Bash, `rm -rf fake`) and an `auto_denied`
//      for it, as the auto-mode classifier denies a call without asking, then its denied `tool_result`.
//   2. A prompt containing "use tool" gets a `tool_use` (Bash, `echo fake`) and its `tool_result` ("fake").
//   3. A prompt containing "needs approval" gets a `tool_use` (Write, fake.txt in the workspace) that
//      asks for approval and waits for the answer, as a real call that would prompt does. Allowed,
//      its `tool_result` is "fake: written" (nothing is written); denied, it is the real driver's
//      denial message, as an error.
//   3b. A prompt containing "ask me" gets an AskUserQuestion call (FAKE_QUESTIONS: one question to pick
//      one option of, one to pick several) that waits for the person's answers. Answered, the reply
//      is `You answered: <question> <answer>; ...`; skipped, `You skipped the questions.`
//   4. It answers `You said: <prompt>`, streamed as three deltas, then stored as one `assistant_text`.
//      It remembers each conversation's prompts by that session id, so a prompt containing
//      "what did I say first" is answered with `You said first: <the conversation's first prompt>`:
//      a reply that resumes the conversation gets the first turn's prompt, a new conversation gets
//      its own. The memory is the process's, as Claude Code's transcripts outlive the runner.
//      After step 3 the answer is instead `The tool call was allowed.` or `The tool call was denied.`
//   4b. A prompt containing "count slowly" instead streams "1" to "200", one line every 10 steps
//      (10 seconds at 5 ms), so a test can stop it; the full count is stored only if nobody did.
//   4b2. A prompt containing "write at length" instead streams a long markdown answer (FAKE_LONG:
//      paragraphs, lists, code, a table, many times over) a few characters every 2 steps, as a long
//      Claude reply arrives, then stores it whole. For looking at how the chat view keeps up.
//   4c. As it starts, each turn reports its folder's slash commands, FAKE_COMMANDS; a prompt containing
//      "learn a command" reports them again with FAKE_LEARNED added, as Claude Code's commands_changed
//      does. Asked without a turn (commands) it answers FAKE_COMMANDS. On Codex there are none.
//   4d. On Claude, a reply queued while the turn runs (TurnInput.queue) is taken up at the next step,
//      as Claude Code takes one up after the step under way; on Codex it is left for the next turn.
//   5. A prompt containing "fail" then ends in an `error` event ("the fake agent failed");
//      any other prompt ends in a `result` with ok true.
//
// Between steps it waits `stepMs` (5 ms by default), so a test can see the session running.
// Interrupted (TurnInput.interrupt, the person's Stop), it returns at the next step without a result,
// as an interrupted Claude Code turn ends; an approval it waits for is denied by the runner first.
import type { ApprovalDecision, SlashCommand } from "../shared/protocol";
import type { AgentDriver, AgentOutput, TurnInput } from "./agent";
import { DENIED } from "./agent-claude";

export const FAKE_ERROR = "the fake agent failed";

export function fakeReply(prompt: string): string {
  return `You said: ${prompt}`;
}

export const ASK_FIRST = "what did I say first";

export function fakeFirst(firstPrompt: string): string {
  return `You said first: ${firstPrompt}`;
}

export const NEEDS_APPROVAL = "needs approval";
export const NO_AUTO_MODE = "no auto mode";
export const AUTO_DENY = "auto deny";
export const COUNT_SLOWLY = "count slowly";
export const WRITE_AT_LENGTH = "write at length";

/** The long answer "write at length" streams: varied markdown, long enough to be slow to redraw whole. */
export const FAKE_LONG = Array.from({ length: 12 }, (_, n) => [
  `## Part ${n + 1}`,
  "The runner keeps each session's events and streams them to every page that watches. A long answer arrives as many small pieces, **a few words at a time**, with `code` and *emphasis* in among them, and the page draws each piece as it comes.",
  "- the first point, which is short\n- a second one that runs on a little longer, past the end of a line on a narrow window\n  - and one under it\n- the last",
  "```ts\nexport function soon(draw: () => void) {\n  let queued = false;\n  return () => {\n    if (queued) return;\n    queued = true;\n    requestAnimationFrame(() => ((queued = false), draw()));\n  };\n}\n```",
  "| Part | What | Size |\n| --- | --- | ---: |\n| runner | the daemon | 4777 |\n| pages | the views | 12 |",
  "> A quote, for the look of it, that says something calm about water.",
].join("\n\n")).join("\n\n");
export const FAKE_CLASSIFIER = "the fake classifier blocks deletions";
export const FAKE_REASON = "the fake agent asks before it writes";

export const ASK_ME = "ask me";
/** The fake's AskUserQuestion input: the SDK's shape (AskUserQuestionInput). */
export const FAKE_QUESTIONS = {
  questions: [
    {
      question: "Which colour should the button be?",
      header: "Colour",
      multiSelect: false,
      options: [
        { label: "Blue", description: "The accent, as the rest of the app" },
        { label: "Green", description: "Stands out more" },
      ],
    },
    {
      question: "Which pages should get it?",
      header: "Pages",
      multiSelect: true,
      options: [
        { label: "Chat", description: "The chat view" },
        { label: "Dock", description: "The open dock" },
        { label: "Settings", description: "The settings page" },
      ],
    },
  ],
};

export function fakeAnswered(answers: Record<string, string> | undefined): string {
  return answers ? `You answered: ${Object.entries(answers).map(([q, a]) => `${q} ${a}`).join("; ")}` : "You skipped the questions.";
}

export function fakeDecided(decision: ApprovalDecision): string {
  return `The tool call was ${decision === "allow" ? "allowed" : "denied"}.`;
}

export const LEARN_COMMAND = "learn a command";
/** The fake's slash commands: one at least from everywhere a command can come from, and more than a list shows at once. */
export const FAKE_COMMANDS: SlashCommand[] = [
  { name: "deploy", description: "Ships the site", source: "project", argumentHint: "<where>" },
  { name: "tidy", description: "Tidies the code that changed", source: "user" },
  { name: "compact", description: "Free up context by summarizing the conversation so far", source: "builtin", argumentHint: "<optional custom summarization instructions>" },
  { name: "context", description: "Show current context usage", source: "builtin" },
  { name: "init", description: "Initialize a new CLAUDE.md file with codebase documentation", source: "builtin" },
  { name: "usage", description: "Show session cost and plan usage", source: "builtin", aliases: ["cost", "stats"] },
  { name: "security-review", description: "Complete a security review of the pending changes on the current branch", source: "builtin" },
  { name: "reports:weekly", description: "Writes the week's report", source: "plugin" },
  { name: "pdf", description: "Reads and fills in PDF files", source: "skill" },
];
export const FAKE_LEARNED: SlashCommand = { name: "learned", description: "Found while the turn ran", source: "project" };

/** Each fake conversation's prompts, by its fake Claude Code session id. */
const conversations = new Map<string, string[]>();

/** A fork of a fake conversation (the fake TranscriptOps' fork): a new id that remembers the same prompts. */
export function fakeFork(from: string): string {
  const id = `fake-${crypto.randomUUID()}`;
  conversations.set(id, [...(conversations.get(from) ?? [])]);
  return id;
}

export function fakeDriver(stepMs = 5): AgentDriver {
  return {
    commands: async ({ agent }) => (agent === "claude" ? FAKE_COMMANDS : []),
    async *run(input: TurnInput): AsyncIterable<AgentOutput> {
      const started = Date.now();
      if (input.agent === "claude") {
        input.commands?.(FAKE_COMMANDS);
        if (input.prompt.includes(LEARN_COMMAND)) input.commands?.([...FAKE_COMMANDS, FAKE_LEARNED]);
      }
      const cut = () => input.signal.aborted || input.interrupt?.aborted === true;
      // Claude Code takes up a reply queued meanwhile after the step under way (D0117); Codex doesn't, so the runner runs it next.
      const takeQueued = function* (): Generator<AgentOutput> {
        if (input.agent === "claude") for (const reply of input.queue?.take() ?? []) yield { type: "taken", id: reply.id };
      };
      const id = input.resume ?? `fake-${crypto.randomUUID()}`;
      const prompts = conversations.get(id) ?? [];
      conversations.set(id, prompts);
      prompts.push(input.prompt);
      const mode = input.prompt.includes(NO_AUTO_MODE) ? "default" : input.permissionMode;
      const steps: AgentOutput[] = [{ type: "session_id", id }, { type: "permission_mode", mode }];
      if (input.prompt.includes(AUTO_DENY)) {
        const toolUseId = `fake-tool-${crypto.randomUUID()}`;
        steps.push(
          { type: "event", event: { kind: "tool_use", toolUseId, name: "Bash", input: { command: "rm -rf fake" } } },
          { type: "event", event: { kind: "auto_denied", toolUseId, toolName: "Bash", input: "rm -rf fake", reason: FAKE_CLASSIFIER } },
          { type: "event", event: { kind: "tool_result", toolUseId, content: FAKE_CLASSIFIER, isError: true } },
        );
      }
      if (input.prompt.includes("use tool")) {
        const toolUseId = `fake-tool-${crypto.randomUUID()}`;
        steps.push(
          { type: "event", event: { kind: "tool_use", toolUseId, name: "Bash", input: { command: "echo fake" } } },
          { type: "event", event: { kind: "tool_result", toolUseId, content: "fake", isError: false } },
        );
      }
      let text = input.prompt.toLowerCase().includes(ASK_FIRST.toLowerCase()) ? fakeFirst(prompts[0]!) : fakeReply(input.prompt);
      if (input.prompt.includes(NEEDS_APPROVAL)) {
        const toolUseId = `fake-tool-${crypto.randomUUID()}`;
        const toolInput = { file_path: `${input.cwd}/fake.txt`, content: "fake" };
        steps.push({ type: "event", event: { kind: "tool_use", toolUseId, name: "Write", input: toolInput } });
        for (const step of steps.splice(0)) {
          await Bun.sleep(stepMs);
          if (cut()) return;
          yield* takeQueued();
          yield step;
        }
        const decision = await input.approve({ toolUseId, toolName: "Write", input: toolInput, reason: FAKE_REASON });
        if (cut()) return;
        yield* takeQueued();
        const allowed = decision === "allow";
        steps.push({ type: "event", event: { kind: "tool_result", toolUseId, content: allowed ? "fake: written" : DENIED, isError: !allowed } });
        text = fakeDecided(decision);
      }
      if (input.prompt.includes(ASK_ME)) {
        const toolUseId = `fake-tool-${crypto.randomUUID()}`;
        steps.push({ type: "event", event: { kind: "tool_use", toolUseId, name: "AskUserQuestion", input: FAKE_QUESTIONS } });
        for (const step of steps.splice(0)) {
          await Bun.sleep(stepMs);
          if (cut()) return;
          yield* takeQueued();
          yield step;
        }
        let answers: Record<string, string> | undefined;
        const decision = await input.approve({
          toolUseId,
          toolName: "AskUserQuestion",
          input: FAKE_QUESTIONS,
          answered: (given) => {
            answers = given;
          },
        });
        if (cut()) return;
        yield* takeQueued();
        if (decision !== "allow") answers = undefined;
        text = fakeAnswered(answers);
        steps.push({ type: "event", event: { kind: "tool_result", toolUseId, content: text, isError: !answers } });
      }
      if (input.prompt.toLowerCase().includes(COUNT_SLOWLY)) {
        for (const step of steps.splice(0)) {
          await Bun.sleep(stepMs);
          if (cut()) return;
          yield* takeQueued();
          yield step;
        }
        const lines: string[] = [];
        for (let n = 1; n <= 200; n++) {
          await Bun.sleep(stepMs * 10);
          if (cut()) return;
          yield* takeQueued();
          lines.push(String(n));
          yield { type: "delta", text: `${n}\n` };
        }
        text = lines.join("\n");
        yield { type: "event", event: { kind: "assistant_text", text } };
        yield { type: "event", event: { kind: "result", ok: true, text, costUsd: 0, durationMs: Date.now() - started } };
        return;
      }
      if (input.prompt.includes(WRITE_AT_LENGTH)) {
        for (const step of steps.splice(0)) {
          await Bun.sleep(stepMs);
          if (cut()) return;
          yield* takeQueued();
          yield step;
        }
        for (let i = 0; i < FAKE_LONG.length; i += 6) {
          await Bun.sleep(stepMs * 2);
          if (cut()) return;
          yield* takeQueued();
          yield { type: "delta", text: FAKE_LONG.slice(i, i + 6) };
        }
        yield { type: "event", event: { kind: "assistant_text", text: FAKE_LONG } };
        yield { type: "event", event: { kind: "result", ok: true, text: FAKE_LONG, costUsd: 0, durationMs: Date.now() - started } };
        return;
      }
      const size = Math.ceil(text.length / 3);
      for (let i = 0; i < text.length; i += size) steps.push({ type: "delta", text: text.slice(i, i + size) });
      steps.push({ type: "event", event: { kind: "assistant_text", text } });
      for (const step of steps) {
        await Bun.sleep(stepMs);
        if (cut()) return;
        yield* takeQueued();
        yield step;
      }
      if (input.prompt.includes("fail")) {
        yield { type: "event", event: { kind: "error", message: FAKE_ERROR } };
      } else {
        yield { type: "event", event: { kind: "result", ok: true, text, costUsd: 0, durationMs: Date.now() - started } };
      }
    },
  };
}
