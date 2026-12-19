#!/bin/sh
# Installs Cleat: bun if it is missing, then cleat itself, then its setup with defaults; the app asks the rest.
#   curl -fsSL https://cleat.kaitila.dev/install.sh | sh
# The repo's one shell script (D0047): it only gets bun onto the machine; everything after that is
# TypeScript (cleat setup). POSIX sh, so it runs under the sh of macOS, Linux and WSL alike.
# One line per step, with the mark moving while it runs (D0094); what the installers print goes to a log, named
# only when a step fails, with the page that explains the failure (D0089). Run again, it goes on from where it stopped.
set -eu

# The terminal: whether lines can move, and the soft colours of src/cli/ui.ts (TONES), so setup's lines match these.
LIVE='' SEA='' ROSE='' FOG='' BOLD='' OFF='' TICK='' YES='\342\234\223' NO='\342\234\227'
if [ -t 1 ] && [ "${TERM:-dumb}" != dumb ] && [ -z "${CI:-}" ]; then
  LIVE=1
  if [ -z "${NO_COLOR:-}" ]; then
    BOLD='\033[1m' OFF='\033[0m'
    case "${COLORTERM:-} $TERM" in
      truecolor* | 24bit*) SEA='\033[38;2;100;129;122m' ROSE='\033[38;2;165;108;103m' FOG='\033[38;2;116;125;129m' ;;
      *256color*) SEA='\033[38;5;66m' ROSE='\033[38;5;131m' FOG='\033[38;5;244m' ;;
      *) SEA='\033[32m' ROSE='\033[31m' FOG='\033[2m' ;;
    esac
  fi
fi
[ "${TERM:-}" != linux ] || { YES=+ NO=x; }

# step <words>: what is being done, with the living mark (the Ledge: its dot dives into the bar and comes up) and the
# seconds. The step's end takes its line. It stops by itself when this script is gone.
step() {
  [ -n "$LIVE" ] || return 0
  printf '\033[?25l'
  (
    i=0
    while kill -0 $$ 2>/dev/null; do
      case $((i % 24)) in 14 | 22) dot=202 ;; 15 | 21) dot=204 ;; 16 | 17 | 18 | 19 | 20) dot=200 ;; *) dot=201 ;; esac
      [ "$YES" != + ] && mark="\\342\\243\\200\\342\\243\\$dot" || mark=' -'
      [ "$i" -lt 30 ] && time='' || time=" · $((i / 10))s"
      printf "\\r\\033[2K $mark %s$FOG%s$OFF" "$1" "$time"
      i=$((i + 1))
      sleep 0.1 2>/dev/null || { sleep 1 && i=$((i + 9)); }
    done
  ) &
  TICK=$!
}
still() {
  [ -n "$LIVE" ] || return 0
  [ -z "$TICK" ] || { kill "$TICK" 2>/dev/null || true; wait "$TICK" 2>/dev/null || true; }
  TICK=''
  printf '\r\033[2K\033[?25h'
}
ok() { still; printf "  $SEA$YES$OFF %s$FOG%s$OFF\\n" "$1" "${2:-}"; }
# fail <code> <what happened> <what to do>: the sentence, the page for the code, and the log. The page's link carries
# the log's end in its #fragment, which no server sees: in the terminals that draw links, and always in the log.
fail() {
  still
  page="cleat.kaitila.dev/error/$1"
  url="https://cleat.kaitila.dev/error/$1#0.$(report "$1" "$2")"
  case "${TERM_PROGRAM:-}" in iTerm.app | WezTerm | vscode | ghostty | WarpTerminal) [ -z "$LIVE" ] || page="\\033]8;;$url\\007$page\\033]8;;\\007" ;; esac
  printf '\npage: %s\n' "$url" >>"$LOG"
  {
    printf "  $ROSE$NO$OFF %s\\n    %s\\n\\n" "$2" "$3"
    printf "  ${FOG}Why, and what else to try:$OFF $page\\n  ${FOG}The details:$OFF %s\\n\\n" "$LOG"
  } >&2
  exit 1
}
# The page's "0." form: base64url of a few header lines and the log's end, home and secrets taken out.
report() {
  { printf 'code: %s\nmessage: %s\nstep: install.sh\nos: %s %s\n\n' "$1" "$2" "$(uname -s)" "$(uname -m)"
    tail -n 25 "$LOG" | LC_ALL=C sed -E -e "s|$HOME|~|g" -e 's/(gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]+/\1[hidden]/g' | LC_ALL=C cut -c1-160 | tail -c 1100
  } | base64 | tr '+/' '-_' | tr -d '=\n'
}

# bun's installer adds its folder to the shell's profile only when the file is there: a new Mac has none.
profile() {
  shell="${SHELL:-}"
  case "${shell##*/}" in
    zsh) file="$HOME/.zshrc" ;;
    fish) file="$HOME/.config/fish/config.fish" ;;
    bash)
      for file in "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.profile"; do [ ! -e "$file" ] || return 0; done
      [ "$(uname -s)" = Darwin ] || file="$HOME/.bashrc"
      [ "$file" = "$HOME/.bashrc" ] || file="$HOME/.bash_profile" ;;
    *) return 0 ;;
  esac
  [ -e "$file" ] || { mkdir -p "${file%/*}" && touch "$file"; } 2>/dev/null || true
}

