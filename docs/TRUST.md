# What Hearth's AI can and can't do

Giving an AI access to your server is a real decision. This page says exactly what Hearth
enforces, what it only asks the AI to do, and what it can't stop, so you can decide with the
facts.

## Who runs as what

| Part | Runs as | Can do |
|---|---|---|
| Hearth (the app) | Your normal account | Reads your apps through their APIs, runs the plans you approve. |
| The AI (Ember, the War Room) | Your normal account, as Claude Code, Codex, or Ollama through Claude Code | Anything your account can do on this machine, within the limits below. It never gives itself `sudo`. |
| The admin helper (optional, Linux) | root | Only a fixed list of operations (Docker, Tailscale, drives...), each needing a fresh approval signed by Hearth that expires in 15 minutes and works once. It has no shell. See [ELEVATED_EXECUTOR.md](ELEVATED_EXECUTOR.md). |

## Enforced by Hearth (the AI can't get around these)

- **Your secrets.** API keys and passwords are encrypted in Hearth's vault. The AI never sees
  them: Hearth uses a key on its behalf and shows it only the result. Claude Code is denied
  reading or changing Hearth's database, keys and backups, and its own sign-in file, in every
  mode (Claude Code enforces these rules even with prompts switched off).
- **Changes made through Hearth.** Changes to your apps, containers and systems that go through
  Hearth's tools are plans: you see the before and after of every change and approve it.
  Each change is checked afterwards. Steps that can be undone are put back on their own if a
  later step fails; each kind of step says whether it can be (some, like starting a download,
  can't).
  Protected systems (VPN, reverse proxy, networking) also ask you to confirm it's you.
- **Root.** Only the admin helper has root, and only for its fixed operations with your signed
  approval.
- **From the internet.** Setup, pairing, access keys and the AI's tool endpoint only work at home
  or on Tailscale, whatever reverse proxy is in front of Hearth.
- **A Council's agents** ([design note](design/COUNCIL.md)). In a Council, Claude and ChatGPT have
  no tools at all, Claude Code has no shell and no connectors, and Codex's shell is in its own
  sandbox with no network. Claude Code and Codex can search and read the web, which only reads.
  Nothing they do there can send, submit, post or spend. What they ask to do
  outside this computer becomes a plan with the exact words on it, and only your approval runs
  it, once.
- **A record.** Every change is logged with who asked for it, what changed and how it was checked.
  A kill switch stops all AI work at once.

## Asked of the AI (it follows them, but they're instructions, not locks)

- **What it asks before acting** (Settings, Ember). The default, *Ask before every change*, has it
  look around freely and ask you in its reply before it changes anything. Claude Code and Codex
  follow this well, but it's an instruction to the AI, not a lock on the machine.
- In the War Room, a message with words like "delete" or "sudo" waits for your approval before the
  AI starts (that hold is enforced; what the AI does after you approve follows the setting above).

## What Hearth can't stop

- **Your own account's reach.** The AI works as your account, so files and commands your account
  can reach are reachable. A script the AI writes and runs can open files Claude Code's own rules
  don't see. Keep sensitive files outside your account, or run Hearth under its own account.
- **Codex** runs in its read-only sandbox for questions, which blocks changes but not reading
  files. Hearth's deny rules apply to Claude Code (and Ollama through it), not to Codex.
- **An outside action you approve in a Council.** That one agent then runs once, as the War Room
  runs it with Full access and your own add-ons, to carry it out. Hearth can't see outside this
  computer, so the result is the agent's own report, and what was sent can't be taken back.
- **What a Council's agents can read.** Claude Code and Codex can read files your account can
  read, in a Council as anywhere. What they read stays on this computer unless you approve
  sending it.
- **Mistakes in a plan you approve.** Approving is a real decision: read the before and after.
  Backups and checks catch most mistakes, not all.

## Choosing less

- Ask questions in **look only** mode (the AI can read, not change anything).
- Keep *Ask before every change* (the default).
- Don't install the admin helper; Hearth then shows you the command to run yourself.
- Add systems to the **Do not touch** list; Hearth refuses plans that touch them.
