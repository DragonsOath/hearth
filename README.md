# Hearth

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/DragonsOath/hearth/badge)](https://scorecard.dev/viewer/?uri=github.com/DragonsOath/hearth)

A self-hosted control plane for your homelab, with an AI administrator that works for you.

**New to all this?** Hearth can start on a computer with nothing set up yet. It asks what you
want in plain words, looks at your computer (changing nothing), and plans a media server for it.
Ember, its AI, then sets up each piece after you approve it: Docker, a media server (Jellyfin or
Plex), Seerr, Radarr, Sonarr, Prowlarr, qBittorrent through your VPN, and Tailscale. Building is
on Linux for now. The media apps are meant for media you have the rights to. If an AI assistant
is helping you install, point it at [AI_README.md](AI_README.md).

![Hearth's Home page with sample data: Ember in the middle, the health of every system along the bottom, and a plan from Ember waiting for approval in the corner.](docs/images/readme-home.png)

Ember plans; you approve. Nothing changes until you approve the exact steps, and each step says how it will be checked:

![A plan's page in Hearth: the steps it will take, what each one changes, how it is checked, and the Approve and Decline buttons.](docs/images/readme-plan.png)

## Install

Pick one. Each ends by opening Hearth's setup page in your browser, where you choose your
password, name your AI, and let it find the systems you already run.

**Linux** (as your everyday account; Hearth runs as your own service, and it may ask for your
password once so it keeps running while nobody is signed in):

```sh
curl -fsSL https://raw.githubusercontent.com/DragonsOath/hearth/main/deploy/get.sh | bash
```

The installer asks one question in a terminal: whether other devices on your home network may
open Hearth. Run with no terminal (by a script or an AI assistant), it takes no, stays on this
computer only, and prints that. Set `HEARTH_NETWORK=yes` or `no` to choose
(`... | HEARTH_NETWORK=yes bash`).

**The admin helper (Linux, optional).** The admin helper is a root service that runs Hearth's
approved operations from a fixed list. As Hearth sets it up, the list is: install Docker Engine
and Compose from Docker's package repository (and add your account to the `docker` group), and
install Tailscale from Tailscale's package repository. It has no general command or shell, and
you approve every use. Without it, Hearth shows the official commands for you to run yourself.
It is not set up during install: Hearth's plan page asks the first time a plan needs Docker or
Tailscale, with the reason, and offers both ways. Either way, the `docker` group gives your
account broad access to the machine through Docker. Its source is
[`apps/server/src/elevated/`](apps/server/src/elevated/) (`install-software.ts` holds the exact
install scripts), its installer [`deploy/linux/install-elevation.sh`](deploy/linux/install-elevation.sh),
and its design [docs/ELEVATED_EXECUTOR.md](docs/ELEVATED_EXECUTOR.md).

**Checking the download.** Each Linux release archive is built by GitHub Actions
([release.yml](.github/workflows/release.yml)) from its tagged commit and carries a build
provenance attestation. To confirm a download came from that build:

```sh
gh attestation verify hearth-<version>-linux.tar.gz -R DragonsOath/hearth
```

The installer also checks the archive against its published SHA-256. Releases before 0.88.0 have
the checksum only. On Windows, the installer builds Hearth on the PC from the release's tagged
source.

**Release channels.** New installs follow **stable**: releases marked stable after they have run
on the fast channel first. **Fast** gets every release as soon as it is out
(`... | HEARTH_CHANNEL=fast bash`, or `$env:HEARTH_CHANNEL = "fast"` on Windows). Switch any time
in Settings, About. An update never moves Hearth to an older release.

**Windows** (PowerShell; no administrator rights needed):

```powershell
irm https://raw.githubusercontent.com/DragonsOath/hearth/main/deploy/get.ps1 | iex
```

The installer also adds Hearth to your app menu (Start menu on Windows)
and desktop: it opens in its own window, like an app. Run the same command again to update: your
data and settings are kept. After that, Hearth tells you when a new version is out (the Update
button at the top, the bell, and your notifications) and updates itself with Update now.
To remove Hearth, run it with `bash -s -- --uninstall` at the end on Linux, or set
`$env:HEARTH_UNINSTALL = "1"` before it on Windows; it asks before deleting your data. Or
uninstall it from any of your devices: Settings, PCs and devices, Uninstall.

**More PCs, one account** (Hearth Connected, Premium: bought once, covers every linked PC).
Install Hearth on your always-on machine first. Then install Hearth on the next PC the same way,
and on its first screen pick **Connect to my existing Hearth**. Enter your **Connect code** (top
of your Hearth's Secure Vault, or a short code from **PCs and devices**, **Add a PC**), let it
scan the PC, and choose where its projects are saved. Its projects and systems show up in your
Hearth, marked with the icon you pick for it, and you work on them from any device. A PC
that already runs Hearth on its own joins from its own Settings, PCs and devices, **Join another
Hearth**, keeping everything it has.

**Phones and tablets.** Open your Hearth in the browser, or get the Hearth app for Android
(`hearth-<version>-android.apk` on each release). In your Hearth, **PCs and devices**, **Add a
device** shows a QR code: scan it with the app and you are signed in. Voice works in the app too.

**Or have your AI agent do it.** Paste this into Claude Code, Codex, or whichever agent you use,
on the machine that will run Hearth:

```text
Install Hearth for me. Read https://github.com/DragonsOath/hearth/blob/main/AI_README.md
(use the GitHub CLI if you need to sign in) and follow it step by step. Ask me its questions as you
go, show me every command before you run it, and ask before anything that needs sudo or
administrator rights. Stop when you give me the setup link: I choose my own password, recovery
key, and passkey.
```

Prefer to do every step yourself? See [Manual install](#manual-install) below.

It does two things. It can **manage a homelab you already have**: watch it, explain what is wrong,
and fix it through plans you approve. And it is growing a way to **help you build one from
nothing**: you say what you want in your own words, and its AI plans the setup with you and
installs each piece with your approval. Managing, planning, and building the media starter on
Linux work today (see [`docs/design/BUILDER.md`](docs/design/BUILDER.md)).

Hearth finds the machines, containers, and apps you run, watches them, and shows what
each one is actually doing: Radarr's queue, qBittorrent's stalled torrents, who is watching Plex.
When something breaks, its AI administrator (you name it; until you do, it is **Ember**)
investigates, explains what it found in plain words, and proposes a fix. Nothing that changes
your systems runs until you approve that exact plan; changes are checked afterwards, and those
that can be undone are put back on their own if the check fails.

> **Status: early.** Hearth runs one real homelab every day, but it is young. Expect
> rough edges, breaking changes, and setup steps that are not polished yet. Linux is the main
> target; Windows installs with one command too.

## What it does

- **Discovery and monitoring.** Docker containers, native services, and web addresses on the
  machine it runs on, with health checks, uptime, restart history, and resource trends.
- **Application-aware panels.** Live readers for Radarr, Sonarr, Lidarr, Prowlarr, Bazarr,
  qBittorrent, SABnzbd, Plex, Tautulli, Seerr/Overseerr, Syncthing, Home Assistant, and more.
  Every service shows real app data, or says exactly what is missing (usually an API key).
- **An AI administrator.** Claude Code, Codex, or a local model through Ollama, with Hearth's
  tools and your homelab's memory. It reads logs, files, and app state, and plans repairs step by
  step: retest an indexer, change qBittorrent's seeding limits, edit a configuration file, switch
  a VPN to another server. Exactly what it can and can't do: [docs/TRUST.md](docs/TRUST.md).
- **Plans you approve.** Each plan shows the before and after of every change. Changes to
  protected systems (VPN, reverse proxy, networking) also ask you to confirm it is you.
- **The War Room.** Claude Code or Codex, running on this machine with your homelab's memory,
  in a control center: projects as tabs, a terminal, GitHub, a task queue with approvals and a
  kill switch, plus Hearth's panels for your systems, to-dos, and plans.
- **The Lair.** The AI beside your systems' panels, where it builds lists and workflows with you.
- **A secure vault.** API keys and passwords are encrypted locally. The AI never sees a secret:
  Hearth's credential broker uses keys on its behalf and only shows it the results.
- **Your reverse proxy.** Web addresses are read from Caddy, so "Open web UI" goes to
  `radarr.example.com` rather than an IP and port (or to the host, if you prefer).
- **Themes.** Four built in, or pick your own main and secondary colors.
- **Passkeys, backups, notifications**, and an audit log of everything that happened.

## Requirements

- Linux or Windows. The one-command installers bring their own Node.js 24; a manual install
  needs Node.js 24 and pnpm 11.
- Docker (optional; without it only native apps and web addresses are watched).
- For the AI administrator, one of: [Claude Code](https://claude.com/claude-code) (needs a
  Claude plan), Codex (needs a ChatGPT plan), or a free local model through Ollama (needs a model
  with tool support and a 32k context, so a capable GPU or a lot of memory; smaller models make
  more mistakes). Hearth's panels, monitoring and step-by-step building work without any AI.
- For voice (optional): a Whisper speech-to-text server and a Piper text-to-speech server on
  your network.

## Manual install

On Linux, install it as a service. Check first with a dry run, which changes nothing and shows
every command it would run; then run the same command without `--dry-run`:

```sh
DC_DATA_DIR=/srv/homelab/hearth/data \
DC_KEY_DIR=/srv/homelab/secrets/hearth \
DC_BACKUP_DIR=/srv/homelab/backups/hearth \
  bash deploy/linux/install.sh --dry-run
```

Run it as your everyday user, not root; it asks for sudo only to write and start the service.
Keep a copy of the key folder somewhere safe: backups cannot be opened without it. To update
later, `git pull` and run `bash deploy/linux/install.sh` again: it keeps the installed settings.
`--status` shows the installation, and `--uninstall` removes its service (keeping its data). A
second installation on the same machine, such as a temporary trial with its own account and
resource limits: [docs/MULTIPLE_INSTALLS.md](docs/MULTIPLE_INSTALLS.md).

To try it without a service (any OS):

```sh
pnpm install
pnpm build
pnpm start        # http://127.0.0.1:7400
```

On first start Hearth prints a one-time setup link. Open it to choose your password,
save your recovery key, and add a passkey. Settings come from environment variables; every one
is listed in [`.env.example`](.env.example).

For development (hot reload, tests, layout) see [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).
If an AI agent is installing it for you, point it at [`AI_README.md`](AI_README.md).

## How it keeps you in charge

- Hearth and its AI run as your normal account. Only the optional admin helper has root, and
  only for a fixed list of operations, each with a fresh approval that works once.
- Changes made through Hearth are plans you approve, with the before and after of every change,
  a check afterwards, and an automatic undo for the steps that can be undone (each kind of step
  says whether it can).
- The AI asks before it changes anything (the default). That's an instruction it follows, not a
  lock; the locks are the vault, Hearth's plans, the admin helper's signed approvals, and a kill
  switch that stops all AI work.
- Secrets stay in the vault, encrypted, and are never shown to the AI or written to logs.
- Every change is recorded with who asked for it, what changed, and how it was verified.

Exactly what is enforced, what is only asked of the AI, and what Hearth can't stop:
[docs/TRUST.md](docs/TRUST.md). What leaves your computer, and what Hearth keeps:
[PRIVACY.md](PRIVACY.md).

Backups and recovery: [docs/RESTORE.md](docs/RESTORE.md). How it is built, the decisions behind it,
the latest readiness review and the known technical debt: [docs/ENGINEERING.md](docs/ENGINEERING.md).
All docs: [docs/README.md](docs/README.md).

Want a full panel for an app you run, or a feature on one? Ask, or vote for one already asked
for, on the
[panel request board](https://github.com/DragonsOath/hearth/discussions/categories/panel-requests).
[How requests work](docs/HOW_REQUESTS_WORK.md) says how they are chosen. Bugs and ideas: see
[CONTRIBUTING.md](CONTRIBUTING.md). Chat with other Hearth users, ask for help and see what's coming on the
[Hearth Discord](https://discord.gg/EdY6k9Z9t3).

## License

Hearth is free for home use, source available, under the
[PolyForm Noncommercial License 1.0.0](LICENSE). You may use it, change it, and share it for any
noncommercial purpose: your own homelab, hobby projects, family and friends, schools, charities and
research. Using Hearth to make money (selling it, selling hosting or setup built on it, or running
it inside a business) needs a commercial license from the maintainer. Ask through an issue.

Service logos come from [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons)
(Apache 2.0); each logo is a trademark of its project. Fonts are under the SIL Open Font License.
