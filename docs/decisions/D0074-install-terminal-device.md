# D0074: The install script gives setup the terminal's real device, not /dev/tty

Date: 2026-12-07. Status: partly replaced by [D0079](D0079-first-run-window.md): the install line now runs `cleat setup --yes` and asks nothing on the terminal, so it no longer hands setup a terminal device. Foreman task T-0024. Amends step 5 of [D0047](D0047-one-line-install-script.md).

## Context
On a Mac, `curl -fsSL https://cleat.kaitila.dev/install.sh | sh` installed bun and cleat, then crashed at setup's first prompt ("Log in to Claude Code now?"):

```
error: EINVAL: invalid argument, kqueue
      at emitError (node:events:50:13)
      at onerror (internal:readline/interface:63:14)
```

The script ran `cleat setup </dev/tty`. `/dev/tty` is an alias for the process's controlling terminal, and macOS kqueue can't watch it, so bun's readline fails as soon as clack starts reading keys. Linux and WSL use epoll, which can, so it only broke on macOS. Running `cleat setup` by hand in a terminal works, because its input is then the terminal's own device. Reproduced on macOS in a fresh HOME with a pseudo-terminal: `</dev/tty` fails, while `</dev/ttys015` (what `tty` names) and `<&2` both get through every prompt.

## Decision
`site/install.sh` gets the device with `term_dev`: the name `tty` gives for stderr, then for stdout (`/dev/ttys003` on a Mac, `/dev/pts/0` on Linux). Only when neither is a terminal does it fall back to `/dev/tty`. Setup runs as `cleat setup <"$(term_dev)"`. Whether to ask at all is still `tty_ok`, as before.

## Why
- The name from `tty` is the same device a person's typed command reads, which kqueue handles. `tty </dev/tty` would only give back `/dev/tty`, so the name has to come from an output that is still the terminal.
- It is the same on every OS, so the script needs no case for macOS.

## Alternatives
- `cleat setup <&2`: also works, but makes stderr setup's input. That is wrong when stderr goes to a file and stdout is still the terminal.
- Catching the error in setup and reopening the terminal there: Node and bun have no `ttyname`, so setup can't find the device by itself any more easily than the script can.

## Risk
- A terminal whose device the person can't read (unusual) falls back to `/dev/tty`, which still fails on a Mac the old way.