# bun's installer unpacks a zip. Debian and Ubuntu (WSL's default) can get unzip here; sudo asks on the terminal.
unzip_too() {
  sudo='' && [ "$(id -u)" = 0 ] || sudo=sudo
  command -v apt-get >/dev/null 2>&1 && { [ -z "$sudo" ] || (exec </dev/tty) 2>/dev/null; } ||
    fail install-unzip "unzip is missing" "bun's installer needs it. Install it, then run the line again."
  if [ -n "$sudo" ] && ! sudo -n true 2>/dev/null; then
    printf '  Cleat needs unzip. Your password lets apt install it.\n'
    sudo -v </dev/tty 2>/dev/tty || fail install-unzip "Couldn't install unzip" "Install it yourself, then run the line again."
  fi
  step "Getting unzip"
  { $sudo apt-get install -y unzip || { $sudo apt-get update && $sudo apt-get install -y unzip; }; } </dev/null >>"$LOG" 2>&1 ||
    fail install-unzip "Couldn't install unzip" "Install it yourself, then run the line again."
  ok "unzip"
}

# All of it is one function, called on the last line: a script that arrives cut short runs nothing.
main() {
  LOG="$(mktemp "${TMPDIR:-/tmp}/cleat-install.XXXXXX")"
  trap 'still; printf "  ${FOG}Stopped. Run the install line again to go on from here.$OFF\n\n"; rm -f "$LOG"; exit 130' INT TERM HUP
  trap still EXIT

  printf "\\n  ${BOLD}Installing Cleat$OFF\\n  ${FOG}It takes a minute or two.$OFF\\n\\n"
  case "$(uname -s)" in
    Darwin | Linux) ;;
    *) fail install-os "Cleat doesn't run on this system" "Use macOS or Linux, or on Windows a WSL terminal (wsl --install)." ;;
  esac
  # Under sudo it would all land in root's home, or as root's files in the person's.
  [ "$(id -u)" != 0 ] || [ -z "${SUDO_USER:-}" ] || fail install-sudo "Cleat installs for you, not for root" "Run the line again without sudo."
  command -v curl >/dev/null 2>&1 || fail install-curl "curl is missing" "Install curl, then run the line again."

  # Where bun's installer puts bun; on the PATH for the rest of this script either way. setup says how to get the
  # cleat command when the person's own PATH (CLEAT_USER_PATH) doesn't have it, and its lines follow these as one list.
  CLEAT_USER_PATH="$PATH" CLEAT_INSTALLER=1
  BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
  PATH="$BUN_INSTALL/bin:$PATH"
  export BUN_INSTALL PATH CLEAT_INSTALLER CLEAT_USER_PATH
  # A home that can't be written fails every download after it, as if the connection did.
  place="$BUN_INSTALL"
  while [ ! -e "$place" ]; do place="$(dirname "$place")"; done
  [ -w "$place" ] || fail install-home "Your home folder can't be written to" "Cleat installs there. Change the permissions of $place, then run the line again."

  if ! bun --version >/dev/null 2>&1; then
    command -v unzip >/dev/null 2>&1 || unzip_too
    profile
    step "Getting bun"
    # With the person's own PATH: with bun's folder on it already, its installer leaves the profile alone.
    # Whole before it runs, so a connection that drops can't leave half of it done.
    got="$(curl -fsSL --connect-timeout 15 https://bun.sh/install 2>>"$LOG")" && printf '%s\n' "$got" | PATH="$CLEAT_USER_PATH" bash >>"$LOG" 2>&1 || true
    bun --version >/dev/null 2>&1 || fail install-bun "Couldn't install bun" "Check your connection, and that the disk has room. Then run the line again."
  fi
  ok "bun $(bun --version)" " · Cleat runs on it"

  step "Getting Cleat"
  # The newest commit by name: without it, bun may put back the older copy in its cache (D0083).
  sha="$(curl -fsSL -m 10 -H 'Accept: application/vnd.github.sha' https://api.github.com/repos/kaitila/cleat/commits/HEAD 2>>"$LOG" || true)"
  bun install -g "github:kaitila/cleat${sha:+#$sha}" </dev/null >>"$LOG" 2>&1 || fail install-cleat "Couldn't download Cleat" "Check your connection, and that the disk has room. Then run the line again."
  command -v cleat >/dev/null 2>&1 || fail install-cleat "Cleat is here, but its command isn't" "Run the line again. If it says the same, the page below has more."
  ok "Cleat downloaded" " · with its own Claude Code and Codex"
  rm -f "$LOG"

  # Setup with every default: it installs and starts the app, and the notch's first run asks the rest
  # (signing in, workspaces, hotkeys, plugins and their accounts: D0079, D0085, D0091). `cleat setup` in a terminal
  # asks there instead.
  exec cleat setup --yes </dev/null
}

main
