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

## Asked in plain words (12-25)

The owner, on the first real prompt: "These allow buttons are pointless, it's just code. Tell me
in layman's terms what you're doing, otherwise what's the point of asking?" That prompt also
called a command that only read two logs and an image's details a change.

**What the owner sees.** An approval leads with three things, and no code:

- **What** it will do, a short plain sentence per thing ("Restart FlareSolverr so it starts with a
  clean browser").
- **Why**: the owner's own request the run is working on (their words, never the AI's).
- **The effect line**, one of: "Only looks. Changes nothing.", "Changes: ..." (what, and that an
  app is offline for a moment), "Can't be undone: ..." (what is deleted or overwritten), or "May
  change something. Hearth can't tell from the command alone: ..." with the reason.

The command is behind **Show the command**. Settings, Ember, **Show commands (for developers)**
(off by default) opens it under the plain words. The setting changes what is shown, never what
needs an approval.

**Whose words.** The AI sends a description with each command: Claude Code's shell tool has a
`description` field, which the hook passes on; a tool with no such field (Codex) puts it on a
first line starting with `# `, which the gate reads the same way. Every agent with a shell is
told to (`COMMAND_WORDS_NOTE`, agent parity). The description is never trusted alone:

- The effect line is always Hearth's own, written from its reading of the command
  (`agent/command-check.ts`, `agent/command-plain.ts`). The AI has no field that sets it.
- When Hearth reads a change and the AI's words name none (or a deletion and the words name
  none), Hearth shows its own words instead and says so: 'Ember described this as "...". That
  doesn't mention a change, and Hearth read the command itself: it does.'
- A description that is code (shell punctuation, flags, the command said again) is dropped.
- With no description, Hearth writes the plain words itself from the same reading ("Read the logs
  from the last 24 hours of flaresolverr and gluetun; check the details of the image
  flaresolverr").

**"Only looks" is said only of a read.** The reading is a real tokenizer (`agent/command-lex.ts`:
quotes, escapes, comments, redirections, pipes, `;`, `&&`, `||`), then one rule per program
(`agent/command-rules.ts`). A command is a read only when every part is a known reader with no
flag or form that writes, runs another program or changes a setting (`sort -o`, `find -delete`,
`sed`'s `e` and `w`, `git log --output`, `rg --pre`, `env <program>`, `git -c`, `docker -H` are
not reads). Anything else is a change, or "Hearth can't tell", and waits as before. A plain web
request (`curl` with no data) is "can't tell", not a read: some apps act on one (SABnzbd's and
Tautulli's whole API is GET), and what it asks leaves the machine.

**Reads that used to be held now run**, as the table above always said they should: Docker's
grouped forms (`docker image inspect`, `docker container ls`, `docker compose ps` and `logs`,
`docker system df`), `git -C <folder> status`, and `cd <folder> && <read>`. Hearth follows a `cd`
only to a plain folder that neither is nor holds a protected one, remembers where an allowed
command left the shell, and from then on checks every name in a command against the protected
folders from the folder it moved to and from the project folder.

**Tighter than before** (found while making the reading honest): a comment with an apostrophe, an
escaped quote and `$'...'` no longer hide the commands after them; a relative path that climbs
into Hearth's data or keys (`cat ../../keys/vault.key`) is refused like the full path; a wildcard
or a recursive search over a folder that holds them asks first; reader flags that write or run
things are no longer reads; anything that can't be put back (`git restore`, `git checkout --`) is
never a "small" change.

**Where else.** The audit trail (Systems, Logs) keeps the plain words with each command and
shows them, with the code behind the same link. A command that waits is sent to "Needs your
attention" (Discord, ntfy and the rest) in the same plain words and never with the code; it is
answered in Hearth, signed in. A plan's card has the same effect line, from Hearth's own steps.
Claude Code's own permission box in Remote Control is read the same way for the card (what is
shown changes; what Claude Code asks, and its answers, do not).

**Not changed, and still open.** Remote Control sessions are not behind the hook: Claude Code
asks its own questions there. The protected-path check is still text and path based (a symlink,
`~` or a variable can name a protected folder without Hearth seeing it); Part B is what makes it
hold.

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
