---
id: ADR-0046
type: adr
title: Run a shell block's script through pipes in the terminal module, with sudo's password on its standard input, and type it into a terminal panel for the other button
status: accepted
visibility: public
date: 2026-11-29
summary: Run starts the block's script in the user's login shell, or zsh where that shell is not sh, bash or zsh, through pipes rather than a pseudo-terminal, in the session's folder with the terminals' environment and colour turned off. Given a password, a shell function makes every sudo read it from standard input without a prompt, and the app writes it there once. The output goes to the window that asked alone, and Stop, the page's end or the app's end stops the run. Run in Terminal Panel opens a terminal beside the session's panel and types the script into it. A pseudo-terminal that watches for sudo's prompt, an askpass helper, and a password in the environment were rejected
scope: ["src/terminal/**", "src/sessions/renderer/**", "src/ui/renderer/**", "src/app/**"]
tags: []
supersedes: []
superseded_by:
---

## Context

Shell command blocks in a session's activity are to offer two buttons:

- **Run** runs the command at once, asking first for a password where it uses `sudo`.
- **Run in Terminal Panel** runs it in a terminal panel beside the session, where the user answers anything that asks.

Neither sends the output to the session or starts a turn.

The terminal module runs each terminal panel's login shell (`-l`) in a pseudo-terminal of the main process (ADR-0015), with the app's environment plus a terminal type and colours (`terminalEnvironment`). It reads nothing of what passes through (ADR-0016). Its bridge opens a terminal in a folder and types into one. The app opens terminal panels beside the focused panel. The ui module's Markdown draws code blocks for the sessions module, and has props for images and links.

`sudo` reads a password from the terminal it runs in. Without one, it reads from standard input only when asked to (`-S`), and its prompt can be silenced (`-p ''`).

## Options

| Question | Chosen | Rejected | Why |
|---|---|---|---|
| How Run runs | `spawn` of the shell with `-l -c` and the script, through pipes, in its own process group, in the session's folder | A pseudo-terminal; the window | Through pipes, nothing has to read the output to answer a prompt, which ADR-0016 rules out. A process group lets Stop end what the script started |
| Which shell | The user's login shell where it is sh, bash or zsh, and zsh otherwise | Always the login shell | The blocks are tagged with POSIX shells, and the `sudo` function below is POSIX syntax |
| Environment | The terminals' environment with `TERM=dumb` and `NO_COLOR=1`, colour codes that still come cut in the window | The terminals' as it is | The output shows as plain text |
| sudo's password | Given one, the script runs after `sudo() { command sudo -S -p '' "$@"; }`, and the app writes the password and a newline to its standard input once, then closes it. Without one, standard input closes at once | A pseudo-terminal watching for the prompt; `SUDO_ASKPASS` with a helper; the password in an environment variable | Watching the output reads it. A helper needs a program and a channel of its own. The user's other processes can read an environment (`ps -E`) |
| When to ask for it | When the script names `sudo` as a command word | Always; never | The field shows only where it is needed |
| Output | Standard output and errors in the order they come, to the window that started the run alone. The window keeps the latest 64 KiB, and never sends it to the session | Keeping it with the session | It is not to reach the session or the agent |
| A run's end | The script's exit, Stop (SIGTERM to the group, then SIGKILL after three seconds), the page's end, and the app's end, which waits for it (L-0005) | Runs that outlive their page | No run goes on unseen |
| Run in Terminal Panel | The app opens a terminal in the session's folder beside the session's panel, and types the script and a carriage return into it through the terminal's bridge | A terminal of its own kind | It is a terminal like any other, and typing into it reads nothing of it (ADR-0016) |
| Where the buttons come from | The ui module's Markdown takes a renderer for code blocks. The sessions module gives shell blocks the buttons, through actions the app provides from the terminal module | The ui module knowing about runs | Each module keeps to its own concerns |

## Decision

Everything in the Chosen column.

## Consequences

- **Easier:** a command an agent suggests runs in one click, its output beside it, and `sudo` asks in the app rather than failing for want of a terminal.
- **Harder:**
  - A script that waits for input other than `sudo`'s gets none in Run, and has to go to Run in Terminal Panel.
  - A login shell that is not sh, bash or zsh runs blocks in zsh.
  - The password crosses from the window to the main process once per run.
- **Must stay true:**
  - The password reaches `sudo` alone: it is never stored, logged, shown, put in an environment, or kept past the write.
  - A run's output reaches the window that started it alone, and never the session, a log or a file.
  - Nothing reads what passes through a terminal panel.

## Revisit when

- Agents' blocks need input other than `sudo`'s.
- `sudo` stops reading standard input with `-S`, or macOS changes how it authenticates.
