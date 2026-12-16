// The fake agent's login (CLEAT_FAKE_AGENT, tests and CI): says what Claude Code's `auth login` says
// without a terminal (its link, then "Paste code here if prompted > "), reads one line, and ends well
// for any code but "bad". Nothing is signed in anywhere.
process.stdout.write("Opening browser to sign in…\n");
process.stdout.write("If the browser didn't open, visit: https://example.invalid/oauth/authorize?code=true&state=fake\n");
process.stdout.write("Paste code here if prompted > ");
const reader = Bun.stdin.stream().getReader();
let got = "";
const decoder = new TextDecoder();
while (!got.includes("\n")) {
  const { value, done } = await reader.read();
  if (done) break;
  got += decoder.decode(value, { stream: true });
}
const code = got.split("\n")[0]!.trim();
if (!code || code === "bad") {
  process.stderr.write("OAuth error: Invalid code\n");
  process.exit(1);
}
process.stdout.write("Login successful.\n");
// The reader holds stdin open: end here, as the real one does once signed in.
process.exit(0);

export {};
