#!/bin/sh
# Installs Cleat: bun if it is missing, then cleat itself, then its setup with defaults; the app asks the rest.
#   curl -fsSL https://cleat.kaitila.dev/install.sh | sh
# The repo's one shell script (D0047): it only gets bun onto the machine; everything after that is
# TypeScript (cleat setup). POSIX sh, so it runs under the sh of macOS, Linux and WSL alike.
# One line per step; what the installers print goes to a log, shown only when a step fails, with a link to
# the page that explains the failure (D0089). The link's #fragment is this log's end, never sent to a server.
set -eu

LOG="$(mktemp "${TMPDIR:-/tmp}/cleat-install.XXXXXX")"
ok() { printf '  \342\234\223 %s\n' "$*"; }
# fail <code> <what happened> <what to try>: the sentence, the page for the code with the log's end, and the log.
fail() {
  printf '  \342\234\227 %s\n    %s\n\n    What went wrong, and how to fix it:\n' "$2" "$3" >&2
  printf 'https://cleat.kaitila.dev/error/%s#0.%s\n' "$1" "$(report "$1" "$2")" >&2
  printf '    The full log: %s\n' "$LOG" >&2
  exit 1
}
# The page's "0." form: base64url of a few header lines and the log's end, home and secrets taken out.
report() {
  { printf 'code: %s\nmessage: %s\nstep: install.sh\nos: %s %s\n\n' "$1" "$2" "$(uname -s)" "$(uname -m)"
    tail -n 25 "$LOG" | cut -c1-160 | sed -e "s|$HOME|~|g" -E -e 's/(gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]+/\1[hidden]/g'
  } | base64 | tr '+/' '-_' | tr -d '=\n'
}

printf '\n  Installing Cleat\n\n'
case "$(uname -s)" in
  Darwin | Linux) ;;
  *) fail install-os "This system isn't supported" "Run this on macOS or Linux, or on Windows in a WSL terminal (wsl --install)." ;;
esac
command -v curl >/dev/null 2>&1 || fail install-curl "curl isn't installed" "Install curl, then run this again."

# Where bun's installer puts bun; on the PATH for the rest of this script either way.
BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
case ":$PATH:" in *":$BUN_INSTALL/bin:"*) FRESH_PATH= ;; *) FRESH_PATH=1 ;; esac
PATH="$BUN_INSTALL/bin:$PATH"
# setup's lines follow these as one list.
CLEAT_INSTALLER=1
export BUN_INSTALL PATH CLEAT_INSTALLER

if ! command -v bun >/dev/null 2>&1; then
  if ! command -v unzip >/dev/null 2>&1; then
    # bun's installer unpacks a zip. Debian and Ubuntu (WSL's default) can get unzip here; sudo asks on the terminal.
    command -v apt-get >/dev/null 2>&1 && (exec </dev/tty) 2>/dev/null || fail install-unzip "unzip isn't installed, and bun's installer needs it" "Install unzip, then run this again."
    printf '  Installing unzip (sudo may ask for your password)\n'
    sudo apt-get install -y unzip </dev/tty >>"$LOG" 2>&1 || fail install-unzip "unzip couldn't be installed" "Install unzip yourself, then run this again."
  fi
  curl -fsSL https://bun.sh/install | bash >>"$LOG" 2>&1 || true
  command -v bun >/dev/null 2>&1 || fail install-bun "bun couldn't be installed" "Check your connection, or install bun from bun.sh, then run this again."
  ok "bun $(bun --version) installed"
else
  ok "bun $(bun --version)"
fi

bun install -g github:kaitila/cleat >>"$LOG" 2>&1 || fail install-cleat "Cleat couldn't be downloaded" "Check your connection, then run this again."
command -v cleat >/dev/null 2>&1 || fail install-cleat "Cleat was downloaded, but the cleat command isn't there" "Open a new terminal and run: cleat setup"
ok "Cleat downloaded"
rm -f "$LOG"

# Setup with every default: it installs and starts the app, and the notch's first run asks the rest
# (signing in, workspaces, hotkeys, plugins and their accounts: D0079, D0085, D0091). `cleat setup` in a terminal
# asks them there instead, and links accounts later (Settings → Accounts).
cleat setup --yes

if [ -n "$FRESH_PATH" ]; then printf '  Open a new terminal to use the cleat command.\n'; fi
