# Hearth in Docker (and on Unraid)

Hearth also comes as a Docker image, `ghcr.io/dragonsoath/hearth`, built from the same release
archive as the Linux installer and attested the same way. Use it on Unraid, or on any Linux
machine where you would rather run Hearth as a container than install it.

Tags: `latest` is the newest stable release, `fast` the newest release on the fast channel, and
each release has its own tag (`0.97.0`).

## Unraid

1. **Apps** tab: search for Hearth and install it. (Until it is listed there, go to **Docker** >
   **Add Container**, and in **Template** paste
   `https://raw.githubusercontent.com/DragonsOath/hearth/main/deploy/unraid/hearth.xml`.)
2. Keep the defaults and press **Apply**.
3. Open `http://<your server>:7400` and follow the setup.

The template uses the host network, runs Hearth as Unraid's usual app account (99:100), keeps its
data in `/mnt/user/appdata/hearth`, and restarts it after a crash.

## Any Linux machine with Docker

```
curl -fsSLO https://raw.githubusercontent.com/DragonsOath/hearth/main/deploy/docker/compose.yaml
docker compose up -d
```

Then open `http://<this machine>:7400`. Edit `compose.yaml` first to add your app folders (see
below) and to set `PUID`/`PGID` to the owner of those folders (`id` shows yours).

## What each mount is for

| Mount | Why |
| --- | --- |
| `/data` | Hearth's database, encrypted vault, backups, and Claude Code's install and sign-in. Keep it when you update. |
| `/var/run/docker.sock` | Hearth sees your containers, and (when you approve) starts, updates and sets up apps. |
| `/var/local/emhttp` (Unraid, read only) | Unraid's array state, for the RAID / Arrays tab. |
| Your app and media folders, **at the same path** inside and out | Hearth reads an app's own settings file for its API key, and the Compose files it writes mean the same on the host. On Unraid that is `/mnt/user`. |

**What the Docker socket gives Hearth.** Access to Docker is, in effect, control of the machine:
anything Docker can do, Hearth can ask it to. That is also true of the Docker tab, Portainer or
Dockge, and it is what lets Hearth set up apps for you. Hearth itself runs as an ordinary account
inside the container (not root), and everything that changes your setup still goes through its
approvals. Leave the socket out and Hearth can still be used, but it can't see your containers.

## What works differently in a container

- **Updates**: pull the new image (Unraid: **Docker** > **Check for Updates**), not Hearth's
  Update button. Your data stays in `/data`.
- **Restart** from inside Hearth stops it, and Docker's restart policy starts it again.
- **Ember** (the AI) runs on Claude Code, which the image installs into `/data/home` on first start
  with Anthropic's installer. Set `CLAUDE_CODE=no` to skip that. Sign in on the AI Agent page.
- **Ollama** on the same machine is reached at `localhost:11434` on the host network, like any
  program there.
- **Drive health** (SMART) and **RAID** need the drives themselves. A plain container doesn't
  have them, so the Storage page shows what the shares report; drive health in a container is
  coming later.
- **Unraid's parity array**: shown read only in the RAID / Arrays tab (parity and data drives,
  their state and temperature, a running parity check, the last check's errors), from
  `/var/local/emhttp`, which the template mounts read only. Start, stop and check the array from
  Unraid's Main tab. ZFS and Btrfs pools show as they do anywhere.
- The **elevated executor** (docs/ELEVATED_EXECUTOR.md) is for installed Hearths and isn't in the
  image.

## Settings

Every setting in `.env.example` can be given as an environment variable. The image sets
`DC_HOST=0.0.0.0` (the home network: sign-in guards everything), `DC_PORT=7400` and
`DC_DATA_DIR=/data`.

| Variable | Default | |
| --- | --- | --- |
| `PUID`, `PGID` | 1000, 1000 (Unraid template: 99, 100) | The account Hearth runs as. Never root: `PUID=0` or `PGID=0` is refused with a message saying why. |
| `CLAUDE_CODE` | `install` | `no`: don't install Claude Code on first start. |
| `HEARTH_CHANNEL` | stable | `fast`: tell Hearth it follows the fast channel (pull the `fast` tag). |

## Building the image yourself

```
scripts/pack-release.sh 0.97.0
docker build -f deploy/docker/Dockerfile --build-arg VERSION=0.97.0 -t hearth .
```
