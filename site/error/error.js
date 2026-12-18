// The error page (D0089): the code from the address (/error/<code>), the details from its #fragment, which
// the browser never sends anywhere. "1." is base64url of raw-deflated JSON (src/cli/errors.ts encodeReport);
// "0." is base64url of plain text, header lines then the log's end (site/install.sh). The details are shown as
// text, never as HTML. Copy for Claude copies a question with them; Send to Arttu opens a prefilled GitHub issue
// that the person reads before they submit it. Nothing is sent from here.
import { CODES } from "./codes.js";

const REPO = "https://github.com/kaitila/cleat";
/** GitHub refuses very long addresses: an issue's body is cut to its end past this. */
const MAX_ISSUE_BODY = 6000;

const $ = (id) => document.getElementById(id);

function bytesOf(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** The report in the fragment, or null when there is none or it can't be read. */
export async function decode(fragment) {
  const text = fragment.replace(/^#/, "");
  try {
    if (text.startsWith("1.")) {
      const stream = new Blob([bytesOf(text.slice(2))]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return JSON.parse(await new Response(stream).text());
    }
    if (text.startsWith("0.")) {
      const raw = new TextDecoder().decode(bytesOf(text.slice(2)));
      const at = raw.indexOf("\n\n");
      const head = at >= 0 ? raw.slice(0, at) : raw;
      const fields = {};
      for (const line of head.split("\n")) {
        const colon = line.indexOf(":");
        if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
      }
      return { ...fields, details: at >= 0 ? raw.slice(at + 2) : "" };
    }
  } catch {
    return null;
  }
  return null;
}

/** The code: the report's, else the page's own name (/error/<code>). */
function codeOf(report) {
  const fromPath = decodeURIComponent(location.pathname.split("/").pop() || "").replace(/\.html$/, "");
  return report?.code || (fromPath && fromPath !== "index" ? fromPath : "");
}

/** A code's entry as plain text (the catalogue has a little markup: code and links). */
const plain = (html) => {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div.textContent ?? "";
};

const FACTS = [
  ["code", "Code"],
  ["step", "Step"],
  ["os", "System"],
  ["cleat", "Cleat"],
  ["bun", "bun"],
  ["at", "When"],
];

function factsText(report) {
  return FACTS.filter(([key]) => report[key]).map(([key, label]) => `${label}: ${report[key]}`).join("\n");
}

function claudePrompt(code, entry, report) {
  const installer = /^(setup|install)/.test(report.step || "");
  return [
    `${installer ? "Cleat's installer" : "A Cleat command"} failed with the error "${code}"${entry ? ` (${entry.title})` : ""}.`,
    "",
    report.message ? `What it said: ${report.message}` : "",
    factsText(report),
    "",
    ...(entry ? ["Cleat's error page explains it like this:", plain(entry.what), "Its suggested fixes:", ...entry.fixes.map((f) => `- ${plain(f)}`), ""] : []),
    ...(report.details ? ["The details (the end of the output):", "```", report.details.trim(), "```", ""] : []),
    "What's wrong, and how do I fix it?",
  ]
    .filter((line, i, all) => !(line === "" && all[i - 1] === ""))
    .join("\n");
}

function issueUrl(code, entry, report) {
  let details = (report.details || "").trim();
  if (details.length > MAX_ISSUE_BODY) details = `…\n${details.slice(details.length - MAX_ISSUE_BODY)}`;
  const body = [
    `**${entry ? entry.title : "An error"}** (\`${code}\`)`,
    "",
    report.message ? `> ${report.message}` : "",
    "",
    factsText(report),
    "",
    ...(details ? ["<details><summary>Details</summary>", "", "```", details, "```", "", "</details>", ""] : []),
    "_Sent from Cleat's error page. Read this before you submit: issues are public._",
  ].join("\n");
  const title = `${code}: ${report.message || (entry ? entry.title : "an error")}`.slice(0, 120);
  return `${REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

async function show() {
  const report = await decode(location.hash);
  const code = codeOf(report);
  const entry = Object.hasOwn(CODES, code) ? CODES[code] : null;
  if (code) $("code").textContent = `error · ${code}`;
  if (entry) {
    $("title").textContent = entry.title;
    document.title = `${entry.title} · Cleat`;
    // The catalogue is this site's own text, with a little markup.
    $("what").innerHTML = entry.what;
    $("fixes").innerHTML = entry.fixes.map((f) => `<li>${f}</li>`).join("");
    $("fix-head").hidden = false;
    $("fixes").hidden = false;
  } else if (code) {
    $("what").textContent = "This page doesn't know this code yet: the details below say what happened. Copy them for Claude, or send them to Arttu, and the code will be explained here.";
  }
  if (!report) {
    if (location.hash.length > 1) $("message").textContent = "The details in this link couldn't be read: it may have been cut short when it was copied.";
    else if (code) $("message").textContent = "The log your terminal named has more: the address after \"page:\" in it opens this page with the details.";
    $("message").hidden = location.hash.length <= 1 && !code;
    return;
  }
  if (report.message) {
    $("message").textContent = report.message;
    $("message").hidden = false;
  }
  const facts = $("facts");
  for (const [key, label] of FACTS) {
    if (!report[key]) continue;
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = report[key];
    facts.append(dt, dd);
  }
  if (report.details) {
    $("output").textContent = report.details;
    $("output").hidden = false;
  }
  $("details").hidden = false;
  $("actions").hidden = false;
  $("note").hidden = false;
  $("send").href = issueUrl(code, entry, report);
  $("copy-claude").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(claudePrompt(code, entry, report));
      $("copied").textContent = "Copied: paste it into Claude.";
    } catch {
      $("copied").textContent = "Couldn't copy: select the details below instead.";
    }
  });
}

show();
