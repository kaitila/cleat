// What each error code means and how to fix it (D0089). The terminal prints a code's title and one hint
// (src/cli/errors.ts CODES, the install script's fail lines); this page says more. Every code the CLI or the
// install script can print has an entry here: a test checks it.
export const CODES = {
  "install-os": {
    title: "This system isn't supported",
    what: "The install script runs on macOS and Linux. On Windows, Cleat's runner lives in WSL 2 and its app on Windows.",
    fixes: [
      "On Windows, open PowerShell, run <code>wsl --install</code>, restart, then run the install line in the Ubuntu terminal it adds.",
      "On another system, Cleat can't run yet.",
    ],
  },
  "install-curl": {
    title: "curl isn't installed",
    what: "The install script downloads bun with curl.",
    fixes: ["Install curl with your system's package manager (on Debian or Ubuntu: <code>sudo apt install curl</code>), then run the install line again."],
  },
  "install-unzip": {
    title: "unzip isn't installed",
    what: "bun's own installer unpacks a zip file, so it needs unzip. The install script installs it on Debian and Ubuntu when it can ask for your password; here it couldn't.",
    fixes: [
      "Install unzip yourself (on Debian or Ubuntu: <code>sudo apt install unzip</code>), then run the install line again.",
      "Run the install line in a terminal window rather than a script, so sudo can ask for your password.",
    ],
  },
  "install-bun": {
    title: "bun couldn't be installed",
    what: "Cleat runs on bun. The install script ran bun's own installer from bun.sh, and bun wasn't there after it.",
    fixes: [
      "Check your internet connection, and that bun.sh isn't blocked by a proxy or firewall.",
      "Install bun by hand with the line on bun.sh, then run Cleat's install line again: it uses the bun it finds.",
      "The details below end with what bun's installer said.",
    ],
  },
  "install-cleat": {
    title: "Cleat couldn't be downloaded",
    what: "The install script runs <code>bun install -g github:kaitila/cleat</code>, which downloads Cleat from GitHub with its packages. That failed, or the cleat command wasn't there after it.",
    fixes: [
      "Check your internet connection, and that github.com and registry.npmjs.org aren't blocked.",
      "Run <code>bun install -g github:kaitila/cleat</code> yourself to see what it says.",
      "If it says the command isn't found, open a new terminal (so it picks up bun's folder on your PATH) and run <code>cleat setup</code>.",
    ],
  },
  "claude-missing": {
    title: "Claude Code isn't installed",
    what: "Cleat runs your tasks with Claude Code, which comes with Cleat as part of the Claude Agent SDK. It wasn't found where the SDK keeps it, nor as <code>claude</code> on your PATH.",
    fixes: [
      "Run <code>cleat update</code>: it installs Cleat again, and Claude Code with it.",
      "If that doesn't help, run <code>bun install -g github:kaitila/cleat</code> again, then <code>cleat setup</code>.",
      "<code>cleat doctor</code> shows where Cleat looked.",
    ],
  },
  "config-read": {
    title: "Your settings file can't be read",
    what: "Cleat keeps its settings in <code>~/.config/cleat/config.json</code>. That file is there, but it isn't valid: it may have been edited by hand, or cut short.",
    fixes: [
      "Open the file and fix what the details name (often a missing comma or quote).",
      "Or move it away (<code>mv ~/.config/cleat/config.json ~/config.json.old</code>) and run <code>cleat setup</code> to write a new one.",
    ],
  },
  "config-write": {
    title: "Your settings couldn't be saved",
    what: "Setup writes your settings to <code>~/.config/cleat/config.json</code> (or where <code>CLEAT_CONFIG</code> points). It couldn't: the folder can't be written, the disk is full, or a file is where the folder should be.",
    fixes: [
      "Check that you own <code>~/.config</code>: <code>ls -ld ~/.config ~/.config/cleat</code>. If root owns it, <code>sudo chown -R $(whoami) ~/.config</code>.",
      "If a file is named <code>cleat</code> where the folder should be, move it away.",
      "Then run <code>cleat setup</code> again.",
    ],
  },
  "link-failed": {
    title: "The cleat command couldn't be linked",
    what: "Setup puts a <code>cleat</code> link in the folder bun keeps its commands in, so you can type <code>cleat</code> anywhere. Something else named cleat is there, or the folder can't be written.",
    fixes: [
      "The details name the folder and what is in the way. Move that away if it isn't yours, then run <code>cleat setup</code> again.",
      "Or link it into a folder on your PATH: <code>bun ~/.bun/install/global/node_modules/cleat/src/cli.ts link ~/.local/bin</code>.",
    ],
  },
  "shell-install": {
    title: "The app couldn't be installed",
    what: "Cleat's app (the notch, the pop-up and the tray icon) runs on Electron, which setup downloads from Electron's GitHub releases, checks against its published checksums, and unpacks into Cleat's folder. One of those steps failed.",
    fixes: [
      "Check your internet connection, and that github.com and objects.githubusercontent.com aren't blocked.",
      "Check there is a few hundred megabytes free on your disk.",
      "Run <code>cleat shell install</code> to try again; the details show which step failed.",
    ],
  },
  "shell-start": {
    title: "The app couldn't be started",
    what: "The app was installed, but starting it failed.",
    fixes: [
      "Run <code>cleat shell start</code>.",
      "If it still doesn't appear, run <code>cleat shell install</code> to install it again, then <code>cleat shell start</code>.",
      "On Linux, the app needs a desktop session (DISPLAY or WAYLAND_DISPLAY).",
    ],
  },
  "login-item": {
    title: "Start at login couldn't be set",
    what: "Setup asks your system to start Cleat when you log in (a login item on macOS, an autostart entry on Linux, a registry entry on Windows). The system didn't take it. Cleat itself works; it just won't start on its own after a restart.",
    fixes: [
      "Run <code>cleat shell login on</code> to try again.",
      "On macOS, check System Settings, General, Login Items, and allow Cleat there.",
    ],
  },
  "runner-start": {
    title: "The runner couldn't start",
    what: "The runner is Cleat's background process: it serves the app's pages on 127.0.0.1 and runs your sessions. It exited or didn't answer in time; the details end with what it said.",
    fixes: [
      "Run <code>cleat start</code> again: a first start can be slow while bun warms up.",
      "Run <code>cleat logs</code> to see what the runner said.",
      "If another program uses Cleat's port, set a different <code>port</code> in <code>~/.config/cleat/config.json</code>.",
      "Run <code>cleat doctor</code> to check everything else.",
    ],
  },
  "doctor-failed": {
    title: "Something Cleat needs is missing",
    what: "<code>cleat doctor</code> checks what Cleat needs. At least one of the checks it can't do without failed; the details list them, each with its fix.",
    fixes: ["Follow the fix beside each ✗ in the details, then run <code>cleat doctor</code> again."],
  },
  unexpected: {
    title: "Something unexpected went wrong",
    what: "Cleat hit an error it didn't expect. That is a bug, or a situation Cleat doesn't know how to explain yet.",
    fixes: [
      "Run the command again: a passing problem (the network, a busy disk) may be gone.",
      "Copy the details for Claude below and ask what's wrong.",
      "Send it to Arttu with the button below, so it gets a proper explanation here.",
    ],
  },
};
