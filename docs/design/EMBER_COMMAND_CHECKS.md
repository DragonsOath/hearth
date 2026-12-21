# Ember's commands under Hearth's approvals, and Ember's own account (checklist F20, F21)

Status: design. Part A is being built; Part B has one decision for the owner (marked).

## The owner's decision (12-21)

Command checks plus Ember's own system account. The installer sets the account up on every
install and upgrade, with no extra steps or questions. Approvals follow the existing ask level:
reading and diagnosing never prompt, small fixes stay automatic, and Full access still works.
The same for Claude Code, Codex and Ollama. Tests: a prompt-injected Ember can't read Hearth's
keys or reach the Docker socket.

## Part A: every command goes through Hearth first

Claude Code and Codex run their own shell. Today what they ask before acting is an instruction
the AI follows. Part A moves the decision to Hearth's server.

- **Claude Code**: every Lair, War Room and queue run gets a `PreToolUse` hook for `Bash` in its
  `--settings` (the same place the secret deny rules already go). The hook is a small script
  shipped with Hearth. It sends the command, with a one-run token, to Hearth on this machine
  and prints Hearth's answer (`allow`, or `deny` with the reason) in Claude Code's hook format.
- **Codex**: the same hook. Codex 0.17x reads Claude Code's PreToolUse format, passed for one run
  with `-c hooks.PreToolUse=...` and `--dangerously-bypass-hook-trust` (Hearth wrote and vets the
  hook; Codex reads a project's own hooks only in folders the owner trusted). Checked 12-21 with the
  real Codex under `danger-full-access`: an allowed command ran, a refused one never did.
- **Ollama**: it only has Hearth's own tools (no shell), which already go through Hearth's
  approvals. Nothing to add; a test pins that it has no shell tool.

**What Hearth decides**, per command:

| Command | Strict (every change) | Moderate (risky steps) | Free / Full access |
| --- | --- | --- | --- |
| Reads (`ls`, `cat` outside protected paths, `docker ps`, `journalctl`, `git status`...) | run | run | run |
| Small, easily undone changes (writing in the project folder, `git commit`) | ask | run | run |
| Risky (restart or stop, delete, package installs, `docker` changes, `sudo`, writes outside the project) | ask | ask | run |
| Protected (Hearth's data, keys, vault, backups, the Docker socket directly) | refused | refused | refused |

"Ask" holds the command: the owner sees it in plain words with **Allow** and **Decline** where
they are (the same place approvals already appear). The run waits up to 10 minutes; no answer
is Decline. Every command, whatever happened to it, goes into the audit trail.

Classification is conservative: anything Hearth can't read as a plain read counts as a change.
Shell tricks (`$(...)`, backticks, `eval`, `bash -c`, pipes into a shell, `python -c`) are never
"reads".

## Part B: Ember's own account

The account makes Part A hold even if a command slips past the classifier: the account can't
read Hearth's data or keys and isn't in the `docker` group, so Docker and system changes have to
go through Hearth's typed, approved operations.

- Linux: a system account `hearth-ember` with its own home. Hearth starts Claude Code and Codex
  as that account through one fixed `sudo` rule (exactly those programs, no shell), installed
  with the account. The project folders Ember works in are shared with it by group.
- Windows: later (Linux first). A local account and a scheduled task per run is the likely way.

**Owner decision needed.** Creating an account needs administrator rights. A first install has
them (the installer already asks for the password once). An update does not: it runs on its
own, with no one to type a password. So an existing Hearth can't create the account by itself
during an update. Options:

1. **(Recommended)** Create it in the first install and in the admin helper's setup step (which
   already runs with sudo). Existing installs get it the next time that setup step runs, and
   until then Ember runs under a systemd sandbox that hides Hearth's data and the Docker socket
   (no root needed), so the protection is there from the first update either way.
2. Let the admin helper create the account during an update. It would be one more root
   operation that needs the owner's passkey (F31), so it isn't "no extra steps".
3. Sandbox only, no separate account.
